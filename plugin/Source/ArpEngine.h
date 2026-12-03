#pragma once

// The Biggie Size Meal sound engine, ported from the Web Audio graph in index.html:
//
//   osc1 -> gain1 ---+
//                    +--> lowpass biquad -> stereo panner -> master gain -> out
//   osc2 -> gain2 ---+
//
// Two always-running oscillators change pitch on every "tick" of a clock driven by
// BPM x subdivision. This class has no JUCE dependencies so it can be tested offline.

#include <array>
#include <cstdint>
#include <random>
#include <vector>

namespace biggie
{

struct ArpSettings
{
    double bpm         = 75.0;
    int    subdivIndex = 3;      // "1/16"
    int    throttleMin = 0;
    int    throttleMax = 0;
    int    chordIndex  = 0;      // thirteenth
    int    waveform    = 0;      // 0 sine, 1 triangle, 2 sawtooth, 3 square
    int    register1   = 48;
    int    register2   = 60;
    float  pan         = 0.0f;   // -1 .. 1
    float  masterGain  = 0.25f;
    float  oscGain     = 0.2f;
    int    noteMode    = 0;      // 0 sequential, 1 random
    int    envelope    = 0;      // 0 instant, 1 fade
    int    epMin       = 3;
    int    epMax       = 7;
    float  attack      = 0.01f;  // seconds
    float  detune      = 0.0f;   // cents
    float  filterFreq  = 20000.0f;
    float  filterQ     = 0.0f;   // dB, like Web Audio's lowpass Q
};

struct TransportInfo
{
    bool   running = false;     // should the arp be playing during this block?
    bool   gridSync = false;    // align ticks to the host's beat grid
    double ppqAtBlockStart = 0; // only used when gridSync is true
    double bpm = 120.0;         // tempo used for this block
};

class ArpEngine
{
public:
    struct NoteEvent
    {
        int sampleOffset;
        int voice;   // 1 or 2 (also used as MIDI channel)
        int pitch;   // MIDI note number
        bool noteOn;
    };

    ArpEngine();

    void prepare (double sampleRate);
    void setRandomSeed (uint32_t seed);

    // Renders numSamples into left/right (overwrites). Note on/off events generated in
    // this block are appended to `events` (cleared by the caller, capacity reserved).
    void process (float* left, float* right, int numSamples,
                  const ArpSettings& settings, const TransportInfo& transport,
                  std::vector<NoteEvent>& events);

    // State for the UI (read from the audio thread's perspective; copy into atomics).
    bool    isRunning() const noexcept        { return running; }
    int     getCurrentPitch (int voice) const { return voice == 1 ? lastPitch1 : lastPitch2; }
    int64_t getSamplesSinceStart() const      { return samplesSinceStart; }

private:
    void start (const ArpSettings& s, std::vector<NoteEvent>& events);
    void stop (int sampleOffset, std::vector<NoteEvent>& events);
    void tick (const ArpSettings& s, int sampleOffset, std::vector<NoteEvent>& events);
    void recomputeEndpoints (const ArpSettings& s);
    void updateFilter (float freq, float qDb);
    float oscillator (double& phase, double inc, int waveform) const;
    int randomInt (int lo, int hi); // inclusive

    double sampleRate = 44100.0;
    std::mt19937 rng;

    bool running = false;
    int64_t samplesSinceStart = 0;
    double samplesToNextTick = 0.0;
    bool wasGridSynced = false;

    // oscillators
    double phase1 = 0.0, phase2 = 0.0;
    double freq1 = 220.0, freq2 = 330.0;
    int lastPitch1 = -1, lastPitch2 = -1;

    // per-voice envelope (0..1) for "fade" mode
    float env1 = 1.0f, env2 = 1.0f;
    float envInc = 0.0f;

    // smoothed controls
    float oscGainSm = 0.2f, masterSm = 0.25f, panSm = 0.0f, cutoffSm = 20000.0f;
    float fadeOut = 1.0f; // short fade when stopping to avoid a click
    bool stopping = false;

    // biquad (TDF-II), Web Audio lowpass formula
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    double z1 = 0, z2 = 0;
    float lastCutoff = -1.0f, lastQ = -1000.0f;
    int filterCounter = 0;

    // sequencing
    int throttleCount = 0, throttleLimit = 1;
    int seq1 = 0, seq2 = 0;
    int ep1 = 7, ep2 = 7;
    int lastChord = -1, lastEpMin = -1, lastEpMax = -1;
};

} // namespace biggie
