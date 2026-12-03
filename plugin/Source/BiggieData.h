#pragma once

// Static data and the parameter list, ported 1:1 from src/ArpSynth.jsx
// (branch claude/audio-signal-chain-optimize-9ckve6). Names match the web
// version's patch keys so presets, the UI and the tests line up.

#include <array>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

namespace biggie
{

// ---------------------------------------------------------------- chords
struct Chord { const char* name; std::vector<int> tones; std::vector<const char*> neighbours; };

inline const std::vector<Chord>& chords()
{
    static const std::vector<Chord> t {
        { "thirteenth", { 0, 4, 7, 11, 14, 17, 21 }, { "eleventh", "ninth", "dom13", "maj9", "kenny" } },
        { "seventh",    { 0, 4, 7, 11 },             { "ninth", "maj9", "major", "six9" } },
        { "ninth",      { 0, 4, 7, 11, 14 },         { "thirteenth", "eleventh", "maj9", "seventh", "add9" } },
        { "eleventh",   { 0, 4, 7, 11, 14, 17 },     { "thirteenth", "ninth", "quartal", "minor11" } },
        { "major",      { 0, 4, 7 },                 { "add9", "six9", "sus2", "maj9", "minor" } },
        { "minor",      { 0, 3, 7 },                 { "minor7", "minor9", "sus4", "phrygian", "major" } },
        { "diminished", { 0, 3, 6 },                 { "halfDim", "dim7", "minor" } },
        { "augmented",  { 0, 4, 8 },                 { "alt7", "lydian", "major" } },
        { "sus4",       { 0, 5, 7 },                 { "sus2", "quartal", "minor", "eleventh" } },
        { "sus2",       { 0, 2, 7 },                 { "sus4", "add9", "major", "mu" } },
        { "minor7",     { 0, 3, 7, 10 },             { "minor9", "minor11", "minor", "halfDim" } },
        { "minor9",     { 0, 3, 7, 10, 14 },         { "minor11", "minor13", "minor7", "mu" } },
        { "dom7",       { 0, 4, 7, 10 },             { "dom9", "dom13", "alt7", "seventh" } },
        { "maj9",       { 0, 4, 7, 11, 14 },         { "thirteenth", "six9", "lydian", "ninth" } },
        { "minor11",    { 0, 3, 7, 10, 14, 17 },     { "minor13", "minor9", "quartal", "eleventh" } },
        { "minor13",    { 0, 3, 7, 10, 14, 17, 21 }, { "minor11", "thirteenth", "minor9" } },
        { "dom9",       { 0, 4, 7, 10, 14 },         { "dom13", "dom7", "alt7", "ninth" } },
        { "dom13",      { 0, 4, 7, 10, 14, 21 },     { "dom9", "thirteenth", "alt7" } },
        { "alt7",       { 0, 4, 10, 13, 18 },        { "dom7", "augmented", "dom9", "lydian" } },
        { "lydian",     { 0, 4, 7, 11, 18 },         { "maj9", "augmented", "mu", "thirteenth" } },
        { "add9",       { 0, 2, 4, 7 },              { "six9", "sus2", "major", "mu" } },
        { "six9",       { 0, 4, 7, 9, 14 },          { "add9", "maj9", "major", "kenny" } },
        { "halfDim",    { 0, 3, 6, 10 },             { "dim7", "minor7", "diminished" } },
        { "dim7",       { 0, 3, 6, 9 },              { "halfDim", "diminished", "alt7" } },
        { "quartal",    { 0, 5, 10, 15, 20 },        { "eleventh", "sus4", "minor11", "kenny" } },
        { "mu",         { 0, 2, 4, 7, 11 },          { "add9", "maj9", "lydian", "sus2" } },
        { "phrygian",   { 0, 1, 5, 8, 10 },          { "minor", "minor7", "halfDim" } },
        { "kenny",      { 0, 7, 11, 16, 21 },        { "quartal", "thirteenth", "six9" } },
    };
    return t;
}

struct Scale { const char* name; std::vector<int> degrees; };

inline const std::vector<Scale>& scales()
{
    static const std::vector<Scale> t {
        { "chromatic",  { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 } },
        { "major",      { 0, 2, 4, 5, 7, 9, 11 } },
        { "minor",      { 0, 2, 3, 5, 7, 8, 10 } },
        { "dorian",     { 0, 2, 3, 5, 7, 9, 10 } },
        { "lydian",     { 0, 2, 4, 6, 7, 9, 11 } },
        { "mixolydian", { 0, 2, 4, 5, 7, 9, 10 } },
        { "phrygian",   { 0, 1, 3, 5, 7, 8, 10 } },
        { "wholeTone",  { 0, 2, 4, 6, 8, 10 } },
        { "pentatonic", { 0, 2, 4, 7, 9 } },
        { "blues",      { 0, 3, 5, 6, 7, 10 } },
        { "harmMinor",  { 0, 2, 3, 5, 7, 8, 11 } },
    };
    return t;
}

inline const std::vector<std::string> waveformNames { "sine", "triangle", "sawtooth", "square" };
// GAIN STAGING #1: per-waveform trim for roughly equal loudness.
inline constexpr std::array<double, 4> waveTrim { 1.0, 0.86, 0.52, 0.38 };

inline const std::vector<std::string> subdivNames { "1/4", "1/4T", "1/8", "1/8T", "1/16", "1/16T", "1/32" };
inline constexpr std::array<double, 7> subdivValues { 1, 1.5, 2, 3, 4, 6, 8 };

inline const std::vector<std::string> patternNames {
    "up", "down", "upDown", "downUp", "upDownX", "converge", "diverge", "pinky", "thumb", "shuffle", "walk", "random" };
enum PatternId { pUp, pDown, pUpDown, pDownUp, pUpDownX, pConverge, pDiverge, pPinky, pThumb, pShuffle, pWalk, pRandom };

inline const std::vector<std::string> octOrderNames { "up", "down", "alt", "spiral" };
enum OctOrderId { ooUp, ooDown, ooAlt, ooSpiral };

inline const std::vector<std::string> delayDivNames { "1/4", "1/8D", "1/8", "1/8T", "1/16" };
inline constexpr std::array<double, 5> delayDivValues { 1.0, 0.75, 0.5, 1.0 / 3.0, 0.25 };

inline const std::vector<std::string> evoModeNames { "off", "drift", "mutate", "both" };
inline const std::vector<std::string> onOff { "off", "on" };

inline const char* const noteNames[12] { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };

// ---------------------------------------------------------------- parameters
enum Param : int
{
    play, hostSync,
    bpm, subdiv, swing, throttleMin, throttleMax,
    pattern, octOrder, octaves, rotate, voiceOffset, steps, poly, lenMin, lenMax,
    gate, density, ratchet, accentEvery, accentAmt,
    chord, root, scale, voiceCount, oct1, oct2, oct3,
    evoMode, evoRate, evoDepth, evoChord, evoPattern, evoTranspose, evoRange, evoTimbre, driftRate,
    humanTime, humanVel, evoSeed,
    waveform, unison, detune, attack, decay, sustain, release,
    cutoff, reso, filterEnv, filterDecay, lowCut,
    delayMix, delayDiv, delayFb, delayDamp, verbMix, verbSize, verbDecay, verbTone,
    oscGain, drive, headroom, masterGain, spread, pan, limiterOn,
    NumParams
};

enum class Kind { number, choice, toggle };

struct ParamSpec
{
    Param param;
    const char* id;    // also the web version's patch key
    const char* name;  // shown in the DAW
    Kind kind;
    double min, max, step, def;
    const std::vector<std::string>* choices = nullptr;
    const char* unit = "";
    double skewCentre = 0.0; // for DAW automation only; 0 = linear
};

inline const std::vector<ParamSpec>& paramSpecs()
{
    using K = Kind;
    static const std::vector<ParamSpec> t {
        { play,         "play",         "Play",            K::toggle, 0, 1, 1, 0 },
        { hostSync,     "hostSync",     "Follow DAW",      K::toggle, 0, 1, 1, 1 },
        { bpm,          "bpm",          "BPM",             K::number, 20, 300, 1, 75, nullptr, "bpm" },
        { subdiv,       "subdiv",       "Subdivision",     K::choice, 0, 6, 1, 4, &subdivNames },
        { swing,        "swing",        "Swing",           K::number, 0, 0.75, 0.01, 0 },
        { throttleMin,  "throttleMin",  "Throttle Min",    K::number, 0, 100, 1, 0 },
        { throttleMax,  "throttleMax",  "Throttle Max",    K::number, 0, 100, 1, 0 },
        { pattern,      "pattern",      "Pattern",         K::choice, 0, 11, 1, 0, &patternNames },
        { octOrder,     "octOrder",     "Octave Order",    K::choice, 0, 3, 1, 0, &octOrderNames },
        { octaves,      "octaves",      "Octaves",         K::number, 1, 4, 1, 1 },
        { rotate,       "rotate",       "Rotate",          K::number, 0, 16, 1, 0 },
        { voiceOffset,  "voiceOffset",  "Voice Offset",    K::number, 0, 8, 1, 0 },
        { steps,        "steps",        "Steps",           K::number, 0, 32, 1, 0 },
        { poly,         "poly",         "Polymeter",       K::number, -4, 8, 1, 0 },
        { lenMin,       "lenMin",       "Length Min",      K::number, 0, 16, 1, 0 },
        { lenMax,       "lenMax",       "Length Max",      K::number, 0, 16, 1, 0 },
        { gate,         "gate",         "Gate",            K::number, 0.05, 2, 0.01, 0.9 },
        { density,      "density",      "Density",         K::number, 0, 1, 0.01, 1 },
        { ratchet,      "ratchet",      "Ratchet",         K::number, 0, 1, 0.01, 0 },
        { accentEvery,  "accentEvery",  "Accent Every",    K::number, 0, 16, 1, 4 },
        { accentAmt,    "accentAmt",    "Accent Amount",   K::number, 0, 0.38, 0.01, 0.3 },
        { chord,        "chord",        "Chord",           K::choice, 0, 27, 1, 0 },
        { root,         "root",         "Root",            K::number, 0, 11, 1, 0 },
        { scale,        "scale",        "Scale",           K::choice, 0, 10, 1, 1 },
        { voiceCount,   "voiceCount",   "Voices",          K::number, 1, 3, 1, 2 },
        { oct1,         "oct1",         "V1 Octave",       K::number, 24, 84, 12, 48 },
        { oct2,         "oct2",         "V2 Octave",       K::number, 24, 84, 12, 60 },
        { oct3,         "oct3",         "V3 Octave",       K::number, 24, 84, 12, 36 },
        { evoMode,      "evoMode",      "Evolve Mode",     K::choice, 0, 3, 1, 0, &evoModeNames },
        { evoRate,      "evoRate",      "Evolve Rate",     K::number, 1, 32, 1, 4, nullptr, "bars" },
        { evoDepth,     "evoDepth",     "Evolve Depth",    K::number, 0, 1, 0.01, 0.35 },
        { evoChord,     "evoChord",     "Evolve Chord",    K::number, 0, 1, 0.01, 0.3 },
        { evoPattern,   "evoPattern",   "Evolve Pattern",  K::number, 0, 1, 0.01, 0.3 },
        { evoTranspose, "evoTranspose", "Evolve Transpose",K::number, 0, 1, 0.01, 0.2 },
        { evoRange,     "evoRange",     "Evolve Range",    K::number, 0, 24, 1, 7, nullptr, "st" },
        { evoTimbre,    "evoTimbre",    "Drift Timbre",    K::number, 0, 1, 0.01, 0.3 },
        { driftRate,    "driftRate",    "Drift Rate",      K::number, 0.5, 60, 0.5, 8, nullptr, "s", 8 },
        { humanTime,    "humanTime",    "Humanize Time",   K::number, 0, 40, 1, 0, nullptr, "ms" },
        { humanVel,     "humanVel",     "Humanize Vel",    K::number, 0, 1, 0.01, 0.1 },
        { evoSeed,      "evoSeed",      "Seed",            K::number, 1, 99999, 1, 1234 },
        { waveform,     "waveform",     "Waveform",        K::choice, 0, 3, 1, 0, &waveformNames },
        { unison,       "unison",       "Unison",          K::toggle, 0, 1, 1, 1 },
        { detune,       "detune",       "Detune",          K::number, 0, 50, 1, 6, nullptr, "ct" },
        { attack,       "attack",       "Attack",          K::number, 0.0015, 1.5, 0.001, 0.01, nullptr, "s", 0.2 },
        { decay,        "decay",        "Decay",           K::number, 0.005, 2, 0.005, 0.12, nullptr, "s", 0.3 },
        { sustain,      "sustain",      "Sustain",         K::number, 0, 1, 0.01, 0.7 },
        { release,      "release",      "Release",         K::number, 0.01, 3, 0.01, 0.18, nullptr, "s", 0.5 },
        { cutoff,       "cutoff",       "Cutoff",          K::number, 80, 20000, 20, 16000, nullptr, "Hz", 1500 },
        { reso,         "reso",         "Resonance",       K::number, 0.1, 18, 0.1, 0.7 },
        { filterEnv,    "filterEnv",    "Filter Env Amt",  K::number, 0, 1, 0.01, 0 },
        { filterDecay,  "filterDecay",  "Filter Env Decay",K::number, 0.02, 2, 0.01, 0.2, nullptr, "s", 0.3 },
        { lowCut,       "lowCut",       "Low Cut",         K::number, 10, 400, 5, 30, nullptr, "Hz", 80 },
        { delayMix,     "delayMix",     "Delay",           K::number, 0, 1, 0.01, 0 },
        { delayDiv,     "delayDiv",     "Delay Time",      K::choice, 0, 4, 1, 2, &delayDivNames },
        { delayFb,      "delayFb",      "Delay Feedback",  K::number, 0, 0.85, 0.01, 0.3 },
        { delayDamp,    "delayDamp",    "Delay Damp",      K::number, 300, 18000, 100, 4000, nullptr, "Hz", 3000 },
        { verbMix,      "verbMix",      "Reverb",          K::number, 0, 1, 0.01, 0 },
        { verbSize,     "verbSize",     "Reverb Size",     K::number, 0.2, 8, 0.1, 2.2, nullptr, "s" },
        { verbDecay,    "verbDecay",    "Reverb Decay",    K::number, 0.5, 6, 0.1, 2.5 },
        { verbTone,     "verbTone",     "Reverb Tone",     K::number, 0.03, 1, 0.01, 0.35 },
        { oscGain,      "oscGain",      "Osc Gain",        K::number, 0, 1, 0.01, 0.45 },
        { drive,        "drive",        "Drive",           K::number, 0, 1, 0.01, 0 },
        { headroom,     "headroom",     "Headroom",        K::number, -24, 0, 0.5, -3, nullptr, "dB" },
        { masterGain,   "masterGain",   "Master",          K::number, 0, 1, 0.01, 0.7 },
        { spread,       "spread",       "Spread",          K::number, 0, 1, 0.01, 0.35 },
        { pan,          "pan",          "Pan",             K::number, -1, 1, 0.01, 0 },
        { limiterOn,    "limiterOn",    "Limiter",         K::toggle, 0, 1, 1, 1 },
    };
    return t;
}

inline const std::vector<std::string>& chordNames()
{
    static const std::vector<std::string> n = [] { std::vector<std::string> v; for (auto& c : chords()) v.push_back (c.name); return v; }();
    return n;
}

inline const std::vector<std::string>& scaleNames()
{
    static const std::vector<std::string> n = [] { std::vector<std::string> v; for (auto& s : scales()) v.push_back (s.name); return v; }();
    return n;
}

inline const std::vector<std::string>* choicesFor (const ParamSpec& s)
{
    if (s.param == chord) return &chordNames();
    if (s.param == scale) return &scaleNames();
    return s.choices;
}

inline int indexOf (const std::vector<std::string>& names, const char* name)
{
    for (size_t i = 0; i < names.size(); ++i)
        if (names[i] == name) return (int) i;
    return 0;
}

inline int chordIndex (const char* name) { return indexOf (chordNames(), name); }

// A full patch: one value per parameter, choices stored as indices.
using Patch = std::array<double, NumParams>;

inline Patch basePatch()
{
    Patch p {};
    for (auto& s : paramSpecs())
        p[(size_t) s.param] = s.def;
    return p;
}

// ---------------------------------------------------------------- presets
struct Preset
{
    const char* name;
    const char* price;
    std::vector<int> registers;
    std::vector<std::pair<Param, double>> overrides;
};

inline const std::vector<Preset>& presets()
{
    auto pat = [] (const char* n) { return (double) indexOf (patternNames, n); };
    auto oo  = [] (const char* n) { return (double) indexOf (octOrderNames, n); };
    auto ev  = [] (const char* n) { return (double) indexOf (evoModeNames, n); };
    auto wf  = [] (const char* n) { return (double) indexOf (waveformNames, n); };
    auto dd  = [] (const char* n) { return (double) indexOf (delayDivNames, n); };
    auto ch  = [] (const char* n) { return (double) chordIndex (n); };
    auto sc  = [] (const char* n) { return (double) indexOf (scaleNames(), n); };

    static const std::vector<Preset> t {
        { "Slow Arp", "0.99", { 36, 48, 60 }, { { throttleMin, 60 }, { throttleMax, 72 }, { pattern, pat ("random") }, { gate, 1.4 }, { attack, 0.9 }, { decay, 0.4 }, { sustain, 0.85 }, { release, 1.6 }, { cutoff, 5000 }, { verbMix, 0.3 }, { verbSize, 4 } } },
        { "Slow Arp II", "1.29", { 36, 48, 60 }, { { throttleMin, 30 }, { throttleMax, 36 }, { pattern, pat ("random") }, { gate, 1.2 }, { attack, 0.7 }, { decay, 0.4 }, { sustain, 0.8 }, { release, 1.2 }, { cutoff, 6000 }, { verbMix, 0.28 }, { verbSize, 3.5 } } },
        { "Slow Arp III", "1.49", { 36, 48, 60, 72 }, { { throttleMin, 30 }, { throttleMax, 36 }, { pattern, pat ("converge") }, { gate, 1.1 }, { attack, 0.5 }, { release, 1.0 }, { cutoff, 7000 }, { verbMix, 0.25 }, { delayMix, 0.18 }, { evoMode, ev ("drift") }, { evoTimbre, 0.4 } } },
        { "Slow Arp IV", "1.69", { 36, 48, 60, 72 }, { { throttleMin, 25 }, { throttleMax, 30 }, { pattern, pat ("diverge") }, { octaves, 2 }, { gate, 1.0 }, { attack, 0.4 }, { release, 0.9 }, { cutoff, 8000 }, { verbMix, 0.3 }, { evoMode, ev ("both") }, { evoRate, 8 }, { evoTimbre, 0.35 }, { evoChord, 0.25 } } },
        { "Fast Arp", "2.19", { 36, 48, 60, 72 }, { { pattern, pat ("upDown") }, { octaves, 2 }, { lenMin, 3 }, { lenMax, 7 }, { gate, 0.55 }, { attack, 0.004 }, { decay, 0.09 }, { sustain, 0.4 }, { release, 0.1 }, { cutoff, 9000 }, { reso, 3 }, { filterEnv, 0.35 }, { delayMix, 0.22 }, { verbMix, 0.15 } } },
        { "Fast Arp II", "2.49", { 36, 48, 60, 72 }, { { pattern, pat ("pinky") }, { octaves, 2 }, { lenMin, 3 }, { lenMax, 7 }, { gate, 0.5 }, { attack, 0.003 }, { decay, 0.08 }, { sustain, 0.35 }, { release, 0.09 }, { cutoff, 10000 }, { reso, 4 }, { filterEnv, 0.45 }, { ratchet, 0.15 }, { delayMix, 0.25 }, { evoMode, ev ("mutate") }, { evoRate, 4 }, { evoPattern, 0.5 } } },
        { "Super Fast", "2.99", { 36, 48, 60, 72 }, { { bpm, 150 }, { pattern, pat ("up") }, { octaves, 3 }, { octOrder, oo ("spiral") }, { gate, 0.45 }, { attack, 0.002 }, { decay, 0.06 }, { sustain, 0.25 }, { release, 0.07 }, { cutoff, 12000 }, { reso, 5 }, { filterEnv, 0.5 }, { delayMix, 0.2 }, { drive, 0.12 } } },
        { "Polymeter", "3.49", { 36, 48, 60 }, { { bpm, 96 }, { voiceCount, 3 }, { pattern, pat ("upDown") }, { octaves, 2 }, { poly, 2 }, { lenMin, 5 }, { lenMax, 9 }, { gate, 0.7 }, { waveform, wf ("triangle") }, { cutoff, 7000 }, { reso, 2 }, { delayMix, 0.25 }, { delayDiv, dd ("1/8D") }, { verbMix, 0.25 }, { evoMode, ev ("both") }, { evoRate, 8 }, { evoDepth, 0.4 } } },
        { "Evolver", "3.99", { 36, 48, 60 }, { { bpm, 84 }, { chord, ch ("minor11") }, { scale, sc ("dorian") }, { voiceCount, 3 }, { pattern, pat ("walk") }, { octaves, 2 }, { octOrder, oo ("alt") }, { gate, 0.85 }, { density, 0.85 }, { ratchet, 0.1 }, { waveform, wf ("triangle") }, { detune, 9 }, { cutoff, 6000 }, { reso, 3.5 }, { filterEnv, 0.3 }, { delayMix, 0.3 }, { delayDiv, dd ("1/8T") }, { verbMix, 0.35 }, { verbSize, 3.5 }, { drive, 0.1 }, { evoMode, ev ("both") }, { evoRate, 2 }, { evoDepth, 0.6 }, { evoChord, 0.55 }, { evoPattern, 0.5 }, { evoTranspose, 0.35 }, { evoTimbre, 0.5 }, { humanTime, 6 }, { humanVel, 0.18 } } },
        { "Biggie Bass", "4.99", { 24, 36, 48 }, { { bpm, 110 }, { chord, ch ("minor9") }, { voiceCount, 2 }, { pattern, pat ("thumb") }, { octaves, 1 }, { gate, 0.6 }, { waveform, wf ("sawtooth") }, { detune, 12 }, { cutoff, 1800 }, { reso, 7 }, { filterEnv, 0.6 }, { filterDecay, 0.14 }, { lowCut, 24 }, { attack, 0.002 }, { decay, 0.1 }, { sustain, 0.3 }, { release, 0.08 }, { drive, 0.35 }, { delayMix, 0.12 }, { spread, 0.2 }, { evoMode, ev ("mutate") }, { evoRate, 8 }, { evoPattern, 0.4 } } },
    };
    return t;
}

} // namespace biggie
