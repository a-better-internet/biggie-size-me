#include "BiggieEngine.h"

namespace biggie
{

namespace
{
    double pitchToFreq (int p) { return 440.0 * std::pow (2.0, (clampi (p, 0, 127) - 69) / 12.0); }
    double dbToGain (double db) { return std::pow (10.0, db / 20.0); }
    // GAIN STAGING #3: take ~70% of the resonance peak back.
    double qCompensation (double q) { return std::pow (1.0 / std::max (1.0, 1.0 + q), 0.7); }
    // GAIN STAGING #2: sqrt(N) voice normalisation.
    double voiceCompensation (double n) { return 1.0 / std::sqrt (std::max (1.0, n)); }

    constexpr Param structuralParams[] = { chord, pattern, octaves, octOrder, steps, rotate,
                                           voiceOffset, poly, lenMin, lenMax, voiceCount };
}

BiggieEngine::BiggieEngine() = default;

void BiggieEngine::prepare (double sampleRate, int maxBlockSize)
{
    sr = sampleRate > 0 ? sampleRate : 48000.0;
    maxBlock = std::max (1, maxBlockSize);

    for (auto& b : voiceBuf) b.assign ((size_t) maxBlock, 0.0f);
    for (auto* b : { &busL, &busR, &wetL, &wetR, &verbL, &verbR })
        b->assign ((size_t) maxBlock, 0.0f);

    for (auto& s : voicePan)  s.setTimeConstant (0.02, sr);
    for (auto& s : voiceGain) s.setTimeConstant (0.02, sr);
    for (auto* s : { &lowCutFreq, &dryGain, &delaySendGain, &delayOutGain, &delayFbGain, &delayDampFreq,
                     &verbSendGain, &verbOutGain, &headroomGain, &masterGainSm })
        s->setTimeConstant (0.02, sr);
    delayTimeSm.setTimeConstant (0.08, sr);

    for (auto& s : lowCutS) s.reset();
    for (auto& s : dampS) s.reset();
    lastLowCut = lastDamp = -1;

    oversampler.reset();
    oversampler.initProcessing ((size_t) maxBlock);

    const size_t delaySize = (size_t) (4.0 * sr) + (size_t) maxBlock + 8;
    delayL.assign (delaySize, 0.0f);
    delayR.assign (delaySize, 0.0f);
    delayWrite = 0;

    reverb.prepare ({ sr, (juce::uint32) maxBlock, 2 });
    reverb.reset();

    limiter.prepare (sr);

    for (auto& n : notes) n.active = false;
    numActive = numPending = numOffs = 0;
    for (auto& h : held) h.fill (0);
    running = false;
    idle = true;
    silentSamples = 0;
    haveStructural = false;
    snapNeeded = true;
}

void BiggieEngine::setImpulseResponse (juce::AudioBuffer<float>&& ir, double irSampleRate)
{
    expectedIrSize = (int) std::lround (ir.getNumSamples() * sr / irSampleRate); // after any resampling
    reverb.loadImpulseResponse (std::move (ir), irSampleRate,
                                juce::dsp::Convolution::Stereo::yes,
                                juce::dsp::Convolution::Trim::no,
                                juce::dsp::Convolution::Normalise::no);
}

bool BiggieEngine::waitForImpulseResponse (int timeoutMs)
{
    juce::AudioBuffer<float> scratch (2, maxBlock);
    const auto deadline = juce::Time::getMillisecondCounter() + (juce::uint32) timeoutMs;
    while (std::abs (reverb.getCurrentIRSize() - expectedIrSize.load()) > 2 + expectedIrSize.load() / 100)
    {
        if (juce::Time::getMillisecondCounter() > deadline)
            return false;
        scratch.clear();
        juce::dsp::AudioBlock<float> b (scratch);
        reverb.process (juce::dsp::ProcessContextReplacing<float> (b));
        juce::Thread::sleep (2);
    }
    for (int i = 0; i < (int) (sr / maxBlock) + 2; ++i) // finish the crossfade
    {
        scratch.clear();
        juce::dsp::AudioBlock<float> b (scratch);
        reverb.process (juce::dsp::ProcessContextReplacing<float> (b));
    }
    reverb.reset();
    return true;
}

juce::AudioBuffer<float> BiggieEngine::makeImpulseResponse (double rate, double seconds, double decayPow, double bright, uint32_t seed)
{
    const int len = std::max (1, (int) std::floor (rate * clampd (seconds, 0.05, 8)));
    juce::AudioBuffer<float> buf (2, len);
    const double coef = clampd (bright, 0.02, 1);
    Rng random (seed); // mulberry32: the tests seed the browser's Math.random the same way

    for (int ch = 0; ch < 2; ++ch)
    {
        auto* d = buf.getWritePointer (ch);
        double lp = 0, energy = 0;
        for (int i = 0; i < len; ++i)
        {
            const double t = (double) i / len;
            const double env = std::pow (1 - t, decayPow) * std::min (1.0, i / (rate * 0.005)); // 5 ms fade-in
            lp += ((random() * 2 - 1) * env - lp) * coef;
            d[i] = (float) lp;
            energy += lp * lp;
        }
        // Unit L2 norm with 3 dB spare: convolution gain follows energy, not peak.
        const double norm = energy > 0 ? 0.7 / std::sqrt (energy) : 0;
        juce::FloatVectorOperations::multiply (d, (float) norm, len);
    }
    return buf;
}

bool BiggieEngine::structuralChanged (const Patch& p, bool& chordChanged)
{
    bool changed = false;
    chordChanged = false;
    for (size_t i = 0; i < std::size (structuralParams); ++i)
    {
        const double v = p[(size_t) structuralParams[i]];
        if (! haveStructural || std::abs (v - lastStructural[i]) > 1e-9)
        {
            if (haveStructural)
            {
                changed = true;
                if (structuralParams[i] == chord) chordChanged = true;
            }
            lastStructural[i] = v;
        }
    }
    haveStructural = true;
    return changed;
}

// ---------------------------------------------------------------------------

void BiggieEngine::process (float* left, float* right, int numSamples, const Patch& P,
                            const Transport& tr, const Commands& cmd, std::vector<NoteEvent>& events)
{
    // ---- evolution / structure commands (they apply whether or not we are playing)
    if (cmd.presetLoaded)    seq.presetLoaded (P);
    if (cmd.reseed)          seq.reseed (P);
    if (cmd.resetEvolution)  seq.resetEvolution (P);
    bool chordChanged = false;
    if (structuralChanged (P, chordChanged))
        seq.structuralChange (P, chordChanged);

    // Hosts may hand over more than prepare() promised: work in chunks.
    Transport t = tr;
    for (int done = 0; done < numSamples; )
    {
        const int n = std::min (maxBlock, numSamples - done);
        const size_t firstEvent = events.size();
        processChunk (left + done, right + done, n, P, t, events);
        for (size_t e = firstEvent; e < events.size(); ++e)
            events[e].sampleOffset += done;
        done += n;
        t.ppq += n / sr * (tr.bpm / 60.0);
    }
}

void BiggieEngine::processChunk (float* left, float* right, int numSamples, const Patch& P,
                                 const Transport& tr, std::vector<NoteEvent>& events)
{
    const double nowSec = (double) clock / sr;

    // ---- transport
    if (tr.running && ! running)
    {
        running = true;
        idle = false;
        startClock = clock;
        seq.start (P, nowSec);
        stepCounter = 0;
        nextStepTime = nowSec;
        lastStepTime = nowSec;
        lastScheduledPpq = tr.ppq - 1e-6;
        expectedPpq = tr.ppq;
        wasGrid = tr.gridSync;
    }
    else if (! tr.running && running)
    {
        running = false;
        stopAll (events, 0);
    }

    const int mode = (int) P[evoMode];
    if (running && (mode == 1 || mode == 3))
        seq.advanceDrift (P, nowSec);

    Patch pe = seq.effective (P);
    pe[bpm] = tr.bpm; // the tempo actually in use (the DAW's when following it)

    if (running)
        schedule (pe, tr, numSamples);

    // ---- start notes due in this block, emit MIDI
    const int64_t blockEnd = clock + numSamples;
    for (int i = 0; i < numPending; )
    {
        auto& p = pending[(size_t) i];
        if (p.start < blockEnd)
        {
            const int offset = (int) std::max<int64_t> (0, p.start - clock);
            p.start = clock + offset;

            auto& h = held[(size_t) p.voice][(size_t) p.pitch];
            if (h > 0) // same pitch still sounding on this channel: end it first
            {
                emitOff (p.voice, p.pitch, offset, events);
                for (int k = 0; k < numOffs; ++k)
                    if (offs[(size_t) k].voice == p.voice && offs[(size_t) k].pitch == p.pitch)
                    { offs[(size_t) k] = offs[(size_t) --numOffs]; break; }
            }
            events.push_back ({ offset, true, p.voice, p.pitch, (float) p.velocity });
            ++h;
            if (numOffs < (int) offs.size())
                offs[(size_t) numOffs++] = { p.start + (int64_t) std::llround (std::max (0.01, p.dur) * sr), p.voice, p.pitch };
            lastPitch[(size_t) p.voice] = p.pitch;

            startNote (p);
            pending[(size_t) i] = pending[(size_t) --numPending];
        }
        else
            ++i;
    }

    for (int k = 0; k < numOffs; )
    {
        if (offs[(size_t) k].at < blockEnd)
        {
            emitOff (offs[(size_t) k].voice, offs[(size_t) k].pitch, (int) std::max<int64_t> (0, offs[(size_t) k].at - clock), events);
            offs[(size_t) k] = offs[(size_t) --numOffs];
        }
        else
            ++k;
    }

    // ---- render notes into their voice buses
    for (auto& b : voiceBuf)
        std::fill (b.begin(), b.begin() + numSamples, 0.0f);

    numActive = 0;
    for (auto& n : notes)
    {
        if (! n.active) continue;
        const int from = (int) std::max<int64_t> (0, n.start - clock);
        if (from < numSamples)
            renderNote (n, from, numSamples);
        if (n.active) ++numActive;
    }

    processBus (left, right, numSamples, pe);
    clock += numSamples;
}

void BiggieEngine::emitOff (int voice, int pitch, int offset, std::vector<NoteEvent>& events)
{
    auto& h = held[(size_t) voice][(size_t) pitch];
    if (h == 0) return;
    --h;
    events.push_back ({ offset, false, voice, pitch, 0.0f });
}

void BiggieEngine::stopAll (std::vector<NoteEvent>& events, int offset)
{
    numPending = 0;
    for (int v = 0; v < 3; ++v)
        for (int p = 0; p < 128; ++p)
            while (held[(size_t) v][(size_t) p] > 0)
                emitOff (v, p, offset, events);
    numOffs = 0;
    lastPitch = { -1, -1, -1 };

    // Let sounding notes release naturally; delay and reverb tails ring on.
    for (auto& n : notes)
    {
        if (n.active && n.stage < 2)
        {
            const int64_t now = clock + offset;
            const int64_t tail = n.stop - n.off;
            n.off = std::max (now, n.start);
            n.stop = n.off + tail;
        }
    }
}

// ---------------------------------------------------------------------------
// Scheduling: free-running from the PLAY button, or locked to the DAW's grid.

void BiggieEngine::queueRequest (const NoteRequest& r, const Patch& pe, double)
{
    if (numPending >= maxPending)
        return;

    NoteParams p;
    p.start = std::max (clock, (int64_t) std::llround (r.time * sr));
    p.voice = clampi (r.voice, 0, 2);
    p.pitch = clampi (r.pitch, 0, 127);
    p.dur = r.dur;
    p.velocity = r.velocity;
    p.accent = r.accent;
    p.waveform = clampi ((int) pe[waveform], 0, 3);
    p.unison = pe[unison] > 0.5;
    p.detune = pe[detune];
    p.oscGain = pe[oscGain];
    p.reso = pe[reso];
    p.cutoff = pe[cutoff];
    p.filterEnv = pe[filterEnv];
    p.filterDecay = pe[filterDecay];
    p.attack = pe[attack];
    p.decay = pe[decay];
    p.sustain = pe[sustain];
    p.release = pe[release];
    pending[(size_t) numPending++] = p;
}

void BiggieEngine::schedule (const Patch& pe, const Transport& tr, int numSamples)
{
    const double blockStart = (double) clock / sr;
    const double horizon = (double) (clock + numSamples) / sr + lookaheadSeconds;
    const double sub = subdivValues[(size_t) clampi ((int) pe[subdiv], 0, 6)];
    const double bpmNow = std::max (1.0, tr.bpm);
    const double stepDur = 60.0 / bpmNow / sub;
    const double sw = clampd (pe[swing], 0, 0.75) * 0.5;
    auto sink = [&] (const NoteRequest& r) { queueRequest (r, pe, sr); };

    if (tr.gridSync)
    {
        const double beatsPerSec = bpmNow / 60.0;
        if (! wasGrid || std::abs (tr.ppq - expectedPpq) > 1e-3)
        {
            // Started, looped or jumped: pick up from the current position.
            lastScheduledPpq = tr.ppq - 1e-6;
            if (wasGrid) numPending = 0;
        }
        wasGrid = true;
        expectedPpq = tr.ppq + numSamples / sr * beatsPerSec;

        auto ppqOf = [&] (int64_t k)
        {
            const int64_t pair = (k >= 0 ? k : k - 1) / 2;
            const bool odd = (k - 2 * pair) != 0;
            return (2.0 * (double) pair + (odd ? 1.0 + sw : 0.0)) / sub;
        };

        int64_t k = (int64_t) std::floor (lastScheduledPpq * sub / 2.0) * 2 - 2;
        while (ppqOf (k) <= lastScheduledPpq + 1e-9) ++k;

        for (int guard = 0; guard < 64; ++guard, ++k)
        {
            const double ppqK = ppqOf (k);
            const double t = blockStart + (ppqK - tr.ppq) / beatsPerSec;
            if (t >= horizon) break;
            seq.step (stepCounter, k, t, stepDur, pe, sink);
            ++stepCounter;
            lastScheduledPpq = ppqK;
            lastStepTime = t;
        }
    }
    else
    {
        if (wasGrid)
        {
            nextStepTime = std::max (blockStart, lastStepTime + stepDur);
            wasGrid = false;
        }
        if (nextStepTime < blockStart - 0.25) nextStepTime = blockStart + 0.02; // resync, like the browser

        for (int guard = 0; guard < 64 && nextStepTime < horizon; ++guard)
        {
            const double t = nextStepTime;
            seq.step (stepCounter, stepCounter, t, stepDur, pe, sink);
            nextStepTime = t + stepDur * (stepCounter % 2 == 0 ? 1 + sw : 1 - sw);
            lastStepTime = t;
            ++stepCounter;
        }
    }
}

// ---------------------------------------------------------------------------
// Notes: one short-lived oscillator pair + filter + envelope each, like spawnNote().

void BiggieEngine::startNote (const NoteParams& p)
{
    Note* slot = nullptr;
    for (auto& n : notes)
        if (! n.active) { slot = &n; break; }

    if (slot == nullptr) // steal: quietest releasing note, else the oldest
    {
        for (auto& n : notes)
            if (n.stage == 2 && (slot == nullptr || n.env < slot->env)) slot = &n;
        if (slot == nullptr)
            for (auto& n : notes)
                if (slot == nullptr || n.start < slot->start) slot = &n;
    }

    Note& n = *slot;
    n = Note {};
    n.active = true;
    n.voice = p.voice;
    n.start = p.start;
    n.waveform = p.waveform;
    n.numOsc = p.unison ? 2 : 1;

    // GAIN STAGING #1/#3/#5: waveform trim, resonance compensation, unison split
    // and velocity folded into one peak target.
    const double trim = waveTrim[(size_t) p.waveform];
    n.peak = clampd (p.oscGain * trim * qCompensation (p.reso) * p.velocity / n.numOsc, 0.0008, 1);

    n.qDb = clampd (p.reso, 0.0001, 18);
    n.base = clampd (p.cutoff, 60, 20000);
    const double envAmt = clampd (p.filterEnv, 0, 1);
    if (envAmt > 0.001)
    {
        n.top = clampd (n.base * (1 + envAmt * 14) * (p.accent ? 1.35 : 1.0), 60, 20000);
        n.fdiff = 1.0;
        n.fCoef = std::exp (-16.0 / (std::max (0.01, p.filterDecay) / 3.0 * sr)); // per 16 samples
        n.filterMoving = std::abs (n.top - n.base) > 0.5;
    }
    else
    {
        n.top = n.base;
    }
    n.k.lowpass (n.top, n.qDb, sr);

    const double atk = std::max (0.0015, p.attack);
    const double dec = std::max (0.005, p.decay);
    const double sus = clampd (p.sustain, 0, 1);
    const double rel = std::max (0.01, p.release);
    n.off = n.start + (int64_t) std::llround (std::max (atk + 0.005, p.dur) * sr);
    n.stop = n.off + (int64_t) std::llround ((rel * 4 + 0.02) * sr);
    n.attackEnd = n.start + std::max<int64_t> (1, (int64_t) std::llround (atk * sr));
    n.attackInc = (n.peak - 0.0001) / (double) (n.attackEnd - n.start);
    n.decayCoef = std::exp (-1.0 / (dec / 3.0 * sr));
    n.sustainLevel = std::max (0.0001, n.peak * sus);
    n.releaseCoef = std::exp (-1.0 / (rel / 3.0 * sr));
    n.env = 0.0001;
    n.stage = 0;

    const double f = pitchToFreq (p.pitch);
    if (n.numOsc == 1)
    {
        n.inc[0] = f / sr;
    }
    else
    {
        n.inc[0] = f * std::pow (2.0, -p.detune / 1200.0) / sr;
        n.inc[1] = f * std::pow (2.0,  p.detune / 1200.0) / sr;
    }
}

void BiggieEngine::renderNote (Note& n, int from, int to)
{
    float* out = voiceBuf[(size_t) n.voice].data();

    for (int i = from; i < to; ++i)
    {
        const int64_t t = clock + i;
        if (t >= n.stop) { n.active = false; return; }

        // ---- envelope (setValueAtTime / linearRamp / setTargetAtTime x2)
        if (n.stage < 2 && t >= n.off) n.stage = 2;
        if (n.stage == 0)
        {
            if (t >= n.attackEnd) { n.stage = 1; n.env = n.peak; }
            else n.env = 0.0001 + n.attackInc * (double) (t - n.start);
        }
        else if (n.stage == 1)
        {
            n.env = n.sustainLevel + (n.env - n.sustainLevel) * n.decayCoef;
        }
        else
        {
            n.env = 0.0001 + (n.env - 0.0001) * n.releaseCoef;
            if (n.env < 0.00012) { n.active = false; return; } // rung out (-78 dB)
        }

        // ---- filter envelope (exponential approach from top to base)
        if (n.filterMoving && (n.filterCounter++ & 15) == 0)
        {
            const double f = n.base + (n.top - n.base) * n.fdiff;
            n.k.lowpass (f, n.qDb, sr);
            n.fdiff *= n.fCoef;
            if (std::abs (n.top - n.base) * n.fdiff < 0.5)
            {
                n.filterMoving = false;
                n.k.lowpass (n.base, n.qDb, sr);
            }
        }

        // ---- oscillators
        double v = 0;
        for (int o = 0; o < n.numOsc; ++o)
        {
            v += dsp::oscSample (n.waveform, n.phase[o], n.inc[o]);
            n.phase[o] += n.inc[o];
            if (n.phase[o] >= 1.0) n.phase[o] -= std::floor (n.phase[o]);
        }

        out[i] += (float) (n.s.process (n.k, v) * n.env);
    }
}

// ---------------------------------------------------------------------------
// Bus: applyLive() + buildGraph() from the web version.

void BiggieEngine::processBus (float* left, float* right, int n, const Patch& P)
{
    const int vc = clampi ((int) jsRound (P[voiceCount]), 1, 3);
    const double beat = 60.0 / std::max (1.0, P[bpm]);
    const double dMix = clampd (P[delayMix], 0, 1), vMix = clampd (P[verbMix], 0, 1);
    const double wet = std::min (1.0, std::hypot (dMix, vMix));

    const double lowCutT  = clampd (P[lowCut], 10, 1000);
    const double dryT     = std::cos (wet * dsp::pi / 2);
    const double dSendT   = std::sin (dMix * dsp::pi / 2);
    const double dOutT    = dMix > 0.001 ? 1.0 : 0.0;
    const double dTimeT   = clampd (beat * delayDivValues[(size_t) clampi ((int) P[delayDiv], 0, 4)], 0.005, 4);
    const double fbT      = clampd (P[delayFb], 0, 0.85);
    const double dampT    = clampd (P[delayDamp], 200, 18000);
    const double vSendT   = std::sin (vMix * dsp::pi / 2);
    const double vOutT    = vMix > 0.001 ? 1.0 : 0.0;
    const double autoTrim = voiceCompensation (P[voiceCount]) * (1 - 0.25 * clampd (P[drive], 0, 1));
    const double headT    = dbToGain (clampd (P[headroom], -24, 0)) * autoTrim;
    const double masterT  = clampd (P[masterGain], 0, 1);
    const bool limiterEnabled = P[limiterOn] > 0.5;

    std::array<double, 3> panT {}, gainT {};
    for (int i = 0; i < 3; ++i)
    {
        const double off = vc <= 1 ? 0.0 : ((double) i / (vc - 1)) * 2 - 1;
        panT[(size_t) i] = clampd (P[pan] + off * clampd (P[spread], 0, 1), -1, 1);
        gainT[(size_t) i] = i < vc ? 1.0 : 0.0;
    }

    if (snapNeeded)
    {
        for (int i = 0; i < 3; ++i) { voicePan[(size_t) i].snap (panT[(size_t) i]); voiceGain[(size_t) i].snap (gainT[(size_t) i]); }
        lowCutFreq.snap (lowCutT); dryGain.snap (dryT); delaySendGain.snap (dSendT); delayOutGain.snap (dOutT);
        delayTimeSm.snap (dTimeT); delayFbGain.snap (fbT); delayDampFreq.snap (dampT);
        verbSendGain.snap (vSendT); verbOutGain.snap (vOutT); headroomGain.snap (headT); masterGainSm.snap (masterT);
        driveSm = clampd (P[drive], 0, 1);
        snapNeeded = false;
    }

    // Nothing playing and nothing ringing for a while: skip the whole bus.
    if (! running && numActive == 0 && numPending == 0 && silentSamples > (int64_t) sr)
    {
        std::fill (left, left + n, 0.0f);
        std::fill (right, right + n, 0.0f);
        idle = true;
        return;
    }
    idle = false;

    // ---- voices -> pan -> gain -> bus, then the low cut
    for (int s = 0; s < n; ++s)
    {
        double l = 0, r = 0;
        for (int v = 0; v < 3; ++v)
        {
            const double pn = voicePan[(size_t) v].next (panT[(size_t) v]);
            const double g = voiceGain[(size_t) v].next (gainT[(size_t) v]);
            const double x = voiceBuf[(size_t) v][(size_t) s] * g;
            if (std::abs (x) < 1e-30) continue;
            const double a = (pn + 1) * 0.5 * dsp::pi / 2; // StereoPannerNode, mono input
            l += x * std::cos (a);
            r += x * std::sin (a);
        }

        const double lc = lowCutFreq.next (lowCutT);
        if ((s & 15) == 0 && std::abs (lc - lastLowCut) > 0.01)
        {
            lowCutK.highpass (lc, 0.707, sr); // Q 0.707 (in dB, as Web Audio reads it)
            lastLowCut = lc;
        }
        busL[(size_t) s] = (float) lowCutS[0].process (lowCutK, l);
        busR[(size_t) s] = (float) lowCutS[1].process (lowCutK, r);
    }

    // ---- drive: normalised tanh WaveShaper, 4x oversampled
    {
        driveSm += (clampd (P[drive], 0, 1) - driveSm) * std::min (1.0, n / (0.02 * sr));
        const bool identity = driveSm < 0.005;
        const double k = 1 + driveSm * 24;
        const double norm = std::tanh (k);

        float* chans[2] = { busL.data(), busR.data() };
        juce::dsp::AudioBlock<float> block (chans, 2, (size_t) n);
        auto up = oversampler.processSamplesUp (block);
        for (size_t ch = 0; ch < up.getNumChannels(); ++ch)
        {
            auto* d = up.getChannelPointer (ch);
            for (size_t i = 0; i < up.getNumSamples(); ++i)
                d[i] = (float) dsp::driveShape (d[i], k, norm, identity);
        }
        oversampler.processSamplesDown (block);
    }

    // ---- dry, tempo-synced delay with a guarded feedback loop, reverb send
    const int dsize = (int) delayL.size();
    for (int s = 0; s < n; ++s)
    {
        const double xl = busL[(size_t) s], xr = busR[(size_t) s];
        const double dry = dryGain.next (dryT);
        const double send = delaySendGain.next (dSendT);
        const double dOut = delayOutGain.next (dOutT);
        const double fb = delayFbGain.next (fbT);
        const double damp = delayDampFreq.next (dampT);
        if ((s & 15) == 0 && std::abs (damp - lastDamp) > 0.5)
        {
            dampK.lowpass (damp, 1.0, sr); // BiquadFilterNode default Q = 1
            lastDamp = damp;
        }

        const double dSamples = delayTimeSm.next (dTimeT) * sr;
        double rp = delayWrite - dSamples;
        while (rp < 0) rp += dsize;
        int i0 = (int) rp;          // rp can round up to exactly dsize: wrap it
        if (i0 >= dsize) { i0 -= dsize; rp -= dsize; }
        const int i1 = (i0 + 1) % dsize;
        const double frac = rp - i0;
        const double yl = delayL[(size_t) i0] + (delayL[(size_t) i1] - delayL[(size_t) i0]) * frac;
        const double yr = delayR[(size_t) i0] + (delayR[(size_t) i1] - delayR[(size_t) i0]) * frac;

        const double gl = dsp::ceilingShape (dampS[0].process (dampK, yl) * fb, 0.9, 0.6);
        const double gr = dsp::ceilingShape (dampS[1].process (dampK, yr) * fb, 0.9, 0.6);
        delayL[(size_t) delayWrite] = (float) (xl * send + gl);
        delayR[(size_t) delayWrite] = (float) (xr * send + gr);
        delayWrite = (delayWrite + 1) % dsize;

        wetL[(size_t) s] = (float) (xl * dry + yl * dOut);
        wetR[(size_t) s] = (float) (xr * dry + yr * dOut);

        const double vs = verbSendGain.next (vSendT);
        verbL[(size_t) s] = (float) (xl * vs);
        verbR[(size_t) s] = (float) (xr * vs);
    }

    const bool verbActive = reverb.getCurrentIRSize() > 1 && (vOutT > 0 || verbOutGain.value > 1e-5);
    if (verbActive)
    {
        float* vch[2] = { verbL.data(), verbR.data() };
        juce::dsp::AudioBlock<float> vb (vch, 2, (size_t) n);
        reverb.process (juce::dsp::ProcessContextReplacing<float> (vb));
    }

    // ---- mix -> headroom -> master -> limiter -> ceiling
    for (int s = 0; s < n; ++s)
    {
        const double vo = verbOutGain.next (vOutT);
        const double g = headroomGain.next (headT) * masterGainSm.next (masterT);
        const double vl = verbActive ? verbL[(size_t) s] * vo : 0.0;
        const double vr = verbActive ? verbR[(size_t) s] * vo : 0.0;
        left[s]  = (float) ((wetL[(size_t) s] + vl) * g);
        right[s] = (float) ((wetR[(size_t) s] + vr) * g);
    }

    limiter.process (left, right, n, limiterEnabled);

    float peak = 0;
    for (int s = 0; s < n; ++s)
    {
        // GAIN STAGING #8: the ceiling makes > 0 dBFS impossible.
        left[s]  = (float) dsp::ceilingShape (left[s], 0.98, 0.8);
        right[s] = (float) dsp::ceilingShape (right[s], 0.98, 0.8);
        peak = std::max (peak, std::max (std::abs (left[s]), std::abs (right[s])));
    }

    silentSamples = peak < 1e-6f ? silentSamples + n : 0;
}

} // namespace biggie
