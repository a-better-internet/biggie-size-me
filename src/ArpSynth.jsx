import { useState, useEffect, useRef, useCallback } from "react";

/* ============================================================================
   BIGGIE SIZE MEAL — Old Fashioned Synthesizers
   ----------------------------------------------------------------------------
   Signal chain (per note, then per voice, then bus):

     oscA ┐
          ├─ unison pair, peak-trimmed per waveform
     oscB ┘
       └─> noteFilter (LP, envelope + accent)      per-note
           └─> noteGain (ADSR, velocity)           per-note
               └─> voicePan -> voiceGain           per voice
                   └─> busSum
                       └─> lowCut (HP, DC + rumble removal)
                           └─> drive (tanh WaveShaper, 4x oversampled)
                               ├─> dry ─────────────────┐
                               ├─> delaySend -> delay ──┤
                               └─> verbSend  -> conv ───┤
                                                        v
                                                     mixBus
                                                        └─> headroom trim
                                                            └─> master
                                                                └─> limiter
                                                                    └─> ceiling
                                                                        └─> analyser -> out

   Every stage that can add gain has a matching trim, and the final two stages
   (limiter + ceiling WaveShaper) make it arithmetically impossible for the
   output to exceed 0 dBFS. See GAIN STAGING notes further down.
   ========================================================================== */

/* ---------------------------------------------------------------- constants */

const CHORD_INTERVALS = {
  thirteenth: [0, 4, 7, 11, 14, 17, 21], seventh: [0, 4, 7, 11],
  ninth: [0, 4, 7, 11, 14], eleventh: [0, 4, 7, 11, 14, 17],
  major: [0, 4, 7], minor: [0, 3, 7], diminished: [0, 3, 6],
  augmented: [0, 4, 8], sus4: [0, 5, 7], sus2: [0, 2, 7],
  minor7: [0, 3, 7, 10], minor9: [0, 3, 7, 10, 14], dom7: [0, 4, 7, 10],
  maj9: [0, 4, 7, 11, 14],
  // --- extended palette ---
  minor11: [0, 3, 7, 10, 14, 17], minor13: [0, 3, 7, 10, 14, 17, 21],
  dom9: [0, 4, 7, 10, 14], dom13: [0, 4, 7, 10, 14, 21],
  alt7: [0, 4, 10, 13, 18], lydian: [0, 4, 7, 11, 18],
  add9: [0, 2, 4, 7], six9: [0, 4, 7, 9, 14],
  halfDim: [0, 3, 6, 10], dim7: [0, 3, 6, 9],
  quartal: [0, 5, 10, 15, 20], mu: [0, 2, 4, 7, 11],
  phrygian: [0, 1, 5, 8, 10], kenny: [0, 7, 11, 16, 21],
};
const CHORD_KEYS = Object.keys(CHORD_INTERVALS);

// Voice-leading-ish neighbours: where the evolution engine is allowed to wander
// from any given chord. Keeps mutation musical instead of purely random.
const CHORD_NEIGHBORS = {
  thirteenth: ["eleventh", "ninth", "dom13", "maj9", "kenny"],
  seventh: ["ninth", "maj9", "major", "six9"],
  ninth: ["thirteenth", "eleventh", "maj9", "seventh", "add9"],
  eleventh: ["thirteenth", "ninth", "quartal", "minor11"],
  major: ["add9", "six9", "sus2", "maj9", "minor"],
  minor: ["minor7", "minor9", "sus4", "phrygian", "major"],
  diminished: ["halfDim", "dim7", "minor"],
  augmented: ["alt7", "lydian", "major"],
  sus4: ["sus2", "quartal", "minor", "eleventh"],
  sus2: ["sus4", "add9", "major", "mu"],
  minor7: ["minor9", "minor11", "minor", "halfDim"],
  minor9: ["minor11", "minor13", "minor7", "mu"],
  dom7: ["dom9", "dom13", "alt7", "seventh"],
  maj9: ["thirteenth", "six9", "lydian", "ninth"],
  minor11: ["minor13", "minor9", "quartal", "eleventh"],
  minor13: ["minor11", "thirteenth", "minor9"],
  dom9: ["dom13", "dom7", "alt7", "ninth"],
  dom13: ["dom9", "thirteenth", "alt7"],
  alt7: ["dom7", "augmented", "dom9", "lydian"],
  lydian: ["maj9", "augmented", "mu", "thirteenth"],
  add9: ["six9", "sus2", "major", "mu"],
  six9: ["add9", "maj9", "major", "kenny"],
  halfDim: ["dim7", "minor7", "diminished"],
  dim7: ["halfDim", "diminished", "alt7"],
  quartal: ["eleventh", "sus4", "minor11", "kenny"],
  mu: ["add9", "maj9", "lydian", "sus2"],
  phrygian: ["minor", "minor7", "halfDim"],
  kenny: ["quartal", "thirteenth", "six9"],
};

const SCALES = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  wholeTone: [0, 2, 4, 6, 8, 10], pentatonic: [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10], harmMinor: [0, 2, 3, 5, 7, 8, 11],
};
const SCALE_KEYS = Object.keys(SCALES);

const WAVEFORMS = ["sine", "triangle", "sawtooth", "square"];

// GAIN STAGING #1 — waveform peak/RMS trim.
// A square wave carries ~2.6x the RMS energy of a sine at the same peak, and a
// saw ~1.9x. Without this, switching waveform alone could push the bus into
// clipping. These bring all four to roughly equal perceived level.
const WAVE_TRIM = { sine: 1.0, triangle: 0.86, sawtooth: 0.52, square: 0.38 };

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const SUBDIVISIONS = {
  "1/4": 1, "1/4T": 1.5, "1/8": 2, "1/8T": 3, "1/16": 4, "1/16T": 6, "1/32": 8,
};

const ARP_PATTERNS = [
  "up", "down", "upDown", "downUp", "upDownX",
  "converge", "diverge", "pinky", "thumb", "shuffle", "walk", "random",
];
const OCT_ORDERS = ["up", "down", "alt", "spiral"];
const DELAY_DIVS = { "1/4": 1, "1/8D": 0.75, "1/8": 0.5, "1/8T": 1 / 3, "1/16": 0.25 };
const EVO_MODES = ["off", "drift", "mutate", "both"];

/* -------------------------------------------------------------------- utils */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
// Cosine ease — used for continuous drift so nothing ever steps discontinuously.
const smooth = (t) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t, 0, 1));
// clamp() deliberately passes NaN through (NaN fails both comparisons), so the
// audio boundary guards explicitly: a bad pitch must never reach an AudioParam.
const pitch2freq = (p) => 440 * Math.pow(2, ((Number.isFinite(p) ? clamp(p, 0, 127) : 69) - 69) / 12);
const pitchName = (p) => {
  if (!Number.isFinite(p)) return "--";
  const i = ((Math.round(p) % 12) + 12) % 12;
  return NOTE_NAMES[i] + Math.floor(Math.round(p) / 12 - 1);
};
const dbToGain = (db) => Math.pow(10, db / 20);
const gainToDb = (g) => (g > 1e-6 ? 20 * Math.log10(g) : -Infinity);
const fmtDb = (db) => (db <= -60 || !Number.isFinite(db) ? "-INF" : (db >= 0 ? "+" : "") + db.toFixed(1));

// mulberry32 — small, fast, seedable. Deterministic evolution means a given
// seed always grows the same way, so a patch you like is reproducible.
function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Current value of one continuous drift lane: eased interpolation between
// the previous target and the next one, so movement is always gradual.
const lerpDrift = (d) => lerp(d.a, d.b, smooth(d.t));

const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/* ------------------------------------------------------- waveshaper curves */

// Identity curve — used when drive is at zero so the shaper is transparent
// rather than adding the slight tanh compression a "drive=0" curve would.
function makeIdentityCurve(n = 1024) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = (i / (n - 1)) * 2 - 1;
  return c;
}

// GAIN STAGING #6 — musical saturation.
// Normalised tanh: output peak is exactly 1.0 at input 1.0 regardless of drive,
// so turning drive up adds harmonics without adding level.
function makeDriveCurve(drive, n = 4096) {
  if (drive < 0.005) return makeIdentityCurve(n);
  const k = 1 + drive * 24;
  const norm = Math.tanh(k);
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / norm;
  }
  return c;
}

// GAIN STAGING #8 — the hard guarantee.
// A WaveShaper clamps its input index to [-1, 1], so the output can never
// leave the range of the curve's endpoints. With endpoints at +/-0.98 this
// node makes >0 dBFS output arithmetically impossible, whatever happens
// upstream. Linear below the knee so normal material passes untouched.
function makeCeilingCurve(ceiling = 0.98, knee = 0.8, n = 8192) {
  const c = new Float32Array(n);
  const span = 1 - knee;
  const tn = Math.tanh(2);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const s = x < 0 ? -1 : 1;
    c[i] = s * (a <= knee ? a : knee + (ceiling - knee) * (Math.tanh(((a - knee) / span) * 2) / tn));
  }
  return c;
}

// Generated reverb impulse: exponentially decaying noise, one-pole damped,
// decorrelated per channel, then ENERGY-normalised.
//
// Peak-normalising an IR does not bound convolution gain: the output is the sum
// of every tap, so a long tail adds level in proportion to its total energy, not
// its tallest sample. A 4s peak-normalised tail measured ~13 dB of gain and drove
// the ceiling stage on a two-note patch. Scaling each channel to unit L2 norm
// makes the convolver roughly unity-gain for any size or decay, which is what
// the spec's own normalize=true approximates — we do it ourselves so the result
// is deterministic across browsers.
function makeImpulseResponse(ctx, seconds, decay, bright) {
  const rate = ctx.sampleRate;
  const len = Math.max(1, Math.floor(rate * clamp(seconds, 0.05, 8)));
  const buf = ctx.createBuffer(2, len, rate);
  const coef = clamp(bright, 0.02, 1);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0, energy = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, decay) * Math.min(1, i / (rate * 0.005)); // 5ms fade-in
      lp += ((Math.random() * 2 - 1) * env - lp) * coef;
      d[i] = lp;
      energy += lp * lp;
    }
    // Unit L2 norm, with 3 dB spare so a dense source cannot ride the ceiling.
    const norm = energy > 0 ? 0.7 / Math.sqrt(energy) : 0;
    for (let i = 0; i < len; i++) d[i] *= norm;
  }
  return buf;
}

// GAIN STAGING #3 — resonance compensation.
// A biquad lowpass peaks at roughly Q (linear) around the cutoff, i.e. +26 dB
// at Q=20. Compensating fully would gut the sound, since only the harmonics
// sitting near cutoff actually get that boost — so we take ~70% of it back
// here and let the limiter mop up the transient remainder.
const qCompensation = (q) => Math.pow(1 / Math.max(1, 1 + q), 0.7);

// GAIN STAGING #2 — voice-count normalisation.
// Summing N equally-loud uncorrelated sources raises level by sqrt(N), so the
// bus trim tracks sqrt(N) rather than N (which would sound over-ducked).
const voiceCompensation = (n) => 1 / Math.sqrt(Math.max(1, n));

/* ------------------------------------------------------- arpeggio building */

// One full pass of the arpeggio as semitone offsets from the voice root.
function buildArpSequence(tones, pattern, octaves, octOrder, rng) {
  const n = tones.length;
  if (!n) return [0];
  const order = [];
  switch (pattern) {
    case "down":
      for (let i = n - 1; i >= 0; i--) order.push(i);
      break;
    case "upDown":
      for (let i = 0; i < n; i++) order.push(i);
      for (let i = n - 2; i > 0; i--) order.push(i);
      break;
    case "downUp":
      for (let i = n - 1; i >= 0; i--) order.push(i);
      for (let i = 1; i < n - 1; i++) order.push(i);
      break;
    case "upDownX": // inclusive turn — repeats the extremes for a heavier pivot
      for (let i = 0; i < n; i++) order.push(i);
      for (let i = n - 1; i >= 0; i--) order.push(i);
      break;
    case "converge": // outside-in: lowest, highest, 2nd lowest, 2nd highest...
      for (let lo = 0, hi = n - 1; lo <= hi; lo++, hi--) {
        order.push(lo);
        if (lo !== hi) order.push(hi);
      }
      break;
    case "diverge": { // inside-out
      const mid = (n - 1) / 2;
      const idx = [...Array(n).keys()].sort(
        (a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b
      );
      order.push(...idx);
      break;
    }
    case "pinky": // every other note is the top of the chord
      for (let i = 0; i < Math.max(1, n - 1); i++) {
        order.push(i);
        order.push(n - 1);
      }
      break;
    case "thumb": // every other note is the root
      if (n === 1) { order.push(0); break; }
      for (let i = 1; i < n; i++) {
        order.push(0);
        order.push(i);
      }
      break;
    case "shuffle": { // each degree exactly once, order reshuffled per rebuild
      const a = [...Array(n).keys()];
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
      }
      order.push(...a);
      break;
    }
    case "walk": { // brownian motion across the chord tones
      let p = Math.floor(rng() * n);
      for (let i = 0; i < n * 2; i++) {
        order.push(p);
        p = clamp(p + (rng() < 0.5 ? -1 : 1) * (rng() < 0.25 ? 2 : 1), 0, n - 1);
      }
      break;
    }
    case "random":
      for (let i = 0; i < n; i++) order.push(Math.floor(rng() * n));
      break;
    default: // "up"
      for (let i = 0; i < n; i++) order.push(i);
  }
  if (!order.length) order.push(0);

  const oct = clamp(Math.round(octaves), 1, 4);
  let octs = [...Array(oct).keys()];
  if (octOrder === "down") octs.reverse();
  else if (octOrder === "alt" && oct > 1) octs = octs.concat(octs.slice(1, -1).reverse());

  const seq = [];
  if (octOrder === "spiral") {
    // Each degree climbs all octaves before moving to the next degree.
    for (const d of order) for (let o = 0; o < oct; o++) seq.push(tones[d] + 12 * o);
  } else {
    for (const o of octs) for (const d of order) seq.push(tones[d] + 12 * o);
  }
  return seq.length ? seq : [0];
}

// Steps carry mutable state so the evolution engine can edit individual
// positions (rest one out, kick one up an octave, repeat one) without
// rebuilding the whole sequence and losing the shape.
const makeSteps = (semis) =>
  semis.map((s) => ({ semi: s, oct: 0, rest: false, ratchet: 1, accent: false }));

// Rotate + resize into the voice's own step length. Different lengths per
// voice is what produces polymeter: a 7-step voice against a 5-step voice
// only realigns every 35 steps, so the pattern appears to evolve on its own.
function shapeSteps(steps, length, rotate) {
  const src = steps.length ? steps : makeSteps([0]);
  const len = length > 0 ? length : src.length;
  const out = [];
  for (let i = 0; i < len; i++) out.push(src[(i + rotate) % src.length]);
  return out;
}

/* ---------------------------------------------------------- MIDI (SMF 0/1) */

function buildMidiFile(notes, bpm) {
  const tpb = 480;
  const msPerTick = 60000 / bpm / tpb;
  const vl = (v) => {
    const b = [];
    let x = v & 0x7f;
    b.unshift(x);
    v >>= 7;
    while (v > 0) {
      x = (v & 0x7f) | 0x80;
      b.unshift(x);
      v >>= 7;
    }
    return b;
  };
  const ws = (s) => Array.from(s).map((c) => c.charCodeAt(0));
  const w16 = (v) => [(v >> 8) & 0xff, v & 0xff];
  const w32 = (v) => [(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];

  // Expand held notes into on/off pairs, then order by time (offs first at a
  // shared tick so a repeated pitch retriggers cleanly in a DAW).
  const events = [];
  for (const n of notes) {
    const pitch = clamp(Math.round(n.pitch), 0, 127);
    const vel = clamp(Math.round(n.velocity * 127), 1, 127);
    events.push({ t: n.time, type: 1, pitch, vel, ch: (n.voice - 1) & 0x0f });
    events.push({ t: n.time + Math.max(10, n.dur), type: 0, pitch, vel: 0, ch: (n.voice - 1) & 0x0f });
  }
  events.sort((a, b) => a.t - b.t || a.type - b.type);

  const tb = [];
  const uspqn = Math.round(60000000 / bpm);
  tb.push(0x00, 0xff, 0x51, 0x03, (uspqn >> 16) & 0xff, (uspqn >> 8) & 0xff, uspqn & 0xff);
  const nm = ws("BIGGIE-SYNTH");
  tb.push(0x00, 0xff, 0x03, nm.length, ...nm);
  let lt = 0;
  for (const ev of events) {
    const tick = Math.round(ev.t / msPerTick);
    const d = Math.max(0, tick - lt);
    tb.push(...vl(d), (ev.type ? 0x90 : 0x80) | ev.ch, ev.pitch, ev.vel);
    lt = tick;
  }
  tb.push(0x00, 0xff, 0x2f, 0x00);
  return new Uint8Array([
    ...ws("MThd"), ...w32(6), ...w16(0), ...w16(1), ...w16(tpb),
    ...ws("MTrk"), ...w32(tb.length), ...tb,
  ]);
}

/* ------------------------------------------------------------------ presets */

// Shared defaults — every preset is a patch on top of these, so adding a new
// parameter later never leaves an old preset with an undefined value.
const BASE_PATCH = {
  bpm: 75, subdiv: 4, swing: 0, throttleMin: 0, throttleMax: 0,
  chord: "thirteenth", root: 0, scale: "major", waveform: "sine",
  registers: [36, 48, 60], voiceCount: 2, oct1: 48, oct2: 60, oct3: 36,
  pattern: "up", octaves: 1, octOrder: "up", rotate: 0, steps: 0, voiceOffset: 0,
  gate: 0.9, density: 1, ratchet: 0, accentEvery: 4, accentAmt: 0.3,
  lenMin: 0, lenMax: 0, poly: 0,
  attack: 0.01, decay: 0.12, sustain: 0.7, release: 0.18,
  detune: 6, unison: true,
  cutoff: 16000, reso: 0.7, filterEnv: 0, filterDecay: 0.2, lowCut: 30,
  delayMix: 0, delayDiv: "1/8", delayFb: 0.3, delayDamp: 4000,
  verbMix: 0, verbSize: 2.2, verbDecay: 2.5, verbTone: 0.35,
  drive: 0, headroom: -3, masterGain: 0.7, oscGain: 0.45, spread: 0.35, pan: 0,
  limiterOn: true,
  evoMode: "off", evoRate: 4, evoDepth: 0.35, evoChord: 0.3, evoPattern: 0.3,
  evoTranspose: 0.2, evoRange: 7, evoTimbre: 0.3, driftRate: 8, evoSeed: 1234,
  humanTime: 0, humanVel: 0.1,
};

const PRESETS = [
  { name: "Slow Arp", price: "0.99", throttleMin: 60, throttleMax: 72, registers: [36, 48, 60], pattern: "random", gate: 1.4, attack: 0.9, decay: 0.4, sustain: 0.85, release: 1.6, cutoff: 5000, verbMix: 0.3, verbSize: 4 },
  { name: "Slow Arp II", price: "1.29", throttleMin: 30, throttleMax: 36, registers: [36, 48, 60], pattern: "random", gate: 1.2, attack: 0.7, decay: 0.4, sustain: 0.8, release: 1.2, cutoff: 6000, verbMix: 0.28, verbSize: 3.5 },
  { name: "Slow Arp III", price: "1.49", throttleMin: 30, throttleMax: 36, registers: [36, 48, 60, 72], pattern: "converge", gate: 1.1, attack: 0.5, release: 1.0, cutoff: 7000, verbMix: 0.25, delayMix: 0.18, evoMode: "drift", evoTimbre: 0.4 },
  { name: "Slow Arp IV", price: "1.69", throttleMin: 25, throttleMax: 30, registers: [36, 48, 60, 72], pattern: "diverge", octaves: 2, gate: 1.0, attack: 0.4, release: 0.9, cutoff: 8000, verbMix: 0.3, evoMode: "both", evoRate: 8, evoTimbre: 0.35, evoChord: 0.25 },
  { name: "Fast Arp", price: "2.19", registers: [36, 48, 60, 72], pattern: "upDown", octaves: 2, lenMin: 3, lenMax: 7, gate: 0.55, attack: 0.004, decay: 0.09, sustain: 0.4, release: 0.1, cutoff: 9000, reso: 3, filterEnv: 0.35, delayMix: 0.22, verbMix: 0.15 },
  { name: "Fast Arp II", price: "2.49", registers: [36, 48, 60, 72], pattern: "pinky", octaves: 2, lenMin: 3, lenMax: 7, gate: 0.5, attack: 0.003, decay: 0.08, sustain: 0.35, release: 0.09, cutoff: 10000, reso: 4, filterEnv: 0.45, ratchet: 0.15, delayMix: 0.25, evoMode: "mutate", evoRate: 4, evoPattern: 0.5 },
  { name: "Super Fast", price: "2.99", bpm: 150, registers: [36, 48, 60, 72], pattern: "up", octaves: 3, octOrder: "spiral", gate: 0.45, attack: 0.002, decay: 0.06, sustain: 0.25, release: 0.07, cutoff: 12000, reso: 5, filterEnv: 0.5, delayMix: 0.2, drive: 0.12 },
  { name: "Polymeter", price: "3.49", bpm: 96, subdiv: 4, registers: [36, 48, 60], voiceCount: 3, pattern: "upDown", octaves: 2, poly: 2, lenMin: 5, lenMax: 9, gate: 0.7, waveform: "triangle", cutoff: 7000, reso: 2, delayMix: 0.25, delayDiv: "1/8D", verbMix: 0.25, evoMode: "both", evoRate: 8, evoDepth: 0.4 },
  { name: "Evolver", price: "3.99", bpm: 84, chord: "minor11", scale: "dorian", registers: [36, 48, 60], voiceCount: 3, pattern: "walk", octaves: 2, octOrder: "alt", gate: 0.85, density: 0.85, ratchet: 0.1, waveform: "triangle", detune: 9, cutoff: 6000, reso: 3.5, filterEnv: 0.3, delayMix: 0.3, delayDiv: "1/8T", verbMix: 0.35, verbSize: 3.5, drive: 0.1, evoMode: "both", evoRate: 2, evoDepth: 0.6, evoChord: 0.55, evoPattern: 0.5, evoTranspose: 0.35, evoTimbre: 0.5, humanTime: 6, humanVel: 0.18 },
  { name: "Biggie Bass", price: "4.99", bpm: 110, subdiv: 4, chord: "minor9", registers: [24, 36, 48], voiceCount: 2, pattern: "thumb", octaves: 1, gate: 0.6, waveform: "sawtooth", detune: 12, cutoff: 1800, reso: 7, filterEnv: 0.6, filterDecay: 0.14, lowCut: 24, attack: 0.002, decay: 0.1, sustain: 0.3, release: 0.08, drive: 0.35, delayMix: 0.12, spread: 0.2, evoMode: "mutate", evoRate: 8, evoPattern: 0.4 },
];

/* --------------------------------------------------------------- UI pieces */

const RED = "#B81111";
const DARKRED = "#9A0E0E";
const GOLD = "#FFD700";
const AMBER = "#E8A900";
const DEEP = "#D49B00";
const FONT = "'Arial Black','Trebuchet MS',sans-serif";
const labelStyle = {
  fontSize: 7, color: RED, letterSpacing: 1.4, textTransform: "uppercase",
  fontWeight: 900, fontFamily: FONT, whiteSpace: "nowrap",
};

function Knob({ value, min, max, step = 1, label, unit = "", onChange, size = 46, format }) {
  const dragRef = useRef({ active: false, startY: 0, startVal: 0 });
  const range = max - min;
  const norm = range ? (value - min) / range : 0;
  const angle = -135 + clamp(norm, 0, 1) * 270;
  const decimals = step >= 1 ? 0 : String(step).includes("e") ? 3 : (String(step).split(".")[1] || "").length;

  const commit = (v) => onChange(clamp(Math.round(v / step) * step, min, max));
  const onPD = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { active: true, startY: e.clientY, startVal: value };
    const onM = (e2) => {
      if (!dragRef.current.active) return;
      const dy = dragRef.current.startY - e2.clientY;
      const s = e2.shiftKey ? 0.15 : 1;
      commit(dragRef.current.startVal + (dy * range * s) / 200);
    };
    const onU = () => {
      dragRef.current.active = false;
      window.removeEventListener("pointermove", onM);
      window.removeEventListener("pointerup", onU);
    };
    window.addEventListener("pointermove", onM);
    window.addEventListener("pointerup", onU);
  };
  // Wheel and double-click-to-default are cheap wins for fine editing.
  const onWheel = (e) => { e.preventDefault(); commit(value - Math.sign(e.deltaY) * step * (e.shiftKey ? 1 : 5)); };

  const r = size / 2 - 4;
  const ix = size / 2 + (r - 7) * Math.cos(((angle - 90) * Math.PI) / 180);
  const iy = size / 2 + (r - 7) * Math.sin(((angle - 90) * Math.PI) / 180);
  const ticks = [];
  for (let i = 0; i <= 10; i++) {
    const a = ((-135 + i * 27 - 90) * Math.PI) / 180;
    ticks.push(
      <line key={i} x1={size / 2 + (r + 1) * Math.cos(a)} y1={size / 2 + (r + 1) * Math.sin(a)}
        x2={size / 2 + (r + 4) * Math.cos(a)} y2={size / 2 + (r + 4) * Math.sin(a)}
        stroke="#B8111155" strokeWidth={1} />
    );
  }
  // Arc showing travel from the minimum — reads at a glance on a phone.
  const arcEnd = ((angle - 90) * Math.PI) / 180;
  const arcStart = ((-135 - 90) * Math.PI) / 180;
  const large = angle - -135 > 180 ? 1 : 0;
  const arc = `M ${size / 2 + (r + 2.5) * Math.cos(arcStart)} ${size / 2 + (r + 2.5) * Math.sin(arcStart)} A ${r + 2.5} ${r + 2.5} 0 ${large} 1 ${size / 2 + (r + 2.5) * Math.cos(arcEnd)} ${size / 2 + (r + 2.5) * Math.sin(arcEnd)}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1, userSelect: "none" }}>
      <span style={labelStyle}>{label}</span>
      <svg width={size + 10} height={size + 10} onPointerDown={onPD} onWheel={onWheel}
        style={{ cursor: "ns-resize", touchAction: "none" }}>
        <g transform="translate(5,5)">
          {ticks}
          {norm > 0.005 && <path d={arc} fill="none" stroke={RED} strokeWidth={2} strokeLinecap="round" opacity={0.55} />}
          <circle cx={size / 2} cy={size / 2} r={r} fill={AMBER} stroke={RED} strokeWidth={2.5} />
          <circle cx={size / 2} cy={size / 2} r={r - 3} fill="none" stroke="#D49B0055" strokeWidth={1} />
          <line x1={size / 2} y1={size / 2} x2={ix} y2={iy} stroke={RED} strokeWidth={3} strokeLinecap="round" />
          <circle cx={size / 2} cy={size / 2} r={3.5} fill="#C49000" />
        </g>
      </svg>
      <span style={{ fontSize: 10, color: RED, fontWeight: 900, fontFamily: FONT }}>
        {format ? format(value) : typeof value === "number" ? value.toFixed(decimals) : value}
        {unit && <span style={{ color: "#B8111188", fontSize: 7 }}> {unit}</span>}
      </span>
    </div>
  );
}

function Toggle({ options, value, onChange, label, small }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
      {label && <span style={labelStyle}>{label}</span>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 1, background: DEEP, borderRadius: 5, padding: 2, border: `2px solid ${RED}`, justifyContent: "center" }}>
        {options.map((o) => (
          <button key={o} onClick={() => onChange(o)} style={{
            padding: small ? "3px 5px" : "3px 7px", borderRadius: 3, cursor: "pointer",
            background: value === o ? RED : "transparent",
            color: value === o ? GOLD : "#B8111199",
            fontFamily: FONT, fontWeight: 900, fontSize: small ? 7 : 8,
            border: "none", transition: "all 0.12s",
          }}>{o}</button>
        ))}
      </div>
    </div>
  );
}

function ChipGrid({ options, value, onChange, label }) {
  return (
    <div>
      {label && <div style={{ ...labelStyle, textAlign: "center", marginBottom: 5 }}>{label}</div>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 3, justifyContent: "center" }}>
        {options.map((c) => (
          <button key={c} onClick={() => onChange(c)} style={{
            padding: "3px 6px", fontSize: 7, fontWeight: 900,
            border: value === c ? `2px solid ${RED}` : "1px solid #B8111133",
            borderRadius: 4, background: value === c ? RED : "transparent",
            color: value === c ? GOLD : "#B8111188", cursor: "pointer", fontFamily: FONT,
          }}>{c}</button>
        ))}
      </div>
    </div>
  );
}

function SectionPanel({ title, hint, children }) {
  return (
    <div style={{ background: AMBER, borderRadius: 10, padding: 12, border: `3px solid ${RED}`, boxShadow: "inset 0 1px 3px #00000011" }}>
      <div style={{
        fontSize: 11, color: RED, letterSpacing: 2, marginBottom: 10, fontWeight: 900,
        textAlign: "center", fontFamily: FONT, borderBottom: "2px solid #B8111133", paddingBottom: 6,
      }}>{title}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>{children}</div>
      {hint && <div style={{ fontSize: 8, color: "#B8111177", textAlign: "center", marginTop: 10, fontWeight: 700 }}>{hint}</div>}
    </div>
  );
}

const Row = ({ children, gap = 6 }) => (
  <div style={{ display: "flex", justifyContent: "space-around", flexWrap: "wrap", gap, alignItems: "flex-start" }}>{children}</div>
);

/* ------------------------------------------------------- scope + metering  */

// Everything animated lives on the canvas and reads from refs, so the meters
// run at 60fps without triggering a single React re-render.
function Scope({ nodesRef, playing }) {
  const cRef = useRef(null);
  const rafRef = useRef(null);
  const stateRef = useRef({ peak: 0, rms: 0, clipHold: 0, gr: 0, zoom: 1 });

  useEffect(() => {
    const c = cRef.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 460, H = 118;
    c.width = W * dpr; c.height = H * dpr;
    const ctx = c.getContext("2d");
    ctx.scale(dpr, dpr);
    let buf = null;

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw);
      const S = stateRef.current;
      const nodes = nodesRef.current;
      const scopeH = 76, meterY = scopeH + 6, meterH = 12;

      ctx.fillStyle = DEEP;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#B8111118"; ctx.lineWidth = 0.5;
      for (let x = 0; x <= W; x += W / 10) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, scopeH); ctx.stroke(); }
      for (let y = 0; y <= scopeH; y += scopeH / 4) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

      if (nodes && nodes.analyser && playing) {
        const a = nodes.analyser;
        if (!buf || buf.length !== a.fftSize) buf = new Float32Array(a.fftSize);
        a.getFloatTimeDomainData(buf);
        let peak = 0, sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i];
          const av = v < 0 ? -v : v;
          if (av > peak) peak = av;
          sum += v * v;
        }
        // A synth patch sensibly mixed sits 20+ dB down, which at absolute
        // scale draws as a flat line. Auto-zoom the trace (metering below stays
        // absolute) and print the factor so the display is never misleading.
        S.zoom = lerp(S.zoom, clamp(0.92 / Math.max(peak, 0.015), 1, 48), 0.08);
        ctx.beginPath();
        ctx.strokeStyle = RED; ctx.lineWidth = 2.2;
        ctx.shadowColor = RED; ctx.shadowBlur = 6;
        const sw = W / buf.length;
        for (let i = 0; i < buf.length; i++) {
          const y = scopeH / 2 - clamp(buf[i] * S.zoom, -1, 1) * (scopeH / 2 - 2);
          if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * sw, y);
        }
        ctx.stroke(); ctx.shadowBlur = 0;
        ctx.fillStyle = "#B8111155";
        ctx.font = "900 8px " + FONT;
        ctx.fillText(`x${S.zoom.toFixed(1)}`, 4, 11);
        S.peak = Math.max(peak, S.peak * 0.88);
        S.rms = lerp(S.rms, Math.sqrt(sum / buf.length), 0.3);
        // 0.99 rather than 1.0: catches inter-sample overs the ceiling stage
        // has already tamed, so the LED reports "we needed the safety net".
        if (peak >= 0.99) S.clipHold = performance.now() + 900;
        S.gr = nodes.limiter ? Math.abs(nodes.limiter.reduction || 0) : 0;
      } else {
        ctx.beginPath(); ctx.strokeStyle = "#B8111133"; ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.moveTo(0, scopeH / 2); ctx.lineTo(W, scopeH / 2); ctx.stroke();
        ctx.setLineDash([]);
        S.peak *= 0.85; S.rms *= 0.85; S.gr *= 0.85; S.zoom = 1;
      }

      // ---- level meter, -48..0 dBFS ----
      const mapDb = (db) => clamp((db + 48) / 48, 0, 1);
      const mw = W - 116;
      ctx.fillStyle = "#B8111122";
      ctx.fillRect(0, meterY, mw, meterH);
      ctx.fillStyle = "#B8111188";
      ctx.fillRect(0, meterY, mw * mapDb(gainToDb(S.rms)), meterH);
      ctx.fillStyle = RED;
      ctx.fillRect(0, meterY, mw * mapDb(gainToDb(S.peak)), meterH * 0.45);
      // -6 dBFS "keep it under here" mark
      ctx.fillStyle = "#00000044";
      ctx.fillRect(mw * mapDb(-6), meterY, 1, meterH);
      ctx.fillStyle = "#B8111166";
      ctx.font = "700 7px " + FONT;
      ctx.fillText("-48", 1, meterY + meterH + 8);
      ctx.fillText("-6", mw * mapDb(-6) - 4, meterY + meterH + 8);

      // ---- gain-reduction meter (limiter working) ----
      const grW = 48, grX = mw + 8;
      ctx.fillStyle = "#B8111122";
      ctx.fillRect(grX, meterY, grW, meterH);
      ctx.fillStyle = DARKRED;
      ctx.fillRect(grX, meterY, grW * clamp(S.gr / 18, 0, 1), meterH);
      ctx.fillStyle = "#B8111166";
      ctx.fillText("LIM " + S.gr.toFixed(1), grX, meterY + meterH + 8);

      // ---- clip / safe LED ----
      const clipped = performance.now() < S.clipHold;
      const lx = W - 54;
      ctx.fillStyle = clipped ? RED : "#B8111122";
      ctx.beginPath(); ctx.arc(lx + 6, meterY + meterH / 2, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = clipped ? RED : "#B8111155";
      ctx.font = "900 8px " + FONT;
      ctx.fillText(clipped ? "CLIP" : "SAFE", lx + 15, meterY + meterH / 2 + 3);
      ctx.font = "900 9px " + FONT;
      ctx.fillStyle = RED;
      ctx.fillText(fmtDb(gainToDb(S.peak)), W - 42, meterY - 2);
    };
    draw();
    return () => rafRef.current && cancelAnimationFrame(rafRef.current);
  }, [playing, nodesRef]);

  return <canvas ref={cRef} style={{ width: "100%", height: 118, borderRadius: 8, border: `3px solid ${RED}`, background: DEEP, display: "block" }} />;
}

function NoteTrail({ notes }) {
  return (
    <div style={{ display: "flex", gap: 1.5, height: 22, alignItems: "flex-end", overflow: "hidden", minWidth: 0, flex: 1 }}>
      {notes.map((n, i) => {
        const op = 0.25 + 0.75 * (i / Math.max(1, notes.length));
        const h = 4 + (((n.pitch - 24) % 48) / 48) * 18;
        const col = n.voice === 1 ? RED : n.voice === 2 ? "#8A0E0E" : "#5E0606";
        return <div key={i} style={{ width: 3, height: clamp(h, 3, 22), borderRadius: 1, background: col, opacity: op }} />;
      })}
    </div>
  );
}

/* ========================================================================== */
/*                                  ENGINE                                    */
/* ========================================================================== */

const LOOKAHEAD_MS = 25;   // how often the scheduler wakes up
const SCHEDULE_AHEAD = 0.12; // how far ahead it books notes, in seconds

// Builds the whole bus once per AudioContext. Voices attach to it per note.
function buildGraph(ctx) {
  const n = {};
  n.bus = ctx.createGain();

  n.lowCut = ctx.createBiquadFilter();
  n.lowCut.type = "highpass";
  n.lowCut.frequency.value = 30;
  n.lowCut.Q.value = 0.707;

  n.drive = ctx.createWaveShaper();
  n.drive.curve = makeIdentityCurve();
  n.drive.oversample = "4x"; // oversampled so saturation does not alias
  n._driveAmt = -1;

  n.dry = ctx.createGain();
  n.mixBus = ctx.createGain();

  // --- tempo-synced delay with a damped, guarded feedback loop ---
  n.delaySend = ctx.createGain(); n.delaySend.gain.value = 0;
  n.delay = ctx.createDelay(4);
  n.delayDamp = ctx.createBiquadFilter();
  n.delayDamp.type = "lowpass";
  n.delayFb = ctx.createGain(); n.delayFb.gain.value = 0;
  // A soft ceiling inside the feedback path: even at maximum feedback the
  // loop asymptotes instead of running away into clipping.
  n.delayGuard = ctx.createWaveShaper();
  n.delayGuard.curve = makeCeilingCurve(0.9, 0.6);
  n.delayOut = ctx.createGain(); n.delayOut.gain.value = 0;

  // --- convolution reverb (IR generated + peak-normalised on demand) ---
  n.verbSend = ctx.createGain(); n.verbSend.gain.value = 0;
  n.conv = ctx.createConvolver();
  n.conv.normalize = false; // we normalise the IR ourselves, deterministically
  n.verbOut = ctx.createGain(); n.verbOut.gain.value = 0;
  n._irKey = "";

  n.headroom = ctx.createGain();
  n.master = ctx.createGain(); n.master.gain.value = 0;

  // GAIN STAGING #7 — brickwall-ish limiter, last dynamic stage.
  n.limiter = ctx.createDynamicsCompressor();
  n.limiter.threshold.value = -2;
  n.limiter.knee.value = 0;
  n.limiter.ratio.value = 20;
  n.limiter.attack.value = 0.003;
  n.limiter.release.value = 0.15;

  // GAIN STAGING #8 — absolute ceiling. Nothing downstream can exceed it.
  // oversample MUST stay "none". A WaveShaper only clamps its input index to
  // [-1,1] at its own sample rate; with oversampling the downsampling filter
  // rings past the curve's endpoints, and on a hard-clipped (harmonic-rich)
  // signal that overshoot measured +2.6 dBFS in Chromium. Unoversampled, the
  // stage is an exact hard limit. Verified in test/render.test.mjs.
  n.ceiling = ctx.createWaveShaper();
  n.ceiling.curve = makeCeilingCurve(0.98, 0.8);
  n.ceiling.oversample = "none";

  n.analyser = ctx.createAnalyser();
  n.analyser.fftSize = 2048;
  n.analyser.smoothingTimeConstant = 0.55;

  n.voices = [0, 1, 2].map(() => {
    const pan = ctx.createStereoPanner();
    const gain = ctx.createGain();
    pan.connect(gain);
    gain.connect(n.bus);
    return { pan, gain };
  });

  n.bus.connect(n.lowCut);
  n.lowCut.connect(n.drive);
  n.drive.connect(n.dry); n.dry.connect(n.mixBus);
  n.drive.connect(n.delaySend); n.delaySend.connect(n.delay);
  n.delay.connect(n.delayDamp); n.delayDamp.connect(n.delayFb);
  n.delayFb.connect(n.delayGuard); n.delayGuard.connect(n.delay);
  n.delay.connect(n.delayOut); n.delayOut.connect(n.mixBus);
  n.drive.connect(n.verbSend); n.verbSend.connect(n.conv);
  n.conv.connect(n.verbOut); n.verbOut.connect(n.mixBus);
  n.mixBus.connect(n.headroom);
  n.headroom.connect(n.master);
  n.master.connect(n.limiter);
  n.limiter.connect(n.ceiling);
  n.ceiling.connect(n.analyser);
  n.analyser.connect(ctx.destination);
  return n;
}

// Everything here uses setTargetAtTime rather than assigning .value, so no
// control change ever produces a step discontinuity (zipper noise).
function applyLive(ctx, n, P, t) {
  const S = 0.02;
  const beat = 60 / Math.max(1, P.bpm);

  n.lowCut.frequency.setTargetAtTime(clamp(P.lowCut, 10, 1000), t, S);

  if (Math.abs(n._driveAmt - P.drive) > 0.004) {
    n._driveAmt = P.drive;
    n.drive.curve = makeDriveCurve(P.drive);
  }

  // Equal-power dry/wet for both sends: total power stays constant as the
  // mix is turned up, so adding space never adds level.
  const dMix = clamp(P.delayMix, 0, 1), vMix = clamp(P.verbMix, 0, 1);
  const wet = Math.min(1, Math.hypot(dMix, vMix));
  n.dry.gain.setTargetAtTime(Math.cos((wet * Math.PI) / 2), t, S);
  n.delaySend.gain.setTargetAtTime(Math.sin((dMix * Math.PI) / 2), t, S);
  n.delayOut.gain.setTargetAtTime(dMix > 0.001 ? 1 : 0, t, S);
  n.delay.delayTime.setTargetAtTime(clamp(beat * (DELAY_DIVS[P.delayDiv] || 0.5), 0.005, 4), t, 0.08);
  // Hard-clamped feedback: 0.85 is the highest value that reliably decays.
  n.delayFb.gain.setTargetAtTime(clamp(P.delayFb, 0, 0.85), t, S);
  n.delayDamp.frequency.setTargetAtTime(clamp(P.delayDamp, 200, 18000), t, S);
  n.verbSend.gain.setTargetAtTime(Math.sin((vMix * Math.PI) / 2), t, S);
  n.verbOut.gain.setTargetAtTime(vMix > 0.001 ? 1 : 0, t, S);

  // GAIN STAGING #4 — automatic headroom trim.
  // Scales with sqrt(voice count) and backs off further as drive and
  // resonance (both of which add peak energy) are dialled in.
  const auto = voiceCompensation(P.voiceCount) * (1 - 0.25 * clamp(P.drive, 0, 1));
  n.headroom.gain.setTargetAtTime(dbToGain(clamp(P.headroom, -24, 0)) * auto, t, S);
  n.master.gain.setTargetAtTime(clamp(P.masterGain, 0, 1), t, S);

  n.limiter.threshold.setTargetAtTime(P.limiterOn ? -2 : 0, t, S);
  n.limiter.ratio.setTargetAtTime(P.limiterOn ? 20 : 1, t, S);

  for (let i = 0; i < n.voices.length; i++) {
    const v = n.voices[i];
    // Voices fan out from centre: 1 centre, 2 hard L/R, 3 L/C/R.
    const off = P.voiceCount <= 1 ? 0 : (i / (P.voiceCount - 1)) * 2 - 1;
    v.pan.pan.setTargetAtTime(clamp(P.pan + off * clamp(P.spread, 0, 1), -1, 1), t, S);
    v.gain.gain.setTargetAtTime(i < P.voiceCount ? 1 : 0, t, S);
  }
}

// One note = a short-lived oscillator pair with its own filter and envelope.
// Building per note (instead of retuning a permanently-running oscillator) is
// what removes the pitch-jump click and makes real gates and ratchets possible.
function spawnNote(ctx, n, P, o) {
  const v = n.voices[o.voice];
  if (!v) return;
  const t = Math.max(ctx.currentTime, o.time);
  const uni = P.unison ? 2 : 1;

  // GAIN STAGING #1/#3/#5 — waveform trim, resonance compensation, unison
  // split and velocity all fold into a single peak target before the note
  // ever reaches the bus.
  const trim = WAVE_TRIM[P.waveform] || 0.6;
  const peak = clamp(P.oscGain * trim * qCompensation(P.reso) * o.velocity / uni, 0.0008, 1);

  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.Q.value = clamp(P.reso, 0.0001, 18);
  const base = clamp(P.cutoff, 60, 20000);
  const envAmt = clamp(P.filterEnv, 0, 1);
  if (envAmt > 0.001) {
    const top = clamp(base * (1 + envAmt * 14) * (o.accent ? 1.35 : 1), 60, 20000);
    f.frequency.setValueAtTime(top, t);
    f.frequency.setTargetAtTime(base, t, Math.max(0.01, P.filterDecay) / 3);
  } else {
    f.frequency.setValueAtTime(base, t);
  }

  const g = ctx.createGain();
  const atk = Math.max(0.0015, P.attack); // never below 1.5ms — shorter clicks
  const dec = Math.max(0.005, P.decay);
  const sus = clamp(P.sustain, 0, 1);
  const rel = Math.max(0.01, P.release);
  const off = t + Math.max(atk + 0.005, o.dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + atk);
  g.gain.setTargetAtTime(Math.max(0.0001, peak * sus), t + atk, dec / 3);
  g.gain.setTargetAtTime(0.0001, off, rel / 3); // exponential tail = no click
  f.connect(g);
  g.connect(v.pan);

  const stopAt = off + rel * 4 + 0.02;
  const freq = pitch2freq(o.pitch);
  const oscs = [];
  for (let i = 0; i < uni; i++) {
    const osc = ctx.createOscillator();
    osc.type = P.waveform;
    osc.frequency.setValueAtTime(freq, t);
    osc.detune.setValueAtTime(uni === 1 ? 0 : (i === 0 ? -P.detune : P.detune), t);
    osc.connect(f);
    osc.start(t);
    osc.stop(stopAt);
    oscs.push(osc);
  }
  // Tear the little graph down once it has rung out, so node count stays flat.
  oscs[oscs.length - 1].onended = () => {
    try { oscs.forEach((x) => x.disconnect()); f.disconnect(); g.disconnect(); } catch (e) { /* already gone */ }
  };
}

// Bounded random walk through the selected scale — keeps transposition drift
// musical and stops it wandering off into another key forever.
function degreeToSemi(scale, deg) {
  const n = scale.length;
  const oct = Math.floor(deg / n);
  return scale[((deg % n) + n) % n] + 12 * oct;
}

/* ========================================================================== */
/*                               MAIN COMPONENT                               */
/* ========================================================================== */

export default function ArpSynth() {
  const [P, setP] = useState(() => ({ ...BASE_PATCH }));
  const [playing, setPlaying] = useState(false);
  const [presetIdx, setPresetIdx] = useState(-1);
  const [elapsed, setElapsed] = useState(0);
  const [midiArmed, setMidiArmed] = useState(false);
  const [midiCount, setMidiCount] = useState(0);
  // Single throttled snapshot of everything the engine wants to display.
  const [ui, setUi] = useState({ notes: ["--", "--", "--"], history: [], gen: 0, chord: BASE_PATCH.chord, transpose: 0, lens: [0, 0, 0] });

  const set = useCallback((k, v) => setP((prev) => (prev[k] === v ? prev : { ...prev, [k]: v })), []);

  // --- live parameter mirror, read by the scheduler off the audio thread tick
  const pRef = useRef(P);
  useEffect(() => { pRef.current = P; }, [P]);

  const audioRef = useRef(null);
  const nodesRef = useRef(null);
  const schedRef = useRef({ next: 0, step: 0, timer: null });
  const voicesRef = useRef([
    { steps: [], idx: 0, cycle: 0 }, { steps: [], idx: 0, cycle: 0 }, { steps: [], idx: 0, cycle: 0 },
  ]);
  const evoRef = useRef({
    // Two independent streams. `rng` drives every musical decision and is
    // stepped a fixed number of times per step, so a given seed always plays
    // the same notes. `driftRng` drives the continuous timbre drift, which
    // advances by wall-clock delta and would otherwise leak scheduler jitter
    // into the note choices and destroy that reproducibility.
    rng: makeRng(BASE_PATCH.evoSeed), driftRng: makeRng(BASE_PATCH.evoSeed ^ 0x9e3779b9),
    gen: 0, chord: BASE_PATCH.chord, degree: 0,
    transpose: 0, dir: 1, lastEvo: -1e9, lastDrift: 0,
    drift: { cutoff: { a: 0, b: 0, t: 1 }, detune: { a: 0, b: 0, t: 1 }, pan: { a: 0, b: 0, t: 1 }, gate: { a: 0, b: 0, t: 1 } },
  });
  const throttleRef = useRef({ count: 0, limit: 1 });
  const midiRef = useRef({ armed: false, notes: [], start: 0, started: false });
  const uiRef = useRef({ notes: ["--", "--", "--"], history: [], dirty: false });
  const timerRef = useRef(null);
  const startedAtRef = useRef(0);

  /* ------------------------------------------------------------ sequencing */

  const rebuildVoice = useCallback((vi, Pp, keepPosition) => {
    const E = evoRef.current;
    const V = voicesRef.current[vi];
    if (!V) return;
    const tones = CHORD_INTERVALS[E.chord] || CHORD_INTERVALS.thirteenth;
    const seq = buildArpSequence(tones, Pp.pattern, Pp.octaves, Pp.octOrder, E.rng);
    let len = Pp.steps > 0 ? Pp.steps : seq.length;
    if (Pp.lenMax > 0) {
      // The original "endpoint" randomiser, generalised: each voice re-rolls
      // its own pattern length every cycle, so the phrase never settles.
      const lo = Math.max(1, Math.min(Pp.lenMin, Pp.lenMax));
      len = randInt(E.rng, lo, Math.max(lo, Pp.lenMax));
    }
    len = clamp(len + Pp.poly * vi, 1, 64);
    const rot = ((Pp.rotate + Pp.voiceOffset * vi) % Math.max(1, seq.length) + seq.length) % Math.max(1, seq.length);
    V.steps = shapeSteps(makeSteps(seq), len, rot).map((s) => ({ ...s }));
    V.idx = keepPosition && V.steps.length ? V.idx % V.steps.length : 0;
  }, []);

  const rebuildAll = useCallback((Pp, keepPosition) => {
    for (let i = 0; i < 3; i++) rebuildVoice(i, Pp, keepPosition);
    uiRef.current.dirty = true;
  }, [rebuildVoice]);

  /* ------------------------------------------------------------- evolution */

  const advanceDrift = useCallback((Pp, t) => {
    const E = evoRef.current;
    const dt = Math.max(0, Math.min(1, t - E.lastDrift));
    E.lastDrift = t;
    const period = Math.max(0.5, Pp.driftRate);
    for (const k in E.drift) {
      const d = E.drift[k];
      d.t += dt / period;
      if (d.t >= 1) { d.a = d.b; d.b = E.driftRng() * 2 - 1; d.t = 0; }
    }
  }, []);

  const mutate = useCallback((Pp) => {
    const E = evoRef.current;
    const rng = E.rng;
    const d = clamp(Pp.evoDepth, 0, 1);
    const p = (base) => clamp(base, 0, 1) * (0.4 + 0.6 * d);
    let changed = false;

    // --- harmonic drift: step to a related chord, never a random one ---
    if (rng() < p(Pp.evoChord)) {
      const nb = CHORD_NEIGHBORS[E.chord] || CHORD_KEYS;
      E.chord = pick(rng, nb.length ? nb : CHORD_KEYS);
      changed = true;
    }

    // --- transposition: bounded random walk through the chosen scale ---
    if (rng() < p(Pp.evoTranspose)) {
      const scale = SCALES[Pp.scale] || SCALES.chromatic;
      const stride = 1 + Math.floor(rng() * (1 + d * 2));
      const tryDeg = E.degree + E.dir * stride;
      const semi = degreeToSemi(scale, tryDeg);
      if (Math.abs(semi) <= Math.abs(Pp.evoRange)) {
        E.degree = tryDeg;
        E.transpose = semi;
      } else {
        E.dir = -E.dir; // bounced off the edge of the allowed range
      }
      changed = true;
    }

    // --- pattern mutation: small surgical edits to individual steps ---
    if (rng() < p(Pp.evoPattern)) {
      const edits = 1 + Math.floor(d * 2.99);
      for (let c = 0; c < edits; c++) {
        const vi = Math.floor(rng() * Math.max(1, Pp.voiceCount));
        const V = voicesRef.current[vi];
        if (!V || !V.steps.length) continue;
        V.steps = V.steps.map((s) => ({ ...s })); // never alias shared steps
        const i = Math.floor(rng() * V.steps.length);
        switch (Math.floor(rng() * 6)) {
          case 0: V.steps.push(V.steps.shift()); break;                                  // rotate
          case 1: { const j = Math.floor(rng() * V.steps.length); const tmp = V.steps[i]; V.steps[i] = V.steps[j]; V.steps[j] = tmp; break; } // swap
          case 2: V.steps[i].rest = !V.steps[i].rest; break;                             // punch a hole
          case 3: V.steps[i].oct = clamp(V.steps[i].oct + (rng() < 0.5 ? -1 : 1), -2, 2); break;
          case 4: V.steps[i].ratchet = rng() < 0.5 ? 1 : randInt(rng, 2, 4); break;
          case 5: V.steps[i].accent = !V.steps[i].accent; break;
          default: break;
        }
        // Occasionally grow or shrink the loop — shifts the polymeter itself.
        if (rng() < 0.25 * d) {
          const nl = clamp(V.steps.length + (rng() < 0.5 ? -1 : 1), 2, 32);
          V.steps = shapeSteps(V.steps, nl, 0).map((s) => ({ ...s }));
          V.idx = V.idx % V.steps.length;
        }
      }
      changed = true;
    }

    if (changed) {
      E.gen++;
      uiRef.current.dirty = true;
    }
  }, []);

  /* ------------------------------------------------------------- scheduler */

  const scheduler = useCallback(() => {
    const ctx = audioRef.current;
    const n = nodesRef.current;
    if (!ctx || !n) return;
    const Pp = pRef.current;
    const E = evoRef.current;
    const now = ctx.currentTime;
    const drifting = Pp.evoMode === "drift" || Pp.evoMode === "both";
    const mutating = Pp.evoMode === "mutate" || Pp.evoMode === "both";

    // Regenerate the reverb IR only when its shape actually changed.
    const irKey = `${Pp.verbSize}|${Pp.verbDecay}|${Pp.verbTone}`;
    if (Pp.verbMix > 0.001 && n._irKey !== irKey) {
      n._irKey = irKey;
      n.conv.buffer = makeImpulseResponse(ctx, Pp.verbSize, 1 + Pp.verbDecay, Pp.verbTone);
    }

    if (drifting) advanceDrift(Pp, now);
    // Drift rides on top of the knobs rather than replacing them, so the user
    // always keeps control and the movement stays relative to the patch.
    const amt = drifting ? clamp(Pp.evoTimbre, 0, 1) : 0;
    const Pe = amt > 0
      ? {
          ...Pp,
          cutoff: clamp(Pp.cutoff * Math.pow(2, lerpDrift(E.drift.cutoff) * amt * 1.5), 60, 20000),
          detune: clamp(Pp.detune + lerpDrift(E.drift.detune) * amt * 14, 0, 60),
          pan: clamp(Pp.pan + lerpDrift(E.drift.pan) * amt * 0.5, -1, 1),
          gate: clamp(Pp.gate * (1 + lerpDrift(E.drift.gate) * amt * 0.4), 0.05, 2),
        }
      : Pp;

    applyLive(ctx, n, Pe, now);

    const beat = 60 / Math.max(1, Pe.bpm);
    const sub = Pe.subdiv || 4;
    const stepDur = beat / sub;
    const swing = clamp(Pe.swing, 0, 0.75) * 0.5;

    // A backgrounded tab throttles setInterval to roughly 1Hz. Without this
    // resync the next wake-up finds a second of backlog and fires all of it at
    // once as a burst. Drop the backlog and pick up from the present instead.
    if (schedRef.current.next < now - 0.25) schedRef.current.next = now + 0.02;

    let guard = 0;
    while (schedRef.current.next < now + SCHEDULE_AHEAD && guard++ < 64) {
      const t = schedRef.current.next;
      const step = schedRef.current.step;

      if (mutating) {
        const period = Math.max(1, Math.round(Pe.evoRate * sub * 4)); // bars -> steps
        if (step - E.lastEvo >= period) {
          E.lastEvo = step;
          const before = E.chord;
          mutate(Pe);
          // Chord or transposition changes need the sequences rebuilt, but the
          // playhead stays put so the phrase keeps its momentum.
          if (before !== E.chord) rebuildAll(Pe, true);
        }
      }

      runStep(step, t, stepDur, Pe);

      schedRef.current.next = t + stepDur * (step % 2 === 0 ? 1 + swing : 1 - swing);
      schedRef.current.step = step + 1;
    }

    function runStep(step, t, sd, Pp2) {
      // --- global throttle: the sparse-texture control from the original ---
      if (Pp2.throttleMax > 0) {
        const th = throttleRef.current;
        th.count++;
        if (th.count < th.limit) return;
        th.count = 0;
        const lo = Math.max(1, Math.min(Pp2.throttleMin, Pp2.throttleMax));
        th.limit = randInt(E.rng, lo, Math.max(lo, Pp2.throttleMax));
      }

      const vc = clamp(Math.round(Pp2.voiceCount), 1, 3);
      const octs = [Pp2.oct1, Pp2.oct2, Pp2.oct3];
      for (let vi = 0; vi < vc; vi++) {
        const V = voicesRef.current[vi];
        if (!V || !V.steps.length) continue;
        const st = V.steps[V.idx % V.steps.length];
        V.idx++;
        if (V.idx >= V.steps.length) {
          V.idx = 0;
          V.cycle++;
          // Re-roll this voice's length at the top of each cycle.
          if (Pp2.lenMax > 0) rebuildVoice(vi, Pp2, false);
        }
        if (!st || st.rest) continue;
        if (Pp2.density < 1 && E.rng() > Pp2.density) continue;

        const pitch = clamp(
          E.transpose + (octs[vi] || 48) + Pp2.root + st.semi + st.oct * 12, 0, 127
        );
        const accent = st.accent || (Pp2.accentEvery > 0 && step % Math.round(Pp2.accentEvery) === 0);
        const vel = clamp(
          0.62 + (accent ? Pp2.accentAmt : 0) + (E.rng() * 2 - 1) * Pp2.humanVel * 0.5, 0.05, 1
        );
        const ratchets = clamp(
          Pp2.ratchet > 0 && E.rng() < Pp2.ratchet ? randInt(E.rng, 2, 4) : st.ratchet || 1, 1, 4
        );
        const jitter = ((E.rng() * 2 - 1) * Pp2.humanTime) / 1000;
        const gateDur = sd * clamp(Pp2.gate, 0.05, 2);

        for (let r = 0; r < ratchets; r++) {
          const rt = t + jitter + (sd / ratchets) * r;
          const dur = gateDur / ratchets;
          spawnNote(ctx, n, Pp2, { pitch, time: rt, dur, velocity: vel * (r === 0 ? 1 : 0.82), voice: vi, accent });
          const M = midiRef.current;
          if (M.armed) M.notes.push({ pitch, voice: vi + 1, time: (rt - M.start) * 1000, dur: dur * 1000, velocity: vel });
        }
        uiRef.current.notes[vi] = pitchName(pitch);
        uiRef.current.history.push({ pitch, voice: vi + 1 });
      }
      if (uiRef.current.history.length > 90) uiRef.current.history.splice(0, uiRef.current.history.length - 90);
    }
  }, [advanceDrift, mutate, rebuildAll, rebuildVoice]);

  /* --------------------------------------------------------- transport ---- */

  const ensureAudio = useCallback(() => {
    if (!audioRef.current || audioRef.current.state === "closed") {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      audioRef.current = new Ctor();
      nodesRef.current = buildGraph(audioRef.current);
    }
    return audioRef.current;
  }, []);

  const start = useCallback(() => {
    const ctx = ensureAudio();
    const n = nodesRef.current;
    if (ctx.state === "suspended") ctx.resume();
    const Pp = pRef.current;

    const E = evoRef.current;
    E.chord = Pp.chord;
    E.degree = 0; E.transpose = 0; E.dir = 1;
    E.lastEvo = -1e9; E.lastDrift = ctx.currentTime;
    E.rng = makeRng(Pp.evoSeed);
    E.driftRng = makeRng(Pp.evoSeed ^ 0x9e3779b9);
    rebuildAll(Pp, false);
    throttleRef.current = { count: 0, limit: 1 };
    uiRef.current = { notes: ["--", "--", "--"], history: [], dirty: true };

    const M = midiRef.current;
    if (M.armed && !M.started) { M.start = ctx.currentTime; M.started = true; }

    applyLive(ctx, n, Pp, ctx.currentTime);
    // Fade the master in rather than snapping it — no start-up thump.
    n.master.gain.cancelScheduledValues(ctx.currentTime);
    n.master.gain.setValueAtTime(0.0001, ctx.currentTime);
    n.master.gain.linearRampToValueAtTime(clamp(Pp.masterGain, 0, 1), ctx.currentTime + 0.05);

    schedRef.current.next = ctx.currentTime + 0.08;
    schedRef.current.step = 0;
    if (schedRef.current.timer) clearInterval(schedRef.current.timer);
    schedRef.current.timer = setInterval(scheduler, LOOKAHEAD_MS);

    startedAtRef.current = Date.now();
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)), 250);
    setPlaying(true);
  }, [ensureAudio, rebuildAll, scheduler]);

  const stop = useCallback(() => {
    if (schedRef.current.timer) { clearInterval(schedRef.current.timer); schedRef.current.timer = null; }
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    const ctx = audioRef.current;
    const n = nodesRef.current;
    if (ctx && n && ctx.state !== "closed") {
      // 60ms fade instead of an abrupt stop: already-scheduled notes ring out
      // into silence instead of being chopped mid-cycle (the classic click).
      const t = ctx.currentTime;
      n.master.gain.cancelScheduledValues(t);
      n.master.gain.setValueAtTime(Math.max(0.0001, n.master.gain.value), t);
      n.master.gain.linearRampToValueAtTime(0.0001, t + 0.06);
    }
    setPlaying(false);
    setElapsed(0);
    uiRef.current = { notes: ["--", "--", "--"], history: [], dirty: true };
  }, []);

  useEffect(() => () => {
    if (schedRef.current.timer) clearInterval(schedRef.current.timer);
    if (timerRef.current) clearInterval(timerRef.current);
    const ctx = audioRef.current;
    if (ctx && ctx.state !== "closed") ctx.close();
  }, []);

  // Rebuild sequences whenever a structural control moves. Picking a chord by
  // hand overrides wherever evolution has wandered to, but touching any other
  // structural knob must leave the evolved harmony alone.
  const lastChordRef = useRef(P.chord);
  useEffect(() => {
    if (lastChordRef.current !== P.chord) {
      lastChordRef.current = P.chord;
      evoRef.current.chord = P.chord;
    }
    rebuildAll(pRef.current, true);
  }, [P.chord, P.pattern, P.octaves, P.octOrder, P.steps, P.rotate, P.voiceOffset,
      P.poly, P.lenMin, P.lenMax, P.voiceCount, rebuildAll]);

  // Throttled UI mirror — the engine writes refs at audio rate, React reads
  // them 10x a second. Keeps a 32nd-note run at 300bpm from re-rendering 40x/s.
  useEffect(() => {
    const id = setInterval(() => {
      const E = evoRef.current;
      setUi({
        notes: [...uiRef.current.notes],
        history: uiRef.current.history.slice(-90),
        gen: E.gen,
        chord: E.chord,
        transpose: E.transpose,
        lens: voicesRef.current.map((v) => v.steps.length),
      });
      const M = midiRef.current;
      if (M.armed || M.notes.length) setMidiCount(M.notes.length);
    }, 100);
    return () => clearInterval(id);
  }, []);

  // Spacebar transport, ignored while typing in a field.
  useEffect(() => {
    const onKey = (e) => {
      if (e.code !== "Space" || /input|textarea|select/i.test(e.target.tagName)) return;
      e.preventDefault();
      playing ? stop() : start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, start, stop]);

  /* ------------------------------------------------------------- commands  */

  const loadPreset = useCallback((idx) => {
    const p = PRESETS[idx];
    if (!p) return;
    setPresetIdx(idx);
    const regs = p.registers || BASE_PATCH.registers;
    const patch = { ...BASE_PATCH, ...p };
    delete patch.name; delete patch.price;
    patch.oct1 = regs[Math.floor(Math.random() * regs.length)];
    patch.oct2 = regs[Math.floor(Math.random() * regs.length)];
    patch.oct3 = regs[Math.floor(Math.random() * regs.length)];
    patch.evoSeed = 1 + Math.floor(Math.random() * 99998);
    setP(patch);
    pRef.current = patch;
    evoRef.current.chord = patch.chord;
    lastChordRef.current = patch.chord;
    evoRef.current.rng = makeRng(patch.evoSeed);
    evoRef.current.driftRng = makeRng(patch.evoSeed ^ 0x9e3779b9);
    evoRef.current.gen = 0;
    evoRef.current.transpose = 0;
    evoRef.current.degree = 0;
    rebuildAll(patch, false);
  }, [rebuildAll]);

  const reseed = useCallback(() => {
    const s = 1 + Math.floor(Math.random() * 99998);
    set("evoSeed", s);
    const E = evoRef.current;
    E.rng = makeRng(s);
    E.driftRng = makeRng(s ^ 0x9e3779b9);
    E.gen = 0; E.degree = 0; E.transpose = 0; E.dir = 1; E.lastEvo = -1e9;
    E.chord = pRef.current.chord;
    rebuildAll({ ...pRef.current, evoSeed: s }, false);
  }, [set, rebuildAll]);

  const resetEvolution = useCallback(() => {
    const E = evoRef.current;
    E.gen = 0; E.degree = 0; E.transpose = 0; E.dir = 1; E.lastEvo = -1e9;
    E.chord = pRef.current.chord;
    rebuildAll(pRef.current, false);
  }, [rebuildAll]);

  const toggleMidi = useCallback(() => {
    const M = midiRef.current;
    if (M.armed) { M.armed = false; setMidiArmed(false); return; }
    M.notes = [];
    M.armed = true;
    M.started = false;
    const ctx = audioRef.current;
    if (ctx && playing) { M.start = ctx.currentTime; M.started = true; }
    setMidiCount(0);
    setMidiArmed(true);
  }, [playing]);

  const exportMidi = useCallback(() => {
    const M = midiRef.current;
    if (!M.notes.length) return;
    const data = buildMidiFile(M.notes, P.bpm);
    const url = URL.createObjectURL(new Blob([data], { type: "audio/midi" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `biggie-synth-${P.bpm}bpm-${Date.now()}.mid`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [P.bpm]);

  const clearMidi = useCallback(() => { midiRef.current.notes = []; setMidiCount(0); }, []);

  /* ------------------------------------------------------------- readouts  */

  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const subdivKey = Object.keys(SUBDIVISIONS).find((k) => SUBDIVISIONS[k] === P.subdiv) || "1/16";
  const stepMs = Math.round(60000 / (P.bpm * (P.subdiv || 4)));
  const lastMidi = midiCount ? midiRef.current.notes[midiCount - 1] : null;
  const midiDur = lastMidi ? ((lastMidi.time + lastMidi.dur) / 1000).toFixed(1) : "0.0";
  // Least common multiple of the active voice lengths = how long the pattern
  // takes to literally repeat itself. With 5 against 7 that is 35 steps.
  const cycleLen = (() => {
    const lens = ui.lens.slice(0, clamp(Math.round(P.voiceCount), 1, 3)).filter((x) => x > 0);
    if (!lens.length) return 0;
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    return lens.reduce((a, b) => (a * b) / gcd(a, b), 1);
  })();

  /* ---------------------------------------------------------------- render */

  return (
    <div style={{
      minHeight: "100vh", background: "#F5C518", color: RED, fontFamily: FONT,
      padding: "16px 12px", display: "flex", flexDirection: "column", gap: 10,
      maxWidth: 620, margin: "0 auto",
    }}>
      <style>{`
        @keyframes midiPulse{0%,100%{opacity:0.3}50%{opacity:1}}
        *{box-sizing:border-box;}
        button{-webkit-tap-highlight-color:transparent;}
      `}</style>

      {/* ===== HEADER ===== */}
      <div style={{
        background: "#F5C518", borderRadius: 14, padding: "16px 16px 12px", position: "relative",
        overflow: "hidden", border: `4px solid ${RED}`, boxShadow: `0 4px 0 ${DARKRED}, 0 6px 12px #00000022`,
      }}>
        <div style={{
          position: "absolute", inset: 0, opacity: 0.06, pointerEvents: "none",
          background: `repeating-linear-gradient(0deg,transparent,transparent 8px,${RED} 8px,${RED} 9px)`,
        }} />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", position: "relative", gap: 8 }}>
          <div>
            <div style={{
              fontSize: 36, fontWeight: 900, color: RED, letterSpacing: 2, lineHeight: 1,
              fontFamily: "'Arial Black','Impact',sans-serif",
              textShadow: `2px 2px 0 #F5C518, 3px 3px 0 ${DARKRED}`,
            }}>BIGGIE</div>
            <div style={{ fontSize: 13, fontWeight: 900, color: RED, letterSpacing: 5, marginTop: 2 }}>SIZE MEAL</div>
            <div style={{ fontSize: 8, color: "#B8111188", letterSpacing: 2, marginTop: 4, fontWeight: 700, fontStyle: "italic" }}>
              ★ Old Fashioned Synthesizers ★
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 24, fontWeight: 900, color: RED, fontVariantNumeric: "tabular-nums" }}>{fmtTime(elapsed)}</div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 8, fontWeight: 900, color: playing ? RED : "#B8111155" }}>{playing ? "PLAYING" : "STOPPED"}</span>
              <div style={{
                width: 12, height: 12, borderRadius: "50%", transition: "all 0.3s",
                background: playing ? RED : "#B8111133",
                boxShadow: playing ? `0 0 8px ${RED},0 0 16px #B8111166` : "none",
              }} />
            </div>
            <div style={{ fontSize: 7, color: "#B8111188", fontWeight: 900, marginTop: 5, letterSpacing: 1 }}>
              GEN {ui.gen} · {ui.chord.toUpperCase()}
              {ui.transpose !== 0 ? ` ${ui.transpose > 0 ? "+" : ""}${ui.transpose}` : ""}
            </div>
          </div>
        </div>
      </div>

      {/* ===== SCOPE + METERING ===== */}
      <Scope nodesRef={nodesRef} playing={playing} />

      {/* ===== NOTE READOUT ===== */}
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10,
        padding: "6px 10px", background: AMBER, borderRadius: 8, border: `3px solid ${RED}`,
      }}>
        <NoteTrail notes={ui.history} />
        <div style={{ display: "flex", gap: 10, flexShrink: 0 }}>
          {[0, 1, 2].slice(0, clamp(Math.round(P.voiceCount), 1, 3)).map((i) => (
            <div key={i} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 6, color: "#B8111188", fontWeight: 900, letterSpacing: 1 }}>VOICE {i + 1}</div>
              <span style={{ fontSize: 17, fontWeight: 900, color: RED }}>{ui.notes[i]}</span>
              <div style={{ fontSize: 6, color: "#B8111166", fontWeight: 900 }}>{ui.lens[i] || 0} st</div>
            </div>
          ))}
        </div>
      </div>

      {/* ===== TRANSPORT ===== */}
      <button onClick={playing ? stop : start} style={{
        padding: "14px 0", border: `4px solid ${RED}`, borderRadius: 10,
        background: playing ? RED : AMBER, color: playing ? GOLD : RED,
        fontFamily: FONT, fontSize: 18, fontWeight: 900, cursor: "pointer", letterSpacing: 4,
        boxShadow: playing ? `0 4px 0 #8A0E0E,0 0 20px #B8111133` : "0 4px 0 #C49000",
        transition: "all 0.15s",
      }}>{playing ? "■  STOP" : "▶  PLAY"}</button>

      {/* ===== VALUE MENU ===== */}
      <div style={{
        background: RED, borderRadius: 12, padding: "10px 12px", border: `4px solid ${GOLD}`,
        boxShadow: "inset 0 2px 6px #00000033, 0 4px 0 #8A0E0E",
      }}>
        <div style={{
          fontSize: 18, fontWeight: 900, color: GOLD, letterSpacing: 4, marginBottom: 8,
          textAlign: "center", textShadow: "1px 1px 0 #8A0E0E",
        }}>★ VALUE MENU ★</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: "center" }}>
          {PRESETS.map((p, i) => (
            <button key={p.name} onClick={() => loadPreset(i)} style={{
              padding: "6px 10px", fontWeight: 900, borderRadius: 6, cursor: "pointer",
              border: presetIdx === i ? `3px solid ${GOLD}` : "2px solid #FFD70066",
              background: presetIdx === i ? GOLD : "#9A0E0E",
              color: presetIdx === i ? RED : "#FFD700cc",
              fontFamily: FONT, fontSize: 9,
              boxShadow: presetIdx === i ? "0 2px 6px #FFD70044" : "none", transition: "all 0.12s",
            }}>
              {p.name} <span style={{ fontSize: 7, opacity: 0.7 }}>${p.price}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ===== TEMPO ===== */}
      <SectionPanel
        title="TEMPO"
        hint={`${P.bpm} BPM x ${subdivKey} = ${stepMs}ms/step${P.throttleMax > 0 ? ` · note every ${Math.min(P.throttleMin, P.throttleMax)}-${P.throttleMax} steps` : " · every step fires"}`}
      >
        <Row>
          <Knob label="BPM" value={P.bpm} min={20} max={300} step={1} onChange={(v) => set("bpm", v)} />
          <Toggle label="Subdivision" small options={Object.keys(SUBDIVISIONS)} value={subdivKey}
            onChange={(k) => set("subdiv", SUBDIVISIONS[k])} />
          <Knob label="Swing" value={P.swing} min={0} max={0.75} step={0.01} onChange={(v) => set("swing", v)} />
        </Row>
        <Row>
          <Knob label="Thr Min" value={P.throttleMin} min={0} max={100} step={1} onChange={(v) => set("throttleMin", v)} />
          <Knob label="Thr Max" value={P.throttleMax} min={0} max={100} step={1} onChange={(v) => set("throttleMax", v)} />
        </Row>
      </SectionPanel>

      {/* ===== ARPEGGIATOR ===== */}
      <SectionPanel
        title="ARPEGGIATOR"
        hint={`voice lengths ${ui.lens.slice(0, clamp(Math.round(P.voiceCount), 1, 3)).join(" / ")} · pattern repeats every ${cycleLen} steps`}
      >
        <ChipGrid label="Pattern" options={ARP_PATTERNS} value={P.pattern} onChange={(v) => set("pattern", v)} />
        <Row>
          <Toggle label="Oct Order" small options={OCT_ORDERS} value={P.octOrder} onChange={(v) => set("octOrder", v)} />
          <Knob label="Octaves" value={P.octaves} min={1} max={4} step={1} onChange={(v) => set("octaves", v)} />
          <Knob label="Rotate" value={P.rotate} min={0} max={16} step={1} onChange={(v) => set("rotate", v)} />
          <Knob label="V Offset" value={P.voiceOffset} min={0} max={8} step={1} onChange={(v) => set("voiceOffset", v)} />
        </Row>
        <Row>
          <Knob label="Steps" value={P.steps} min={0} max={32} step={1} onChange={(v) => set("steps", v)}
            format={(v) => (v === 0 ? "AUTO" : String(v))} />
          <Knob label="Polymeter" value={P.poly} min={-4} max={8} step={1} onChange={(v) => set("poly", v)} />
          <Knob label="Len Min" value={P.lenMin} min={0} max={16} step={1} onChange={(v) => set("lenMin", v)} />
          <Knob label="Len Max" value={P.lenMax} min={0} max={16} step={1} onChange={(v) => set("lenMax", v)}
            format={(v) => (v === 0 ? "OFF" : String(v))} />
        </Row>
        <Row>
          <Knob label="Gate" value={P.gate} min={0.05} max={2} step={0.01} onChange={(v) => set("gate", v)} />
          <Knob label="Density" value={P.density} min={0} max={1} step={0.01} onChange={(v) => set("density", v)} />
          <Knob label="Ratchet" value={P.ratchet} min={0} max={1} step={0.01} onChange={(v) => set("ratchet", v)} />
          <Knob label="Accent" value={P.accentEvery} min={0} max={16} step={1} onChange={(v) => set("accentEvery", v)}
            format={(v) => (v === 0 ? "OFF" : "/" + v)} />
          <Knob label="Acc Amt" value={P.accentAmt} min={0} max={0.38} step={0.01} onChange={(v) => set("accentAmt", v)} />
        </Row>
      </SectionPanel>

      {/* ===== HARMONY ===== */}
      <SectionPanel title="HARMONY" hint={`playing ${pitchName(P.oct1 + P.root)} ${ui.chord}${ui.transpose ? ` transposed ${ui.transpose > 0 ? "+" : ""}${ui.transpose}` : ""}`}>
        <ChipGrid label="Chord" options={CHORD_KEYS} value={P.chord} onChange={(v) => set("chord", v)} />
        <Row>
          <Knob label="Root" value={P.root} min={0} max={11} step={1} onChange={(v) => set("root", v)}
            format={(v) => NOTE_NAMES[v]} />
          <Toggle label="Scale" small options={SCALE_KEYS} value={P.scale} onChange={(v) => set("scale", v)} />
          <Knob label="Voices" value={P.voiceCount} min={1} max={3} step={1} onChange={(v) => set("voiceCount", v)} />
        </Row>
        <Row>
          <Knob label="V1 Oct" value={P.oct1} min={24} max={84} step={12} onChange={(v) => set("oct1", v)} format={pitchName} />
          <Knob label="V2 Oct" value={P.oct2} min={24} max={84} step={12} onChange={(v) => set("oct2", v)} format={pitchName} />
          <Knob label="V3 Oct" value={P.oct3} min={24} max={84} step={12} onChange={(v) => set("oct3", v)} format={pitchName} />
        </Row>
      </SectionPanel>

      {/* ===== EVOLVE ===== */}
      <SectionPanel
        title="EVOLVE"
        hint={P.evoMode === "off"
          ? "off — the patch stays exactly where you put it"
          : `${P.evoMode} · mutating every ${P.evoRate} bar${P.evoRate === 1 ? "" : "s"} · seed ${P.evoSeed} · generation ${ui.gen}`}
      >
        <Row>
          <Toggle label="Mode" small options={EVO_MODES} value={P.evoMode} onChange={(v) => set("evoMode", v)} />
          <Knob label="Rate" value={P.evoRate} min={1} max={32} step={1} unit="bar" onChange={(v) => set("evoRate", v)} />
          <Knob label="Depth" value={P.evoDepth} min={0} max={1} step={0.01} onChange={(v) => set("evoDepth", v)} />
        </Row>
        <div style={{ ...labelStyle, textAlign: "center", margin: "10px 0 4px" }}>Mutation Amounts</div>
        <Row>
          <Knob label="Chord" value={P.evoChord} min={0} max={1} step={0.01} onChange={(v) => set("evoChord", v)} />
          <Knob label="Pattern" value={P.evoPattern} min={0} max={1} step={0.01} onChange={(v) => set("evoPattern", v)} />
          <Knob label="Transpose" value={P.evoTranspose} min={0} max={1} step={0.01} onChange={(v) => set("evoTranspose", v)} />
          <Knob label="Range" value={P.evoRange} min={0} max={24} step={1} unit="st" onChange={(v) => set("evoRange", v)} />
        </Row>
        <div style={{ ...labelStyle, textAlign: "center", margin: "10px 0 4px" }}>Continuous Drift &amp; Humanize</div>
        <Row>
          <Knob label="Timbre" value={P.evoTimbre} min={0} max={1} step={0.01} onChange={(v) => set("evoTimbre", v)} />
          <Knob label="Drift Rate" value={P.driftRate} min={0.5} max={60} step={0.5} unit="s" onChange={(v) => set("driftRate", v)} />
          <Knob label="Hum Time" value={P.humanTime} min={0} max={40} step={1} unit="ms" onChange={(v) => set("humanTime", v)} />
          <Knob label="Hum Vel" value={P.humanVel} min={0} max={1} step={0.01} onChange={(v) => set("humanVel", v)} />
        </Row>
        <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
          <button onClick={reseed} style={{
            flex: 1, padding: "7px 0", border: `2px solid ${RED}`, borderRadius: 6, background: "transparent",
            color: RED, fontFamily: FONT, fontSize: 9, fontWeight: 900, cursor: "pointer", letterSpacing: 1,
          }}>⟳ RESEED</button>
          <button onClick={resetEvolution} style={{
            flex: 1, padding: "7px 0", border: `2px solid ${RED}`, borderRadius: 6, background: "transparent",
            color: RED, fontFamily: FONT, fontSize: 9, fontWeight: 900, cursor: "pointer", letterSpacing: 1,
          }}>↺ RESET EVO</button>
        </div>
      </SectionPanel>

      {/* ===== OSCILLATORS ===== */}
      <SectionPanel title="OSCILLATORS" hint={`${P.unison ? "2x unison" : "single"} · ${P.waveform} trimmed to ${(WAVE_TRIM[P.waveform] * 100).toFixed(0)}% for equal loudness`}>
        <Row>
          <Toggle label="Waveform" small options={WAVEFORMS} value={P.waveform} onChange={(v) => set("waveform", v)} />
          <Toggle label="Unison" small options={["on", "off"]} value={P.unison ? "on" : "off"}
            onChange={(v) => set("unison", v === "on")} />
        </Row>
        <Row>
          <Knob label="Detune" value={P.detune} min={0} max={50} step={1} unit="¢" onChange={(v) => set("detune", v)} />
          <Knob label="Attack" value={P.attack} min={0.0015} max={1.5} step={0.001} unit="s" onChange={(v) => set("attack", v)} />
          <Knob label="Decay" value={P.decay} min={0.005} max={2} step={0.005} unit="s" onChange={(v) => set("decay", v)} />
          <Knob label="Sustain" value={P.sustain} min={0} max={1} step={0.01} onChange={(v) => set("sustain", v)} />
          <Knob label="Release" value={P.release} min={0.01} max={3} step={0.01} unit="s" onChange={(v) => set("release", v)} />
        </Row>
      </SectionPanel>

      {/* ===== FILTER ===== */}
      <SectionPanel title="FILTER" hint={`resonance compensated by ${gainToDb(qCompensation(P.reso)).toFixed(1)} dB to protect headroom`}>
        <Row>
          <Knob label="Cutoff" value={P.cutoff} min={80} max={20000} step={20} unit="Hz" onChange={(v) => set("cutoff", v)} />
          <Knob label="Reso" value={P.reso} min={0.1} max={18} step={0.1} onChange={(v) => set("reso", v)} />
          <Knob label="Env Amt" value={P.filterEnv} min={0} max={1} step={0.01} onChange={(v) => set("filterEnv", v)} />
          <Knob label="Env Dec" value={P.filterDecay} min={0.02} max={2} step={0.01} unit="s" onChange={(v) => set("filterDecay", v)} />
          <Knob label="Low Cut" value={P.lowCut} min={10} max={400} step={5} unit="Hz" onChange={(v) => set("lowCut", v)} />
        </Row>
      </SectionPanel>

      {/* ===== SPACE ===== */}
      <SectionPanel title="SPACE" hint="delay is tempo-synced; both sends are equal-power so mix never adds level">
        <Row>
          <Knob label="Delay" value={P.delayMix} min={0} max={1} step={0.01} onChange={(v) => set("delayMix", v)} />
          <Toggle label="Time" small options={Object.keys(DELAY_DIVS)} value={P.delayDiv} onChange={(v) => set("delayDiv", v)} />
          <Knob label="Feedbk" value={P.delayFb} min={0} max={0.85} step={0.01} onChange={(v) => set("delayFb", v)} />
          <Knob label="Damp" value={P.delayDamp} min={300} max={18000} step={100} unit="Hz" onChange={(v) => set("delayDamp", v)} />
        </Row>
        <Row>
          <Knob label="Reverb" value={P.verbMix} min={0} max={1} step={0.01} onChange={(v) => set("verbMix", v)} />
          <Knob label="Size" value={P.verbSize} min={0.2} max={8} step={0.1} unit="s" onChange={(v) => set("verbSize", v)} />
          <Knob label="Decay" value={P.verbDecay} min={0.5} max={6} step={0.1} onChange={(v) => set("verbDecay", v)} />
          <Knob label="Tone" value={P.verbTone} min={0.03} max={1} step={0.01} onChange={(v) => set("verbTone", v)} />
        </Row>
      </SectionPanel>

      {/* ===== OUTPUT ===== */}
      <SectionPanel
        title="OUTPUT"
        hint={`auto trim ${gainToDb(voiceCompensation(P.voiceCount) * (1 - 0.25 * P.drive)).toFixed(1)} dB · limiter ${P.limiterOn ? "-2 dBFS" : "BYPASS"} · ceiling -0.2 dBFS always on`}
      >
        <Row>
          <Knob label="Osc Gain" value={P.oscGain} min={0} max={1} step={0.01} onChange={(v) => set("oscGain", v)} />
          <Knob label="Drive" value={P.drive} min={0} max={1} step={0.01} onChange={(v) => set("drive", v)} />
          <Knob label="Headroom" value={P.headroom} min={-24} max={0} step={0.5} unit="dB" onChange={(v) => set("headroom", v)} />
          <Knob label="Master" value={P.masterGain} min={0} max={1} step={0.01} onChange={(v) => set("masterGain", v)} />
        </Row>
        <Row>
          <Knob label="Spread" value={P.spread} min={0} max={1} step={0.01} onChange={(v) => set("spread", v)} />
          <Knob label="Pan" value={P.pan} min={-1} max={1} step={0.01} onChange={(v) => set("pan", v)} />
          <Toggle label="Limiter" small options={["on", "off"]} value={P.limiterOn ? "on" : "off"}
            onChange={(v) => set("limiterOn", v === "on")} />
        </Row>
      </SectionPanel>

      {/* ===== MIDI ===== */}
      <div style={{
        background: AMBER, borderRadius: 10, padding: 12, position: "relative", overflow: "hidden",
        border: `3px solid ${midiArmed ? RED : "#B8111188"}`,
      }}>
        {midiArmed && <div style={{
          position: "absolute", top: 0, left: 0, right: 0, height: 3,
          background: `linear-gradient(90deg,${RED},${GOLD},${RED})`,
          animation: "midiPulse 1.5s ease-in-out infinite",
        }} />}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div>
            <span style={{ fontSize: 14, fontWeight: 900, color: RED, letterSpacing: 2 }}>MIDI REC</span>
            {midiArmed && <span style={{ fontSize: 9, color: RED, marginLeft: 8, fontWeight: 700 }}>● REC</span>}
          </div>
          <div style={{ fontSize: 9, color: "#B8111188", fontWeight: 700 }}>
            {midiCount} notes · {midiDur}s · {P.bpm}bpm
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={toggleMidi} style={{
            flex: 1, padding: "8px 0", border: `2px solid ${RED}`, borderRadius: 6,
            background: midiArmed ? RED : "transparent", color: midiArmed ? GOLD : RED,
            fontFamily: FONT, fontSize: 10, fontWeight: 900, cursor: "pointer", letterSpacing: 1,
          }}>{midiArmed ? "■ STOP REC" : "● ARM REC"}</button>
          <button onClick={exportMidi} disabled={midiCount === 0} style={{
            flex: 1, padding: "8px 0", border: `2px solid ${RED}`, borderRadius: 6,
            background: midiCount > 0 ? "#B8111122" : "transparent",
            color: midiCount > 0 ? RED : "#B8111144", fontFamily: FONT, fontSize: 10, fontWeight: 900,
            cursor: midiCount > 0 ? "pointer" : "default", letterSpacing: 1, opacity: midiCount > 0 ? 1 : 0.5,
          }}>↓ EXPORT .MID</button>
          <button onClick={clearMidi} disabled={midiCount === 0} style={{
            padding: "8px 12px", border: `2px solid ${RED}`, borderRadius: 6, background: "transparent",
            color: midiCount > 0 ? RED : "#B8111144", fontFamily: FONT, fontSize: 10, fontWeight: 900,
            cursor: midiCount > 0 ? "pointer" : "default", opacity: midiCount > 0 ? 1 : 0.5,
          }}>✕</button>
        </div>
        <div style={{ fontSize: 8, color: "#B8111166", textAlign: "center", marginTop: 6, fontWeight: 700 }}>
          Captures real velocity, gate length, ratchets and every evolution step
        </div>
      </div>

      {/* ===== FOOTER ===== */}
      <div style={{
        fontSize: 7, color: "#B8111155", textAlign: "center", letterSpacing: 1.5, padding: "8px 0",
        borderTop: "2px solid #B8111122", fontWeight: 700,
      }}>
        DRAG KNOBS ↕ · WHEEL TO NUDGE · SHIFT = FINE · SPACE = PLAY/STOP · ALL PARAMS LIVE
        <br />★ BIGGIE SIZE YOUR SOUND ★ WHERE'S THE BEEF? ★
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------------
   Named exports for the test suite (see test/). The default export above is the
   component; these are the pure pieces the tests drive directly, including
   against a real OfflineAudioContext.
   -------------------------------------------------------------------------- */
export {
  CHORD_INTERVALS, CHORD_KEYS, CHORD_NEIGHBORS, SCALES, SCALE_KEYS, ARP_PATTERNS,
  OCT_ORDERS, WAVEFORMS, WAVE_TRIM, SUBDIVISIONS, DELAY_DIVS, NOTE_NAMES,
  BASE_PATCH, PRESETS, buildArpSequence, shapeSteps, makeSteps, buildMidiFile,
  makeCeilingCurve, makeDriveCurve, makeIdentityCurve, qCompensation,
  voiceCompensation, degreeToSemi, makeRng, pitch2freq, pitchName, clamp,
  lerpDrift, smooth, buildGraph, applyLive, spawnNote, makeImpulseResponse,
};
