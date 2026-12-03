#include "PluginProcessor.h"
#include "PluginEditor.h"

using namespace juce;
using namespace biggie;

// ============================================================================
// Parameters: one per web-version control, built from biggie::paramSpecs().
// ============================================================================

AudioProcessorValueTreeState::ParameterLayout BiggieProcessor::createLayout()
{
    std::vector<std::unique_ptr<RangedAudioParameter>> out;

    for (const auto& s : paramSpecs())
    {
        const ParameterID id { s.id, 1 };

        if (s.kind == Kind::toggle)
        {
            out.push_back (std::make_unique<AudioParameterBool> (id, s.name, s.def > 0.5));
        }
        else if (s.kind == Kind::choice)
        {
            StringArray names;
            for (const auto& n : *choicesFor (s))
                names.add (n);
            out.push_back (std::make_unique<AudioParameterChoice> (id, s.name, names, (int) s.def));
        }
        else
        {
            NormalisableRange<float> range ((float) s.min, (float) s.max, (float) s.step);
            if (s.skewCentre > s.min && s.skewCentre < s.max)
                range.setSkewForCentre ((float) s.skewCentre);

            const int decimals = s.step >= 1 ? 0 : (s.step >= 0.1 ? 1 : (s.step >= 0.01 ? 2 : 3));
            auto attrs = AudioParameterFloatAttributes{}
                             .withLabel (s.unit)
                             .withStringFromValueFunction ([decimals] (float v, int) { return String (v, decimals); });
            out.push_back (std::make_unique<AudioParameterFloat> (id, s.name, range, (float) s.def, attrs));
        }
    }
    return { out.begin(), out.end() };
}

BiggieProcessor::BiggieProcessor()
    : AudioProcessor (BusesProperties().withOutput ("Output", AudioChannelSet::stereo(), true)),
      state (*this, nullptr, "BiggieState", createLayout())
{
    for (const auto& s : paramSpecs())
    {
        raw[(size_t) s.param] = state.getRawParameterValue (s.id);
        params[(size_t) s.param] = state.getParameter (s.id);
        jassert (raw[(size_t) s.param] != nullptr);
    }

    for (auto& n : uiNotes) n = -1;
    events.reserve (2048);
    recorded.reserve (8192);
    startTimerHz (15);
}

BiggieProcessor::~BiggieProcessor()
{
    stopTimer();
}

Patch BiggieProcessor::currentPatch() const
{
    Patch p {};
    for (size_t i = 0; i < (size_t) NumParams; ++i)
        p[i] = (double) raw[i]->load();
    return p;
}

void BiggieProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    currentSampleRate = sampleRate;
    engine.prepare (sampleRate, std::max (32, samplesPerBlock));
    preparedRate = sampleRate;
    updateImpulseResponse (true);
}

bool BiggieProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == AudioChannelSet::stereo()
        && layouts.getMainInputChannelSet().isDisabled();
}

// ============================================================================
// Audio
// ============================================================================

void BiggieProcessor::processBlock (AudioBuffer<float>& buffer, MidiBuffer& midi)
{
    ScopedNoDenormals noDenormals;
    midi.clear(); // incoming MIDI is not used; the arp's own notes go out instead

    const int numSamples = buffer.getNumSamples();
    const Patch P = currentPatch();

    // ---- transport ---------------------------------------------------------
    bool hostPlaying = false;
    Optional<double> hostBpm, hostPpq;
    if (auto* ph = getPlayHead())
    {
        if (auto pos = ph->getPosition())
        {
            hostPlaying = pos->getIsPlaying();
            hostBpm = pos->getBpm();
            hostPpq = pos->getPpqPosition();
        }
    }

    const bool followHost = P[hostSync] > 0.5;
    const bool following = followHost && hostPlaying;

    BiggieEngine::Transport transport;
    transport.running = P[play] > 0.5 || following;
    transport.bpm = (followHost && hostBpm.hasValue() && *hostBpm > 0.0) ? *hostBpm : P[bpm];
    transport.gridSync = following && hostPpq.hasValue();
    transport.ppq = hostPpq.orFallback (0.0);

    BiggieEngine::Commands cmd;
    cmd.presetLoaded = cmdPreset.exchange (false);
    cmd.reseed = cmdReseed.exchange (false);
    cmd.resetEvolution = cmdResetEvo.exchange (false);

    const bool wasRunning = engine.isRunning();
    const auto blockStart = totalSamples.load();

    // ---- render ------------------------------------------------------------
    events.clear();
    buffer.clear();
    auto* left = buffer.getWritePointer (0);
    auto* right = buffer.getWritePointer (1);
    engine.process (left, right, numSamples, P, transport, cmd, events);

    if (! wasRunning && engine.isRunning())
    {
        for (auto& n : uiNotes) n = -1;
        if (midiRecording.load() && ! recStarted.load())
        {
            recStartSample = blockStart;
            recStarted = true;
        }
    }

    // ---- note events -> MIDI out, recorder, UI ------------------------------
    const bool recording = midiRecording.load() && recStarted.load();
    for (const auto& e : events)
    {
        const int channel = e.voice + 1;
        if (e.on)
            midi.addEvent (MidiMessage::noteOn (channel, e.pitch, (uint8) jlimit (1, 127, roundToInt (e.velocity * 127.0f))), e.sampleOffset);
        else
            midi.addEvent (MidiMessage::noteOff (channel, e.pitch), e.sampleOffset);

        if (recording)
            if (auto w = recFifo.write (1); w.blockSize1 > 0)
                recFifoData[(size_t) w.startIndex1] = { blockStart + e.sampleOffset, e.voice, e.pitch, e.velocity, e.on };

        if (e.on)
        {
            uiNotes[(size_t) e.voice] = e.pitch;
            if (auto w = trailFifo.write (1); w.blockSize1 > 0)
                trailData[(size_t) w.startIndex1] = { e.pitch, e.voice + 1 };
        }
    }

    // ---- scope (mono, like the AnalyserNode) and meters ----------------------
    float peak = 0;
    int wp = scopeWrite.load (std::memory_order_relaxed);
    for (int i = 0; i < numSamples; ++i)
    {
        const float m = 0.5f * (left[i] + right[i]);
        scope[(size_t) wp].store (m, std::memory_order_relaxed);
        wp = (wp + 1) % scopeSize;
        peak = std::max (peak, std::max (std::abs (left[i]), std::abs (right[i])));
    }
    scopeWrite.store (wp, std::memory_order_release);
    if (peak > uiPeak.load()) uiPeak = peak;

    // ---- UI state --------------------------------------------------------------
    const auto& seq = engine.getSequencer();
    uiRunning = engine.isRunning();
    uiFollowing = following;
    uiBpm = transport.bpm;
    uiElapsed = engine.getElapsedSeconds();
    uiGen = seq.generation();
    uiChord = seq.currentChord();
    uiTranspose = seq.transposition();
    for (int v = 0; v < 3; ++v)
        uiLens[(size_t) v] = seq.voiceLength (v);
    uiGr = (float) engine.getLimiterReductionDb();
    if (! engine.isRunning())
        for (auto& n : uiNotes) n = -1;

    totalSamples += numSamples;
}

// ============================================================================
// Reverb impulse response: rebuilt on the message thread when its shape
// changes, exactly like the web version's irKey check.
// ============================================================================

void BiggieProcessor::updateImpulseResponse (bool force)
{
    const double rate = preparedRate.load();
    if (rate <= 0)
        return;

    const Patch P = currentPatch();
    if (! force && P[verbMix] <= 0.001)
        return;

    const String key = String (P[verbSize], 2) + "|" + String (P[verbDecay], 2) + "|" + String (P[verbTone], 3) + "|" + String (rate);
    {
        const ScopedLock sl (irLock);
        if (! force && key == irKey)
            return;
        irKey = key;
    }
    engine.setImpulseResponse (BiggieEngine::makeImpulseResponse (rate, P[verbSize], 1 + P[verbDecay], P[verbTone], 1234), rate);
}

void BiggieProcessor::timerCallback()
{
    updateImpulseResponse (false);

    const auto r = recFifo.read (recFifo.getNumReady());
    if (r.blockSize1 + r.blockSize2 == 0)
        return;

    const ScopedLock sl (recordedLock);
    for (int i = 0; i < r.blockSize1; ++i) recorded.push_back (recFifoData[(size_t) (r.startIndex1 + i)]);
    for (int i = 0; i < r.blockSize2; ++i) recorded.push_back (recFifoData[(size_t) (r.startIndex2 + i)]);
}

// ============================================================================
// UI helpers
// ============================================================================

BiggieProcessor::UISnapshot BiggieProcessor::getUISnapshot()
{
    UISnapshot s;
    s.running = uiRunning.load();
    s.following = uiFollowing.load();
    s.bpm = uiBpm.load();
    s.elapsed = uiElapsed.load();
    s.gen = uiGen.load();
    s.chord = uiChord.load();
    s.transpose = uiTranspose.load();
    for (size_t v = 0; v < 3; ++v)
    {
        s.lens[v] = uiLens[v].load();
        s.notes[v] = uiNotes[v].load();
    }
    s.peak = uiPeak.exchange (0.0f);
    s.gr = uiGr.load();
    return s;
}

void BiggieProcessor::getScope (float* dest, int numSamples) const
{
    numSamples = jmin (numSamples, scopeSize);
    const int end = scopeWrite.load (std::memory_order_acquire);
    const int start = (end - numSamples + scopeSize) % scopeSize;
    for (int i = 0; i < numSamples; ++i)
        dest[i] = scope[(size_t) ((start + i) % scopeSize)].load (std::memory_order_relaxed);
}

void BiggieProcessor::popNoteTrail (std::vector<std::pair<int, int>>& dest)
{
    const auto r = trailFifo.read (trailFifo.getNumReady());
    for (int i = 0; i < r.blockSize1; ++i) dest.push_back (trailData[(size_t) (r.startIndex1 + i)]);
    for (int i = 0; i < r.blockSize2; ++i) dest.push_back (trailData[(size_t) (r.startIndex2 + i)]);
}

void BiggieProcessor::setParameterFromUI (const String& id, double realValue)
{
    if (auto* p = state.getParameter (id))
        p->setValueNotifyingHost (p->convertTo0to1 ((float) realValue));
}

void BiggieProcessor::beginGesture (const String& id)
{
    if (auto* p = state.getParameter (id))
        p->beginChangeGesture();
}

void BiggieProcessor::endGesture (const String& id)
{
    if (auto* p = state.getParameter (id))
        p->endChangeGesture();
}

void BiggieProcessor::setParam (Param which, double realValue)
{
    auto* p = params[(size_t) which];
    p->beginChangeGesture();
    p->setValueNotifyingHost (p->convertTo0to1 ((float) realValue));
    p->endChangeGesture();
}

// Value Menu: BASE_PATCH + the preset, random registers per voice, new seed.
void BiggieProcessor::loadPreset (int index)
{
    const auto& all = presets();
    if (! isPositiveAndBelow (index, (int) all.size()))
        return;

    const auto& pr = all[(size_t) index];
    auto& rand = Random::getSystemRandom();

    Patch next = basePatch();
    for (const auto& [k, v] : pr.overrides)
        next[(size_t) k] = v;
    const std::vector<int> regs = pr.registers.empty() ? std::vector<int> { 36, 48, 60 } : pr.registers;
    next[oct1] = regs[(size_t) rand.nextInt ((int) regs.size())];
    next[oct2] = regs[(size_t) rand.nextInt ((int) regs.size())];
    next[oct3] = regs[(size_t) rand.nextInt ((int) regs.size())];
    next[evoSeed] = 1 + rand.nextInt (99998);

    for (const auto& s : paramSpecs())
        if (s.param != play && s.param != hostSync)
            setParam (s.param, next[(size_t) s.param]);

    presetIndex = index;
    cmdPreset = true;
    updateImpulseResponse (false);
}

void BiggieProcessor::reseed()
{
    setParam (evoSeed, 1 + Random::getSystemRandom().nextInt (99998));
    cmdReseed = true;
}

void BiggieProcessor::resetEvolution()
{
    cmdResetEvo = true;
}

int BiggieProcessor::getNumPrograms()                 { return (int) presets().size(); }
int BiggieProcessor::getCurrentProgram()              { return jmax (0, presetIndex.load()); }
void BiggieProcessor::setCurrentProgram (int index)   { if (index != presetIndex.load()) loadPreset (index); }
const String BiggieProcessor::getProgramName (int i)  { return isPositiveAndBelow (i, getNumPrograms()) ? String (presets()[(size_t) i].name) : String(); }

// ============================================================================
// MIDI recorder
// ============================================================================

void BiggieProcessor::armMidiRecording()
{
    clearMidiRecording();
    recStarted = engine.isRunning();
    recStartSample = totalSamples.load();
    midiRecording = true;
}

void BiggieProcessor::stopMidiRecording()
{
    midiRecording = false;
    timerCallback(); // pick up anything still in the FIFO
}

void BiggieProcessor::clearMidiRecording()
{
    timerCallback();
    const ScopedLock sl (recordedLock);
    recorded.clear();
}

int BiggieProcessor::getRecordedNoteCount() const
{
    const ScopedLock sl (recordedLock);
    return (int) std::count_if (recorded.begin(), recorded.end(), [] (const RecEvent& e) { return e.on; });
}

double BiggieProcessor::getRecordedDuration() const
{
    const ScopedLock sl (recordedLock);
    if (recorded.empty())
        return 0.0;
    return (double) jmax ((int64_t) 0, recorded.back().samplePos - recStartSample.load()) / currentSampleRate;
}

// Same file the web version's buildMidiFile() writes: format 1, 480 ticks per
// quarter, tempo + "BIGGIE-SYNTH" name, voices on channels 1-3, offs before ons
// at a shared tick so repeated pitches retrigger cleanly.
bool BiggieProcessor::writeMidiFile (const File& file, double bpm) const
{
    std::vector<RecEvent> copy;
    {
        const ScopedLock sl (recordedLock);
        copy = recorded;
    }
    if (copy.empty() || bpm <= 0)
        return false;

    constexpr int tpq = 480;
    const auto start = recStartSample.load();
    auto toTick = [&] (int64_t pos)
    {
        const double seconds = (double) jmax ((int64_t) 0, pos - start) / currentSampleRate;
        return (int) std::lround (seconds * (bpm / 60.0) * tpq);
    };

    struct Ev { int tick; bool on; int ch; int pitch; int vel; };
    std::vector<Ev> evs;
    std::map<std::pair<int, int>, int> held;
    int lastTick = 0;
    for (const auto& e : copy)
    {
        const int t = toTick (e.samplePos);
        lastTick = jmax (lastTick, t);
        if (e.on)
        {
            evs.push_back ({ t, true, e.voice + 1, e.pitch, jlimit (1, 127, roundToInt (e.velocity * 127.0f)) });
            ++held[{ e.voice, e.pitch }];
        }
        else if (auto it = held.find ({ e.voice, e.pitch }); it != held.end()) // skip offs for notes started before recording
        {
            evs.push_back ({ t, false, e.voice + 1, e.pitch, 0 });
            if (--(it->second) <= 0) held.erase (it);
        }
    }
    for (const auto& [key, count] : held) // still sounding when recording stopped
        for (int i = 0; i < count; ++i)
            evs.push_back ({ lastTick + tpq / 4, false, key.first + 1, key.second, 0 });

    std::stable_sort (evs.begin(), evs.end(), [] (const Ev& a, const Ev& b)
    {
        return a.tick != b.tick ? a.tick < b.tick : (! a.on && b.on);
    });

    MidiMessageSequence seq;
    seq.addEvent (MidiMessage::tempoMetaEvent (roundToInt (60000000.0 / bpm)), 0.0);
    seq.addEvent (MidiMessage::textMetaEvent (3, "BIGGIE-SYNTH"), 0.0);
    for (const auto& e : evs)
        seq.addEvent (e.on ? MidiMessage::noteOn (e.ch, e.pitch, (uint8) e.vel)
                           : MidiMessage::noteOff (e.ch, e.pitch), (double) e.tick);

    MidiFile mf;
    mf.setTicksPerQuarterNote (tpq);
    mf.addTrack (seq);

    file.deleteFile();
    FileOutputStream out (file);
    return out.openedOk() && mf.writeTo (out, 1);
}

// ============================================================================
// State
// ============================================================================

void BiggieProcessor::getStateInformation (MemoryBlock& destData)
{
    auto tree = state.copyState();
    tree.setProperty ("presetIndex", presetIndex.load(), nullptr);
    if (auto xml = tree.createXml())
        copyXmlToBinary (*xml, destData);
}

void BiggieProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary (data, sizeInBytes))
    {
        if (xml->hasTagName (state.state.getType()))
        {
            auto tree = ValueTree::fromXml (*xml);
            presetIndex = (int) tree.getProperty ("presetIndex", -1);
            state.replaceState (tree);

            // Never start sounding just because a project was opened.
            if (auto* p = params[(size_t) play])
                p->setValueNotifyingHost (0.0f);

            cmdPreset = true; // reseed the evolution from the restored seed
            updateImpulseResponse (false);
        }
    }
}

AudioProcessorEditor* BiggieProcessor::createEditor()
{
    return new BiggieEditor (*this);
}

AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new BiggieProcessor();
}
