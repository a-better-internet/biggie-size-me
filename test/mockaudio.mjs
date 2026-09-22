// Minimal but strict Web Audio mock: every AudioParam assignment is validated,
// so a NaN or out-of-range value anywhere in the chain throws immediately.
export const log = { params: [], nodes: 0, oscStarts: 0, errors: [] };

class Param {
  constructor(name, value, min = -Infinity, max = Infinity) {
    this.name = name; this._v = value; this.min = min; this.max = max; this.events = [];
  }
  get value() { return this._v; }
  set value(v) { this._check(v, "set .value"); this._v = v; }
  _check(v, how) {
    if (!Number.isFinite(v)) log.errors.push(`${this.name}: ${how} non-finite (${v})`);
    else if (v < this.min || v > this.max) log.errors.push(`${this.name}: ${how} out of range ${v} not in [${this.min},${this.max}]`);
    log.params.push({ name: this.name, v, how });
  }
  _t(t, how) { if (!Number.isFinite(t) || t < 0) log.errors.push(`${this.name}: ${how} bad time ${t}`); }
  setValueAtTime(v, t) { this._check(v, "setValueAtTime"); this._t(t, "setValueAtTime"); this._v = v; this.events.push([t, v]); return this; }
  linearRampToValueAtTime(v, t) { this._check(v, "linearRamp"); this._t(t, "linearRamp"); this._v = v; this.events.push([t, v]); return this; }
  exponentialRampToValueAtTime(v, t) {
    if (v === 0) log.errors.push(`${this.name}: exponentialRamp to 0`);
    this._check(v, "expRamp"); this._t(t, "expRamp"); this._v = v; return this;
  }
  setTargetAtTime(v, t, tc) {
    this._check(v, "setTargetAtTime"); this._t(t, "setTargetAtTime");
    if (!Number.isFinite(tc) || tc <= 0) log.errors.push(`${this.name}: setTargetAtTime bad timeConstant ${tc}`);
    this._v = v; return this;
  }
  cancelScheduledValues() { return this; }
}

class Node {
  constructor(kind) { this.kind = kind; this.outs = []; log.nodes++; }
  connect(d) { this.outs.push(d); return d; }
  disconnect() { this.outs = []; }
}

export function makeMockContext(sampleRate = 48000) {
  const ctx = {
    currentTime: 0, sampleRate, state: "running",
    resume() { this.state = "running"; }, close() { this.state = "closed"; },
    destination: new Node("destination"),
    createGain() { const n = new Node("gain"); n.gain = new Param("gain", 1, 0, 8); return n; },
    createBiquadFilter() {
      const n = new Node("biquad"); n.type = "lowpass";
      n.frequency = new Param("filter.frequency", 350, 0, sampleRate / 2);
      n.Q = new Param("filter.Q", 1, -1000, 1000);
      n.gain = new Param("filter.gain", 0, -40, 40);
      return n;
    },
    createOscillator() {
      const n = new Node("osc"); n.type = "sine";
      n.frequency = new Param("osc.frequency", 440, 0, sampleRate / 2);
      n.detune = new Param("osc.detune", 0, -153600, 153600);
      n._started = false;
      n.start = (t) => { if (n._started) log.errors.push("osc started twice"); n._started = true; n._t0 = t; log.oscStarts++; if (!Number.isFinite(t) || t < 0) log.errors.push(`osc.start bad time ${t}`); };
      n.stop = (t) => { if (!Number.isFinite(t) || t < n._t0) log.errors.push(`osc.stop ${t} before start ${n._t0}`); n._t1 = t; };
      return n;
    },
    createStereoPanner() { const n = new Node("panner"); n.pan = new Param("pan", 0, -1, 1); return n; },
    createDelay(max) { const n = new Node("delay"); n.delayTime = new Param("delayTime", 0, 0, max); return n; },
    createWaveShaper() { const n = new Node("shaper"); n.curve = null; n.oversample = "none"; return n; },
    createConvolver() { const n = new Node("convolver"); n.buffer = null; n.normalize = true; return n; },
    createDynamicsCompressor() {
      const n = new Node("comp");
      n.threshold = new Param("comp.threshold", -24, -100, 0);
      n.knee = new Param("comp.knee", 30, 0, 40);
      n.ratio = new Param("comp.ratio", 12, 1, 20);
      n.attack = new Param("comp.attack", 0.003, 0, 1);
      n.release = new Param("comp.release", 0.25, 0, 1);
      n.reduction = -3;
      return n;
    },
    createAnalyser() {
      const n = new Node("analyser"); n.fftSize = 2048; n.frequencyBinCount = 1024;
      n.smoothingTimeConstant = 0.8;
      n.getFloatTimeDomainData = (b) => b.fill(0);
      return n;
    },
    createBuffer(ch, len, rate) {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return { numberOfChannels: ch, length: len, sampleRate: rate, getChannelData: (i) => data[i] };
    },
  };
  return ctx;
}
