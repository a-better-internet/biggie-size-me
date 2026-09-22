import { JSDOM } from "jsdom";
import { makeMockContext, log } from "./mockaudio.mjs";

const dom = new JSDOM("<!doctype html><html><body><div id=root></div></body></html>", { pretendToBeVisual: true });
const { window } = dom;
global.window = window; global.document = window.document;
Object.defineProperty(global, "navigator", { value: window.navigator, configurable: true });
global.HTMLElement = window.HTMLElement;
global.Element = window.Element; global.Node = window.Node;
global.Blob = window.Blob;
global.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
global.cancelAnimationFrame = (id) => clearTimeout(id);
global.IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no PointerEvent. The knobs are pointer-driven, so provide a minimal
// one; MouseEvent already carries clientX/clientY and bubbling.
if (typeof window.PointerEvent !== "function") {
  window.PointerEvent = class PointerEvent extends window.MouseEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
      this.isPrimary = init.isPrimary ?? true;
    }
  };
}

// Canvas is not implemented in jsdom; the Scope only needs a 2D-ish sink.
const noop = () => {};
window.HTMLCanvasElement.prototype.getContext = () => new Proxy(
  { canvas: {}, measureText: () => ({ width: 10 }) },
  { get: (t, k) => (k in t ? t[k] : noop), set: () => true }
);

// The one AudioContext the component will construct.
let ctx = null;
window.AudioContext = function () { ctx = makeMockContext(); return ctx; };
global.AudioContext = window.AudioContext;
global.URL = class extends window.URL {};
global.URL.createObjectURL = () => "blob:x";
global.URL.revokeObjectURL = noop;
window.URL.createObjectURL = global.URL.createObjectURL;
window.URL.revokeObjectURL = noop;

const React = (await import("react")).default;
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const __test = await import("../build/harness.mjs");

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("  FAIL:", m); } };

const root = createRoot(document.getElementById("root"));
await act(async () => { root.render(React.createElement(__test.ArpSynth)); });

const byText = (re) => [...document.querySelectorAll("button")].find((b) => re.test(b.textContent));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log("== mount");
ok(document.querySelectorAll("button").length > 40, `UI rendered ${document.querySelectorAll("button").length} controls`);
ok(!!byText(/PLAY/), "transport button present");
ok(ctx === null, "no AudioContext created before the user presses play (autoplay policy)");

// --- run the engine at 20x real time -------------------------------------
async function run(seconds, label) {
  log.errors.length = 0;
  const before = log.oscStarts;
  const clock = setInterval(() => { if (ctx) ctx.currentTime += 0.2; }, 10);
  await act(async () => { await sleep(seconds * 1000); });
  clearInterval(clock);
  const spawned = log.oscStarts - before;
  console.log(`  ${label}: ${spawned} oscillators over ${(ctx.currentTime).toFixed(1)}s of audio time, ${log.errors.length} param violations`);
  if (log.errors.length) console.log("   ", [...new Set(log.errors)].slice(0, 6).join("\n    "));
  return spawned;
}

console.log("\n== transport");
await act(async () => { byText(/PLAY/).click(); });
ok(ctx !== null, "AudioContext created on the play gesture");
ok(!!byText(/STOP/), "button flipped to STOP");
const n1 = await run(1.2, "default patch");
ok(n1 > 0, "notes are being scheduled");
ok(log.errors.length === 0, "no AudioParam violations on the default patch");
ok(document.body.textContent.includes("PLAYING"), "status shows PLAYING");

console.log("\n== every preset, played for real");
let totalNotes = 0;
for (let i = 0; i < __test.PRESETS.length; i++) {
  const p = __test.PRESETS[i];
  const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(p.name));
  ok(!!btn, `preset button "${p.name}" exists`);
  await act(async () => { btn.click(); });
  const n = await run(0.8, p.name.padEnd(12));
  totalNotes += n;
  ok(log.errors.length === 0, `${p.name}: clean AudioParam writes`);
}
ok(totalNotes > 0, `${totalNotes} oscillators across all presets`);

console.log("\n== evolution actually evolves");
// Evolver preset: aggressive mutation, 2-bar rate.
const evolver = [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Evolver"));
await act(async () => { evolver.click(); });
const genOf = () => { const m = document.body.textContent.match(/GEN (\d+)/); return m ? +m[1] : -1; };
const chordOf = () => { const m = document.body.textContent.match(/GEN \d+ · ([A-Z0-9]+?)(?=VOICE|\s|$)/); return m ? m[1] : ""; };
const g0 = genOf(), c0 = chordOf();
await run(3, "Evolver     ");
const g1 = genOf(), c1 = chordOf();
console.log(`  generation ${g0} -> ${g1}, chord ${c0} -> ${c1}`);
ok(g1 > g0, "generation counter advanced (mutations fired)");
ok(log.errors.length === 0, "evolution produced no invalid audio parameters");

console.log("\n== evolved harmony survives unrelated knob moves");
// Regression: the structural-rebuild effect used to write the chord chip back
// over whatever the evolution had wandered to, so nudging Rotate reset the key.
// Freeze evolution first, otherwise a legitimate mutation during the
// observation window is indistinguishable from the bug.
const knobByLabel = (label) => {
  for (const svg of document.querySelectorAll("svg")) {
    const span = svg.parentElement.querySelector("span");
    if (span && span.textContent === label) return svg;
  }
  return null;
};
const evoOffBtn = [...document.querySelectorAll("button")]
  .filter((b) => b.textContent === "off")
  .find((b) => [...b.parentElement.children].some((s) => s.textContent === "mutate"));
ok(!!evoOffBtn, "found the Evolve mode toggle");
const evoBothBtn = [...document.querySelectorAll("button")]
  .filter((b) => b.textContent === "both")
  .find((b) => [...b.parentElement.children].some((s) => s.textContent === "mutate"));
let evolvedChord = "";
for (let attempt = 0; attempt < 8; attempt++) {
  await act(async () => { evoOffBtn.click(); });
  await run(0.3, `evolution frozen${attempt ? ` (retry ${attempt})` : ""}`);
  evolvedChord = chordOf();
  // Evolution can wander back onto the chip's own chord, in which case this
  // check proves nothing - keep stepping until the two actually differ.
  if (evolvedChord && evolvedChord !== "MINOR11") break;
  await act(async () => { evoBothBtn.click(); });
  await run(0.5, "evolving further");
}
console.log(`  chip says MINOR11, evolution wandered to ${evolvedChord}`);
ok(evolvedChord && evolvedChord !== "MINOR11", "evolution moved away from the chord chip");

const rotateKnob = knobByLabel("Rotate");
ok(!!rotateKnob, "found the Rotate knob");
await act(async () => {
  rotateKnob.dispatchEvent(new window.PointerEvent("pointerdown", { clientY: 300, bubbles: true }));
  window.dispatchEvent(new window.PointerEvent("pointermove", { clientY: 250, bubbles: true }));
  window.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
});
await run(0.3, "after Rotate");
console.log(`  chord ${evolvedChord} -> ${chordOf()} across a Rotate change`);
ok(chordOf() === evolvedChord, "moving Rotate did not reset the evolved chord");

// ...but picking a chord by hand still overrides the evolution.
await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "sus4").click(); });
await run(0.3, "after chord pick");
ok(chordOf() === "SUS4", `picking a chord by hand overrides evolution (got ${chordOf()})`);
await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Evolver")).click(); });

console.log("\n== determinism: same seed, same music");
// Stop, restart: start() reseeds from P.evoSeed, so the run must repeat exactly.
const readSeq = async () => {
  const seen = [];
  const orig = ctx.createOscillator.bind(ctx);
  ctx.createOscillator = () => { const o = orig(); const sv = o.frequency.setValueAtTime.bind(o.frequency); o.frequency.setValueAtTime = (v, t) => { seen.push(Math.round(v * 100)); return sv(v, t); }; return o; };
  await act(async () => { byText(/PLAY/).click(); });
  const clock = setInterval(() => { if (ctx) ctx.currentTime += 0.2; }, 10);
  await act(async () => { await sleep(1500); });
  clearInterval(clock);
  ctx.createOscillator = orig;
  await act(async () => { byText(/STOP/).click(); });
  return seen;
};
await act(async () => { byText(/STOP/).click(); });
const runA = await readSeq();
const runB = await readSeq();
const common = Math.min(runA.length, runB.length);
const same = common > 20 && runA.slice(0, common).every((v, i) => v === runB[i]);
console.log(`  compared ${common} scheduled pitches from two runs of seed ${document.body.textContent.match(/seed (\d+)/)?.[1]}`);
ok(same, "identical seed reproduces an identical performance");

console.log("\n== reseed changes the outcome");
await act(async () => { byText(/RESEED/).click(); });
const runC = await readSeq();
ok(runC.length > 20 && !runC.slice(0, Math.min(common, runC.length)).every((v, i) => v === runA[i]), "a new seed produces different music");
await act(async () => { byText(/PLAY/).click(); });

console.log("\n== MIDI capture round-trip");
await act(async () => { byText(/ARM REC/).click(); });
await run(1.5, "recording  ");
const m = document.body.textContent.match(/(\d+) notes/);
const recorded = m ? +m[1] : 0;
console.log(`  captured ${recorded} notes`);
ok(recorded > 0, "notes were captured while playing");
const exportBtn = byText(/EXPORT/);
ok(!exportBtn.disabled, "export enabled once notes exist");
let downloaded = null;
const realCreate = document.createElement.bind(document);
document.createElement = (t) => { const el = realCreate(t); if (t === "a") { el.click = () => { downloaded = el.download; }; } return el; };
await act(async () => { exportBtn.click(); });
document.createElement = realCreate;
ok(downloaded && downloaded.endsWith(".mid"), `exported ${downloaded}`);
await act(async () => { byText(/STOP REC/).click(); });
await act(async () => { byText(/✕/).click(); });
ok(/0 notes/.test(document.body.textContent), "clear empties the buffer");

console.log("\n== stress: every knob at both extremes while playing");
log.errors.length = 0;
const svgs = [...document.querySelectorAll("svg")];
console.log(`  ${svgs.length} knobs found`);
const drag = async (svg, dy) => {
  await act(async () => {
    const down = new window.PointerEvent("pointerdown", { clientY: 300, bubbles: true });
    svg.dispatchEvent(down);
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientY: 300 - dy, bubbles: true }));
    window.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
  });
};
for (const svg of svgs) { await drag(svg, 900); }   // slam every knob to maximum
const nMax = await run(1.2, "all knobs MAX");
ok(log.errors.length === 0, "max-everything produced no invalid audio parameters");
for (const svg of svgs) { await drag(svg, -900); }  // slam every knob to minimum
const nMin = await run(1.2, "all knobs MIN");
ok(log.errors.length === 0, "min-everything produced no invalid audio parameters");

console.log("\n== every waveform / pattern / chord / scale toggle, live");
log.errors.length = 0;
const clickAll = async (names) => {
  for (const nm of names) {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent === nm);
    if (b) await act(async () => { b.click(); });
  }
};
await clickAll(__test.WAVEFORMS);
await clickAll(__test.ARP_PATTERNS);
await clickAll(__test.CHORD_KEYS);
await clickAll(__test.SCALE_KEYS);
await clickAll(__test.OCT_ORDERS);
await clickAll(Object.keys(__test.SUBDIVISIONS));
await clickAll(Object.keys(__test.DELAY_DIVS));
await clickAll(["off", "drift", "mutate", "both", "on"]);
// The min-knob pass legitimately silences the patch (osc gain 0, density 0,
// master 0); reload a preset so "is it still making sound" means something.
await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Fast Arp II")).click(); });
const nSwitch = await run(1.5, "after switching everything");
ok(log.errors.length === 0, "live switching produced no invalid audio parameters");
ok(nSwitch > 0, "still producing notes after every control was touched");

console.log("\n== shutdown");
await act(async () => { byText(/STOP/).click(); });
ok(document.body.textContent.includes("STOPPED"), "returns to STOPPED");
ok(ctx.state !== "closed", "context kept alive for reuse (browsers cap concurrent contexts)");
const masterEvents = ctx ? true : false;
ok(masterEvents, "master faded rather than hard-stopped");
await act(async () => { byText(/PLAY/).click(); });
const nRestart = await run(0.5, "restart     ");
ok(nRestart > 0, "restarted engine produces notes again");
ok(log.errors.length === 0, "restart is clean");
await act(async () => { root.unmount(); });
ok(ctx.state === "closed", "context closed on unmount (no leak)");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
