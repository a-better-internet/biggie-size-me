#pragma once

// The Biggie Size Meal sound engine: the web version's signal chain, rebuilt
// sample-accurately for a plugin.
//
//   per note : unison osc pair -> lowpass (+ envelope, accent) -> ADSR gain
//   per voice: pan (centre +/- spread) -> voice gain                (x3 voices)
//   bus      : low cut -> drive (4x oversampled) -> dry / delay / reverb
//              -> headroom trim -> master -> limiter -> ceiling -> out
//
// Notes are booked slightly ahead (like the browser's lookahead scheduler) so
// negative humanize jitter still works, then started at their exact sample.

#include <juce_dsp/juce_dsp.h>

#include "BiggieData.h"
#include "Dsp.h"
#include "Sequencer.h"

namespace biggie
{

class BiggieEngine
{
public:
    struct Transport
    {
        bool running = false;   // arp should be playing in this block
        bool gridSync = false;  // follow the host's beat grid (ppq)
        double ppq = 0;         // host position at block start (gridSync only)
        double bpm = 120;       // tempo for this block
    };

    struct Commands
    {
        bool presetLoaded = false; // Value Menu: reseed from the patch and rebuild
        bool reseed = false;       // RESEED (patch already holds the new seed)
        bool resetEvolution = false;
    };

    struct NoteEvent
    {
        int sampleOffset;
        bool on;
        int voice;     // 0..2 (MIDI channel = voice + 1)
        int pitch;
        float velocity; // 0..1
    };

    BiggieEngine();

    void prepare (double sampleRate, int maxBlockSize);

    // Message thread: hand over a new reverb impulse response (from makeImpulseResponse).
    void setImpulseResponse (juce::AudioBuffer<float>&& ir, double irSampleRate);

    void process (float* left, float* right, int numSamples, const Patch& patch,
                  const Transport& transport, const Commands& commands, std::vector<NoteEvent>& events);

    // Readouts (audio thread values; the processor copies them into atomics).
    bool isRunning() const                 { return running; }
    double getElapsedSeconds() const       { return running ? (double) (clock - startClock) / sr : 0.0; }
    const Sequencer& getSequencer() const  { return seq; }
    int getLastPitch (int voice) const     { return lastPitch[(size_t) voice]; }
    double getLimiterReductionDb() const   { return limiter.getReductionDb(); }
    int getActiveNoteCount() const         { return numActive; }

    // Tests: book one note directly, bypassing the sequencer (used to render the
    // exact note list the Chromium reference rendered).
    void queueNote (const NoteRequest& r, const Patch& p) { queueRequest (r, p, sr); }

    // Tests: the convolution loads its IR on a background thread; block until the
    // new IR is fully faded in, then clear the reverb's state.
    bool waitForImpulseResponse (int timeoutMs = 5000);

    // The browser's makeImpulseResponse(), ported (energy-normalised stereo noise tail).
    static juce::AudioBuffer<float> makeImpulseResponse (double sampleRate, double seconds, double decay, double bright, uint32_t seed);

    static constexpr double lookaheadSeconds = 0.05;
    static constexpr int maxNotes = 384;
    static constexpr int maxPending = 768;

private:
    struct NoteParams
    {
        int64_t start = 0;
        int voice = 0;
        int pitch = 60;
        double dur = 0.1;
        double velocity = 1;
        bool accent = false;
        int waveform = 0;
        bool unison = true;
        double detune = 0, oscGain = 0.45, reso = 0.7, cutoff = 16000, filterEnv = 0, filterDecay = 0.2;
        double attack = 0.01, decay = 0.12, sustain = 0.7, release = 0.18;
    };

    struct Note
    {
        bool active = false;
        int voice = 0;
        int64_t start = 0, off = 0, stop = 0;
        int waveform = 0, numOsc = 2;
        double phase[2] {}, inc[2] {};
        // envelope
        int stage = 0; // 0 attack, 1 decay/sustain, 2 release
        double env = 0.0001, peak = 0, attackInc = 0, decayCoef = 0, sustainLevel = 0, releaseCoef = 0;
        int64_t attackEnd = 0;
        // filter
        dsp::BiquadCoefs k;
        dsp::BiquadState s;
        double base = 16000, top = 16000, fdiff = 0, fCoef = 0, qDb = 0.7;
        bool filterMoving = false;
        int filterCounter = 0;
    };

    void processChunk (float* left, float* right, int numSamples, const Patch& patch,
                       const Transport& transport, std::vector<NoteEvent>& events);
    void startNote (const NoteParams& p);
    void renderNote (Note& n, int from, int to);
    void schedule (const Patch& pe, const Transport& tr, int numSamples);
    void queueRequest (const NoteRequest& r, const Patch& pe, double secondsToSamples);
    void stopAll (std::vector<NoteEvent>& events, int offset);
    void emitOff (int voice, int pitch, int offset, std::vector<NoteEvent>& events);
    void processBus (float* left, float* right, int numSamples, const Patch& pe);
    bool structuralChanged (const Patch& p, bool& chordChanged);

    double sr = 48000;
    int maxBlock = 512;
    int64_t clock = 0, startClock = 0;
    bool running = false;

    Sequencer seq;
    int64_t stepCounter = 0;
    double nextStepTime = 0;  // free-run, seconds on the engine clock
    double lastStepTime = 0;
    bool wasGrid = false;
    bool snapNeeded = true;   // first bus block: jump smoothers to their targets
    double lastScheduledPpq = -1e18;
    double expectedPpq = -1e18;
    std::array<double, 12> lastStructural {};
    bool haveStructural = false;

    std::array<Note, maxNotes> notes {};
    int numActive = 0;
    std::array<NoteParams, maxPending> pending {};
    int numPending = 0;

    // MIDI note-offs waiting for their gate to end
    struct PendingOff { int64_t at; int voice; int pitch; };
    std::array<PendingOff, 1024> offs {};
    int numOffs = 0;
    std::array<std::array<uint8_t, 128>, 3> held {};
    std::array<int, 3> lastPitch { -1, -1, -1 };

    // per-voice bus
    std::array<std::vector<float>, 3> voiceBuf;
    std::array<dsp::Smoothed, 3> voicePan, voiceGain;

    // bus
    std::vector<float> busL, busR, wetL, wetR, verbL, verbR;
    dsp::Smoothed lowCutFreq, dryGain, delaySendGain, delayOutGain, delayTimeSm, delayFbGain, delayDampFreq,
                  verbSendGain, verbOutGain, headroomGain, masterGainSm;
    dsp::BiquadCoefs lowCutK, dampK;
    std::array<dsp::BiquadState, 2> lowCutS, dampS;
    double lastLowCut = -1, lastDamp = -1;

    juce::dsp::Oversampling<float> oversampler { 2, 2, juce::dsp::Oversampling<float>::filterHalfBandPolyphaseIIR, true, false };
    double driveSm = 0;

    std::vector<float> delayL, delayR;
    int delayWrite = 0;

    juce::dsp::Convolution reverb { juce::dsp::Convolution::NonUniform { 1024 } };
    std::atomic<int> expectedIrSize { 0 }; // the convolution starts out as a 1-sample dirac

    dsp::Limiter limiter;
    int64_t silentSamples = 0;
    bool idle = true;
};

} // namespace biggie
