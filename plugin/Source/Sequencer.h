#pragma once

// The arpeggiator, polymeter and evolution engine, ported line-for-line from
// src/ArpSynth.jsx (rebuildVoice, mutate, advanceDrift, scheduler/runStep).
//
// Every random decision comes from the same mulberry32 generator, called in the
// same order as the JavaScript, so a seed plays exactly the same notes as the web
// version. tests/EngineTest.cpp checks this against notes recorded from the web code.
//
// No allocation after construction: everything lives in fixed-size arrays so it
// is safe to run on the audio thread.

#include "BiggieData.h"

#include <array>
#include <cmath>
#include <cstdint>

namespace biggie
{

// ------------------------------------------------------------------ helpers
// JavaScript semantics, where they differ from C++.
inline double jsRound (double x) { return std::floor (x + 0.5); }               // Math.round
inline int jsMod (int a, int b) { int r = a % b; return r; }                     // % (sign of dividend)
inline double clampd (double v, double lo, double hi) { return v < lo ? lo : (v > hi ? hi : v); }
inline int clampi (int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }
inline double lerp (double a, double b, double t) { return a + (b - a) * t; }
inline double smoothCos (double t) { return 0.5 - 0.5 * std::cos (3.14159265358979323846 * clampd (t, 0, 1)); }

// mulberry32, bit-exact with makeRng() in the web version.
class Rng
{
public:
    explicit Rng (uint32_t seed = 1) { reset (seed); }
    void reset (uint32_t seed) { a = seed != 0 ? seed : 1u; }
    double operator()()
    {
        a = a + 0x6d2b79f5u;
        uint32_t t = imul (a ^ (a >> 15), 1u | a);
        t = (t + imul (t ^ (t >> 7), 61u | t)) ^ t;
        return (double) (t ^ (t >> 14)) / 4294967296.0;
    }
private:
    static uint32_t imul (uint32_t x, uint32_t y) { return x * y; }
    uint32_t a = 1;
};

// JS: (seed >>> 0) and seed ^ 0x9e3779b9 for the drift stream.
inline uint32_t seedFrom (double s) { return (uint32_t) (int64_t) s; }
inline uint32_t driftSeedFrom (double s) { return ((uint32_t) (int32_t) (int64_t) s) ^ 0x9e3779b9u; }

inline int randInt (Rng& rng, int lo, int hi) { return lo + (int) std::floor (rng() * (hi - lo + 1)); }

template <typename T, int N>
struct FixedVec
{
    std::array<T, (size_t) N> data {};
    int count = 0;
    int size() const { return count; }
    bool empty() const { return count == 0; }
    void clear() { count = 0; }
    void push_back (const T& v) { if (count < N) data[(size_t) (count++)] = v; }
    T& operator[] (int i) { return data[(size_t) i]; }
    const T& operator[] (int i) const { return data[(size_t) i]; }
};

struct Step
{
    int semi = 0;
    int oct = 0;
    bool rest = false;
    int ratchet = 1;
    bool accent = false;
};

using SemiSeq = FixedVec<int, 256>;
using StepSeq = FixedVec<Step, 64>;

// Pure functions, exposed for tests.
void buildArpSequence (const std::vector<int>& tones, int pattern, double octaves, int octOrder, Rng& rng, SemiSeq& out);
void shapeSteps (const StepSeq& src, int length, int rotate, StepSeq& out);
int degreeToSemi (const std::vector<int>& scale, int deg);

struct NoteRequest
{
    double time;     // seconds, sequencer clock
    int pitch;
    double dur;      // seconds (gate length)
    double velocity; // 0..1
    int voice;       // 0..2
    bool accent;
};

class Sequencer
{
public:
    Sequencer();

    // start(): resets evolution to the patch and rebuilds every voice.
    void start (const Patch& p, double now);
    // Structural knob moved (chord, pattern, octaves, ... voiceCount).
    void structuralChange (const Patch& p, bool chordChanged);
    // Value Menu preset / RESEED / RESET EVO buttons.
    void presetLoaded (const Patch& p);
    void reseed (const Patch& p);
    void resetEvolution (const Patch& p);

    void advanceDrift (const Patch& p, double now);
    Patch effective (const Patch& p) const; // knobs with drift applied on top

    // One sequencer step: mutation check, then the step itself. `sink(NoteRequest)`.
    template <typename Sink>
    void step (int64_t stepIndex, int64_t accentIndex, double t, double stepDur, const Patch& pe, Sink&& sink)
    {
        maybeMutate (stepIndex, pe);
        runStep (accentIndex, t, stepDur, pe, [&] (const NoteRequest& r) { sink (r); });
    }

    // UI readouts
    int generation() const      { return gen; }
    int currentChord() const    { return chordIdx; }
    int transposition() const   { return transpose; }
    int voiceLength (int v) const { return voices[(size_t) v].steps.size(); }

private:
    struct Voice { StepSeq steps; int idx = 0; int cycle = 0; };
    struct Lane { double a = 0, b = 0, t = 1; };

    void rebuildVoice (int vi, const Patch& p, bool keepPosition);
    void rebuildAll (const Patch& p, bool keepPosition);
    void maybeMutate (int64_t step, const Patch& pe);
    void mutate (const Patch& pe);

    template <typename Sink>
    void runStep (int64_t step, double t, double sd, const Patch& pp, Sink&& sink);

    static double lerpDrift (const Lane& d) { return lerp (d.a, d.b, smoothCos (d.t)); }

    Rng rng, driftRng;
    int gen = 0;
    int chordIdx = 0;
    int degree = 0;
    int transpose = 0;
    int dir = 1;
    double lastEvo = -1e9;
    double lastDrift = 0;
    std::array<Lane, 4> drift {}; // cutoff, detune, pan, gate (JS key order)
    std::array<Voice, 3> voices {};
    int throttleCount = 0, throttleLimit = 1;
    SemiSeq scratchSeq;
};

// ---------------------------------------------------------------------------
template <typename Sink>
void Sequencer::runStep (int64_t step, double t, double sd, const Patch& P, Sink&& sink)
{
    // --- global throttle ---
    if (P[throttleMax] > 0)
    {
        ++throttleCount;
        if (throttleCount < throttleLimit)
            return;
        throttleCount = 0;
        const int lo = std::max (1, (int) std::min (P[throttleMin], P[throttleMax]));
        throttleLimit = randInt (rng, lo, std::max (lo, (int) P[throttleMax]));
    }

    const int vc = clampi ((int) jsRound (P[voiceCount]), 1, 3);
    const int octs[3] = { (int) P[oct1], (int) P[oct2], (int) P[oct3] };

    for (int vi = 0; vi < vc; ++vi)
    {
        auto& V = voices[(size_t) vi];
        if (V.steps.empty())
            continue;

        const Step st = V.steps[V.idx % V.steps.size()];
        V.idx++;
        if (V.idx >= V.steps.size())
        {
            V.idx = 0;
            V.cycle++;
            if (P[lenMax] > 0)
                rebuildVoice (vi, P, false);
        }
        if (st.rest)
            continue;
        if (P[density] < 1 && rng() > P[density])
            continue;

        const int pitch = clampi (transpose + (octs[vi] != 0 ? octs[vi] : 48) + (int) P[root] + st.semi + st.oct * 12, 0, 127);
        const int every = (int) jsRound (P[accentEvery]);
        const bool accent = st.accent || (P[accentEvery] > 0 && every != 0 && step % every == 0);
        const double velRand = rng();
        const double vel = clampd (0.62 + (accent ? P[accentAmt] : 0.0) + (velRand * 2 - 1) * P[humanVel] * 0.5, 0.05, 1);

        int ratchets = st.ratchet != 0 ? st.ratchet : 1;
        if (P[ratchet] > 0 && rng() < P[ratchet])
            ratchets = randInt (rng, 2, 4);
        ratchets = clampi (ratchets, 1, 4);

        const double jitter = ((rng() * 2 - 1) * P[humanTime]) / 1000.0;
        const double gateDur = sd * clampd (P[gate], 0.05, 2);

        for (int r = 0; r < ratchets; ++r)
        {
            NoteRequest req;
            req.time = t + jitter + (sd / ratchets) * r;
            req.pitch = pitch;
            req.dur = gateDur / ratchets;
            req.velocity = vel * (r == 0 ? 1.0 : 0.82);
            req.voice = vi;
            req.accent = accent;
            sink (req);
        }
    }
}

} // namespace biggie
