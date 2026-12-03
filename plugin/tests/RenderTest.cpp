// Offline test for the sound engine: renders every preset (and every waveform) and checks
// the output is audible, finite, not clipping, and that notes change on the BPM grid.
// Writes WAV files to the given directory (default: ./render-test-output) so you can listen.

#include <juce_audio_formats/juce_audio_formats.h>
#include "ArpEngine.h"
#include "BiggieData.h"

#include <cmath>
#include <iostream>

using namespace biggie;

namespace
{
    struct Result
    {
        double peak = 0, rms = 0;
        bool finite = true;
        int noteOns = 0;
        std::vector<int> noteOnSamples;
    };

    Result render (ArpEngine& engine, const ArpSettings& s, const TransportInfo& t, double sr, double seconds,
                   juce::AudioBuffer<float>* out = nullptr, int blockSize = 512)
    {
        Result r;
        const int total = (int) (sr * seconds);
        std::vector<float> l ((size_t) blockSize), rr ((size_t) blockSize);
        std::vector<ArpEngine::NoteEvent> events;
        double sumSq = 0;
        TransportInfo tr = t;

        if (out) out->setSize (2, total);

        for (int pos = 0; pos < total; pos += blockSize)
        {
            const int n = std::min (blockSize, total - pos);
            events.clear();
            engine.process (l.data(), rr.data(), n, s, tr, events);
            tr.ppqAtBlockStart += n * (tr.bpm / 60.0) / sr;

            for (auto& e : events)
                if (e.noteOn) { ++r.noteOns; r.noteOnSamples.push_back (pos + e.sampleOffset); }

            for (int i = 0; i < n; ++i)
            {
                for (float v : { l[(size_t) i], rr[(size_t) i] })
                {
                    if (! std::isfinite (v)) r.finite = false;
                    r.peak = std::max (r.peak, (double) std::abs (v));
                    sumSq += (double) v * v;
                }
                if (out) { out->setSample (0, pos + i, l[(size_t) i]); out->setSample (1, pos + i, rr[(size_t) i]); }
            }
        }

        r.rms = std::sqrt (sumSq / (2.0 * total));
        return r;
    }

    ArpSettings fromPreset (const Preset& p)
    {
        ArpSettings s;
        s.bpm = p.bpm; s.subdivIndex = p.subdivIndex; s.throttleMin = p.throttleMin; s.throttleMax = p.throttleMax;
        s.chordIndex = p.chordIndex; s.waveform = p.waveformIndex; s.register1 = p.registers.front();
        s.register2 = p.registers.back(); s.noteMode = p.noteMode; s.envelope = p.envelope;
        s.masterGain = p.masterGain; s.oscGain = p.oscGain; s.epMin = p.epMin; s.epMax = p.epMax;
        return s;
    }

    void writeWav (const juce::File& f, const juce::AudioBuffer<float>& buf, double sr)
    {
        f.deleteFile();
        juce::WavAudioFormat wav;
        if (auto stream = std::unique_ptr<juce::OutputStream> (f.createOutputStream().release()))
        {
            auto opts = juce::AudioFormatWriterOptions{}.withSampleRate (sr).withNumChannels (2).withBitsPerSample (24);
            if (auto writer = wav.createWriterFor (stream, opts))
                writer->writeFromAudioSampleBuffer (buf, 0, buf.getNumSamples());
        }
    }
}

int main (int argc, char** argv)
{
    const juce::File outDir = argc > 1 ? juce::File::getCurrentWorkingDirectory().getChildFile (argv[1])
                                       : juce::File::getCurrentWorkingDirectory().getChildFile ("render-test-output");
    outDir.createDirectory();

    int failures = 0;
    auto check = [&] (bool ok, const juce::String& what)
    {
        std::cout << (ok ? "  PASS  " : "  FAIL  ") << what << "\n";
        if (! ok) ++failures;
    };

    const double sr = 48000.0;

    // 1. Every preset renders audible, finite, unclipped audio.
    for (const auto& p : presets())
    {
        ArpEngine engine;
        engine.setRandomSeed (1234);
        engine.prepare (sr);
        auto s = fromPreset (p);
        TransportInfo t { true, false, 0.0, s.bpm };
        juce::AudioBuffer<float> buf;
        const auto r = render (engine, s, t, sr, 8.0, &buf);

        std::cout << p.name << ": peak " << r.peak << ", rms " << r.rms << ", note-ons " << r.noteOns << "\n";
        check (r.finite, "finite output");
        check (r.peak > 0.01 && r.peak < 1.0, "audible and not clipping");
        check (r.noteOns >= 2, "produced notes");
        writeWav (outDir.getChildFile (juce::String (p.name).replace (" ", "_") + ".wav"), buf, sr);
    }

    // 2. Every waveform, with filter + resonance + detune + fade envelope.
    for (int w = 0; w < (int) waveformNames.size(); ++w)
    {
        ArpEngine engine;
        engine.setRandomSeed (99);
        engine.prepare (44100.0);
        ArpSettings s;
        s.waveform = w; s.filterFreq = 1200.0f; s.filterQ = 12.0f; s.detune = 25.0f; s.envelope = 1; s.attack = 0.05f;
        TransportInfo t { true, false, 0.0, 120.0 };
        juce::AudioBuffer<float> buf;
        const auto r = render (engine, s, t, 44100.0, 4.0, &buf);
        std::cout << waveformNames[(size_t) w] << ": peak " << r.peak << "\n";
        check (r.finite && r.peak > 0.01 && r.peak < 1.0, juce::String ("waveform ") + waveformNames[(size_t) w]);
        writeWav (outDir.getChildFile (juce::String ("waveform_") + waveformNames[(size_t) w] + ".wav"), buf, 44100.0);
    }

    // 3. Free-running timing: 120 BPM, 1/16 -> a tick every 0.125 s -> 2 note-ons per tick.
    {
        ArpEngine engine; engine.prepare (sr);
        ArpSettings s; s.epMax = 0; s.throttleMax = 0;
        TransportInfo t { true, false, 0.0, 120.0 };
        const auto r = render (engine, s, t, sr, 2.0);
        check (r.noteOns == 2 * 16, "free-run tick count at 120 BPM 1/16 (got " + juce::String (r.noteOns / 2) + " ticks)");
        const int spacing = r.noteOnSamples.size() > 3 ? r.noteOnSamples[2] - r.noteOnSamples[0] : 0;
        check (std::abs (spacing - 6000) <= 1, "free-run tick spacing 6000 samples (got " + juce::String (spacing) + ")");
    }

    // 4. Host-synced: start mid-beat, ticks must land on 1/16 grid positions.
    {
        ArpEngine engine; engine.prepare (sr);
        ArpSettings s; s.epMax = 0;
        TransportInfo t { true, true, 0.1, 120.0 }; // 0.1 quarter notes in
        const auto r = render (engine, s, t, sr, 1.0, nullptr, 256);
        // First tick fires immediately at start, next on grid at ppq 0.25 -> (0.25 - 0.1) beats = 0.075 s = 3600 samples.
        const int second = r.noteOnSamples.size() > 2 ? r.noteOnSamples[2] : -1;
        check (std::abs (second - 3600) <= 1, "grid sync lands on 1/16 (got sample " + juce::String (second) + ")");
    }

    // 5. Throttle: with thrMin = thrMax = 4, notes fire once every 4 ticks.
    {
        ArpEngine engine; engine.prepare (sr);
        ArpSettings s; s.throttleMin = 4; s.throttleMax = 4;
        TransportInfo t { true, false, 0.0, 120.0 };
        const auto r = render (engine, s, t, sr, 2.0);
        // 16 ticks: first fires, then every 4th -> ticks 0,4,8,12 = 4 note pairs
        check (r.noteOns == 8, "throttle fires every 4 ticks (got " + juce::String (r.noteOns / 2) + " note pairs)");
    }

    // 6. Stopping produces note-offs and silence.
    {
        ArpEngine engine; engine.prepare (sr);
        ArpSettings s;
        render (engine, s, { true, false, 0.0, 120.0 }, sr, 0.5);
        const auto r = render (engine, s, { false, false, 0.0, 120.0 }, sr, 0.5);
        check (! engine.isRunning() && r.peak < 0.25, "stops cleanly");
    }

    std::cout << (failures == 0 ? "\nALL TESTS PASSED\n" : "\nSOME TESTS FAILED\n");
    std::cout << "WAV files written to " << outDir.getFullPathName() << "\n";
    return failures == 0 ? 0 : 1;
}
