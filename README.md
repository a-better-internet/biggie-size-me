# BIGGIE SIZE MEAL

An evolving arpeggio synthesizer that runs in the browser. Web Audio, no plugins,
no build step required to use it.

## Play it

**Open `index.html`.** That is the whole application — React and the instrument
are inlined into a single self-contained file, so it works from a web server,
from GitHub Pages, or by double-clicking the file on your desktop. It makes no
network requests at runtime.

To publish it: **Settings → Pages → Source: "Deploy from a branch" →** pick this
branch and the `/ (root)` folder. The page appears at
`https://<owner>.github.io/<repo>/`.

To serve it locally:

```sh
npm install
npm run serve      # http://localhost:8000
```

Press **PLAY** (or the spacebar). Browsers only allow audio after a gesture, so
nothing is created until you click.

## Controls

Drag knobs vertically, scroll to nudge, hold **shift** for fine adjustment.
Every parameter is live while playing.

| Section | What it does |
| --- | --- |
| **Tempo** | BPM, subdivision, swing, and the throttle that thins notes out into long gaps |
| **Arpeggiator** | 12 patterns across 1–4 octaves, gate length, density, ratcheting, accents, and per-voice pattern lengths |
| **Harmony** | 28 chords, root, scale, 1–3 voices with independent octaves |
| **Evolve** | How the patch changes on its own — see below |
| **Oscillators** | Waveform, unison detune, ADSR |
| **Filter** | Cutoff, resonance, envelope amount and decay, low cut |
| **Space** | Tempo-synced delay and a generated convolution reverb |
| **Output** | Osc gain, drive, headroom, master, stereo spread, limiter |
| **MIDI Rec** | Captures what you hear — real velocities, gate lengths and ratchets — and exports a `.mid` |

### Polymeter

Pattern length is set per voice and is independent of how many notes are in the
chord. A 7-step voice against a 5-step voice only realigns every 35 steps, so the
figure appears to develop without anything being randomised. The readout under
the Arpeggiator section tells you the true repeat length.

### Evolve

Separate from the arpeggiator controls, this is what makes the patch move over
time.

- **Mode** — off, drift (continuous), mutate (discrete), or both
- **Rate / Depth** — how often mutations fire, in bars, and how large they are
- **Chord** — steps to a *related* chord along a hand-written neighbour graph, so
  the harmony wanders without losing the plot
- **Pattern** — small surgical edits: rotate, swap two steps, punch a hole,
  octave-shift one note, add a ratchet, move an accent, grow or shrink the loop
- **Transpose / Range** — a bounded random walk through the selected scale
- **Timbre / Drift Rate** — slow cosine-interpolated movement of cutoff, detune,
  pan and gate, applied *on top of* your knob positions rather than replacing them
- **Hum Time / Hum Vel** — timing and velocity jitter, independent of evolution
- **Seed** — every musical decision comes from a seeded PRNG, so a seed replays
  the same performance. **Reseed** rolls a new one; **Reset Evo** returns to the
  patch as written.

Picking a chord by hand overrides wherever evolution has wandered to. Touching
any other control leaves the evolved harmony alone.

## Signal chain

```
oscA ┐ unison pair, peak-trimmed per waveform
     ├─> noteFilter (LP + envelope) ─> noteGain (ADSR)      per note
oscB ┘                                      │
                                            v
                              voicePan ─> voiceGain          per voice
                                            │
                                            v
   lowCut (HP) ─> drive (tanh, 4x oversampled) ─┬─> dry ─────────┐
                                                ├─> delay ───────┤
                                                └─> reverb ──────┤
                                                                 v
              analyser <─ ceiling <─ limiter <─ master <─ headroom trim
```

Notes build their own voices and tear them down when they finish ringing.
Retuning a permanently-running oscillator jumps the waveform mid-cycle, which
clicks on every note and makes real gate lengths and ratchets impossible.

Timing comes from a 25 ms lookahead scheduler that books notes at exact
`AudioContext` timestamps rather than firing them from `setInterval`, so it is
sample-accurate and resyncs instead of dumping a backlog when the tab is
backgrounded.

### Clipping

Eight stages, each measured by the test suite:

1. per-waveform peak trim, so square/saw/triangle match sine
2. voice-count normalisation at `sqrt(N)`
3. resonance compensation — about 70% of the biquad's peak boost
4. automatic headroom trim that tracks voice count and drive
5. unison split and velocity folded into one peak target per note
6. normalised `tanh` saturation, 4x oversampled, unity output at any drive
7. a limiter as the last dynamic stage
8. a ceiling `WaveShaper` whose curve endpoints sit at ±0.98

Stage 8 is the actual guarantee: a `WaveShaper` clamps its input index to
[-1, 1], so its output cannot leave the range of its curve's endpoints.

> **It must not oversample.** Oversampling resamples around the shaper, and the
> downsampling filter rings past the curve endpoints — on a hard-clipped signal
> that measured **+2.6 dBFS** in Chromium. Unoversampled it is an exact hard
> limit. `test/render.test.mjs` checks this against rendered samples.

The delay feedback loop carries its own soft ceiling plus a hard 0.85 clamp, and
the reverb impulse is **energy**-normalised — convolution gain follows an IR's
total energy, not its tallest sample, so peak-normalising a long tail silently
adds level.

## Development

```sh
npm install
npm run build      # regenerate index.html from src/
npm test           # build, then all three suites
```

| Path | |
| --- | --- |
| `src/ArpSynth.jsx` | the instrument — the only file you need to edit |
| `src/main.jsx` | mounts it |
| `build.mjs` | inlines everything into `index.html` |
| `index.html` | **generated and committed.** Rebuild after changing `src/` |

`src/ArpSynth.jsx` still default-exports a self-contained React component, so it
can be pasted straight into a Claude artifact or dropped into another React app.

### Tests

| Suite | |
| --- | --- |
| `test/unit.test.mjs` | DSP curves, arp generation, MIDI bytes, gain-stage maths, against a strict Web Audio mock that rejects any non-finite or out-of-range `AudioParam` write |
| `test/component.test.mjs` | mounts the real component in jsdom and plays it — every preset, both knob extremes, every toggle, seed reproducibility, MIDI round-trip |
| `test/render.test.mjs` | loads the built `index.html` in Chromium, then renders the signal chain through an `OfflineAudioContext` and measures **true peak levels of actual samples** for every preset and a set of deliberately abusive patches |

The render suite is the one that matters for the clipping claims — it counts
clipped samples rather than trusting arithmetic. It is what caught the
oversampling and reverb-normalisation bugs above.
