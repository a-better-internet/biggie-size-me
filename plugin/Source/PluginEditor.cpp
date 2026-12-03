#include "PluginEditor.h"
#include "BiggieData.h"
#include "BiggieUI.h"

using namespace juce;

namespace
{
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
            processor.setParameterFromUI (e["id"].toString(), (double) e["value"]);
        })
        .withEventListener ("gesture", [this] (var e)
        {
            if ((bool) e["begin"]) processor.beginGesture (e["id"].toString());
            else                   processor.endGesture (e["id"].toString());
        })
        .withEventListener ("preset", [this] (var e) { processor.loadPreset ((int) e["index"]); })
        .withEventListener ("command", [this] (var e)
        {
            const auto name = e["name"].toString();
            if (name == "reseed")        processor.reseed();
            else if (name == "resetEvo") processor.resetEvolution();
        })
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

    scopeBuf.resize ((size_t) BiggieProcessor::scopeSize);

    setResizable (true, true);
    setResizeLimits (420, 480, 1800, 2400);
    setSize (660, 900);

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

    // Parameter values in real units (choices as indices, toggles 0/1).
    const auto P = processor.currentPatch();
    auto* params = new DynamicObject();
    for (const auto& s : biggie::paramSpecs())
        params->setProperty (s.id, P[(size_t) s.param]);
    update->setProperty ("params", var (params));

    const auto snap = processor.getUISnapshot();
    update->setProperty ("running", snap.running);
    update->setProperty ("following", snap.following);
    update->setProperty ("bpm", snap.bpm);
    update->setProperty ("elapsed", snap.elapsed);
    update->setProperty ("gen", snap.gen);
    update->setProperty ("chord", snap.chord);
    update->setProperty ("transpose", snap.transpose);
    update->setProperty ("lens", Array<var> { snap.lens[0], snap.lens[1], snap.lens[2] });
    update->setProperty ("notes", Array<var> { snap.notes[0], snap.notes[1], snap.notes[2] });
    update->setProperty ("peak", snap.peak);
    update->setProperty ("gr", snap.gr);

    trail.clear();
    processor.popNoteTrail (trail);
    Array<var> trailArr;
    for (auto [pitch, voice] : trail)
        trailArr.add (Array<var> { pitch, voice });
    update->setProperty ("trail", trailArr);

    // Scope: the last 2048 samples as ints in -10000..10000 (cheaper than JSON floats).
    processor.getScope (scopeBuf.data(), BiggieProcessor::scopeSize);
    String scopeStr;
    scopeStr.preallocateBytes ((size_t) BiggieProcessor::scopeSize * 7);
    for (size_t i = 0; i < scopeBuf.size(); ++i)
    {
        if (i > 0) scopeStr << ',';
        scopeStr << (int) std::lround (jlimit (-1.0f, 1.0f, scopeBuf[i]) * 10000.0f);
    }
    update->setProperty ("scope", scopeStr);

    update->setProperty ("preset", processor.getPresetIndex());
    update->setProperty ("standalone", processor.wrapperType == AudioProcessor::wrapperType_Standalone);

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

    const double bpm = processor.getUISnapshot().bpm;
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
