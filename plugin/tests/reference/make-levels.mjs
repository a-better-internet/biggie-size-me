// Records how loud the web version really is, for the plugin's level-parity test.
//
// For each scenario it renders a fixed note list through the web version's own
// buildGraph / applyLive / spawnNote in Chromium's OfflineAudioContext, and stores
// the notes plus the measured levels (peak, overall RMS, RMS per 250 ms window).
// tests/EngineTest.cpp plays the same notes through the C++ engine and compares.
//
//   cd /path/to/web-checkout && npm ci
//   node plugin/tests/reference/make-levels.mjs /path/to/web-checkout > plugin/tests/reference/golden-levels.json
//
// The web checkout is branch claude/audio-signal-chain-optimize-9ckve6 (src/ArpSynth.jsx).

import { createRequire } from "node:module";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const web = resolve(process.argv[2] || ".");
const req = createRequire(join(web, "package.json"));
const esbuild = req("esbuild");
let chromium;
try { ({ chromium } = req("playwright")); } catch { ({ chromium } = createRequire(import.meta.url)("playwright")); }

const probeSrc = `
import { buildGraph, applyLive, spawnNote, makeImpulseResponse, makeRng, BASE_PATCH, PRESETS, CHORD_INTERVALS }
  from ${JSON.stringify(join(web, "src/ArpSynth.jsx"))};

window.BASE_PATCH = BASE_PATCH;
window.PRESETS = PRESETS;

// Deterministic note list: every step plays, chord tones in order, accents on 4s.
window.makeNotes = (P, seconds) => {
  const tones = CHORD_INTERVALS[P.chord] || CHORD_INTERVALS.thirteenth;
  const octs = [P.oct1, P.oct2, P.oct3];
  const stepDur = 60 / P.bpm / P.subdiv;
  const notes = [];
  for (let t = 0.02, i = 0; t < seconds - stepDur; t += stepDur, i++) {
    const accent = i % 4 === 0;
    const vel = Math.min(1, 0.62 + (accent ? P.accentAmt : 0));
    for (let v = 0; v < P.voiceCount; v++)
      notes.push({ time: t, pitch: Math.min(127, octs[v] + P.root + tones[(i + v * 2) % tones.length]),
                   dur: stepDur * P.gate, velocity: vel, voice: v, accent });
  }
  return notes;
};

window.renderNotes = async (P, notes, seconds) => {
  const rate = 48000;
  const ctx = new OfflineAudioContext(2, Math.round(rate * seconds), rate);
  const n = buildGraph(ctx);
  // Same noise as the C++ test's IR (mulberry32, seed 1234), so reverb levels compare like for like.
  const random = Math.random;
  Math.random = makeRng(1234);
  n.conv.buffer = makeImpulseResponse(ctx, P.verbSize, 1 + P.verbDecay, P.verbTone);
  Math.random = random;
  // Start from the patch's settled state (the C++ engine snaps its smoothers on
  // the first block), rather than gliding in from buildGraph()'s defaults.
  const glide = AudioParam.prototype.setTargetAtTime;
  AudioParam.prototype.setTargetAtTime = function (v) { this.value = v; return this; };
  applyLive(ctx, n, P, 0);
  AudioParam.prototype.setTargetAtTime = glide;
  for (const o of notes) spawnNote(ctx, n, P, o);
  const buf = await ctx.startRendering();

  const win = rate / 4, L = buf.getChannelData(0), R = buf.getChannelData(1);
  let peak = 0, sum = 0, over = 0;
  const windows = [];
  for (let w = 0; w + win <= L.length; w += win) {
    let s = 0;
    for (let k = w; k < w + win; k++) {
      s += L[k] * L[k] + R[k] * R[k];
      peak = Math.max(peak, Math.abs(L[k]), Math.abs(R[k]));
      if (Math.abs(L[k]) >= 1 || Math.abs(R[k]) >= 1) over++;
    }
    sum += s;
    windows.push(10 * Math.log10(Math.max(1e-18, s / (2 * win))));
  }
  if (window.__dump) window.__dumped = Array.from(L);
  return { peak, rmsDb: 10 * Math.log10(Math.max(1e-18, sum / (2 * windows.length * win))), windows, over };
};
window.__ready = true;
`;

const dir = mkdtempSync(join(tmpdir(), "biggie-levels-"));
writeFileSync(join(dir, "probe.jsx"), probeSrc);
const out = await esbuild.build({
  entryPoints: [join(dir, "probe.jsx")], bundle: true, format: "iife", jsx: "automatic", write: false,
  define: { "process.env.NODE_ENV": '"production"' }, nodePaths: [join(web, "node_modules")], logLevel: "error",
});
writeFileSync(join(dir, "probe.html"), `<!doctype html><meta charset="utf-8"><script>${out.outputFiles[0].text}</script>`);

const exe = [process.env.CHROME_PATH, "/opt/pw-browsers/chromium"].find((c) => c && existsSync(c));
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const page = await browser.newPage();
await page.goto("file://" + join(dir, "probe.html"));
await page.waitForFunction(() => window.__ready);

const base = await page.evaluate(() => window.BASE_PATCH);
const presets = await page.evaluate(() => window.PRESETS);

const scenarios = [["default", {}]];
for (const w of ["sine", "triangle", "sawtooth", "square"]) scenarios.push([`wave ${w}`, { waveform: w }]);
scenarios.push(
  ["mono, no unison", { voiceCount: 1, unison: false }],
  ["detune wide", { detune: 40, waveform: "sawtooth" }],
  ["resonant + env", { reso: 12, cutoff: 600, filterEnv: 0.8, filterDecay: 0.3, waveform: "sawtooth" }],
  ["dark filter", { cutoff: 300, reso: 0.7 }],
  ["low cut 400", { lowCut: 400, oct1: 36, oct2: 36, oct3: 48 }],
  ["drive half", { drive: 0.5, waveform: "sawtooth" }],
  ["drive full", { drive: 1, waveform: "square" }],
  ["delay", { delayMix: 0.6, delayFb: 0.6, delayDiv: "1/8", delayDamp: 5000 }],
  ["delay dotted dark", { delayMix: 0.4, delayFb: 0.8, delayDiv: "1/8D", delayDamp: 800 }],
  ["reverb", { verbMix: 0.6, verbSize: 3, verbDecay: 2, verbTone: 0.5 }],
  ["reverb + delay", { verbMix: 0.5, delayMix: 0.5, delayFb: 0.5 }],
  ["long envelope", { attack: 0.4, decay: 0.8, sustain: 0.5, release: 1.5, gate: 1.5 }],
  ["plucky", { attack: 0.0015, decay: 0.05, sustain: 0, release: 0.05, gate: 0.3 }],
  ["wide stereo", { spread: 1, pan: -0.3 }],
  ["headroom -12", { headroom: -12, masterGain: 1 }],
  ["hot, limiter on", { oscGain: 1, masterGain: 1, headroom: 0, waveform: "square" }],
  ["hot, limiter off", { oscGain: 1, masterGain: 1, headroom: 0, waveform: "square", limiterOn: false }],
);
for (const p of presets) {
  const { name, price, registers, ...rest } = p;
  const regs = registers || base.registers;
  scenarios.push([`preset ${name}`, { ...rest, oct1: regs[0], oct2: regs[1] ?? regs[0], oct3: regs[2] ?? regs[0] }]);
}
const nightmares = {
  "everything max": { oscGain: 1, masterGain: 1, headroom: 0, drive: 1, reso: 18, voiceCount: 3, waveform: "square", gate: 2, verbMix: 1, delayMix: 1, delayFb: 0.85, bpm: 300, subdiv: 8 },
  "square wall": { oscGain: 1, masterGain: 1, headroom: 0, waveform: "square", voiceCount: 3, gate: 2, sustain: 1, attack: 0.0015, release: 3, bpm: 300, subdiv: 8 },
  "resonance max": { oscGain: 1, masterGain: 1, headroom: 0, reso: 18, cutoff: 200, filterEnv: 1, waveform: "sawtooth", voiceCount: 3, gate: 2 },
  "delay runaway": { oscGain: 1, masterGain: 1, headroom: 0, delayMix: 1, delayFb: 0.85, delayDiv: "1/16", delayDamp: 18000, voiceCount: 3, gate: 2 },
  "reverb wash": { oscGain: 1, masterGain: 1, headroom: 0, verbMix: 1, verbSize: 8, verbDecay: 0.5, verbTone: 1, voiceCount: 3, gate: 2, bpm: 300, subdiv: 8 },
  "drive slam": { oscGain: 1, masterGain: 1, headroom: 0, drive: 1, waveform: "sawtooth", voiceCount: 3, gate: 2, sustain: 1 },
  "sub rumble": { oscGain: 1, masterGain: 1, headroom: 0, oct1: 24, oct2: 24, oct3: 24, lowCut: 10, waveform: "square", voiceCount: 3, gate: 2 },
};
for (const [k, v] of Object.entries(nightmares)) scenarios.push([`nightmare ${k}`, v]);
scenarios.push(["nightmare no limiter", { ...nightmares["everything max"], limiterOn: false }]);

const seconds = 4;
const result = { seconds, sampleRate: 48000, windowSeconds: 0.25, scenarios: [] };
for (const [name, over] of scenarios) {
  const P = { ...base, ...over };
  if (process.env.DUMP) await page.evaluate((d) => { window.__dump = d; }, process.env.DUMP === name);
  const r = await page.evaluate(async ([P, s]) => {
    const notes = window.makeNotes(P, s);
    return { notes, ...(await window.renderNotes(P, notes, s)) };
  }, [P, seconds]);
  if (process.env.DUMP === name)
    writeFileSync(process.env.DUMP_FILE || "web-dump.f32", Buffer.from(new Float32Array(await page.evaluate(() => window.__dumped)).buffer));
  const { registers, ...patch } = P;
  result.scenarios.push({
    name, patch,
    notes: r.notes.map((o) => [o.time, o.pitch, o.dur, o.velocity, o.voice, o.accent ? 1 : 0]),
    peak: r.peak, rmsDb: r.rmsDb, windows: r.windows.map((x) => Math.round(x * 100) / 100), over: r.over,
  });
  console.error(`${name.padEnd(28)} peak ${(20 * Math.log10(r.peak)).toFixed(2).padStart(7)} dBFS  rms ${r.rmsDb.toFixed(2).padStart(7)} dBFS  ${r.notes.length} notes`);
}
await browser.close();
process.stdout.write(JSON.stringify(result));
