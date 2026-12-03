#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_basics/juce_audio_basics.h>

#include "BiggieData.h"
#include "BiggieEngine.h"

// The plugin. Every control of the web version is a host parameter (same ids as
// the web version's patch keys, so presets and the UI line up); the engine turns
// the parameter values into notes and audio, and the notes also go out as MIDI
// (voice 1-3 on channels 1-3).
class BiggieProcessor final : public juce::AudioProcessor,
                              private juce::Timer
{
public:
    BiggieProcessor();
    ~BiggieProcessor() override;

    // AudioProcessor
    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout& layouts) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override  { return true; }
    bool producesMidi() const override { return true; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 10.0; } // reverb up to 8 s + delay

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram (int) override;
    const juce::String getProgramName (int) override;
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock& destData) override;
    void setStateInformation (const void* data, int sizeInBytes) override;

    // ---- used by the editor (message thread) --------------------------------
    juce::AudioProcessorValueTreeState state;

    void loadPreset (int index);   // Value Menu: patch + random registers + new seed
    void reseed();                 // RESEED: new random seed, evolution restarts
    void resetEvolution();         // RESET EVO: back to the knobs, same seed
    int  getPresetIndex() const { return presetIndex.load(); }
    void setParameterFromUI (const juce::String& id, double realValue);
    void beginGesture (const juce::String& id);
    void endGesture (const juce::String& id);
    biggie::Patch currentPatch() const;

    struct UISnapshot
    {
        bool running = false, following = false;
        double bpm = 75, elapsed = 0;
        int gen = 0, chord = 0, transpose = 0;
        std::array<int, 3> lens {}, notes { -1, -1, -1 };
        float peak = 0, gr = 0;
    };
    UISnapshot getUISnapshot(); // also resets the peak hold

    void getScope (float* dest, int numSamples) const; // newest last
    void popNoteTrail (std::vector<std::pair<int, int>>& dest);

    // MIDI REC, as in the web version: captures the notes the arp plays (real
    // velocity, gate length, ratchets) and exports a .mid file.
    void armMidiRecording();
    void stopMidiRecording();
    void clearMidiRecording();
    bool isMidiRecording() const { return midiRecording.load(); }
    int  getRecordedNoteCount() const;
    double getRecordedDuration() const;
    bool writeMidiFile (const juce::File& file, double bpm) const;

    static constexpr int scopeSize = 2048; // the web AnalyserNode's fftSize

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createLayout();
    void timerCallback() override; // MIDI recorder FIFO + reverb impulse response
    void updateImpulseResponse (bool force);
    void setParam (biggie::Param p, double realValue);

    biggie::BiggieEngine engine;
    std::vector<biggie::BiggieEngine::NoteEvent> events;
    std::array<std::atomic<float>*, biggie::NumParams> raw {};
    std::array<juce::RangedAudioParameter*, biggie::NumParams> params {};
    double currentSampleRate = 48000.0;
    std::atomic<double> preparedRate { 0.0 };
    std::atomic<int64_t> totalSamples { 0 };

    std::atomic<int> presetIndex { -1 };
    std::atomic<bool> cmdPreset { false }, cmdReseed { false }, cmdResetEvo { false };

    juce::CriticalSection irLock;
    juce::String irKey;

    // UI feedback (written on the audio thread)
    std::atomic<bool> uiRunning { false }, uiFollowing { false };
    std::atomic<double> uiBpm { 75.0 }, uiElapsed { 0.0 };
    std::atomic<int> uiGen { 0 }, uiChord { 0 }, uiTranspose { 0 };
    std::array<std::atomic<int>, 3> uiLens {}, uiNotes {};
    std::atomic<float> uiPeak { 0.0f }, uiGr { 0.0f };

    std::array<std::atomic<float>, scopeSize> scope {};
    std::atomic<int> scopeWrite { 0 };

    juce::AbstractFifo trailFifo { 1024 };
    std::array<std::pair<int, int>, 1024> trailData {};

    struct RecEvent { int64_t samplePos; int voice; int pitch; float velocity; bool on; };
    juce::AbstractFifo recFifo { 8192 };
    std::array<RecEvent, 8192> recFifoData {};
    std::atomic<bool> midiRecording { false }, recStarted { false };
    std::atomic<int64_t> recStartSample { 0 };
    std::vector<RecEvent> recorded; // message thread only
    juce::CriticalSection recordedLock;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (BiggieProcessor)
};
