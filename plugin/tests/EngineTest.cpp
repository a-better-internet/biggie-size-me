// Offline tests for the Biggie Size Meal engine. No host, no audio device.
//
//   BiggieTests <reference-dir> [wav-output-dir]
//
//  1. Note parity   : the sequencer plays the same notes as the web version
//                     (reference/golden-notes.json, recorded from src/ArpSynth.jsx).
//  2. Level parity  : the same note list rendered through the C++ engine is as loud
//                     as Chromium renders it through the web graph
//                     (reference/golden-levels.json), window by window.
//  3. Clip safety   : every preset and the web suite's adversarial patches stay
//                     under the 0.98 ceiling with zero clipped samples.
//  4. Transport     : free-running and DAW-grid playback, loops, stops, MIDI
//                     note on/off balance, odd block sizes and sample rates.

#include <juce_audio_formats/juce_audio_formats.h>

#include "BiggieEngine.h"
#include "SequencerParity.h"

using namespace biggie;

namespace
{
int failures = 0, checks = 0;

void expect (bool ok, const juce::String& what)
{
    ++checks;
    if (! ok)
    {
        ++failures;
        std::cout << "  FAIL: " << what << "\n";
    }
}

double toDb (double x) { return 20.0 * std::log10 (std::max (1e-12, x)); }

struct Render
{
    juce::AudioBuffer<float> audio;
    std::vector<BiggieEngine::NoteEvent> events; // sampleOffset made absolute
};

void loadImpulse (BiggieEngine& e, const Patch& P, double sr)
{
    auto ir = BiggieEngine::makeImpulseResponse (sr, P[verbSize], 1 + P[verbDecay], P[verbTone], 1234);
    e.setImpulseResponse (std::move (ir), sr);
    expect (e.waitForImpulseResponse(), "reverb impulse response loads");
}

struct Stats { double peak = 0, rmsDb = -240; int over = 0; std::vector<double> windows; };

Stats measure (const juce::AudioBuffer<float>& b, double sr, double windowSec = 0.25)
{
    Stats s;
    const int win = (int) std::lround (sr * windowSec);
    double total = 0;
    int counted = 0;
    for (int w = 0; w + win <= b.getNumSamples(); w += win)
    {
        double sum = 0;
        for (int ch = 0; ch < 2; ++ch)
        {
            const float* d = b.getReadPointer (ch);
            for (int i = w; i < w + win; ++i)
            {
                sum += (double) d[i] * d[i];
                s.peak = std::max (s.peak, (double) std::abs (d[i]));
                if (std::abs (d[i]) >= 1.0f) ++s.over;
            }
        }
        total += sum;
        counted += 2 * win;
        s.windows.push_back (10.0 * std::log10 (std::max (1e-18, sum / (2 * win))));
    }
    if (counted > 0) s.rmsDb = 10.0 * std::log10 (std::max (1e-18, total / counted));
    return s;
}

void writeWav (const juce::File& dir, const juce::String& name, const juce::AudioBuffer<float>& b, double sr)
{
    if (dir == juce::File()) return;
    dir.createDirectory();
    auto file = dir.getChildFile (juce::File::createLegalFileName (name) + ".wav");
    file.deleteFile();
    juce::WavAudioFormat wav;
    if (std::unique_ptr<juce::OutputStream> out = file.createOutputStream())
    {
        auto opts = juce::AudioFormatWriterOptions{}.withSampleRate (sr).withNumChannels (2).withBitsPerSample (24);
        if (auto writer = wav.createWriterFor (out, opts))
            writer->writeFromAudioSampleBuffer (b, 0, b.getNumSamples());
    }
}

// ----------------------------------------------------------- 2. level parity
void levelParity (const juce::File& file, const juce::File& wavDir)
{
    std::cout << "\n== Level parity with Chromium (" << file.getFileName() << ")\n";
    const auto root = juce::JSON::parse (file);
    const double sr = (double) root["sampleRate"];
    const double seconds = (double) root["seconds"];
    const int len = (int) std::lround (sr * seconds);
    const auto* scenarios = root["scenarios"].getArray();
    expect (scenarios != nullptr && ! scenarios->isEmpty(), "golden-levels.json has scenarios");
    if (scenarios == nullptr) return;

    double worstRms = 0, worstWin = 0;
    for (const auto& sc : *scenarios)
    {
        const juce::String name = sc["name"].toString();
        if (const char* only = std::getenv ("BIGGIE_ONLY"); only != nullptr && name != only)
            continue;
        const Patch P = tests::patchFromJson (sc["patch"]);

        BiggieEngine e;
        e.prepare (sr, 512);
        loadImpulse (e, P, sr);
        for (const auto& nv : *sc["notes"].getArray())
        {
            const auto& a = *nv.getArray();
            e.queueNote ({ (double) a[0], (int) a[1], (double) a[2], (double) a[3], (int) a[4], (int) a[5] != 0 }, P);
        }

        juce::AudioBuffer<float> out (2, len);
        std::vector<BiggieEngine::NoteEvent> ev;
        BiggieEngine::Transport stopped; // notes are booked directly; the tempo still sets the delay time
        stopped.bpm = P[bpm];
        for (int pos = 0; pos < len; pos += 512)
        {
            const int n = std::min (512, len - pos);
            ev.clear();
            e.process (out.getWritePointer (0, pos), out.getWritePointer (1, pos), n, P, stopped, {}, ev);
        }

        if (const char* dump = std::getenv ("BIGGIE_DUMP"); dump != nullptr && name == dump)
            juce::File::getCurrentWorkingDirectory().getChildFile ("cpp-dump.f32")
                .replaceWithData (out.getReadPointer (0), (size_t) len * sizeof (float));

        const Stats s = measure (out, sr);
        const double webRms = (double) sc["rmsDb"], webPeak = (double) sc["peak"];
        const double dRms = s.rmsDb - webRms;

        // Window by window, ignoring the first (Web Audio params glide in from their
        // defaults there) and anything near silence.
        double worst = 0;
        const auto* wins = sc["windows"].getArray();
        for (int w = 1; w < std::min ((int) s.windows.size(), wins->size()); ++w)
        {
            const double web = (double) (*wins)[w];
            if (web > -60 && s.windows[(size_t) w] > -60)
                worst = std::max (worst, std::abs (s.windows[(size_t) w] - web));
        }
        if (std::getenv ("BIGGIE_VERBOSE") != nullptr)
        {
            juce::String a, b;
            for (int w = 0; w < (int) s.windows.size() && w < wins->size(); ++w)
            {
                a << juce::String (s.windows[(size_t) w], 1) << " ";
                b << juce::String ((double) (*wins)[w], 1) << " ";
            }
            std::cout << "    c++ " << a << "\n    web " << b << "\n";
        }
        worstRms = std::max (worstRms, std::abs (dRms));
        worstWin = std::max (worstWin, worst);

        std::cout << "  " << name.paddedRight (' ', 28)
                  << " rms " << juce::String (s.rmsDb, 2).paddedLeft (' ', 7) << " (web " << juce::String (webRms, 2).paddedLeft (' ', 7) << ", "
                  << (dRms >= 0 ? "+" : "") << juce::String (dRms, 2) << " dB)"
                  << "  peak " << juce::String (toDb (s.peak), 2).paddedLeft (' ', 6) << " (web " << juce::String (toDb (webPeak), 2) << ")"
                  << "  worst window " << juce::String (worst, 2) << " dB\n";

        // Tolerances. Normal patches: 0.75 dB overall, 1.5 dB per window. When the
        // limiter is being slammed (web peak above -1.5 dBFS) the plugin's limiter,
        // which copies the DynamicsCompressor's settings but not Chromium's exact
        // adaptive-release algorithm, may differ by up to 1.5 / 2.5 dB. Single peaks
        // depend on how each side band-limits saw and square edges, so 2 dB there.
        const bool slammed = webPeak > 0.84;
        expect (std::abs (dRms) <= (slammed ? 1.5 : 0.75), name + ": overall level within tolerance of the web version (" + juce::String (dRms, 2) + " dB)");
        expect (worst <= (slammed ? 2.5 : 1.5), name + ": every 250 ms window within tolerance (" + juce::String (worst, 2) + " dB)");
        expect (std::abs (toDb (s.peak) - toDb (webPeak)) <= 2.0, name + ": peak within 2 dB of the web version");
        expect (s.over == 0 && s.peak <= 0.985, name + ": no clipping (peak " + juce::String (s.peak, 4) + ")");

        if (name.startsWith ("preset") || name == "default")
            writeWav (wavDir, "parity " + name, out, sr);
    }
    std::cout << "  worst overall difference " << juce::String (worstRms, 2) << " dB, worst window " << juce::String (worstWin, 2) << " dB\n";
}

// --------------------------------------------- full engine, sequencer driving it
struct PlayResult
{
    Stats stats;
    int noteOns = 0, noteOffs = 0;
    bool overlap = false;    // same pitch started twice on a channel without an off between
    bool unbalanced = false; // off without on
    std::array<std::array<int, 128>, 3> held {};
};

PlayResult play (const Patch& P, double seconds, double sr, int block, bool grid, double tailSeconds = 2.0,
                 const juce::File& wavDir = {}, const juce::String& wavName = {},
                 std::vector<std::pair<int64_t, int>>* onsOut = nullptr)
{
    BiggieEngine e;
    e.prepare (sr, block);
    loadImpulse (e, P, sr);

    const int playLen = (int) std::lround (seconds * sr);
    const int len = playLen + (int) std::lround (tailSeconds * sr);
    juce::AudioBuffer<float> out (2, len);
    PlayResult r;
    std::vector<BiggieEngine::NoteEvent> ev;
    BiggieEngine::Transport t;
    t.bpm = P[bpm];
    t.gridSync = grid;

    for (int pos = 0; pos < len; pos += block)
    {
        const int n = std::min (block, len - pos);
        t.running = pos < playLen;
        t.ppq = pos / sr * (t.bpm / 60.0);
        ev.clear();
        e.process (out.getWritePointer (0, pos), out.getWritePointer (1, pos), n, P, t, {}, ev);
        for (const auto& x : ev)
        {
            auto& h = r.held[(size_t) x.voice][(size_t) x.pitch];
            if (x.on)
            {
                ++r.noteOns;
                if (h > 0) r.overlap = true;
                ++h;
                if (onsOut) onsOut->push_back ({ (int64_t) pos + x.sampleOffset, x.voice });
            }
            else
            {
                ++r.noteOffs;
                if (h == 0) r.unbalanced = true;
                else --h;
            }
        }
    }
    r.stats = measure (out, sr);
    if (wavName.isNotEmpty()) writeWav (wavDir, wavName, out, sr);
    return r;
}

Patch presetPatch (int index, uint32_t seed)
{
    Patch p = basePatch();
    const auto& pr = presets()[(size_t) index];
    for (const auto& [k, v] : pr.overrides) p[(size_t) k] = v;
    const auto& regs = pr.registers;
    if (! regs.empty())
    {
        p[oct1] = regs[0];
        p[oct2] = regs.size() > 1 ? regs[1] : regs[0];
        p[oct3] = regs.size() > 2 ? regs[2] : regs[0];
    }
    p[evoSeed] = seed;
    return p;
}

void sequencedPlayback (const juce::File& wavDir)
{
    std::cout << "\n== Full engine: sequencer -> voices -> bus, every preset (free running)\n";
    for (int i = 0; i < (int) presets().size(); ++i)
    {
        const Patch P = presetPatch (i, 4242);
        const juce::String name = presets()[(size_t) i].name;
        const auto r = play (P, 10.0, 48000, 512, false, 3.0, wavDir, "preset " + name);
        std::cout << "  " << name.paddedRight (' ', 14) << " peak " << juce::String (toDb (r.stats.peak), 2).paddedLeft (' ', 7)
                  << " dBFS  rms " << juce::String (r.stats.rmsDb, 2).paddedLeft (' ', 7) << " dBFS  " << r.noteOns << " MIDI notes\n";
        expect (r.stats.peak > 0.001, name + ": makes sound");
        expect (r.stats.over == 0 && r.stats.peak <= 0.985, name + ": no clipping");
        expect (r.noteOns > 0 && r.noteOns == r.noteOffs && ! r.unbalanced, name + ": every MIDI note-on has a note-off");
        expect (! r.overlap, name + ": no overlapping MIDI notes on one channel");
    }
}

void transportTests()
{
    std::cout << "\n== Transport, DAW sync, block sizes, sample rates\n";

    // Grid sync: with no swing or humanize, every note lands exactly on the grid.
    {
        Patch P = basePatch();
        P[bpm] = 120; P[humanTime] = 0; P[swing] = 0; P[ratchet] = 0; P[voiceCount] = 1;
        std::vector<std::pair<int64_t, int>> ons;
        const auto r = play (P, 6.0, 48000, 256, true, 1.0, {}, {}, &ons);
        const double stepSamples = 48000 * 60.0 / 120 / subdivValues[(size_t) P[subdiv]];
        double worst = 0;
        for (const auto& [at, v] : ons)
            worst = std::max (worst, std::abs (at / stepSamples - std::round (at / stepSamples)) * stepSamples);
        expect (! ons.empty() && worst <= 1.0, "DAW sync: notes on the beat grid (worst " + juce::String (worst, 2) + " samples off)");
        expect (r.noteOns == r.noteOffs, "DAW sync: MIDI balanced");
    }

    // Swing in grid mode: odd 16ths move later by swing * half a step.
    {
        Patch P = basePatch();
        P[bpm] = 100; P[humanTime] = 0; P[swing] = 0.5; P[ratchet] = 0; P[voiceCount] = 1; P[density] = 1;
        std::vector<std::pair<int64_t, int>> ons;
        play (P, 4.0, 48000, 333, true, 0.5, {}, {}, &ons);
        const double step = 48000 * 60.0 / 100 / subdivValues[(size_t) P[subdiv]];
        const double sw = 0.5 * 0.5;
        bool ok = ons.size() > 8;
        for (const auto& [at, v] : ons)
        {
            const double pair = std::floor (at / (2 * step) + 1e-6);
            const double rem = at - pair * 2 * step;
            ok = ok && (std::abs (rem) <= 1.0 || std::abs (rem - (1 + sw) * step) <= 1.0);
        }
        expect (ok, "DAW sync: swing places odd steps late");
    }

    // Host loop: position jumps back every 2 bars; must keep playing, MIDI balanced.
    {
        Patch P = basePatch();
        P[bpm] = 128;
        BiggieEngine e;
        const double sr = 44100;
        e.prepare (sr, 512);
        loadImpulse (e, P, sr);
        juce::AudioBuffer<float> out (2, 512);
        std::vector<BiggieEngine::NoteEvent> ev;
        BiggieEngine::Transport t { true, true, 0.0, 128 };
        int ons = 0, offs = 0, onsSecondHalf = 0;
        const int blocks = (int) (12 * sr / 512);
        for (int b = 0; b < blocks; ++b)
        {
            t.running = b < blocks - 100;
            ev.clear();
            e.process (out.getWritePointer (0), out.getWritePointer (1), 512, P, t, {}, ev);
            for (auto& x : ev) { if (x.on) { ++ons; if (b > blocks / 2) ++onsSecondHalf; } else ++offs; }
            t.ppq += 512 / sr * (128 / 60.0);
            if (t.ppq >= 8.0) t.ppq -= 8.0; // loop
        }
        expect (onsSecondHalf > 0, "host loop: keeps playing after loop points");
        expect (ons == offs, "host loop: MIDI balanced (" + juce::String (ons) + " on / " + juce::String (offs) + " off)");
    }

    // Odd blocks, other sample rates, block larger than prepared.
    for (auto [sr, block] : { std::pair { 44100.0, 1 }, std::pair { 44100.0, 17 }, std::pair { 96000.0, 1024 }, std::pair { 192000.0, 64 } })
    {
        Patch P = presetPatch (9, 77); // Biggie Bass: busy, ratchets
        const auto r = play (P, 3.0, sr, block, false, 1.0);
        const juce::String tag = juce::String (sr / 1000, 1) + " kHz / block " + juce::String (block);
        expect (r.stats.peak > 0.001 && r.stats.over == 0, tag + ": sound, no clipping");
        expect (r.noteOns == r.noteOffs && ! r.overlap, tag + ": MIDI balanced");
    }
    {
        Patch P = basePatch();
        BiggieEngine e;
        e.prepare (48000, 128);
        loadImpulse (e, P, 48000);
        juce::AudioBuffer<float> out (2, 4096);
        out.clear();
        std::vector<BiggieEngine::NoteEvent> ev;
        BiggieEngine::Transport t { true, false, 0, 120 };
        for (int i = 0; i < 20; ++i) { ev.clear(); e.process (out.getWritePointer (0), out.getWritePointer (1), 4096, P, t, {}, ev); }
        bool inRange = true;
        for (auto& x : ev) inRange = inRange && x.sampleOffset >= 0 && x.sampleOffset < 4096;
        expect (out.getMagnitude (0, 4096) > 0.0005 && inRange, "host block larger than prepared: rendered in chunks, events in range");
    }

    // Stop: notes release, tails ring out, engine goes idle (silent output).
    {
        Patch P = basePatch();
        P[delayMix] = 0.5; P[verbMix] = 0.5;
        BiggieEngine e;
        e.prepare (48000, 512);
        loadImpulse (e, P, 48000);
        juce::AudioBuffer<float> out (2, 512);
        std::vector<BiggieEngine::NoteEvent> ev;
        BiggieEngine::Transport t { true, false, 0, 120 };
        int held = 0;
        for (int b = 0; b < 200; ++b)
        {
            ev.clear();
            e.process (out.getWritePointer (0), out.getWritePointer (1), 512, P, t, {}, ev);
            for (auto& x : ev) held += x.on ? 1 : -1;
        }
        t.running = false;
        ev.clear();
        e.process (out.getWritePointer (0), out.getWritePointer (1), 512, P, t, {}, ev);
        for (auto& x : ev) held += x.on ? 1 : -1;
        expect (held == 0, "stop: every held MIDI note gets its note-off immediately");
        const float justAfter = out.getMagnitude (0, 512);
        for (int b = 0; b < 1200; ++b) e.process (out.getWritePointer (0), out.getWritePointer (1), 512, P, t, {}, ev);
        expect (justAfter > 0.0001, "stop: delay / reverb tails ring on");
        expect (out.getMagnitude (0, 512) <= 0.0f && e.getActiveNoteCount() == 0, "stop: output decays to exact silence (engine idles)");
    }

    // Commands while stopped and playing must not crash or glitch structure.
    {
        Patch P = presetPatch (8, 5); // Evolver
        BiggieEngine e;
        e.prepare (48000, 512);
        loadImpulse (e, P, 48000);
        juce::AudioBuffer<float> out (2, 512);
        std::vector<BiggieEngine::NoteEvent> ev;
        BiggieEngine::Transport t { true, false, 0, P[bpm] };
        double peak = 0;
        for (int b = 0; b < 2000; ++b)
        {
            BiggieEngine::Commands c;
            c.reseed = b % 300 == 150;
            c.resetEvolution = b % 500 == 250;
            c.presetLoaded = b % 700 == 350;
            if (b % 97 == 0) P[chord] = (double) ((b / 97) % (int) chordNames().size());
            if (b % 131 == 0) P[pattern] = (double) ((b / 131) % (int) patternNames.size());
            if (b % 173 == 0) P[voiceCount] = 1 + (b / 173) % 3;
            ev.clear();
            e.process (out.getWritePointer (0), out.getWritePointer (1), 512, P, t, c, ev);
            peak = std::max (peak, (double) out.getMagnitude (0, 512));
        }
        expect (e.getSequencer().generation() > 0, "evolver: mutations happen while playing");
        expect (peak > 0.001 && peak <= 0.985, "knob changes and commands during playback: sound, no clipping");
    }
}

void nightmareSequenced()
{
    std::cout << "\n== Adversarial patches through the full sequencer (10 s each)\n";
    auto make = [] (std::initializer_list<std::pair<Param, double>> kv)
    {
        Patch p = basePatch();
        for (auto& [k, v] : kv) p[(size_t) k] = v;
        return p;
    };
    const double sq = 3, saw = 2;
    const std::vector<std::pair<juce::String, Patch>> list {
        { "everything max", make ({ { oscGain, 1 }, { masterGain, 1 }, { headroom, 0 }, { drive, 1 }, { reso, 18 }, { voiceCount, 3 }, { waveform, sq }, { gate, 2 },
                                    { verbMix, 1 }, { delayMix, 1 }, { delayFb, 0.85 }, { bpm, 300 }, { subdiv, 6 }, { ratchet, 1 }, { density, 1 } }) },
        { "no limiter", make ({ { oscGain, 1 }, { masterGain, 1 }, { headroom, 0 }, { drive, 1 }, { reso, 18 }, { voiceCount, 3 }, { waveform, sq }, { gate, 2 },
                                { verbMix, 1 }, { delayMix, 1 }, { delayFb, 0.85 }, { bpm, 300 }, { subdiv, 6 }, { limiterOn, 0 } }) },
        { "resonance sweep", make ({ { oscGain, 1 }, { masterGain, 1 }, { headroom, 0 }, { reso, 18 }, { cutoff, 120 }, { filterEnv, 1 }, { waveform, saw },
                                     { voiceCount, 3 }, { gate, 2 }, { accentEvery, 1 }, { accentAmt, 0.6 } }) },
        { "drift chaos", make ({ { oscGain, 1 }, { masterGain, 1 }, { headroom, 0 }, { evoMode, 3 }, { evoRate, 0.25 }, { evoDepth, 1 }, { evoTimbre, 1 },
                                 { driftRate, 1 }, { evoChord, 1 }, { evoPattern, 1 }, { evoTranspose, 1 }, { evoRange, 24 }, { delayMix, 0.8 }, { delayFb, 0.85 } }) },
    };
    for (const auto& [name, P] : list)
    {
        const auto r = play (P, 10.0, 48000, 480, false, 4.0);
        std::cout << "  " << name.paddedRight (' ', 16) << " peak " << juce::String (toDb (r.stats.peak), 2) << " dBFS\n";
        expect (r.stats.over == 0 && r.stats.peak <= 0.985, name + ": zero clipped samples, under the ceiling");
        expect (r.noteOns == r.noteOffs, name + ": MIDI balanced");
    }
}
} // namespace

int main (int argc, char** argv)
{
    if (argc < 2)
    {
        std::cout << "usage: BiggieTests <reference-dir> [wav-output-dir]\n";
        return 2;
    }
    const juce::File ref (juce::File::getCurrentWorkingDirectory().getChildFile (argv[1]));
    const juce::File wavDir = argc > 2 ? juce::File::getCurrentWorkingDirectory().getChildFile (argv[2]) : juce::File();

    std::cout << "== Note parity with the web sequencer (" << ref.getChildFile ("golden-notes.json").getFileName() << ")\n";
    const bool notesOk = tests::runSequencerParity (ref.getChildFile ("golden-notes.json"), false) == 0;
    expect (notesOk, "sequencer plays the web version's notes");

    levelParity (ref.getChildFile ("golden-levels.json"), wavDir);
    sequencedPlayback (wavDir);
    nightmareSequenced();
    transportTests();

    std::cout << "\n" << (checks - failures) << " passed, " << failures << " failed\n";
    return failures == 0 ? 0 : 1;
}
