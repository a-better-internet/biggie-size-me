#pragma once

// Static musical data ported 1:1 from the web version (index.html).

#include <array>
#include <vector>

namespace biggie
{

struct Chord
{
    const char* name;
    std::vector<int> intervals;
};

inline const std::vector<Chord>& chords()
{
    static const std::vector<Chord> table {
        { "thirteenth", { 0, 4, 7, 11, 14, 17, 21 } },
        { "seventh",    { 0, 4, 7, 11 } },
        { "ninth",      { 0, 4, 7, 11, 14 } },
        { "eleventh",   { 0, 4, 7, 11, 14, 17 } },
        { "major",      { 0, 4, 7 } },
        { "minor",      { 0, 3, 7 } },
        { "diminished", { 0, 3, 6 } },
        { "augmented",  { 0, 4, 8 } },
        { "sus4",       { 0, 5, 7 } },
        { "sus2",       { 0, 2, 7 } },
        { "minor7",     { 0, 3, 7, 10 } },
        { "minor9",     { 0, 3, 7, 10, 14 } },
        { "dom7",       { 0, 4, 7, 10 } },
        { "maj9",       { 0, 4, 7, 11, 14 } },
    };
    return table;
}

inline constexpr std::array<const char*, 4> waveformNames { "sine", "triangle", "sawtooth", "square" };

struct Subdivision
{
    const char* name;
    int perBeat; // ticks per quarter note
};

inline constexpr std::array<Subdivision, 5> subdivisions { {
    { "1/4", 1 }, { "1/8", 2 }, { "1/8T", 3 }, { "1/16", 4 }, { "1/32", 8 },
} };

inline constexpr std::array<const char*, 2> noteModeNames { "sequential", "random" };
inline constexpr std::array<const char*, 2> envelopeNames { "instant", "fade" };

struct Preset
{
    const char* name;
    const char* price;
    int bpm;
    int subdivIndex; // index into subdivisions
    int throttleMin, throttleMax;
    int chordIndex;
    int waveformIndex;
    std::vector<int> registers;
    int noteMode; // 0 sequential, 1 random
    int envelope; // 0 instant, 1 fade
    float masterGain, oscGain;
    int epMin, epMax;
};

// All web presets use subdiv 4 (= "1/16", index 3), chord "thirteenth" (0) and waveform "sine" (0).
inline const std::vector<Preset>& presets()
{
    static const std::vector<Preset> table {
        { "Slow Arp",     "0.99", 75,  3, 60, 72, 0, 0, { 36, 48, 60 },     1, 1, 0.25f, 0.2f, 0, 0 },
        { "Slow Arp II",  "1.29", 75,  3, 30, 36, 0, 0, { 36, 48, 60 },     1, 1, 0.25f, 0.2f, 0, 0 },
        { "Slow Arp III", "1.49", 75,  3, 30, 36, 0, 0, { 36, 48, 60, 72 }, 1, 1, 0.25f, 0.2f, 0, 0 },
        { "Slow Arp IV",  "1.69", 75,  3, 25, 30, 0, 0, { 36, 48, 60, 72 }, 1, 1, 0.25f, 0.2f, 0, 0 },
        { "Fast Arp",     "2.19", 75,  3, 0,  0,  0, 0, { 36, 48, 60, 72 }, 0, 0, 0.25f, 0.2f, 3, 7 },
        { "Fast Arp II",  "2.49", 75,  3, 0,  0,  0, 0, { 36, 48, 60, 72 }, 0, 0, 0.25f, 0.2f, 3, 7 },
        { "Super Fast",   "2.99", 150, 3, 0,  0,  0, 0, { 36, 48, 60, 72 }, 0, 0, 0.25f, 0.2f, 0, 0 },
    };
    return table;
}

} // namespace biggie
