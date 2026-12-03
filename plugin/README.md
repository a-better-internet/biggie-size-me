# Biggie Size Meal: plugin version

This folder turns the Biggie Size Meal web instrument (`../index.html`) into a real plugin:

| Format | Where it works |
|---|---|
| **Audio Unit** (`.component`) | Logic Pro, GarageBand, MainStage, plus most other Mac DAWs |
| **VST3** (`.vst3`) | Ableton Live, Cubase, Reaper, Bitwig, FL Studio, Studio One… |
| **Standalone app** (`.app`) | No DAW needed |

The Mac builds are **universal** (Apple Silicon + Intel) and need macOS 11 or newer.

## Getting the Mac build without a Mac toolchain

GitHub builds it for you. Every push that touches `plugin/` runs
[`.github/workflows/build-macos.yml`](../.github/workflows/build-macos.yml) on a macOS machine. It:

1. builds the AU, VST3 and app as universal binaries
2. runs the offline render test (every preset and waveform, plus timing checks)
3. runs Apple's Audio Unit validator (`auval -strict`)
4. uploads **`BiggieSizeMeal-macOS`**, which contains:
   - an installer `.pkg`
   - a `.zip`
   - [`INSTALL-mac.txt`](INSTALL-mac.txt)

To download it: GitHub → **Actions** tab → latest "Build macOS plugin" run → **Artifacts**. You can also
start a build manually from that page ("Run workflow").

## How it maps to the web version

| Web (`index.html`) | Plugin |
|---|---|
| `OscillatorNode` × 2 (sine/triangle/saw/square) | `ArpEngine` oscillators (band-limited saw/square) |
| `GainNode` + `linearRampToValueAtTime` "fade" | per-voice linear attack envelope |
| `BiquadFilterNode` lowpass (Q in dB) | same Web Audio biquad formula |
| `StereoPannerNode` | same equal-power pan law |
| `setInterval` clock from BPM × subdivision | sample-accurate clock, or locked to the DAW's beat grid |
| throttle, endpoints, sequential/random note modes | ported 1:1 |
| Value Menu presets (random registers + pan) | same |
| MIDI REC / export `.mid` | same, and the notes are also sent live as MIDI out |
| Analyser scope, note trail | same, fed from the plugin's audio |
| React UI | same look, rewritten as plain HTML/JS in `ui/index.html`, shown in a native web view |

Additions for DAW use:

- **Follow DAW** (on by default): plays when the DAW's transport plays, using its tempo and beat grid.
- **PLAY** still works on its own (free-running), as in the web version.
- Every control is an automatable plugin parameter and is saved with the project.
- Opening a project never starts playback by itself.

Small differences from the web version:

- **First note:** it plays on the downbeat, instead of after one tick.
- **Note names:** the web version's note-name table is missing G#, so some names show wrong there. They're correct here.

## Code layout

```
plugin/
  CMakeLists.txt         JUCE 9 project (downloads JUCE automatically)
  Source/BiggieData.h    chords, subdivisions, presets (copied from index.html)
  Source/ArpEngine.*     the sound engine (no JUCE dependency, unit-testable)
  Source/PluginProcessor.*  parameters, DAW transport, MIDI out, MIDI recorder
  Source/PluginEditor.*  web view window + JS <-> C++ bridge
  ui/index.html          the plugin UI (opens in a normal browser too, with a mock backend)
  tests/RenderTest.cpp   offline render test, writes WAV files
```

## Building locally on a Mac

Needs Xcode (or the Command Line Tools) and CMake 3.22+ (`brew install cmake`).

```bash
cmake -S plugin -B build -DCMAKE_BUILD_TYPE=Release -DBIGGIE_COPY_AFTER_BUILD=ON
cmake --build build --config Release --parallel
```

`BIGGIE_COPY_AFTER_BUILD=ON` installs the plugins into `~/Library/Audio/Plug-Ins` automatically. To open
the project in Xcode instead, add `-G Xcode` to the first command.

To try UI changes, open `plugin/ui/index.html` in a browser. It runs against a fake backend.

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
