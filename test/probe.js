// Runs inside a real browser. Builds the actual signal chain in an
// OfflineAudioContext, renders it to samples, and reports true peak levels —
// the only way to check the clipping guarantees against real DSP rather than
// against arithmetic.
import {
  buildGraph, applyLive, spawnNote, makeImpulseResponse,
  buildArpSequence, BASE_PATCH, PRESETS, CHORD_INTERVALS,
} from "../src/ArpSynth.jsx";

window.PRESETS = PRESETS;
window.BASE_PATCH = BASE_PATCH;

window.renderPatch = async (overrides = {}, seconds = 4) => {
  const P = { ...BASE_PATCH, ...overrides };
  const rate = 48000;
  const ctx = new OfflineAudioContext(2, Math.round(rate * seconds), rate);
  const n = buildGraph(ctx);

  n.conv.buffer = makeImpulseResponse(ctx, P.verbSize, 1 + P.verbDecay, P.verbTone);
  n.master.gain.value = P.masterGain;   // no fade-in; we want the honest peak
  applyLive(ctx, n, P, 0);

  const tones = CHORD_INTERVALS[P.chord] || CHORD_INTERVALS.thirteenth;
  const seq = buildArpSequence(tones, P.pattern, P.octaves, P.octOrder, Math.random);
  const octs = [P.oct1, P.oct2, P.oct3];
  const stepDur = 60 / P.bpm / P.subdiv;

  let t = 0.02, i = 0, notes = 0, thCount = 0, thLimit = 1;
  while (t < seconds - stepDur) {
    // Mirror the sequencer's own gating so a preset built around long gaps is
    // measured the way it actually plays.
    let fire = true;
    if (P.throttleMax > 0) {
      thCount++;
      if (thCount < thLimit) fire = false;
      else {
        thCount = 0;
        const lo = Math.max(1, Math.min(P.throttleMin, P.throttleMax));
        thLimit = lo + Math.floor(Math.random() * (Math.max(lo, P.throttleMax) - lo + 1));
      }
    }
    if (fire && P.density < 1 && Math.random() > P.density) fire = false;
    for (let v = 0; fire && v < P.voiceCount; v++) {
      spawnNote(ctx, n, P, {
        pitch: octs[v] + P.root + seq[(i + v * 2) % seq.length],
        time: t, dur: stepDur * P.gate, velocity: 1, voice: v, accent: i % 4 === 0,
      });
      notes++;
    }
    t += stepDur; i++;
  }

  const buf = await ctx.startRendering();
  let peak = 0, sumsq = 0, count = 0, over = 0, overCeil = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let k = 0; k < d.length; k++) {
      const a = Math.abs(d[k]);
      if (a > peak) peak = a;
      if (a >= 1) over++;
      if (a > 0.98) overCeil++;
      sumsq += d[k] * d[k];
      count++;
    }
  }
  return {
    peak, peakDb: 20 * Math.log10(Math.max(1e-9, peak)),
    rms: Math.sqrt(sumsq / count), rmsDb: 20 * Math.log10(Math.max(1e-9, Math.sqrt(sumsq / count))),
    over, overCeil, notes, samples: count,
  };
};

// Renders a deliberately overloaded signal straight into the ceiling stage to
// measure what the final safety net actually does to real samples.
window.renderCeiling = async (amplitude, oversample) => {
  const rate = 48000, len = 4800;
  const ctx = new OfflineAudioContext(1, len, rate);
  const src = ctx.createOscillator();
  src.type = "sine";
  src.frequency.value = 220;
  const g = ctx.createGain();
  g.gain.value = amplitude;
  const shaper = ctx.createWaveShaper();
  const mod = await import("../src/ArpSynth.jsx");
  shaper.curve = mod.makeCeilingCurve(0.98, 0.7);
  shaper.oversample = oversample;
  src.connect(g); g.connect(shaper); shaper.connect(ctx.destination);
  src.start(0);
  const buf = await ctx.startRendering();
  const d = buf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  return { peak, peakDb: 20 * Math.log10(peak) };
};

window.__ready = true;
