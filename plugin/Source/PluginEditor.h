#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "PluginProcessor.h"

// The plugin window: a native web view showing ui/index.html (compiled into the binary).
//
// Bridge protocol (see ui/src/App.jsx):
//   JS -> C++ events: "ready", "setParam" {id, value}, "gesture" {id, begin},
//                     "preset" {index}, "command" {name: reseed|resetEvo},
//                     "midi" {action: arm|stop|clear|export}
//   C++ -> JS events: "update" { params, running, following, bpm, elapsed, gen,
//                                chord, transpose, lens, notes, trail, scope,
//                                peak, gr, preset, midi }
class BiggieEditor final : public juce::AudioProcessorEditor,
                           private juce::Timer
{
public:
    explicit BiggieEditor (BiggieProcessor&);
    ~BiggieEditor() override;

    void resized() override;

private:
    void timerCallback() override;
    void sendUpdate();
    void exportMidi();
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url);
    juce::WebBrowserComponent::Options makeOptions();

    BiggieProcessor& processor;
    juce::WebBrowserComponent web;
    std::unique_ptr<juce::FileChooser> chooser;
    std::vector<std::pair<int, int>> trail;
    std::vector<float> scopeBuf;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (BiggieEditor)
};
