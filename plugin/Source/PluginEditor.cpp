#include "PluginEditor.h"
#include "BiggieData.h"
#include "BiggieUI.h"

using namespace juce;

namespace
{
    constexpr int scopePoints = 1024; // same as the web AnalyserNode (fftSize 2048 -> 1024 samples)

    const char* allParamIds[] = {
        ParamIDs::play, ParamIDs::hostSync, ParamIDs::bpm, ParamIDs::subdiv, ParamIDs::thrMin,
        ParamIDs::thrMax, ParamIDs::chord, ParamIDs::waveform, ParamIDs::reg1, ParamIDs::reg2,
        ParamIDs::pan, ParamIDs::master, ParamIDs::oscGain, ParamIDs::noteMode, ParamIDs::envelope,
        ParamIDs::epMin, ParamIDs::epMax, ParamIDs::attack, ParamIDs::detune, ParamIDs::filter,
        ParamIDs::reso,
    };

    String pitchName (int p)
    {
        static const char* names[] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
        if (p < 0) return "--";
        return String (names[p % 12]) + String (p / 12 - 1);
    }

    std::vector<std::byte> toBytes (const char* data, int size)
    {
        std::vector<std::byte> v ((size_t) size);
        std::memcpy (v.data(), data, (size_t) size);
        return v;
    }
}

WebBrowserComponent::Options BiggieEditor::makeOptions()
{
    return WebBrowserComponent::Options{}
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const String& url) { return getResource (url); })
        .withEventListener ("ready", [this] (var) { sendUpdate(); })
        .withEventListener ("setParam", [this] (var e)
        {
            processor.setParameterFromUI (e["id"].toString(), (float) (double) e["value"]);
        })
        .withEventListener ("gesture", [this] (var e)
        {
            if ((bool) e["begin"]) processor.beginGesture (e["id"].toString());
            else                   processor.endGesture (e["id"].toString());
        })
        .withEventListener ("preset", [this] (var e) { processor.loadPreset ((int) e["index"]); })
        .withEventListener ("midi", [this] (var e)
        {
            const auto action = e["action"].toString();
            if (action == "arm")         processor.armMidiRecording();
            else if (action == "stop")   processor.stopMidiRecording();
            else if (action == "clear")  processor.clearMidiRecording();
            else if (action == "export") exportMidi();
        });
}

BiggieEditor::BiggieEditor (BiggieProcessor& p)
    : AudioProcessorEditor (p),
      processor (p),
      web (makeOptions())
{
    addAndMakeVisible (web);
    web.goToURL (WebBrowserComponent::getResourceProviderRoot());

    scopeBuf.resize (scopePoints);

    setResizable (true, true);
    setResizeLimits (560, 480, 1600, 1400);
    setSize (980, 740);

    startTimerHz (30);
}

BiggieEditor::~BiggieEditor()
{
    stopTimer();
}

void BiggieEditor::resized()
{
    web.setBounds (getLocalBounds());
}

std::optional<WebBrowserComponent::Resource> BiggieEditor::getResource (const String& url)
{
    if (url == "/" || url == "/index.html")
        return WebBrowserComponent::Resource { toBytes (BiggieUI::index_html, BiggieUI::index_htmlSize), "text/html" };

    return std::nullopt;
}

void BiggieEditor::timerCallback()
{
    sendUpdate();
}

void BiggieEditor::sendUpdate()
{
    auto* update = new DynamicObject();

    // Parameter values in "real" units (choices as indices).
    auto* params = new DynamicObject();
    for (auto* id : allParamIds)
        if (auto* raw = processor.state.getRawParameterValue (id))
            params->setProperty (id, raw->load());
    update->setProperty ("params", var (params));

    const auto snap = processor.getUISnapshot();
    update->setProperty ("running", snap.running);
    update->setProperty ("following", snap.followingHost);
    update->setProperty ("bpm", snap.effectiveBpm);
    update->setProperty ("elapsed", snap.elapsedSeconds);

    Array<var> notes { pitchName (snap.pitch1), pitchName (snap.pitch2) };
    update->setProperty ("notes", notes);

    trail.clear();
    processor.popNoteTrail (trail);
    Array<var> trailArr;
    for (auto [pitch, voice] : trail)
        trailArr.add (Array<var> { pitch, voice });
    update->setProperty ("trail", trailArr);

    // Scope as a compact string of ints in -1000..1000 (cheaper than 1024 JSON numbers).
    processor.getScope (scopeBuf.data(), scopePoints);
    String scopeStr;
    scopeStr.preallocateBytes (scopePoints * 6);
    for (int i = 0; i < scopePoints; ++i)
    {
        if (i > 0) scopeStr << ',';
        scopeStr << (int) std::lround (jlimit (-1.0f, 1.0f, scopeBuf[(size_t) i]) * 1000.0f);
    }
    update->setProperty ("scope", scopeStr);

    update->setProperty ("preset", processor.getPresetIndex());

    auto* midi = new DynamicObject();
    midi->setProperty ("rec", processor.isMidiRecording());
    midi->setProperty ("count", processor.getRecordedNoteCount());
    midi->setProperty ("dur", processor.getRecordedDuration());
    update->setProperty ("midi", var (midi));

    web.emitEventIfBrowserIsVisible ("update", var (update));
}

void BiggieEditor::exportMidi()
{
    if (processor.getRecordedNoteCount() == 0)
        return;

    const double bpm = processor.getUISnapshot().effectiveBpm;
    const auto name = "biggie-synth-" + String (roundToInt (bpm)) + "bpm-" + String (Time::currentTimeMillis()) + ".mid";
    const auto dir = File::getSpecialLocation (File::userDesktopDirectory);

    chooser = std::make_unique<FileChooser> ("Export MIDI", dir.getChildFile (name), "*.mid");
    chooser->launchAsync (FileBrowserComponent::saveMode | FileBrowserComponent::canSelectFiles
                              | FileBrowserComponent::warnAboutOverwriting,
                          [this, bpm] (const FileChooser& fc)
                          {
                              auto file = fc.getResult();
                              if (file == File{})
                                  return;
                              if (! file.hasFileExtension ("mid"))
                                  file = file.withFileExtension ("mid");
                              processor.writeMidiFile (file, bpm);
                          });
}
