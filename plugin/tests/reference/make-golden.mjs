// Generates golden note lists from the WEB VERSION's own sequencer code, so the
// C++ port can be checked against it note-for-note.
//
// It does not re-implement anything: it cuts the real scheduler (rebuildVoice,
// mutate, scheduler/runStep) out of src/ArpSynth.jsx, runs it with React's hooks
// shimmed away and spawnNote() replaced by a recorder, and drives it with a
// fake clock exactly like the browser's setInterval loop would.
//
// Usage (from a checkout of the web version, after `npm ci && npm run build`):
//   node /path/to/make-golden.mjs /path/to/web-checkout  > golden-notes.json
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const web = resolve(process.argv[2] || ".");
const T = await import(pathToFileURL(resolve(web, "build/harness.mjs")).href);
const src = readFileSync(resolve(web, "src/ArpSynth.jsx"), "utf8");

const cut = (from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error("could not find " + from);
  return src.slice(a, b);
};
// The real sequencing + evolution + scheduler code, verbatim.
const body = cut("const rebuildVoice = useCallback(", "/* --------------------------------------------------------- transport ---- */");
// Two tiny internal helpers the scheduler uses (not exported), also verbatim.
const helpers = cut("const randInt = (rng, lo, hi)", "/* ------------------------------------------------------- waveshaper curves */");

const factory = new Function(
  "useCallback", "voicesRef", "evoRef", "throttleRef", "midiRef", "uiRef", "schedRef",
  "audioRef", "nodesRef", "pRef", "spawnNote", "applyLive", "makeImpulseResponse", "SCHEDULE_AHEAD",
  "CHORD_INTERVALS", "CHORD_KEYS", "CHORD_NEIGHBORS", "SCALES", "buildArpSequence", "shapeSteps",
  "makeSteps", "degreeToSemi", "pitchName", "clamp", "lerpDrift", "lerp", "smooth",
  helpers + "\n" + body + "\n return { rebuildAll, scheduler };"
);

function run(patch, seconds) {
  const P = { ...T.BASE_PATCH, ...patch };
  const notes = [];
  const ctx = { currentTime: 0, sampleRate: 48000 };
  const refs = {
    voicesRef: { current: [0, 1, 2].map(() => ({ steps: [], idx: 0, cycle: 0 })) },
    evoRef: { current: {
      rng: T.makeRng(P.evoSeed), driftRng: T.makeRng(P.evoSeed ^ 0x9e3779b9),
      gen: 0, chord: P.chord, degree: 0, transpose: 0, dir: 1, lastEvo: -1e9, lastDrift: 0,
      drift: { cutoff: { a: 0, b: 0, t: 1 }, detune: { a: 0, b: 0, t: 1 }, pan: { a: 0, b: 0, t: 1 }, gate: { a: 0, b: 0, t: 1 } },
    } },
    throttleRef: { current: { count: 0, limit: 1 } },
    midiRef: { current: { armed: false, notes: [], start: 0, started: false } },
    uiRef: { current: { notes: ["--", "--", "--"], history: [], dirty: false } },
    schedRef: { current: { next: 0, step: 0, timer: null } },
    audioRef: { current: ctx },
    nodesRef: { current: { _irKey: "", conv: {} } },
    pRef: { current: P },
  };
  const chords = [];
  const spawn = (c, n, Pp, o) => notes.push([
    +o.time.toFixed(9), o.pitch, +o.dur.toFixed(9), +o.velocity.toFixed(9), o.voice, o.accent ? 1 : 0,
  ]);
  const { rebuildAll, scheduler } = factory(
    (f) => f, refs.voicesRef, refs.evoRef, refs.throttleRef, refs.midiRef, refs.uiRef, refs.schedRef,
    refs.audioRef, refs.nodesRef, refs.pRef, spawn, () => {}, () => ({}), 0.12,
    T.CHORD_INTERVALS, T.CHORD_KEYS, T.CHORD_NEIGHBORS, T.SCALES, T.buildArpSequence, T.shapeSteps,
    T.makeSteps, T.degreeToSemi, T.pitchName, T.clamp, T.lerpDrift,
    (a, b, t) => a + (b - a) * t, (t) => 0.5 - 0.5 * Math.cos(Math.PI * T.clamp(t, 0, 1)),
  );

  // Exactly what start() does (ArpSynth.jsx, `const start = useCallback`).
  const E = refs.evoRef.current;
  E.chord = P.chord; E.degree = 0; E.transpose = 0; E.dir = 1;
  E.lastEvo = -1e9; E.lastDrift = ctx.currentTime;
  E.rng = T.makeRng(P.evoSeed); E.driftRng = T.makeRng(P.evoSeed ^ 0x9e3779b9);
  rebuildAll(P, false);
  refs.schedRef.current.next = ctx.currentTime + 0.08;
  refs.schedRef.current.step = 0;

  // The browser's setInterval(scheduler, 25), with a perfectly steady clock.
  let lastGen = -1;
  for (let t = 0; t <= seconds; t += 0.025) {
    ctx.currentTime = t;
    scheduler();
    if (E.gen !== lastGen) { lastGen = E.gen; chords.push([E.gen, E.chord, E.transpose]); }
  }
  return { notes: notes.filter((n) => n[0] < seconds), evolution: chords };
}

// Scenarios: every preset (registers fixed so they are reproducible), plus
// patches that hit each corner of the sequencer.
const scenarios = [];
const presetPatch = (p) => {
  const q = { ...p }; delete q.name; delete q.price;
  const regs = p.registers || T.BASE_PATCH.registers;
  return { ...q, oct1: regs[0], oct2: regs[1 % regs.length], oct3: regs[2 % regs.length], evoSeed: 4242 };
};
scenarios.push({ name: "default", patch: {} });
for (const p of T.PRESETS) scenarios.push({ name: "preset " + p.name, patch: presetPatch(p) });
for (const pat of T.ARP_PATTERNS) for (const oo of T.OCT_ORDERS)
  scenarios.push({ name: `pattern ${pat}/${oo}`, patch: { pattern: pat, octOrder: oo, octaves: 3, voiceCount: 3, chord: "minor13", evoSeed: 99 } });
scenarios.push({ name: "swing+humanize+ratchet+density", patch: { swing: 0.6, humanTime: 25, humanVel: 0.8, ratchet: 0.5, density: 0.6, accentEvery: 3, voiceCount: 3, evoSeed: 31337 } });
scenarios.push({ name: "polymeter lenMin/lenMax", patch: { lenMin: 2, lenMax: 11, poly: 3, steps: 9, rotate: 5, voiceOffset: 3, voiceCount: 3, evoSeed: 5 } });
scenarios.push({ name: "throttle", patch: { throttleMin: 3, throttleMax: 9, evoSeed: 77 } });
scenarios.push({ name: "mutate everything", patch: { evoMode: "mutate", evoRate: 1, evoDepth: 1, evoChord: 1, evoPattern: 1, evoTranspose: 1, evoRange: 24, scale: "blues", voiceCount: 3, lenMax: 0, evoSeed: 2024 } });
scenarios.push({ name: "mutate + lens", patch: { evoMode: "mutate", evoRate: 2, evoDepth: 0.7, lenMin: 3, lenMax: 9, poly: -2, subdiv: 1.5, voiceCount: 3, ratchet: 0.2, evoSeed: 8 } });
scenarios.push({ name: "1/16T fast", patch: { bpm: 180, subdiv: 6, pattern: "walk", octaves: 4, octOrder: "alt", evoMode: "mutate", evoRate: 1, evoSeed: 123 } });

const out = scenarios.map((s) => ({ name: s.name, patch: { ...T.BASE_PATCH, ...s.patch }, seconds: 40, ...run(s.patch, 40) }));
process.stdout.write(JSON.stringify({ generatedFrom: "src/ArpSynth.jsx (claude/audio-signal-chain-optimize-9ckve6)", scenarios: out }));
