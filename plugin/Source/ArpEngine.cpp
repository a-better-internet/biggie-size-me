#include "ArpEngine.h"
#include "BiggieData.h"

#include <algorithm>
#include <cmath>

namespace biggie
{

namespace
{
    constexpr double twoPi = 6.283185307179586476925286766559;
    constexpr double halfPi = 1.5707963267948966192313216916398;

    double pitchToFreq (int pitch) { return 440.0 * std::pow (2.0, (pitch - 69) / 12.0); }

    // Band-limiting correction for hard edges (saw / square), like Web Audio's band-limited oscillators.
    double polyBlep (double t, double dt)
    {
        if (t < dt)       { t /= dt;             return t + t - t * t - 1.0; }
        if (t > 1.0 - dt) { t = (t - 1.0) / dt;  return t * t + t + t + 1.0; }
        return 0.0;
    }
}

ArpEngine::ArpEngine()
{
    rng.seed (std::random_device{}());
}

void ArpEngine::setRandomSeed (uint32_t seed) { rng.seed (seed); }

void ArpEngine::prepare (double newSampleRate)
{
    sampleRate = newSampleRate > 0 ? newSampleRate : 44100.0;
    running = false;
    stopping = false;
    z1 = z2 = 0.0;
    lastCutoff = -1.0f;
}

int ArpEngine::randomInt (int lo, int hi)
{
    if (hi <= lo)
        return lo;
    return std::uniform_int_distribution<int> (lo, hi) (rng);
}

void ArpEngine::recomputeEndpoints (const ArpSettings& s)
{
    const auto& cn = chords()[(size_t) std::clamp (s.chordIndex, 0, (int) chords().size() - 1)].intervals;
    const int n = (int) cn.size();

    auto pick = [&]
    {
        if (s.epMax <= 0)
            return n;
        return std::max (s.epMin, randomInt (s.epMin, std::max (s.epMin, s.epMax)));
    };

    ep1 = pick();
    ep2 = pick();
    seq1 = seq2 = 0;
    lastChord = s.chordIndex;
    lastEpMin = s.epMin;
    lastEpMax = s.epMax;
}

void ArpEngine::updateFilter (float freq, float qDb)
{
    // Web Audio BiquadFilterNode "lowpass": Q is interpreted in dB.
    const double nyquist = sampleRate * 0.5;
    const double f0 = std::clamp ((double) freq, 10.0, nyquist * 0.999);
    const double w0 = twoPi * f0 / sampleRate;
    const double alpha = std::sin (w0) / (2.0 * std::pow (10.0, qDb / 20.0));
    const double cw = std::cos (w0);
    const double a0 = 1.0 + alpha;

    b0 = ((1.0 - cw) * 0.5) / a0;
    b1 = (1.0 - cw) / a0;
    b2 = ((1.0 - cw) * 0.5) / a0;
    a1 = (-2.0 * cw) / a0;
    a2 = (1.0 - alpha) / a0;

    lastCutoff = freq;
    lastQ = qDb;
}

float ArpEngine::oscillator (double& phase, double inc, int waveform) const
{
    const double t = phase;
    double v = 0.0;

    switch (waveform)
    {
        case 1: // triangle
            v = 1.0 - 4.0 * std::abs (t - 0.5);
            break;
        case 2: // sawtooth
            v = 2.0 * t - 1.0 - polyBlep (t, inc);
            break;
        case 3: // square
        {
            v = t < 0.5 ? 1.0 : -1.0;
            v += polyBlep (t, inc);
            double t2 = t + 0.5;
            if (t2 >= 1.0) t2 -= 1.0;
            v -= polyBlep (t2, inc);
            break;
        }
        default: // sine
            v = std::sin (twoPi * t);
            break;
    }

    phase += inc;
    if (phase >= 1.0)
        phase -= std::floor (phase);

    return (float) v;
}

void ArpEngine::start (const ArpSettings& s, std::vector<NoteEvent>& events)
{
    running = true;
    stopping = false;
    fadeOut = 1.0f;
    samplesSinceStart = 0;
    phase1 = phase2 = 0.0;
    freq1 = 220.0;
    freq2 = 330.0;
    z1 = z2 = 0.0;
    throttleCount = 0;
    throttleLimit = 1;
    env1 = env2 = (s.envelope == 1 ? 0.0f : 1.0f);
    envInc = 0.0f;

    oscGainSm = s.oscGain;
    masterSm = s.masterGain;
    panSm = s.pan;
    cutoffSm = s.filterFreq;
    updateFilter (cutoffSm, s.filterQ);

    // The web version waits one interval before the first note; in a DAW it is
    // nicer for the first note to land on the downbeat, so fire straight away.
    tick (s, 0, events);
}

void ArpEngine::stop (int sampleOffset, std::vector<NoteEvent>& events)
{
    if (lastPitch1 >= 0) events.push_back ({ sampleOffset, 1, lastPitch1, false });
    if (lastPitch2 >= 0) events.push_back ({ sampleOffset, 2, lastPitch2, false });
    lastPitch1 = lastPitch2 = -1;
    stopping = true;
}

void ArpEngine::tick (const ArpSettings& s, int sampleOffset, std::vector<NoteEvent>& events)
{
    if (s.throttleMax > 0)
    {
        if (++throttleCount < throttleLimit)
            return;

        throttleCount = 0;
        const int lo = std::min (s.throttleMin, s.throttleMax);
        const int hi = std::max (s.throttleMin, s.throttleMax);
        throttleLimit = randomInt (lo, hi);
    }

    const auto& cn = chords()[(size_t) std::clamp (s.chordIndex, 0, (int) chords().size() - 1)].intervals;
    const int n = (int) cn.size();
    const int e1 = std::clamp (ep1, 1, n);
    const int e2 = std::clamp (ep2, 1, n);

    // Octave knobs step by 12; snap automation values onto that grid.
    auto snapRegister = [] (int r) { return 24 + 12 * (int) std::lround ((std::clamp (r, 24, 84) - 24) / 12.0); };
    const int r1 = snapRegister (s.register1);
    const int r2 = snapRegister (s.register2);

    int p1, p2;

    if (s.noteMode == 0) // sequential
    {
        p1 = cn[(size_t) (seq1 % e1)] + r1;
        p2 = cn[(size_t) (seq2 % e2)] + r2;
        seq1 = (seq1 + 1) % e1;
        seq2 = (seq2 + 1) % e2;
    }
    else // random
    {
        p1 = cn[(size_t) randomInt (0, n - 1)] + r1;
        p2 = cn[(size_t) randomInt (0, n - 1)] + r2;
    }

    freq1 = pitchToFreq (p1);
    freq2 = pitchToFreq (p2);

    if (s.envelope == 1) // fade: ramp each voice from 0 to oscGain over `attack`
    {
        env1 = env2 = 0.0f;
        envInc = (float) (1.0 / std::max (1.0, (double) s.attack * sampleRate));
    }
    else
    {
        env1 = env2 = 1.0f;
    }

    if (lastPitch1 >= 0) events.push_back ({ sampleOffset, 1, lastPitch1, false });
    if (lastPitch2 >= 0) events.push_back ({ sampleOffset, 2, lastPitch2, false });
    events.push_back ({ sampleOffset, 1, p1, true });
    events.push_back ({ sampleOffset, 2, p2, true });
    lastPitch1 = p1;
    lastPitch2 = p2;
}

void ArpEngine::process (float* left, float* right, int numSamples,
                         const ArpSettings& s, const TransportInfo& transport,
                         std::vector<NoteEvent>& events)
{
    std::fill (left, left + numSamples, 0.0f);
    std::fill (right, right + numSamples, 0.0f);

    if (s.chordIndex != lastChord || s.epMin != lastEpMin || s.epMax != lastEpMax)
        recomputeEndpoints (s);

    bool startedNow = false;

    if (transport.running && (! running || stopping))
    {
        start (s, events);
        startedNow = true;
    }
    else if (! transport.running && running && ! stopping)
    {
        stop (0, events);
    }

    if (! running)
        return;

    // ---- work out where the ticks fall in this block ----------------------
    const int perBeat = subdivisions[(size_t) std::clamp (s.subdivIndex, 0, (int) subdivisions.size() - 1)].perBeat;
    const double bpm = std::clamp (transport.bpm, 1.0, 999.0);
    const double samplesPerTick = 60.0 / (bpm * perBeat) * sampleRate;

    std::array<int, 64> tickOffsets {};
    int numTicks = 0;

    if (! stopping)
    {
        if (transport.gridSync)
        {
            const double ticksPerSample = 1.0 / samplesPerTick;
            const double pos = transport.ppqAtBlockStart * perBeat;
            double k = std::ceil (pos - 1.0e-9);

            for (;;)
            {
                const int offset = (int) std::lround ((k - pos) / ticksPerSample);
                if (offset >= numSamples || numTicks >= (int) tickOffsets.size())
                    break;
                if (! (startedNow && offset == 0))
                    tickOffsets[(size_t) numTicks++] = std::max (0, offset);
                k += 1.0;
            }

            wasGridSynced = true;
        }
        else
        {
            if (startedNow || wasGridSynced)
                samplesToNextTick = startedNow ? samplesPerTick : std::max (samplesToNextTick, 0.0);
            wasGridSynced = false;

            while (samplesToNextTick < numSamples && numTicks < (int) tickOffsets.size())
            {
                tickOffsets[(size_t) numTicks++] = std::max (0, (int) samplesToNextTick);
                samplesToNextTick += samplesPerTick;
            }
            samplesToNextTick -= numSamples;
        }
    }

    // ---- render ------------------------------------------------------------
    const double detuneRatio = std::pow (2.0, s.detune / 1200.0);
    const float smooth = (float) (1.0 - std::exp (-1.0 / (0.02 * sampleRate))); // ~20 ms
    const float fadeOutStep = (float) (1.0 / (0.005 * sampleRate));             // 5 ms
    float gainL = (float) std::cos ((panSm + 1.0) * 0.5 * halfPi);
    float gainR = (float) std::sin ((panSm + 1.0) * 0.5 * halfPi);

    int nextTick = 0;

    for (int i = 0; i < numSamples; ++i)
    {
        while (nextTick < numTicks && tickOffsets[(size_t) nextTick] <= i)
        {
            tick (s, i, events);
            ++nextTick;
        }

        oscGainSm += (s.oscGain - oscGainSm) * smooth;
        masterSm  += (s.masterGain - masterSm) * smooth;
        panSm     += (s.pan - panSm) * smooth;
        cutoffSm  += (s.filterFreq - cutoffSm) * smooth;

        if ((++filterCounter & 15) == 0)
        {
            if (std::abs (cutoffSm - lastCutoff) > 0.5f || std::abs (s.filterQ - lastQ) > 1.0e-4f)
                updateFilter (cutoffSm, s.filterQ);

            gainL = (float) std::cos ((panSm + 1.0) * 0.5 * halfPi);
            gainR = (float) std::sin ((panSm + 1.0) * 0.5 * halfPi);
        }

        if (env1 < 1.0f) env1 = std::min (1.0f, env1 + envInc);
        if (env2 < 1.0f) env2 = std::min (1.0f, env2 + envInc);

        const double inc1 = (freq1 / detuneRatio) / sampleRate;
        const double inc2 = (freq2 * detuneRatio) / sampleRate;
        const float o1 = oscillator (phase1, inc1, s.waveform);
        const float o2 = oscillator (phase2, inc2, s.waveform);

        const double x = (double) (o1 * env1 + o2 * env2) * oscGainSm;
        const double y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;

        float out = (float) y * masterSm;

        if (stopping)
        {
            fadeOut -= fadeOutStep;
            if (fadeOut <= 0.0f)
            {
                running = false;
                stopping = false;
                z1 = z2 = 0.0;
                return; // rest of the block is already silent
            }
            out *= fadeOut;
        }

        left[i]  = out * gainL;
        right[i] = out * gainR;
    }

    samplesSinceStart += numSamples;
}

} // namespace biggie
