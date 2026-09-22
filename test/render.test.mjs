// Drives the built page in a real Chromium, then renders the actual signal
// chain through an OfflineAudioContext to measure true peak levels.
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("  FAIL:", m); } };

// Use a pre-installed Chromium when one is present (CI images often pin a
// different build than the playwright package expects); otherwise fall back to
// whatever `npx playwright install` put in place.
import { existsSync } from "node:fs";
const candidates = [process.env.CHROME_PATH, "/opt/pw-browsers/chromium"].filter(Boolean);
const executablePath = candidates.find((c) => existsSync(c));

const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"],
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

/* ------------------------------------------------- 1. the page actually runs */
console.log("== index.html in Chromium");
await page.goto("file://" + resolve(root, "index.html"));
await page.waitForSelector("button", { timeout: 10000 });
ok(errors.length === 0, `page loaded without errors: ${errors.join(" | ")}`);
ok(!(await page.locator("#boot").count()), "boot placeholder was replaced by the app");
ok((await page.locator("button").count()) > 40, `${await page.locator("button").count()} controls rendered`);
ok(await page.locator("text=BIGGIE").first().isVisible(), "header visible");
ok(await page.locator("canvas").first().isVisible(), "scope canvas visible");
ok((await page.title()) === "Biggie Size Meal", "page title set");

// Count oscillators the page really creates once the transport is running.
await page.evaluate(() => {
  window.__oscs = 0;
  const C = window.AudioContext;
  window.AudioContext = function (...a) {
    const ctx = new C(...a);
    const orig = ctx.createOscillator.bind(ctx);
    ctx.createOscillator = () => { window.__oscs++; return orig(); };
    window.__ctx = ctx;
    return ctx;
  };
});
await page.getByRole("button", { name: /PLAY/ }).click();
await page.waitForTimeout(1500);
const oscs = await page.evaluate(() => window.__oscs);
console.log(`  ${oscs} oscillators created in 1.5s of real playback`);
ok(oscs > 0, "pressing PLAY schedules real notes");
ok(await page.getByText("PLAYING", { exact: true }).first().isVisible(), "transport reports PLAYING");
ok((await page.evaluate(() => window.__ctx && window.__ctx.state)) === "running", "AudioContext is running");
const elapsed = await page.locator("text=/^00:0[1-9]$/").count();
ok(elapsed > 0, "elapsed clock is counting");
await page.getByRole("button", { name: /STOP/ }).click();
ok(await page.getByText("STOPPED", { exact: true }).first().isVisible(), "transport stops");
ok(errors.length === 0, `no runtime errors during playback: ${errors.join(" | ")}`);

// Mobile viewport: the layout must not scroll sideways.
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(200);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
ok(overflow <= 0, `no horizontal overflow at 375px (${overflow}px)`);
await page.setViewportSize({ width: 1280, height: 900 });

/* -------------------------------------- 2. rendered audio, real peak levels */
console.log("\n== OfflineAudioContext render: what the samples actually do");
const probe = await browser.newPage();
probe.on("pageerror", (e) => errors.push("probe: " + String(e)));
await probe.goto("file://" + resolve(root, "build/probe.html"));
await probe.waitForFunction(() => window.__ready, null, { timeout: 10000 });

const ceilNone = await probe.evaluate(() => window.renderCeiling(8, "none"));
console.log(`  +18 dBFS into the ceiling stage -> ${ceilNone.peakDb.toFixed(2)} dBFS out`);
ok(ceilNone.peak <= 0.98 + 1e-6, `ceiling holds at ${ceilNone.peak.toFixed(4)} with no oversampling`);

const ceil2x = await probe.evaluate(() => window.renderCeiling(8, "2x"));
console.log(`  same signal with 2x oversampling      -> ${ceil2x.peakDb.toFixed(2)} dBFS out`);

const render = async (name, patch, seconds = 4) => {
  const r = await probe.evaluate(([p, s]) => window.renderPatch(p, s), [patch, seconds]);
  console.log(`  ${name.padEnd(16)} peak ${r.peakDb.toFixed(2).padStart(7)} dBFS   rms ${r.rmsDb.toFixed(1).padStart(6)} dBFS   ${r.notes} notes   ${r.over} clipped samples`);
  return r;
};

const dflt = await render("default", {});
ok(dflt.over === 0, "default patch: zero clipped samples");
ok(dflt.peak <= 0.98 + 1e-6, "default patch stays under the ceiling");

console.log("  -- every preset --");
const presets = await probe.evaluate(() => window.PRESETS.map((p) => p.name));
for (let i = 0; i < presets.length; i++) {
  const patch = await probe.evaluate((i) => {
    const p = { ...window.PRESETS[i] };
    delete p.name; delete p.price;
    const regs = p.registers || window.BASE_PATCH.registers;
    return { ...p, oct1: regs[0], oct2: regs[1] ?? regs[0], oct3: regs[2] ?? regs[0] };
  }, i);
  const r = await render(presets[i], patch);
  ok(r.over === 0, `${presets[i]}: zero clipped samples`);
}

console.log("  -- adversarial patches --");
const nightmares = {
  "everything max": { oscGain: 1, masterGain: 1, headroom: 0, drive: 1, reso: 18, voiceCount: 3, waveform: "square", gate: 2, verbMix: 1, delayMix: 1, delayFb: 0.85, bpm: 300, subdiv: 8 },
  "square wall": { oscGain: 1, masterGain: 1, headroom: 0, waveform: "square", voiceCount: 3, gate: 2, sustain: 1, attack: 0.0015, release: 3, bpm: 300, subdiv: 8 },
  "resonance max": { oscGain: 1, masterGain: 1, headroom: 0, reso: 18, cutoff: 200, filterEnv: 1, waveform: "sawtooth", voiceCount: 3, gate: 2 },
  "delay runaway": { oscGain: 1, masterGain: 1, headroom: 0, delayMix: 1, delayFb: 0.85, delayDiv: "1/16", delayDamp: 18000, voiceCount: 3, gate: 2 },
  "reverb wash": { oscGain: 1, masterGain: 1, headroom: 0, verbMix: 1, verbSize: 8, verbDecay: 0.5, verbTone: 1, voiceCount: 3, gate: 2, bpm: 300, subdiv: 8 },
  "drive slam": { oscGain: 1, masterGain: 1, headroom: 0, drive: 1, waveform: "sawtooth", voiceCount: 3, gate: 2, sustain: 1 },
  "sub rumble": { oscGain: 1, masterGain: 1, headroom: 0, oct1: 24, oct2: 24, oct3: 24, lowCut: 10, waveform: "square", voiceCount: 3, gate: 2 },
};
for (const [name, patch] of Object.entries(nightmares)) {
  const r = await render(name, patch, 5);
  ok(r.over === 0, `${name}: zero clipped samples`);
  ok(r.peak <= 0.985, `${name}: peak ${r.peak.toFixed(4)} within the ceiling`);
}

console.log("  -- limiter bypassed (ceiling is the only thing left) --");
const noLim = await render("no limiter", { ...nightmares["everything max"], limiterOn: false }, 5);
ok(noLim.over === 0, "even with the limiter off, the ceiling stage prevents clipping");
ok(noLim.peak <= 0.985, `peak ${noLim.peak.toFixed(4)} with no limiter`);

ok(errors.length === 0, `no probe errors: ${errors.join(" | ")}`);
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
