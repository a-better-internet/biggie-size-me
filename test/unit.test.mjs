import * as T from "../build/harness.mjs";
import { makeMockContext, log } from "./mockaudio.mjs";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log("  FAIL:", m); } };
const section = (s) => console.log("\n== " + s);

/* ---------------------------------------------------- 1. arp sequences ---- */
section("arpeggio sequence generation");
let seqCount = 0;
for (const chord of T.CHORD_KEYS) {
  for (const pat of T.ARP_PATTERNS) {
    for (const oct of [1, 2, 3, 4]) {
      for (const order of T.OCT_ORDERS) {
        const rng = T.makeRng(99);
        const seq = T.buildArpSequence(T.CHORD_INTERVALS[chord], pat, oct, order, rng);
        seqCount++;
        if (!seq.length) { ok(false, `empty seq ${chord}/${pat}/${oct}/${order}`); continue; }
        for (const s of seq) {
          if (!Number.isFinite(s)) { ok(false, `non-finite semitone ${chord}/${pat}/${oct}/${order}`); break; }
        }
      }
    }
  }
}
ok(true, "");
console.log(`  ${seqCount} pattern/chord/octave combinations, all finite`);

// A 1-note "chord" must not break any pattern.
for (const pat of T.ARP_PATTERNS) {
  const s = T.buildArpSequence([0], pat, 1, "up", T.makeRng(1));
  ok(s.length > 0 && s.every(Number.isFinite), `single-tone chord survives ${pat}`);
}
ok(T.buildArpSequence([], "up", 1, "up", T.makeRng(1)).length > 0, "empty chord falls back");

section("step shaping / polymeter");
const base = T.makeSteps([0, 4, 7]);
ok(T.shapeSteps(base, 7, 0).length === 7, "sequence extends past source length");
ok(T.shapeSteps(base, 0, 0).length === 3, "length 0 means natural length");
ok(T.shapeSteps(base, 3, 1)[0].semi === 4, "rotate offsets the start");
ok(T.shapeSteps([], 5, 0).length === 5, "empty source still yields steps");

/* ------------------------------------------------- 2. gain-stage curves --- */
section("clipping guarantees");
const ceil = T.makeCeilingCurve(0.98, 0.8);
let ceilMax = 0, mono = true;
for (let i = 0; i < ceil.length; i++) {
  ceilMax = Math.max(ceilMax, Math.abs(ceil[i]));
  if (i && ceil[i] < ceil[i - 1] - 1e-9) mono = false;
}
ok(ceilMax <= 0.98 + 1e-6, `ceiling curve max ${ceilMax.toFixed(4)} <= 0.98`);
ok(mono, "ceiling curve is monotonic (no fold-back distortion)");
// Below the knee it must be transparent.
const idx = (x) => Math.round(((x + 1) / 2) * (ceil.length - 1));
ok(Math.abs(ceil[idx(0.75)] - 0.75) < 1e-3, "ceiling is linear below the knee");
ok(Math.abs(ceil[idx(-0.75)] + 0.75) < 1e-3, "ceiling is symmetric");
console.log(`  0 dBFS overload -> ${(20 * Math.log10(ceilMax)).toFixed(2)} dBFS out (hard guarantee)`);

for (const d of [0, 0.25, 0.5, 0.75, 1]) {
  const c = T.makeDriveCurve(d);
  let m = 0;
  for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  ok(m <= 1.0001, `drive ${d} curve peaks at ${m.toFixed(4)} (unity, no level gain)`);
}

section("compensation math");
ok(T.qCompensation(0.1) > 0.9, "no resonance -> almost no trim");
console.log(`  Q=0.7 -> ${(20 * Math.log10(T.qCompensation(0.7))).toFixed(1)} dB, ` +
            `Q=8 -> ${(20 * Math.log10(T.qCompensation(8))).toFixed(1)} dB, ` +
            `Q=18 -> ${(20 * Math.log10(T.qCompensation(18))).toFixed(1)} dB`);
ok(T.qCompensation(18) < T.qCompensation(8) && T.qCompensation(8) < T.qCompensation(1), "trim grows with resonance");
ok(Math.abs(T.voiceCompensation(1) - 1) < 1e-9, "1 voice = unity");
ok(Math.abs(T.voiceCompensation(4) - 0.5) < 1e-9, "4 voices = -6 dB");

// Analytic worst case through the whole chain.
section("worst-case level through the chain");
const worst = (P) => {
  const notePeak = P.oscGain * T.WAVE_TRIM[P.waveform] * T.qCompensation(P.reso) * 1.0;
  const resPeak = notePeak * (1 + P.reso);                 // filter resonant boost
  const busPeak = resPeak * P.voiceCount;                  // fully correlated worst case
  const trimmed = busPeak * T.voiceCompensation(P.voiceCount) * (1 - 0.25 * P.drive);
  const afterHead = trimmed * Math.pow(10, P.headroom / 20);
  const afterMaster = afterHead * P.masterGain;
  // limiter: -2 dBFS threshold, 20:1
  const db = 20 * Math.log10(Math.max(1e-9, afterMaster));
  const limDb = db > -2 ? -2 + (db + 2) / 20 : db;
  return { pre: afterMaster, post: Math.pow(10, limDb / 20) };
};
const nightmare = { ...T.BASE_PATCH, oscGain: 1, waveform: "square", reso: 18, voiceCount: 3, drive: 1, headroom: 0, masterGain: 1 };
const w = worst(nightmare);
console.log(`  everything maxed: ${(20 * Math.log10(w.pre)).toFixed(1)} dBFS into limiter -> ${(20 * Math.log10(w.post)).toFixed(1)} dBFS out -> ceiling clamps to -0.18 dBFS`);
ok(w.post < 1.0, "limiter alone keeps the nightmare patch under 0 dBFS");
const dflt = worst(T.BASE_PATCH);
console.log(`  default patch:    ${(20 * Math.log10(dflt.pre)).toFixed(1)} dBFS into limiter (limiter idle)`);
ok(dflt.pre < 1.0, "default patch never reaches the limiter");

/* ------------------------------------------------------- 3. scale walk --- */
section("scale-quantised transposition");
for (const sk of T.SCALE_KEYS) {
  const sc = T.SCALES[sk];
  for (let d = -20; d <= 20; d++) {
    const s = T.degreeToSemi(sc, d);
    if (!Number.isFinite(s)) { ok(false, `degreeToSemi ${sk}/${d}`); break; }
  }
}
ok(T.degreeToSemi(T.SCALES.major, 0) === 0, "degree 0 is the root");
ok(T.degreeToSemi(T.SCALES.major, 7) === 12, "one full scale = one octave");
ok(T.degreeToSemi(T.SCALES.major, -7) === -12, "negative degrees mirror");

/* ---------------------------------------------------------- 4. naming ---- */
section("note naming");
ok(T.NOTE_NAMES.length === 12, "12 note names (the original had 11 - G# was missing)");
ok(T.pitchName(60) === "C4", "60 = C4");
ok(T.pitchName(68) === "G#4", "68 = G#4  <- was 'A4' before the fix");
ok(T.pitchName(71) === "B4", "71 = B4   <- was undefined before the fix");
ok(T.pitchName(NaN) === "--", "NaN is displayed, not crashed on");
ok(T.pitch2freq(69) === 440, "A4 = 440Hz");
ok(Number.isFinite(T.pitch2freq(NaN)) === false || T.pitch2freq(-999) > 0, "pitch2freq clamps");
ok(T.pitch2freq(-999) > 0 && T.pitch2freq(9999) < 25000, "pitch2freq clamps to MIDI range");

/* ------------------------------------------------------------- 5. MIDI --- */
section("MIDI export");
const notes = [
  { pitch: 60, voice: 1, time: 0, dur: 250, velocity: 0.8 },
  { pitch: 64, voice: 2, time: 125, dur: 250, velocity: 0.5 },
  { pitch: 67, voice: 1, time: 250, dur: 500, velocity: 1.0 },
];
const mid = T.buildMidiFile(notes, 120);
const str = (a, o, n) => Array.from(a.slice(o, o + n)).map((c) => String.fromCharCode(c)).join("");
ok(str(mid, 0, 4) === "MThd", "MThd header");
ok(str(mid, 14, 4) === "MTrk", "MTrk chunk");
const trkLen = (mid[18] << 24) | (mid[19] << 16) | (mid[20] << 8) | mid[21];
ok(trkLen === mid.length - 22, `declared track length ${trkLen} matches actual ${mid.length - 22}`);
ok(mid[mid.length - 3] === 0xff && mid[mid.length - 2] === 0x2f, "ends with end-of-track meta");
// Walk the stream and confirm on/off pairing.
let p = 22, onCount = 0, offCount = 0, guard = 0;
while (p < mid.length && guard++ < 1000) {
  while (mid[p] & 0x80) p++;
  p++;
  const st = mid[p];
  if (st === 0xff) { p += 2; const len = mid[p]; p += 1 + len; continue; }
  if ((st & 0xf0) === 0x90) onCount++;
  if ((st & 0xf0) === 0x80) offCount++;
  p += 3;
}
ok(onCount === 3 && offCount === 3, `every note-on has a note-off (${onCount}/${offCount})`);
const velNotes = [{ pitch: 60, voice: 1, time: 0, dur: 100, velocity: 0.001 }];
ok(T.buildMidiFile(velNotes, 120).length > 0, "near-zero velocity still produces a legal file");
ok(T.buildMidiFile([{ pitch: 999, voice: 9, time: 0, dur: 1, velocity: 5 }], 120).length > 0, "out-of-range input is clamped, not crashed on");

/* ------------------------------------------- 6. graph + note spawning ----- */
section("audio graph construction");
const ctx = makeMockContext();
const g = T.buildGraph(ctx);
ok(g.voices.length === 3, "3 voice buses");
const reach = (from, to, seen = new Set()) => {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return (from.outs || []).some((o) => reach(o, to, seen));
};
ok(reach(g.bus, ctx.destination), "bus reaches destination");
ok(reach(g.voices[0].pan, ctx.destination), "voice 1 reaches destination");
ok(reach(g.voices[2].pan, ctx.destination), "voice 3 reaches destination");
ok(reach(g.delay, g.delay), "delay feedback loop is closed");
// Order check: limiter and ceiling must be the final stages.
ok(g.master.outs.includes(g.limiter), "master feeds the limiter (limiter is last)");
ok(g.limiter.outs.includes(g.ceiling), "limiter feeds the ceiling");
ok(g.ceiling.outs.includes(g.analyser) && g.analyser.outs.includes(ctx.destination), "ceiling -> analyser -> out");
ok(g.ceiling.curve && g.ceiling.oversample === "none",
  "ceiling shaper is armed and NOT oversampled (oversampling rings past the curve endpoints)");
ok(g.drive.oversample === "4x", "drive is 4x oversampled (anti-alias)");
ok(g.delayGuard.curve, "feedback loop has its own soft ceiling");
ok(g.conv.normalize === false, "convolver auto-normalisation off (we normalise the IR)");

section("impulse response normalisation");
// Convolution gain tracks the IR's energy, not its peak, so the invariant that
// matters is unit L2 norm: reverb level must not change with size or decay.
for (const [size, dec, tone] of [[0.2, 1.5, 0.03], [2.2, 3.5, 0.35], [8, 7, 1]]) {
  const ir = T.makeImpulseResponse(ctx, size, dec, tone);
  let bad = 0, peak = 0;
  const norms = [];
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    let e = 0;
    for (let i = 0; i < d.length; i++) {
      if (!Number.isFinite(d[i])) bad++;
      e += d[i] * d[i];
      if (Math.abs(d[i]) > peak) peak = Math.abs(d[i]);
    }
    norms.push(Math.sqrt(e));
  }
  ok(bad === 0, `IR ${size}s contains no non-finite samples`);
  ok(norms.every((n) => Math.abs(n - 0.7) < 0.01), `IR ${size}s energy-normalised (L2 ${norms.map((n) => n.toFixed(3)).join("/")})`);
  ok(peak < 1, `IR ${size}s peak ${peak.toFixed(3)} below unity`);
}

section("per-note voice spawning across the whole parameter space");
log.errors.length = 0;
let spawned = 0;
for (const wave of T.WAVEFORMS) {
  for (const reso of [0.1, 0.7, 8, 18]) {
    for (const env of [0, 0.5, 1]) {
      for (const uni of [true, false]) {
        for (const atk of [0.0015, 0.5, 1.5]) {
          const P = { ...T.BASE_PATCH, waveform: wave, reso, filterEnv: env, unison: uni, attack: atk };
          for (const pitch of [0, 24, 60, 127]) {
            T.spawnNote(ctx, g, P, { pitch, time: ctx.currentTime + 0.1, dur: 0.2, velocity: 0.8, voice: 0, accent: true });
            spawned++;
          }
        }
      }
    }
  }
}
// Extremes that would have thrown in the original.
T.spawnNote(ctx, g, { ...T.BASE_PATCH, oscGain: 0, cutoff: 80, reso: 18 }, { pitch: 0, time: 0, dur: 0.001, velocity: 0, voice: 0 });
T.spawnNote(ctx, g, { ...T.BASE_PATCH, oscGain: 1, cutoff: 20000, gate: 2 }, { pitch: 127, time: 0, dur: 5, velocity: 1, voice: 2 });
T.spawnNote(ctx, g, T.BASE_PATCH, { pitch: NaN, time: 0.5, dur: 0.1, velocity: 0.5, voice: 0 });
T.spawnNote(ctx, g, T.BASE_PATCH, { pitch: 60, time: 0.5, dur: 0.1, velocity: 0.5, voice: 9 }); // no such voice
ok(log.errors.length === 0, `${spawned + 4} notes spawned, ${log.errors.length} AudioParam violations`);
if (log.errors.length) console.log("   ", [...new Set(log.errors)].slice(0, 8).join("\n    "));

section("applyLive across extremes");
log.errors.length = 0;
for (const drive of [0, 0.5, 1]) {
  for (const fb of [0, 0.85, 2]) {
    for (const vc of [1, 2, 3]) {
      for (const hr of [-24, 0]) {
        for (const div of Object.keys(T.DELAY_DIVS)) {
          for (const bpm of [20, 300]) {
            T.applyLive(ctx, g, { ...T.BASE_PATCH, drive, delayFb: fb, voiceCount: vc, headroom: hr, delayDiv: div, bpm, delayMix: 1, verbMix: 1, limiterOn: true }, 0);
          }
        }
      }
    }
  }
}
T.applyLive(ctx, g, { ...T.BASE_PATCH, limiterOn: false, pan: 1, spread: 1, voiceCount: 3 }, 0);
T.applyLive(ctx, g, { ...T.BASE_PATCH, pan: -1, spread: 1, voiceCount: 3 }, 0);
ok(log.errors.length === 0, `applyLive: ${log.errors.length} AudioParam violations`);
if (log.errors.length) console.log("   ", [...new Set(log.errors)].slice(0, 8).join("\n    "));
ok(g.delayFb.gain.value <= 0.85, `feedback clamped to ${g.delayFb.gain.value} even when asked for 2.0`);

section("presets");
for (const p of T.PRESETS) {
  const patch = { ...T.BASE_PATCH, ...p };
  for (const k of Object.keys(T.BASE_PATCH)) {
    if (patch[k] === undefined) { ok(false, `preset ${p.name} leaves ${k} undefined`); }
  }
  ok(T.CHORD_INTERVALS[patch.chord] !== undefined, `${p.name}: chord "${patch.chord}" exists`);
  ok(T.ARP_PATTERNS.includes(patch.pattern), `${p.name}: pattern "${patch.pattern}" exists`);
  ok(T.SCALES[patch.scale] !== undefined, `${p.name}: scale exists`);
  ok(T.DELAY_DIVS[patch.delayDiv] !== undefined, `${p.name}: delay division exists`);
  ok(T.WAVE_TRIM[patch.waveform] !== undefined, `${p.name}: waveform exists`);
  const wp = worst(patch);
  if (wp.pre >= 1.0) console.log(`  note: ${p.name} worst case ${(20 * Math.log10(wp.pre)).toFixed(1)} dBFS -> limiter engages`);
}
ok(true, "");

section("chord neighbour graph (evolution can never dead-end)");
for (const k of T.CHORD_KEYS) {
  const nb = T.CHORD_NEIGHBORS[k];
  ok(nb && nb.length > 0, `${k} has neighbours`);
  for (const n of nb || []) ok(T.CHORD_INTERVALS[n] !== undefined, `${k} -> ${n} is a real chord`);
}

section("deterministic evolution");
const r1 = T.makeRng(4242), r2 = T.makeRng(4242), r3 = T.makeRng(4243);
const a = Array.from({ length: 50 }, () => r1());
const b = Array.from({ length: 50 }, () => r2());
const c = Array.from({ length: 50 }, () => r3());
ok(a.every((v, i) => v === b[i]), "same seed reproduces the same evolution");
ok(a.some((v, i) => v !== c[i]), "different seed diverges");
ok(a.every((v) => v >= 0 && v < 1), "rng stays in [0,1)");
ok(T.lerpDrift({ a: 0, b: 1, t: 0 }) === 0 && T.lerpDrift({ a: 0, b: 1, t: 1 }) === 1, "drift interpolation hits both endpoints");
ok(Math.abs(T.lerpDrift({ a: 0, b: 1, t: 0.5 }) - 0.5) < 1e-9, "drift interpolation is centred");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
