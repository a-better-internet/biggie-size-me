#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "BiggieData.h"

using namespace juce;

namespace
{
    StringArray toStringArray (const char* const* names, size_t n)
    {
        StringArray a;
        for (size_t i = 0; i < n; ++i)
            a.add (names[i]);
        return a;
    }
}

AudioProcessorValueTreeState::ParameterLayout BiggieProcessor::createLayout()
{
    using APF = AudioParameterFloat;
    using API = AudioParameterInt;
    using APC = AudioParameterChoice;
    using APB = AudioParameterBool;

    StringArray chordNames, subdivNames;
    for (auto& c : biggie::chords())       chordNames.add (c.name);
    for (auto& s : biggie::subdivisions)   subdivNames.add (s.name);

    const auto waveNames = toStringArray (biggie::waveformNames.data(), biggie::waveformNames.size());
    const auto modeNames = toStringArray (biggie::noteModeNames.data(), biggie::noteModeNames.size());
    const auto envNames  = toStringArray (biggie::envelopeNames.data(), biggie::envelopeNames.size());

    NormalisableRange<float> filterRange { 100.0f, 20000.0f, 1.0f };
    filterRange.setSkewForCentre (1500.0f);

    std::vector<std::unique_ptr<RangedAudioParameter>> p;
    p.push_back (std::make_unique<APB> (ParameterID { ParamIDs::play, 1 },     "Play", false));
    p.push_back (std::make_unique<APB> (ParameterID { ParamIDs::hostSync, 1 }, "Follow DAW", true));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::bpm, 1 },      "BPM", 20, 300, 75));
    p.push_back (std::make_unique<APC> (ParameterID { ParamIDs::subdiv, 1 },   "Subdivision", subdivNames, 3));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::thrMin, 1 },   "Throttle Min", 0, 100, 0));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::thrMax, 1 },   "Throttle Max", 0, 100, 0));
    p.push_back (std::make_unique<APC> (ParameterID { ParamIDs::chord, 1 },    "Chord", chordNames, 0));
    p.push_back (std::make_unique<APC> (ParameterID { ParamIDs::waveform, 1 }, "Waveform", waveNames, 0));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::reg1, 1 },     "V1 Octave", 24, 84, 48));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::reg2, 1 },     "V2 Octave", 24, 84, 60));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::pan, 1 },      "Pan", NormalisableRange<float> { -1.0f, 1.0f, 0.01f }, 0.0f));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::master, 1 },   "Master", NormalisableRange<float> { 0.0f, 1.0f, 0.01f }, 0.25f));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::oscGain, 1 },  "Osc Gain", NormalisableRange<float> { 0.0f, 1.0f, 0.01f }, 0.2f));
    p.push_back (std::make_unique<APC> (ParameterID { ParamIDs::noteMode, 1 }, "Note Mode", modeNames, 0));
    p.push_back (std::make_unique<APC> (ParameterID { ParamIDs::envelope, 1 }, "Envelope", envNames, 0));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::epMin, 1 },    "EP Min", 0, 7, 3));
    p.push_back (std::make_unique<API> (ParameterID { ParamIDs::epMax, 1 },    "EP Max", 0, 7, 7));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::attack, 1 },   "Attack", NormalisableRange<float> { 0.001f, 0.5f, 0.001f }, 0.01f));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::detune, 1 },   "Detune", NormalisableRange<float> { 0.0f, 50.0f, 1.0f }, 0.0f));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::filter, 1 },   "Filter", filterRange, 20000.0f));
    p.push_back (std::make_unique<APF> (ParameterID { ParamIDs::reso, 1 },     "Reso", NormalisableRange<float> { 0.0f, 20.0f, 0.5f }, 0.0f));

    return { p.begin(), p.end() };
}

BiggieProcessor::BiggieProcessor()
    : AudioProcessor (BusesProperties().withOutput ("Output", AudioChannelSet::stereo(), true)),
      state (*this, nullptr, "BiggieState", createLayout())
{
    auto raw = [this] (const char* id) { return state.getRawParameterValue (id); };
    pPlay = raw (ParamIDs::play);         pHostSync = raw (ParamIDs::hostSync); pBpm = raw (ParamIDs::bpm);
    pSubdiv = raw (ParamIDs::subdiv);     pThrMin = raw (ParamIDs::thrMin);     pThrMax = raw (ParamIDs::thrMax);
    pChord = raw (ParamIDs::chord);       pWave = raw (ParamIDs::waveform);     pReg1 = raw (ParamIDs::reg1);
    pReg2 = raw (ParamIDs::reg2);         pPan = raw (ParamIDs::pan);           pMaster = raw (ParamIDs::master);
    pOscGain = raw (ParamIDs::oscGain);   pNoteMode = raw (ParamIDs::noteMode); pEnvelope = raw (ParamIDs::envelope);
    pEpMin = raw (ParamIDs::epMin);       pEpMax = raw (ParamIDs::epMax);       pAttack = raw (ParamIDs::attack);
    pDetune = raw (ParamIDs::detune);     pFilter = raw (ParamIDs::filter);     pReso = raw (ParamIDs::reso);

    events.reserve (512);
    recorded.reserve (4096);
    startTimerHz (15);
}

BiggieProcessor::~BiggieProcessor()
{
    stopTimer();
}

void BiggieProcessor::prepareToPlay (double sampleRate, int)
{
    currentSampleRate = sampleRate;
    engine.prepare (sampleRate);
}

bool BiggieProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == AudioChannelSet::stereo()
        && layouts.getMainInputChannelSet().isDisabled();
}

biggie::ArpSettings BiggieProcessor::readSettings() const
{
    biggie::ArpSettings s;
    s.bpm         = pBpm->load();
    s.subdivIndex = (int) pSubdiv->load();
    s.throttleMin = (int) pThrMin->load();
    s.throttleMax = (int) pThrMax->load();
    s.chordIndex  = (int) pChord->load();
    s.waveform    = (int) pWave->load();
    s.register1   = (int) pReg1->load();
    s.register2   = (int) pReg2->load();
    s.pan         = pPan->load();
    s.masterGain  = pMaster->load();
    s.oscGain     = pOscGain->load();
    s.noteMode    = (int) pNoteMode->load();
    s.envelope    = (int) pEnvelope->load();
    s.epMin       = (int) pEpMin->load();
    s.epMax       = (int) pEpMax->load();
    s.attack      = pAttack->load();
    s.detune      = pDetune->load();
    s.filterFreq  = pFilter->load();
    s.filterQ     = pReso->load();
    return s;
}

void BiggieProcessor::processBlock (AudioBuffer<float>& buffer, MidiBuffer& midi)
{
    ScopedNoDenormals noDenormals;
    midi.clear(); // incoming MIDI is not used; we output the arp's notes instead

    const int numSamples = buffer.getNumSamples();
    const auto settings = readSettings();

    // ---- transport -----------------------------------------------------------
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

    const bool followHost = pHostSync->load() > 0.5f;
    const bool following = followHost && hostPlaying;

    biggie::TransportInfo transport;
    transport.running = pPlay->load() > 0.5f || following;
    transport.bpm = (followHost && hostBpm.hasValue() && *hostBpm > 0.0) ? *hostBpm : settings.bpm;
    transport.gridSync = following && hostPpq.hasValue();
    transport.ppqAtBlockStart = hostPpq.orFallback (0.0);

    // ---- render ----------------------------------------------------------------
    events.clear();
    buffer.clear();
    auto* left  = buffer.getWritePointer (0);
    auto* right = buffer.getNumChannels() > 1 ? buffer.getWritePointer (1) : nullptr;

    if (right != nullptr)
    {
        engine.process (left, right, numSamples, settings, transport, events);
    }
    else
    {
        // Mono fallback (shouldn't happen with our bus layout).
        HeapBlock<float> tmp ((size_t) numSamples);
        engine.process (left, tmp.get(), numSamples, settings, transport, events);
        FloatVectorOperations::add (left, tmp.get(), numSamples);
    }

    // ---- note events -> MIDI out, recorder, UI trail ------------------------
    const auto blockStart = totalSamples.load();
    const bool recording = midiRecording.load();

    for (const auto& e : events)
    {
        if (e.noteOn)
            midi.addEvent (MidiMessage::noteOn (e.voice, e.pitch, (uint8) 100), e.sampleOffset);
        else
            midi.addEvent (MidiMessage::noteOff (e.voice, e.pitch), e.sampleOffset);

        if (recording)
            if (auto w = recFifo.write (1); w.blockSize1 > 0)
                recFifoData[(size_t) w.startIndex1] = { blockStart + e.sampleOffset, e.voice, e.pitch, e.noteOn };

        if (e.noteOn)
            if (auto w = trailFifo.write (1); w.blockSize1 > 0)
                trailData[(size_t) w.startIndex1] = { e.pitch, e.voice };
    }

    // ---- scope (mono downmix, like Web Audio's AnalyserNode) -----------------
    int wp = scopeWrite.load (std::memory_order_relaxed);
    for (int i = 0; i < numSamples; ++i)
    {
        const float m = right != nullptr ? 0.5f * (left[i] + right[i]) : left[i];
        scope[(size_t) wp].store (m, std::memory_order_relaxed);
        wp = (wp + 1) % scopeSize;
    }
    scopeWrite.store (wp, std::memory_order_release);

    // ---- UI state ---------------------------------------------------------------
    uiRunning = engine.isRunning();
    uiFollowing = following;
    uiBpm = transport.bpm;
    uiElapsedSamples = engine.isRunning() ? engine.getSamplesSinceStart() : 0;
    uiPitch1 = engine.isRunning() ? engine.getCurrentPitch (1) : -1;
    uiPitch2 = engine.isRunning() ? engine.getCurrentPitch (2) : -1;

    totalSamples += numSamples;
}

// ============================================================================
// UI helpers
// ============================================================================

BiggieProcessor::UISnapshot BiggieProcessor::getUISnapshot() const
{
    UISnapshot s;
    s.running = uiRunning.load();
    s.followingHost = uiFollowing.load();
    s.effectiveBpm = uiBpm.load();
    s.elapsedSeconds = (double) uiElapsedSamples.load() / currentSampleRate;
    s.pitch1 = uiPitch1.load();
    s.pitch2 = uiPitch2.load();
    return s;
}

void BiggieProcessor::getScope (float* dest, int numSamples) const
{
    numSamples = jmin (numSamples, scopeSize);
    const int end = scopeWrite.load (std::memory_order_acquire);
    int start = (end - numSamples + scopeSize) % scopeSize;

    for (int i = 0; i < numSamples; ++i)
        dest[i] = scope[(size_t) ((start + i) % scopeSize)].load (std::memory_order_relaxed);
}

void BiggieProcessor::popNoteTrail (std::vector<std::pair<int, int>>& dest)
{
    const auto r = trailFifo.read (trailFifo.getNumReady());
    for (int i = 0; i < r.blockSize1; ++i) dest.push_back (trailData[(size_t) (r.startIndex1 + i)]);
    for (int i = 0; i < r.blockSize2; ++i) dest.push_back (trailData[(size_t) (r.startIndex2 + i)]);
}

void BiggieProcessor::setParameterFromUI (const String& id, float realValue)
{
    if (auto* p = state.getParameter (id))
        p->setValueNotifyingHost (p->convertTo0to1 (realValue));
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

void BiggieProcessor::loadPreset (int index)
{
    const auto& all = biggie::presets();
    if (! isPositiveAndBelow (index, (int) all.size()))
        return;

    const auto& p = all[(size_t) index];
    presetIndex = index;

    auto set = [this] (const char* id, float v)
    {
        beginGesture (id);
        setParameterFromUI (id, v);
        endGesture (id);
    };

    auto& rand = Random::getSystemRandom();

    set (ParamIDs::bpm,      (float) p.bpm);
    set (ParamIDs::subdiv,   (float) p.subdivIndex);
    set (ParamIDs::thrMin,   (float) p.throttleMin);
    set (ParamIDs::thrMax,   (float) p.throttleMax);
    set (ParamIDs::chord,    (float) p.chordIndex);
    set (ParamIDs::waveform, (float) p.waveformIndex);
    set (ParamIDs::noteMode, (float) p.noteMode);
    set (ParamIDs::envelope, (float) p.envelope);
    set (ParamIDs::master,   p.masterGain);
    set (ParamIDs::oscGain,  p.oscGain);
    set (ParamIDs::epMin,    (float) p.epMin);
    set (ParamIDs::epMax,    (float) p.epMax);
    // Like the web version: random registers and a random pan each time a preset is ordered.
    set (ParamIDs::reg1, (float) p.registers[(size_t) rand.nextInt ((int) p.registers.size())]);
    set (ParamIDs::reg2, (float) p.registers[(size_t) rand.nextInt ((int) p.registers.size())]);
    set (ParamIDs::pan,  std::round ((rand.nextFloat() * 2.0f - 1.0f) * 100.0f) / 100.0f);
}

// ============================================================================
// MIDI recorder
// ============================================================================

void BiggieProcessor::timerCallback()
{
    const auto r = recFifo.read (recFifo.getNumReady());
    if (r.blockSize1 + r.blockSize2 == 0)
        return;

    const ScopedLock sl (recordedLock);
    for (int i = 0; i < r.blockSize1; ++i) recorded.push_back (recFifoData[(size_t) (r.startIndex1 + i)]);
    for (int i = 0; i < r.blockSize2; ++i) recorded.push_back (recFifoData[(size_t) (r.startIndex2 + i)]);
}

void BiggieProcessor::armMidiRecording()
{
    clearMidiRecording();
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
    if (recorded.size() < 2)
        return 0.0;
    return (double) (recorded.back().samplePos - recorded.front().samplePos) / currentSampleRate;
}

bool BiggieProcessor::writeMidiFile (const File& file, double bpm) const
{
    std::vector<RecEvent> copy;
    {
        const ScopedLock sl (recordedLock);
        copy = recorded;
    }

    if (copy.empty())
        return false;

    constexpr int tpq = 480;
    const auto start = recStartSample.load();
    auto toTicks = [&] (int64_t samplePos)
    {
        const double seconds = (double) jmax ((int64_t) 0, samplePos - start) / currentSampleRate;
        return seconds * (bpm / 60.0) * tpq;
    };

    MidiMessageSequence seq;
    seq.addEvent (MidiMessage::tempoMetaEvent ((int) std::lround (60000000.0 / bpm)), 0.0);
    seq.addEvent (MidiMessage::textMetaEvent (3, "BIGGIE-SYNTH"), 0.0);

    std::map<std::pair<int, int>, int> held; // (voice, pitch) -> count
    double lastTick = 0.0;

    for (const auto& e : copy)
    {
        const double t = toTicks (e.samplePos);
        lastTick = jmax (lastTick, t);

        if (e.on)
        {
            seq.addEvent (MidiMessage::noteOn (e.voice, e.pitch, (uint8) 100), t);
            ++held[{ e.voice, e.pitch }];
        }
        else
        {
            seq.addEvent (MidiMessage::noteOff (e.voice, e.pitch), t);
            if (auto it = held.find ({ e.voice, e.pitch }); it != held.end() && --(it->second) <= 0)
                held.erase (it);
        }
    }

    // Close any notes that were still sounding when recording stopped.
    for (const auto& [key, count] : held)
        for (int i = 0; i < count; ++i)
            seq.addEvent (MidiMessage::noteOff (key.first, key.second), lastTick + tpq / 4.0);

    seq.sort();
    seq.updateMatchedPairs();

    MidiFile mf;
    mf.setTicksPerQuarterNote (tpq);
    mf.addTrack (seq);

    file.deleteFile();
    FileOutputStream out (file);
    return out.openedOk() && mf.writeTo (out, 0);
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
            presetIndex = (int) tree.getProperty ("presetIndex", 0);
            state.replaceState (tree);

            // Never start sounding just because a project was opened.
            if (auto* p = state.getParameter (ParamIDs::play))
                p->setValueNotifyingHost (0.0f);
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
