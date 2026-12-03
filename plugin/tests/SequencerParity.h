#pragma once

// Checks the C++ sequencer against notes recorded from the web version's own
// scheduler code (tests/reference/golden-notes.json, made by make-golden.mjs).

#include <juce_core/juce_core.h>
#include "Sequencer.h"

namespace biggie::tests
{

inline Patch patchFromJson (const juce::var& obj)
{
    Patch p = basePatch();
    for (const auto& spec : paramSpecs())
    {
        const juce::var v = obj[juce::Identifier (spec.id)];
        if (v.isVoid())
            continue;

        if (spec.param == subdiv)
        {
            const double val = (double) v;
            for (size_t i = 0; i < subdivValues.size(); ++i)
                if (std::abs (subdivValues[i] - val) < 1e-9)
                    p[(size_t) spec.param] = (double) i;
        }
        else if (spec.kind == Kind::choice)
        {
            p[(size_t) spec.param] = (double) indexOf (*choicesFor (spec), v.toString().toRawUTF8());
        }
        else if (spec.kind == Kind::toggle)
        {
            p[(size_t) spec.param] = (bool) v ? 1.0 : 0.0;
        }
        else
        {
            p[(size_t) spec.param] = (double) v;
        }
    }
    return p;
}

struct ParityNote { double time; int pitch; double dur; double vel; int voice; bool accent; };

// Drives the sequencer exactly like the browser does: setInterval(scheduler, 25),
// booking every step that starts within the next 120 ms.
inline std::vector<ParityNote> runLikeBrowser (const Patch& P, double seconds)
{
    Sequencer seq;
    std::vector<ParityNote> notes;
    seq.start (P, 0.0);

    double next = 0.08;
    int64_t step = 0;

    for (double now = 0; now <= seconds; now += 0.025)
    {
        const int mode = (int) P[evoMode];
        if (mode == 1 || mode == 3)
            seq.advanceDrift (P, now);
        const Patch pe = seq.effective (P);

        const double beat = 60.0 / std::max (1.0, pe[bpm]);
        const double sub = subdivValues[(size_t) pe[subdiv]];
        const double stepDur = beat / sub;
        const double sw = clampd (pe[swing], 0, 0.75) * 0.5;

        if (next < now - 0.25) next = now + 0.02;

        int guard = 0;
        while (next < now + 0.12 && guard++ < 64)
        {
            const double t = next;
            seq.step (step, step, t, stepDur, pe, [&] (const NoteRequest& r)
            {
                notes.push_back ({ r.time, r.pitch, r.dur, r.velocity, r.voice, r.accent });
            });
            next = t + stepDur * (step % 2 == 0 ? 1 + sw : 1 - sw);
            ++step;
        }
    }

    std::vector<ParityNote> out;
    for (auto& n : notes)
        if (n.time < seconds)
            out.push_back (n);
    return out;
}

inline int runSequencerParity (const juce::File& goldenFile, bool verbose)
{
    const auto json = juce::JSON::parse (goldenFile);
    const auto* scenarios = json["scenarios"].getArray();
    if (scenarios == nullptr)
    {
        std::cout << "  FAIL  could not read " << goldenFile.getFullPathName() << "\n";
        return 1;
    }

    int failures = 0, totalNotes = 0;

    for (const auto& sc : *scenarios)
    {
        const auto name = sc["name"].toString();
        const Patch P = patchFromJson (sc["patch"]);
        const double seconds = (double) sc["seconds"];
        const auto* expected = sc["notes"].getArray();
        const auto got = runLikeBrowser (P, seconds);

        juce::String problem;
        if ((int) got.size() != expected->size())
            problem << "note count " << (int) got.size() << " vs web " << expected->size() << "; ";

        const int n = juce::jmin ((int) got.size(), expected->size());
        for (int i = 0; i < n && problem.isEmpty(); ++i)
        {
            const auto& e = *(*expected)[i].getArray();
            const auto& g = got[(size_t) i];
            const bool same = std::abs (g.time - (double) e[0]) < 1e-6
                           && g.pitch == (int) e[1]
                           && std::abs (g.dur - (double) e[2]) < 1e-6
                           && std::abs (g.vel - (double) e[3]) < 1e-6
                           && g.voice == (int) e[4]
                           && (g.accent ? 1 : 0) == (int) e[5];
            if (! same)
                problem << "first difference at note " << i << ": got t=" << g.time << " p=" << g.pitch
                        << " d=" << g.dur << " v=" << g.vel << " voice=" << g.voice << " acc=" << (int) g.accent
                        << ", web t=" << (double) e[0] << " p=" << (int) e[1] << " d=" << (double) e[2]
                        << " v=" << (double) e[3] << " voice=" << (int) e[4] << " acc=" << (int) e[5];
        }

        totalNotes += expected->size();
        if (problem.isNotEmpty())
        {
            ++failures;
            std::cout << "  FAIL  " << name << ": " << problem << "\n";
        }
        else if (verbose)
        {
            std::cout << "  PASS  " << name << " (" << expected->size() << " notes identical)\n";
        }
    }

    std::cout << "  " << (scenarios->size() - failures) << "/" << scenarios->size()
              << " scenarios match the web version note-for-note (" << totalNotes << " notes)\n";
    return failures;
}

} // namespace biggie::tests
