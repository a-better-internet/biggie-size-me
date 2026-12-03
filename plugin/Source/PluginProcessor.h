#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_basics/juce_audio_basics.h>
#include "ArpEngine.h"

namespace ParamIDs
{
    inline constexpr const char* play       = "play";
    inline constexpr const char* hostSync   = "hostSync";
    inline constexpr const char* bpm        = "bpm";
    inline constexpr const char* subdiv     = "subdiv";
    inline constexpr const char* thrMin     = "thrMin";
    inline constexpr const char* thrMax     = "thrMax";
    inline constexpr const char* chord      = "chord";
    inline constexpr const char* waveform   = "waveform";
    inline constexpr const char* reg1       = "reg1";
    inline constexpr const char* reg2       = "reg2";
    inline constexpr const char* pan        = "pan";
    inline constexpr const char* master     = "master";
    inline constexpr const char* oscGain    = "oscGain";
    inline constexpr const char* noteMode   = "noteMode";
    inline constexpr const char* envelope   = "envelope";
    inline constexpr const char* epMin      = "epMin";
    inline constexpr const char* epMax      = "epMax";
    inline constexpr const char* attack     = "attack";
    inline constexpr const char* detune     = "detune";
    inline constexpr const char* filter     = "filter";
    inline constexpr const char* reso       = "reso";
}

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
    double getTailLengthSeconds() const override { return 0.0; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock& destData) override;
    void setStateInformation (const void* data, int sizeInBytes) override;

    // ---- used by the editor (message thread) --------------------------------
    juce::AudioProcessorValueTreeState state;

    void loadPreset (int index);
    int  getPresetIndex() const { return presetIndex.load(); }
    void setParameterFromUI (const juce::String& id, float realValue);
    void beginGesture (const juce::String& id);
    void endGesture (const juce::String& id);

    struct UISnapshot
    {
        bool running = false;
        bool followingHost = false;
        double effectiveBpm = 75.0;
        double elapsedSeconds = 0.0;
        int pitch1 = -1, pitch2 = -1;
    };
    UISnapshot getUISnapshot() const;

    // Copies the most recent `numSamples` of mono output into dest (oldest first).
    void getScope (float* dest, int numSamples) const;

    // Note-ons since the last call: (pitch, voice) pairs.
    void popNoteTrail (std::vector<std::pair<int, int>>& dest);

    // In-plugin MIDI recorder (mirrors the web version's MIDI REC panel).
    void armMidiRecording();
    void stopMidiRecording();
    void clearMidiRecording();
    bool isMidiRecording() const { return midiRecording.load(); }
    int  getRecordedNoteCount() const;
    double getRecordedDuration() const;
    bool writeMidiFile (const juce::File& file, double bpm) const;

    static constexpr int scopeSize = 2048;

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createLayout();
    void timerCallback() override; // drains the MIDI recorder FIFO
    biggie::ArpSettings readSettings() const;

    biggie::ArpEngine engine;
    std::vector<biggie::ArpEngine::NoteEvent> events;
    double currentSampleRate = 44100.0;
    std::atomic<int64_t> totalSamples { 0 };

    std::atomic<int> presetIndex { 0 };

    // raw parameter values
    std::atomic<float>* pPlay {}; std::atomic<float>* pHostSync {}; std::atomic<float>* pBpm {};
    std::atomic<float>* pSubdiv {}; std::atomic<float>* pThrMin {}; std::atomic<float>* pThrMax {};
    std::atomic<float>* pChord {}; std::atomic<float>* pWave {}; std::atomic<float>* pReg1 {};
    std::atomic<float>* pReg2 {}; std::atomic<float>* pPan {}; std::atomic<float>* pMaster {};
    std::atomic<float>* pOscGain {}; std::atomic<float>* pNoteMode {}; std::atomic<float>* pEnvelope {};
    std::atomic<float>* pEpMin {}; std::atomic<float>* pEpMax {}; std::atomic<float>* pAttack {};
    std::atomic<float>* pDetune {}; std::atomic<float>* pFilter {}; std::atomic<float>* pReso {};

    // UI feedback (written on the audio thread)
    std::atomic<bool> uiRunning { false }, uiFollowing { false };
    std::atomic<double> uiBpm { 75.0 };
    std::atomic<int64_t> uiElapsedSamples { 0 };
    std::atomic<int> uiPitch1 { -1 }, uiPitch2 { -1 };

    std::array<std::atomic<float>, scopeSize> scope {};
    std::atomic<int> scopeWrite { 0 };

    juce::AbstractFifo trailFifo { 512 };
    std::array<std::pair<int, int>, 512> trailData {};

    struct RecEvent { int64_t samplePos; int voice; int pitch; bool on; };
    juce::AbstractFifo recFifo { 8192 };
    std::array<RecEvent, 8192> recFifoData {};
    std::atomic<bool> midiRecording { false };
    std::atomic<int64_t> recStartSample { 0 };
    std::vector<RecEvent> recorded; // message thread only
    juce::CriticalSection recordedLock;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (BiggieProcessor)
};
