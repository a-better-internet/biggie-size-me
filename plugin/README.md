# Biggie Size Meal: plugin version

This folder turns the full Biggie Size Meal instrument into a real plugin. The source is the
React/Web Audio version, `src/ArpSynth.jsx` on branch `claude/audio-signal-chain-optimize-9ckve6`.
It includes the evolving arpeggiator, polymeter, harmony, evolution, the filter, Space (delay +
reverb) and the clip-proof output stage.

| Format | Where it works |
|---|---|
| **Audio Unit** (`.component`) | Logic Pro, GarageBand, MainStage, plus most other Mac DAWs |
| **VST3** (`.vst3`) | Ableton Live, Cubase, Reaper, Bitwig, FL Studio, Studio One… |
| **Standalone app** (`.app`) | No DAW needed |

The Mac builds are **universal** (Apple Silicon + Intel) and need macOS 11 or newer.

## What's in it

Everything the web version has, with the same panel layout:

- **Header:** elapsed time, PLAYING/STOPPED, and the evolution readout (GEN · chord · transpose).
- **Scope + metering:** auto-zooming scope, peak/RMS meter, limiter gain reduction, CLIP/SAFE LED.
- **Notes:** note trail, plus the current note and sequence length of each voice.
- **Transport:** PLAY/STOP and **Follow DAW** (more below).
- **Value Menu:** all 10 presets, Slow Arp … Biggie Bass. Each order rolls random registers and a new seed.
- **Tempo:** BPM, 7 subdivisions, swing, throttle min/max.
- **Arpeggiator:**
  - 12 patterns, octave order, octaves, rotate, voice offset.
  - Steps (AUTO), polymeter, length min/max.
  - Gate, density, ratchet, accent every / amount.
- **Harmony:** 28 chords, root, 11 scales, 1–3 voices, octave per voice.
- **Evolve:**
  - off / drift / mutate / both, rate, depth.
  - Chord / pattern / transpose / range mutations.
  - Timbre drift, drift rate, humanize time/velocity.
  - RESEED, RESET EVO.
- **Oscillators:** waveform, unison, detune, ADSR.
- **Filter:** cutoff, resonance (with level compensation), envelope amount and decay, low cut.
- **Space:**
  - Tempo-synced delay: 5 divisions, feedback, damping.
  - Reverb: size, decay, tone.
- **Output:** osc gain, drive, headroom, master, spread, pan, limiter on/off. The ceiling is always on.
- **MIDI REC:** records the arp with real velocity, gate length and ratchets, and exports a `.mid`.

The signal chain is the web version's, stage for stage:

```
per note : unison osc pair -> lowpass (+ envelope, accent) -> ADSR gain
per voice: pan (centre +/- spread) -> voice gain                         (x3)
bus      : low cut -> drive (tanh, 4x oversampled) -> dry / tempo delay / reverb
           -> headroom trim (sqrt(N) voices, drive) -> master -> limiter -> ceiling
```

Additions for DAW use:

- **Follow DAW** is on by default. The arp plays whenever the DAW's transport plays, locked to
  its tempo and beat grid (swing included), and it picks up correctly after loops and jumps.
- **PLAY** still runs it on its own clock, as in the web version.
- **MIDI out:** the notes also go out live as MIDI, with voices 1–3 on channels 1–3, so the arp
  can drive other instruments.
- **Automation:** all 67 controls are automatable parameters and are saved with the project.
- **Programs:** the Value Menu shows up as the host's program list.
- **Knobs:** double-click a knob to reset it.
- **Safe project loading:** opening a project never starts playback by itself.

Deliberate differences:

- **Stop:** the web version fades the whole output out in 60 ms. The plugin sends note-offs,
  lets the notes release, and lets delay and reverb tails ring out, as a DAW instrument should.
- **Spacebar** toggles PLAY only in the standalone app. In a DAW the spacebar belongs to the DAW.

## How closely it matches the web version

`tests/EngineTest.cpp` checks this on every build:

- **Notes, exactly.** Every random choice the web version makes uses the same seeded generator
  in the same order. That covers pattern building, mutation, drift, density, ratchets, humanize
  and throttle. In 65 recorded scenarios (36,730 notes: every preset, every pattern × octave
  order, swing, polymeter, throttle, every evolution mode) the plugin plays the same pitch, voice,
  time, length and velocity for every note. The reference is `tests/reference/golden-notes.json`,
  recorded from the web code itself by `tests/reference/make-golden.mjs`.
- **Loudness.** `tests/reference/make-levels.mjs` renders 40 scenarios through the web version's
  own audio graph in Chromium. The scenarios are every waveform, filter, drive, delay, reverb,
  every preset, and the adversarial "nightmare" patches from the web test suite. The plugin plays
  the same notes and is compared window by window:

  | Case | Overall level vs Chromium | Per 250 ms window |
  |---|---|---|
  | Normal patches | within 0.75 dB (most within 0.3 dB) | within 1.5 dB |
  | Limiter driven flat out (2 adversarial patches) | ~1 dB louder | within 2.5 dB |

  The second row comes from the limiter: the plugin copies the browser compressor's settings
  (threshold, ratio, attack, release, lookahead, makeup gain) but not Chromium's exact
  adaptive-release algorithm.
- **Never clips.**
  - Every preset and every adversarial patch stays under the 0.98 ceiling, with zero clipped
    samples, with the limiter on and off.
  - The same holds at 44.1–192 kHz and at any block size, including 1 sample and blocks larger
    than the host announced.

`tests/HostTest.cpp` then loads the built VST3 the way a DAW does. It checks:

- the parameters exist
- playback, and silence before PLAY
- notes land exactly on the DAW's 1/16 grid
- MIDI note-ons and note-offs balance
- presets work as programs
- saved state restores, with PLAY off

## Getting the Mac build without a Mac toolchain

GitHub builds it for you. Every push that touches `plugin/` runs
[`.github/workflows/build-macos.yml`](../.github/workflows/build-macos.yml) on a macOS machine. It:

1. builds the plugin window (`ui/`) and the AU, VST3 and app as universal binaries
2. runs the engine tests and the VST3 host test
3. runs Apple's Audio Unit validator (`auval -strict`)
4. uploads **`BiggieSizeMeal-macOS`**: an installer `.pkg`, a `.zip`, and
   [`INSTALL-mac.txt`](INSTALL-mac.txt). WAV renders of every preset come as a separate artifact.

To download it: GitHub → **Actions** tab → latest "Build macOS plugin" run → **Artifacts**. You can also
start a build manually from that page ("Run workflow").

## Code layout

```
plugin/
  CMakeLists.txt            JUCE 9 project (downloads JUCE automatically)
  Source/BiggieData.h       chords, scales, patterns, the 67 parameters, presets (from ArpSynth.jsx)
  Source/Sequencer.*        arpeggiator, polymeter, evolution: a line-for-line port, same RNG order
  Source/Dsp.h              Web Audio behaviour: biquads, oscillators, smoothing, limiter, curves
  Source/BiggieEngine.*     notes, voices and the bus chain; scheduling, DAW sync, MIDI events
  Source/PluginProcessor.*  parameters, transport, MIDI out, presets, reverb IR, MIDI recorder
  Source/PluginEditor.*     native web view window + JS <-> C++ bridge
  ui/src/App.jsx            the panel: the web version's own React components, wired to the plugin
  ui/index.html             built from ui/src (npm run build); compiled into the plugin
  tests/EngineTest.cpp      note parity, level parity, clip safety, transport
  tests/HostTest.cpp        loads the built VST3 like a DAW
  tests/reference/          the recordings from the web version, and the scripts that made them
```

## Building locally on a Mac

Needs Xcode (or the Command Line Tools) and CMake 3.22+ (`brew install cmake`).

```bash
cmake -S plugin -B build -DCMAKE_BUILD_TYPE=Release -DBIGGIE_COPY_AFTER_BUILD=ON
cmake --build build --config Release --parallel
```

`BIGGIE_COPY_AFTER_BUILD=ON` installs the plugins into `~/Library/Audio/Plug-Ins` automatically. To open
the project in Xcode instead, add `-G Xcode` to the first command.

To run the tests:

```bash
build/BiggieTests_artefacts/Release/BiggieTests plugin/tests/reference renders/
build/BiggieHostTest_artefacts/Release/BiggieHostTest "build/BiggieSizeMeal_artefacts/Release/VST3/Biggie Size Meal.vst3"
```

To change the UI, edit `ui/src/App.jsx`, then rebuild `ui/index.html` (needs Node 18+):

```bash
cd plugin/ui && npm ci && npm run build
```

Opening `ui/index.html` in a browser shows the panel against a fake backend, which is handy for layout work.

If the web version changes, record new references from a checkout of it (after `npm ci` there):

```bash
node plugin/tests/reference/make-golden.mjs /path/to/web-checkout > plugin/tests/reference/golden-notes.json
node plugin/tests/reference/make-levels.mjs /path/to/web-checkout > plugin/tests/reference/golden-levels.json
```

## Distributing to other people

The CI builds are only ad-hoc signed. The installer works, but macOS will ask the user to
approve it under System Settings → Privacy & Security. To get rid of that you need:

1. an Apple Developer account ($99/year) and a **Developer ID Application** certificate (plus a
   **Developer ID Installer** certificate for the `.pkg`)
2. to sign with `codesign --options runtime --timestamp --sign "Developer ID Application: …"`
3. to notarize with `xcrun notarytool submit … --wait`, then `xcrun stapler staple`

These steps can be added to the workflow using GitHub secrets once you have the certificates.

## Licensing note

- **JUCE 9:** dual-licensed under AGPLv3 or the commercial JUCE licence. If you publish the plugin's source (as this public repo does), AGPLv3 covers you. For a closed-source commercial release, check JUCE's licence tiers.
- **VST3 SDK:** fetched by JUCE, under Steinberg's open-source licence.
- **React:** MIT, bundled into `ui/index.html`.
