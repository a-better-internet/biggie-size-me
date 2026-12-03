// Loads the built plugin the way a DAW does and drives it with no audio device:
//
//   BiggieHostTest "<path to Biggie Size Meal.vst3>"
//
// Checks the parameter list, free-running playback, following a DAW transport
// (notes on the beat grid), MIDI out, the Value Menu as host programs, and that
// saved state restores (with PLAY forced off so opening a project stays quiet).

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_events/juce_events.h>

using namespace juce;

namespace
{
int failures = 0, checks = 0;

void expect (bool ok, const String& what)
{
    ++checks;
    std::cout << (ok ? "  ok    " : "  FAIL  ") << what << std::endl;
    if (! ok) ++failures;
}

struct FakeHost final : public AudioPlayHead
{
    bool playing = false;
    double bpm = 120, ppq = 0;
    Optional<PositionInfo> getPosition() const override
    {
        PositionInfo p;
        p.setIsPlaying (playing);
        p.setBpm (bpm);
        p.setPpqPosition (ppq);
        p.setTimeInSeconds (ppq * 60.0 / bpm);
        return p;
    }
};

// VST3 hosts see hashed parameter IDs, so look parameters up by their names.
AudioProcessorParameter* findParam (AudioPluginInstance& p, const String& name)
{
    for (auto* prm : p.getParameters())
        if (prm->getName (64) == name)
            return prm;
    return nullptr;
}

void setReal (AudioPluginInstance& p, const String& name, float real)
{
    if (auto* prm = findParam (p, name))
        prm->setValueNotifyingHost (prm->getValueForText (String (real)));
}

struct RunResult { float peak = 0; int ons = 0, offs = 0; std::vector<std::pair<int64_t, int>> onTimes; std::set<int> channels; };

RunResult run (AudioPluginInstance& p, double seconds, FakeHost* host, double sr = 48000, int block = 512)
{
    RunResult r;
    AudioBuffer<float> buf (2, block);
    MidiBuffer midi;
    const int blocks = (int) (seconds * sr / block);
    for (int b = 0; b < blocks; ++b)
    {
        buf.clear();
        midi.clear();
        p.processBlock (buf, midi);
        r.peak = jmax (r.peak, buf.getMagnitude (0, block)); // all channels
        for (const auto m : midi)
        {
            const auto msg = m.getMessage();
            if (msg.isNoteOn()) { ++r.ons; r.onTimes.push_back ({ (int64_t) b * block + m.samplePosition, msg.getChannel() }); r.channels.insert (msg.getChannel()); }
            else if (msg.isNoteOff()) ++r.offs;
        }
        if (host != nullptr && host->playing)
            host->ppq += block / sr * host->bpm / 60.0;
    }
    return r;
}
} // namespace

int main (int argc, char** argv)
{
    if (argc < 2)
    {
        std::cout << "usage: BiggieHostTest <plugin.vst3>\n";
        return 2;
    }
    ScopedJuceInitialiser_GUI juce;

    AudioPluginFormatManager formats;
    formats.addFormat (std::make_unique<VST3PluginFormat>());

    OwnedArray<PluginDescription> found;
    VST3PluginFormat vst3;
    vst3.findAllTypesForFile (found, File::getCurrentWorkingDirectory().getChildFile (argv[1]).getFullPathName());
    expect (found.size() == 1, "VST3 found: " + String (found.isEmpty() ? "none" : found[0]->name));
    if (found.isEmpty()) return 1;

    String error;
    auto plugin = formats.createPluginInstance (*found[0], 48000, 512, error);
    expect (plugin != nullptr, "plugin instantiates " + error);
    if (plugin == nullptr) return 1;

    std::cout << "\n== Plugin\n";
    expect (plugin->getName() == "Biggie Size Meal", "name: " + plugin->getName());
    expect (found[0]->isInstrument, "registers as an instrument");
    expect (plugin->producesMidi(), "produces MIDI");
    expect (plugin->getTotalNumOutputChannels() == 2, "stereo out");
    // 67 controls (VST3 may add a bypass/program parameter of its own)
    expect (plugin->getParameters().size() >= 67 && plugin->getParameters().size() <= 70, String (plugin->getParameters().size()) + " parameters exposed (67 controls)");
    for (auto id : { "Cutoff", "Resonance", "Delay", "Reverb", "Evolve Mode", "Pattern", "Chord", "Limiter", "Drive", "Swing", "Follow DAW" })
        expect (findParam (*plugin, id) != nullptr, String ("parameter '") + id + "' is automatable");
    expect (plugin->getNumPrograms() == 10, "Value Menu as " + String (plugin->getNumPrograms()) + " host programs");

    plugin->setPlayConfigDetails (0, 2, 48000, 512);
    plugin->prepareToPlay (48000, 512);
    FakeHost host;
    plugin->setPlayHead (&host);

    std::cout << "\n== Free running (PLAY button)\n";
    {
        auto silent = run (*plugin, 1.0, &host);
        expect (silent.ons == 0 && silent.peak < 1e-6f, "silent until PLAY (" + String (silent.ons) + " notes, peak " + String (silent.peak) + ")");
        setReal (*plugin, "Play", 1);
        auto r = run (*plugin, 4.0, &host);
        expect (r.peak > 0.01f && r.peak <= 0.985f, "plays, peak " + String (Decibels::gainToDecibels (r.peak), 1) + " dBFS");
        expect (r.ons > 10, String (r.ons) + " MIDI notes out");
        expect (r.channels.count (1) && r.channels.count (2), "two voices on MIDI channels 1 and 2");
        setReal (*plugin, "Play", 0);
        auto tail = run (*plugin, 4.0, &host);
        expect (r.ons == r.offs + tail.offs, "every note-on gets a note-off after STOP");
        expect (tail.ons == 0, "no new notes after STOP");
    }

    std::cout << "\n== Following the DAW (Follow DAW is on by default)\n";
    {
        setReal (*plugin, "Humanize Time", 0);
        setReal (*plugin, "Swing", 0);
        host.playing = true; host.bpm = 120; host.ppq = 8.0;
        auto r = run (*plugin, 4.0, &host);
        expect (r.ons > 10, "plays when the DAW plays (" + String (r.ons) + " notes)");
        const double step = 48000.0 * 60.0 / 120 / 4; // 1/16 at 120
        double worst = 0;
        for (auto [t, ch] : r.onTimes)
            worst = jmax (worst, std::abs (t / step - std::round (t / step)) * step);
        expect (worst <= 1.0, "notes on the DAW's 1/16 grid (worst " + String (worst, 2) + " samples)");
        host.playing = false;
        auto tail = run (*plugin, 4.0, &host);
        expect (tail.ons == 0 && r.ons == r.offs + tail.offs, "stops with the DAW, MIDI balanced");
    }

    std::cout << "\n== Value Menu, state\n";
    {
        plugin->setCurrentProgram (9);
        expect (plugin->getCurrentProgram() == 9 && plugin->getProgramName (9) == "Biggie Bass", "program 9 is Biggie Bass");
        auto* wf = findParam (*plugin, "Waveform");
        expect (wf != nullptr && wf->getCurrentValueAsText() == "sawtooth", "preset set the waveform: " + (wf ? wf->getCurrentValueAsText() : String()));
        setReal (*plugin, "Play", 1);
        auto r = run (*plugin, 4.0, &host);
        expect (r.peak > 0.01f && r.peak <= 0.985f, "Biggie Bass plays, no clipping");

        MemoryBlock state;
        plugin->getStateInformation (state);
        auto second = formats.createPluginInstance (*found[0], 48000, 512, error);
        second->setStateInformation (state.getData(), (int) state.getSize());
        bool same = true;
        for (auto id : { "Cutoff", "Waveform", "Chord", "Pattern", "BPM", "Seed", "V1 Octave" })
            same = same && std::abs (findParam (*second, id)->getValue() - findParam (*plugin, id)->getValue()) < 1e-6f;
        expect (same, "state restores every setting");
        expect (findParam (*second, "Play")->getValue() < 0.5f, "restored with PLAY off");
        setReal (*plugin, "Play", 0);
    }

    plugin->releaseResources();
    std::cout << "\n" << (checks - failures) << " passed, " << failures << " failed\n";
    return failures == 0 ? 0 : 1;
}
