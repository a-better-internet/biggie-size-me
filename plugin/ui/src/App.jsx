/* ============================================================================
   BIGGIE SIZE MEAL — plugin UI
   ----------------------------------------------------------------------------
   The same panels, knobs and layout as the web version (src/ArpSynth.jsx on
   branch claude/audio-signal-chain-optimize-9ckve6). The components between
   the "copied from the web version" markers are taken from that file; the
   only changes are DAW automation gestures and double-click-to-default on
   knobs. Sound is made by the plugin's C++ engine; this page only shows and
   sets parameters through JUCE's web view bridge:

     window.__JUCE__.backend.emitEvent(name, payload)    UI -> plugin
     window.__JUCE__.backend.addEventListener(name, fn)  plugin -> UI

   Opened straight in a browser it runs against a small mock (no sound), so
   the layout can be checked.
   ========================================================================== */

import { useState, useEffect, useRef, useCallback } from "react";

/* ----------------------------------------------- constants (web version) */

const CHORD_KEYS = [
  "thirteenth", "seventh", "ninth", "eleventh", "major", "minor", "diminished",
  "augmented", "sus4", "sus2", "minor7", "minor9", "dom7", "maj9",
  "minor11", "minor13", "dom9", "dom13", "alt7", "lydian", "add9", "six9",
  "halfDim", "dim7", "quartal", "mu", "phrygian", "kenny",
];
const SCALE_KEYS = ["chromatic", "major", "minor", "dorian", "lydian", "mixolydian", "phrygian", "wholeTone", "pentatonic", "blues", "harmMinor"];
const WAVEFORMS = ["sine", "triangle", "sawtooth", "square"];
const WAVE_TRIM = { sine: 1.0, triangle: 0.86, sawtooth: 0.52, square: 0.38 };
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const SUBDIVISIONS = { "1/4": 1, "1/4T": 1.5, "1/8": 2, "1/8T": 3, "1/16": 4, "1/16T": 6, "1/32": 8 };
const ARP_PATTERNS = [
  "up", "down", "upDown", "downUp", "upDownX",
  "converge", "diverge", "pinky", "thumb", "shuffle", "walk", "random",
];
const OCT_ORDERS = ["up", "down", "alt", "spiral"];
const DELAY_DIVS = { "1/4": 1, "1/8D": 0.75, "1/8": 0.5, "1/8T": 1 / 3, "1/16": 0.25 };
const EVO_MODES = ["off", "drift", "mutate", "both"];
const PRESETS = [
  { name: "Slow Arp", price: "0.99" }, { name: "Slow Arp II", price: "1.29" },
  { name: "Slow Arp III", price: "1.49" }, { name: "Slow Arp IV", price: "1.69" },
  { name: "Fast Arp", price: "2.19" }, { name: "Fast Arp II", price: "2.49" },
  { name: "Super Fast", price: "2.99" }, { name: "Polymeter", price: "3.49" },
  { name: "Evolver", price: "3.99" }, { name: "Biggie Bass", price: "4.99" },
];
const BASE_PATCH = {
  play: false, hostSync: true,
  bpm: 75, subdiv: 4, swing: 0, throttleMin: 0, throttleMax: 0,
  chord: "thirteenth", root: 0, scale: "major", waveform: "sine",
  voiceCount: 2, oct1: 48, oct2: 60, oct3: 36,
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

// How each patch key travels to the plugin: choices as indices, toggles 0/1.
const CHOICES = {
  subdiv: Object.values(SUBDIVISIONS), pattern: ARP_PATTERNS, octOrder: OCT_ORDERS,
  chord: CHORD_KEYS, scale: SCALE_KEYS, evoMode: EVO_MODES, waveform: WAVEFORMS,
  delayDiv: Object.keys(DELAY_DIVS),
};
const TOGGLES = new Set(["play", "hostSync", "unison", "limiterOn"]);
const toPlugin = (k, v) => (CHOICES[k] ? Math.max(0, CHOICES[k].indexOf(v)) : TOGGLES.has(k) ? (v ? 1 : 0) : v);
const fromPlugin = (k, v) => (CHOICES[k] ? CHOICES[k][Math.round(v)] ?? CHOICES[k][0] : TOGGLES.has(k) ? v > 0.5 : v);

/* -------------------------------------------------------------------- utils */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const pitchName = (p) => {
  if (!Number.isFinite(p) || p < 0) return "--";
  const i = ((Math.round(p) % 12) + 12) % 12;
  return NOTE_NAMES[i] + Math.floor(Math.round(p) / 12 - 1);
};
const gainToDb = (g) => (g > 1e-6 ? 20 * Math.log10(g) : -Infinity);
const fmtDb = (db) => (db <= -60 || !Number.isFinite(db) ? "-INF" : (db >= 0 ? "+" : "") + db.toFixed(1));
const qCompensation = (q) => Math.pow(1 / Math.max(1, 1 + q), 0.7);
const voiceCompensation = (n) => 1 / Math.sqrt(Math.max(1, n));

/* ---------------------------------------------------------------- bridge */

function makeMockBackend() {
  // Browser preview only: echoes parameter changes and fakes a running scope.
  const listeners = {};
  const params = Object.fromEntries(Object.entries(BASE_PATCH).map(([k, v]) => [k, toPlugin(k, v)]));
  let preset = -1, t0 = 0, phase = 0, midi = { rec: false, count: 0, dur: 0 };
  const tick = () => {
    const running = params.play > 0.5;
    if (running && !t0) t0 = performance.now();
    if (!running) t0 = 0;
    const scope = [];
    for (let i = 0; i < 2048; i++) scope.push(running ? Math.round(1800 * Math.sin(phase + i * 0.06) * Math.sin(i * 0.0021)) : 0);
    phase += 1.7;
    const pitches = running ? [48 + ((phase | 0) % 7), 60 + ((phase | 0) % 5), -1] : [-1, -1, -1];
    (listeners.update || []).forEach((fn) => fn({
      params: { ...params }, running, following: false, bpm: params.bpm,
      elapsed: running ? (performance.now() - t0) / 1000 : 0, gen: 0, chord: params.chord, transpose: 0,
      lens: [7, 7, 7], notes: pitches, trail: running ? [[pitches[0], 1], [pitches[1], 2]] : [],
      scope: scope.join(","), peak: running ? 0.18 : 0, gr: 0, preset, midi, standalone: true,
    }));
  };
  setInterval(tick, 100);
  return {
    addEventListener: (n, fn) => (listeners[n] = listeners[n] || []).push(fn),
    emitEvent: (n, e) => {
      if (n === "setParam") params[e.id] = e.value;
      if (n === "preset") preset = e.index;
      if (n === "midi") midi = { ...midi, rec: e.action === "arm" };
    },
  };
}

function useBackend() {
  const [backend, setBackend] = useState(null);
  useEffect(() => {
    let timer;
    const connect = () => {
      if (window.__JUCE__ && window.__JUCE__.backend) setBackend(window.__JUCE__.backend);
      else if (/^(file|https?):$/.test(location.protocol) && !/juce/.test(location.host)) setBackend(makeMockBackend());
      else timer = setTimeout(connect, 50);
    };
    connect();
    return () => clearTimeout(timer);
  }, []);
  return backend;
}

/* ===================== copied from the web version (src/ArpSynth.jsx) ===== */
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

function Knob({ value, min, max, step = 1, label, unit = "", onChange, size = 46, format, def, onGesture }) {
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
    onGesture?.(true);
    const onM = (e2) => {
      if (!dragRef.current.active) return;
      const dy = dragRef.current.startY - e2.clientY;
      const s = e2.shiftKey ? 0.15 : 1;
      commit(dragRef.current.startVal + (dy * range * s) / 200);
    };
    const onU = () => {
      dragRef.current.active = false;
      onGesture?.(false);
      window.removeEventListener("pointermove", onM);
      window.removeEventListener("pointerup", onU);
    };
    window.addEventListener("pointermove", onM);
    window.addEventListener("pointerup", onU);
  };
  // Wheel and double-click-to-default are cheap wins for fine editing.
  const onWheel = (e) => { e.preventDefault(); onGesture?.(true); commit(value - Math.sign(e.deltaY) * step * (e.shiftKey ? 1 : 5)); onGesture?.(false); };
  const onDbl = () => { if (def === undefined) return; onGesture?.(true); commit(def); onGesture?.(false); };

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
      <svg width={size + 10} height={size + 10} onPointerDown={onPD} onWheel={onWheel} onDoubleClick={onDbl}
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
/* ========================== end of copied components ===================== */

/* ------------------------------------------------------- scope + metering  */

// The web version's Scope, reading the plugin's output instead of an
// AnalyserNode: the last 2048 samples, the true peak since the last frame
// (so short overs between frames still light CLIP) and limiter reduction.
function Scope({ dataRef, playing }) {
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

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw);
      const S = stateRef.current;
      const D = dataRef.current;
      const scopeH = 76, meterY = scopeH + 6, meterH = 12;

      ctx.fillStyle = DEEP;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#B8111118"; ctx.lineWidth = 0.5;
      for (let x = 0; x <= W; x += W / 10) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, scopeH); ctx.stroke(); }
      for (let y = 0; y <= scopeH; y += scopeH / 4) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

      const buf = D.scope;
      if (buf && buf.length && playing) {
        let peak = 0, sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i];
          const av = v < 0 ? -v : v;
          if (av > peak) peak = av;
          sum += v * v;
        }
        if (D.fresh) { peak = Math.max(peak, D.peak); D.fresh = false; }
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
        if (peak >= 0.99) S.clipHold = performance.now() + 900;
        S.gr = Math.abs(D.gr || 0);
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
  }, [playing, dataRef]);

  return <canvas ref={cRef} style={{ width: "100%", height: 118, borderRadius: 8, border: `3px solid ${RED}`, background: DEEP, display: "block" }} />;
}

/* ========================================================================== */
/*                                  THE PANEL                                 */
/* ========================================================================== */

export default function BiggieUI() {
  const backend = useBackend();
  const [P, setP] = useState(() => ({ ...BASE_PATCH }));
  const [st, setSt] = useState({
    running: false, following: false, bpm: 75, elapsed: 0, gen: 0, chord: 0, transpose: 0,
    lens: [0, 0, 0], notes: [-1, -1, -1], preset: -1, standalone: false,
    midi: { rec: false, count: 0, dur: 0 },
  });
  const [history, setHistory] = useState([]);
  const scopeRef = useRef({ scope: null, peak: 0, gr: 0, fresh: false });
  const touched = useRef({});      // key -> time of the last local edit
  const wasRunning = useRef(false);

  // ---- plugin -> UI
  useEffect(() => {
    if (!backend) return;
    const onUpdate = (u) => {
      const now = performance.now();
      setP((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [k, v] of Object.entries(u.params || {})) {
          if (!(k in BASE_PATCH)) continue;
          if (now - (touched.current[k] || 0) < 400) continue; // our own edit is still in flight
          const val = fromPlugin(k, v);
          if (next[k] !== val) { next[k] = val; changed = true; }
        }
        return changed ? next : prev;
      });
      if (u.running && !wasRunning.current) setHistory([]);
      wasRunning.current = !!u.running;
      if (u.trail && u.trail.length)
        setHistory((h) => [...h, ...u.trail.map(([pitch, voice]) => ({ pitch, voice }))].slice(-90));
      if (typeof u.scope === "string") {
        const parts = u.scope.split(",");
        const arr = new Float32Array(parts.length);
        for (let i = 0; i < parts.length; i++) arr[i] = +parts[i] / 10000;
        scopeRef.current.scope = arr;
      }
      scopeRef.current.peak = u.peak || 0;
      scopeRef.current.gr = u.gr || 0;
      scopeRef.current.fresh = true;
      setSt((s) => ({
        ...s,
        running: !!u.running, following: !!u.following, bpm: u.bpm ?? s.bpm, elapsed: u.elapsed || 0,
        gen: u.gen || 0, chord: u.chord ?? s.chord, transpose: u.transpose || 0,
        lens: u.lens || s.lens, notes: u.notes || s.notes, preset: u.preset ?? -1,
        standalone: !!u.standalone, midi: u.midi || s.midi,
      }));
    };
    backend.addEventListener("update", onUpdate);
    backend.emitEvent("ready", {});
  }, [backend]);

  // ---- UI -> plugin
  const send = useCallback((name, payload) => backend && backend.emitEvent(name, payload), [backend]);
  const gesture = useCallback((k, begin) => send("gesture", { id: k, begin }), [send]);
  const setRaw = useCallback((k, v) => {
    touched.current[k] = performance.now();
    setP((prev) => ({ ...prev, [k]: v }));
    send("setParam", { id: k, value: toPlugin(k, v) });
  }, [send]);
  // Discrete clicks (chips, toggles) are a whole gesture each, for DAW automation.
  const set = useCallback((k, v) => { gesture(k, true); setRaw(k, v); gesture(k, false); }, [gesture, setRaw]);

  // Knob props shared by every knob: drag gestures + double-click default.
  const K = (k) => ({ value: P[k], def: BASE_PATCH[k], onChange: (v) => setRaw(k, v), onGesture: (b) => gesture(k, b) });

  const playing = st.running;
  const togglePlay = useCallback(() => {
    if (playing) {
      // Stop means stop, even while following the DAW's transport.
      if (st.following) set("hostSync", false);
      set("play", false);
    } else {
      set("play", true);
    }
  }, [playing, st.following, set]);

  // Spacebar transport like the web version, standalone only (in a DAW the
  // spacebar belongs to the host).
  useEffect(() => {
    if (!st.standalone) return;
    const onKey = (e) => {
      if (e.code !== "Space" || /input|textarea|select/i.test(e.target.tagName)) return;
      e.preventDefault();
      togglePlay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [st.standalone, togglePlay]);

  /* ------------------------------------------------------------- readouts  */

  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const subdivKey = Object.keys(SUBDIVISIONS).find((k) => SUBDIVISIONS[k] === P.subdiv) || "1/16";
  const bpmNow = Math.round(st.following ? st.bpm : P.bpm);
  const stepMs = Math.round(60000 / (bpmNow * (P.subdiv || 4)));
  const evoChordName = CHORD_KEYS[st.chord] || P.chord;
  const vc = clamp(Math.round(P.voiceCount), 1, 3);
  const cycleLen = (() => {
    const lens = st.lens.slice(0, vc).filter((x) => x > 0);
    if (!lens.length) return 0;
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    return lens.reduce((a, b) => (a * b) / gcd(a, b), 1);
  })();
  const midi = st.midi;
  const midiCount = midi.count || 0;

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
            <div style={{ fontSize: 24, fontWeight: 900, color: RED, fontVariantNumeric: "tabular-nums" }}>{fmtTime(Math.floor(st.elapsed))}</div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 8, fontWeight: 900, color: playing ? RED : "#B8111155" }}>
                {playing ? (st.following ? "FOLLOWING DAW" : "PLAYING") : "STOPPED"}
              </span>
              <div style={{
                width: 12, height: 12, borderRadius: "50%", transition: "all 0.3s",
                background: playing ? RED : "#B8111133",
                boxShadow: playing ? `0 0 8px ${RED},0 0 16px #B8111166` : "none",
              }} />
            </div>
            <div style={{ fontSize: 7, color: "#B8111188", fontWeight: 900, marginTop: 5, letterSpacing: 1 }}>
              GEN {st.gen} · {evoChordName.toUpperCase()}
              {st.transpose !== 0 ? ` ${st.transpose > 0 ? "+" : ""}${st.transpose}` : ""}
            </div>
          </div>
        </div>
      </div>

      {/* ===== SCOPE + METERING ===== */}
      <Scope dataRef={scopeRef} playing={playing} />

      {/* ===== NOTE READOUT ===== */}
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10,
        padding: "6px 10px", background: AMBER, borderRadius: 8, border: `3px solid ${RED}`,
      }}>
        <NoteTrail notes={history} />
        <div style={{ display: "flex", gap: 10, flexShrink: 0 }}>
          {[0, 1, 2].slice(0, vc).map((i) => (
            <div key={i} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 6, color: "#B8111188", fontWeight: 900, letterSpacing: 1 }}>VOICE {i + 1}</div>
              <span style={{ fontSize: 17, fontWeight: 900, color: RED }}>{pitchName(st.notes[i])}</span>
              <div style={{ fontSize: 6, color: "#B8111166", fontWeight: 900 }}>{st.lens[i] || 0} st</div>
            </div>
          ))}
        </div>
      </div>

      {/* ===== TRANSPORT ===== */}
      <button onClick={togglePlay} style={{
        padding: "14px 0", border: `4px solid ${RED}`, borderRadius: 10,
        background: playing ? RED : AMBER, color: playing ? GOLD : RED,
        fontFamily: FONT, fontSize: 18, fontWeight: 900, cursor: "pointer", letterSpacing: 4,
        boxShadow: playing ? `0 4px 0 #8A0E0E,0 0 20px #B8111133` : "0 4px 0 #C49000",
        transition: "all 0.15s",
      }}>{playing ? "■  STOP" : "▶  PLAY"}</button>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: -2 }}>
        <Toggle small options={["follow DAW", "free"]} value={P.hostSync ? "follow DAW" : "free"}
          onChange={(v) => set("hostSync", v === "follow DAW")} />
        <span style={{ fontSize: 8, color: "#B8111188", fontWeight: 700 }}>
          {P.hostSync ? "plays on the DAW's beat grid whenever the DAW plays" : "runs on its own clock from PLAY"}
        </span>
      </div>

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
            <button key={p.name} onClick={() => send("preset", { index: i })} style={{
              padding: "6px 10px", fontWeight: 900, borderRadius: 6, cursor: "pointer",
              border: st.preset === i ? `3px solid ${GOLD}` : "2px solid #FFD70066",
              background: st.preset === i ? GOLD : "#9A0E0E",
              color: st.preset === i ? RED : "#FFD700cc",
              fontFamily: FONT, fontSize: 9,
              boxShadow: st.preset === i ? "0 2px 6px #FFD70044" : "none", transition: "all 0.12s",
            }}>
              {p.name} <span style={{ fontSize: 7, opacity: 0.7 }}>${p.price}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ===== TEMPO ===== */}
      <SectionPanel
        title="TEMPO"
        hint={`${bpmNow} BPM${st.following ? " (DAW)" : ""} x ${subdivKey} = ${stepMs}ms/step${P.throttleMax > 0 ? ` · note every ${Math.min(P.throttleMin, P.throttleMax)}-${P.throttleMax} steps` : " · every step fires"}`}
      >
        <Row>
          <Knob label="BPM" min={20} max={300} step={1} {...K("bpm")} />
          <Toggle label="Subdivision" small options={Object.keys(SUBDIVISIONS)} value={subdivKey}
            onChange={(k) => set("subdiv", SUBDIVISIONS[k])} />
          <Knob label="Swing" min={0} max={0.75} step={0.01} {...K("swing")} />
        </Row>
        <Row>
          <Knob label="Thr Min" min={0} max={100} step={1} {...K("throttleMin")} />
          <Knob label="Thr Max" min={0} max={100} step={1} {...K("throttleMax")} />
        </Row>
      </SectionPanel>

      {/* ===== ARPEGGIATOR ===== */}
      <SectionPanel
        title="ARPEGGIATOR"
        hint={`voice lengths ${st.lens.slice(0, vc).join(" / ")} · pattern repeats every ${cycleLen} steps`}
      >
        <ChipGrid label="Pattern" options={ARP_PATTERNS} value={P.pattern} onChange={(v) => set("pattern", v)} />
        <Row>
          <Toggle label="Oct Order" small options={OCT_ORDERS} value={P.octOrder} onChange={(v) => set("octOrder", v)} />
          <Knob label="Octaves" min={1} max={4} step={1} {...K("octaves")} />
          <Knob label="Rotate" min={0} max={16} step={1} {...K("rotate")} />
          <Knob label="V Offset" min={0} max={8} step={1} {...K("voiceOffset")} />
        </Row>
        <Row>
          <Knob label="Steps" min={0} max={32} step={1} {...K("steps")} format={(v) => (v === 0 ? "AUTO" : String(v))} />
          <Knob label="Polymeter" min={-4} max={8} step={1} {...K("poly")} />
          <Knob label="Len Min" min={0} max={16} step={1} {...K("lenMin")} />
          <Knob label="Len Max" min={0} max={16} step={1} {...K("lenMax")} format={(v) => (v === 0 ? "OFF" : String(v))} />
        </Row>
        <Row>
          <Knob label="Gate" min={0.05} max={2} step={0.01} {...K("gate")} />
          <Knob label="Density" min={0} max={1} step={0.01} {...K("density")} />
          <Knob label="Ratchet" min={0} max={1} step={0.01} {...K("ratchet")} />
          <Knob label="Accent" min={0} max={16} step={1} {...K("accentEvery")} format={(v) => (v === 0 ? "OFF" : "/" + v)} />
          <Knob label="Acc Amt" min={0} max={0.38} step={0.01} {...K("accentAmt")} />
        </Row>
      </SectionPanel>

      {/* ===== HARMONY ===== */}
      <SectionPanel title="HARMONY" hint={`playing ${pitchName(P.oct1 + P.root)} ${evoChordName}${st.transpose ? ` transposed ${st.transpose > 0 ? "+" : ""}${st.transpose}` : ""}`}>
        <ChipGrid label="Chord" options={CHORD_KEYS} value={P.chord} onChange={(v) => set("chord", v)} />
        <Row>
          <Knob label="Root" min={0} max={11} step={1} {...K("root")} format={(v) => NOTE_NAMES[v]} />
          <Toggle label="Scale" small options={SCALE_KEYS} value={P.scale} onChange={(v) => set("scale", v)} />
          <Knob label="Voices" min={1} max={3} step={1} {...K("voiceCount")} />
        </Row>
        <Row>
          <Knob label="V1 Oct" min={24} max={84} step={12} {...K("oct1")} format={pitchName} />
          <Knob label="V2 Oct" min={24} max={84} step={12} {...K("oct2")} format={pitchName} />
          <Knob label="V3 Oct" min={24} max={84} step={12} {...K("oct3")} format={pitchName} />
        </Row>
      </SectionPanel>

      {/* ===== EVOLVE ===== */}
      <SectionPanel
        title="EVOLVE"
        hint={P.evoMode === "off"
          ? "off — the patch stays exactly where you put it"
          : `${P.evoMode} · mutating every ${P.evoRate} bar${P.evoRate === 1 ? "" : "s"} · seed ${P.evoSeed} · generation ${st.gen}`}
      >
        <Row>
          <Toggle label="Mode" small options={EVO_MODES} value={P.evoMode} onChange={(v) => set("evoMode", v)} />
          <Knob label="Rate" min={1} max={32} step={1} unit="bar" {...K("evoRate")} />
          <Knob label="Depth" min={0} max={1} step={0.01} {...K("evoDepth")} />
        </Row>
        <div style={{ ...labelStyle, textAlign: "center", margin: "10px 0 4px" }}>Mutation Amounts</div>
        <Row>
          <Knob label="Chord" min={0} max={1} step={0.01} {...K("evoChord")} />
          <Knob label="Pattern" min={0} max={1} step={0.01} {...K("evoPattern")} />
          <Knob label="Transpose" min={0} max={1} step={0.01} {...K("evoTranspose")} />
          <Knob label="Range" min={0} max={24} step={1} unit="st" {...K("evoRange")} />
        </Row>
        <div style={{ ...labelStyle, textAlign: "center", margin: "10px 0 4px" }}>Continuous Drift &amp; Humanize</div>
        <Row>
          <Knob label="Timbre" min={0} max={1} step={0.01} {...K("evoTimbre")} />
          <Knob label="Drift Rate" min={0.5} max={60} step={0.5} unit="s" {...K("driftRate")} />
          <Knob label="Hum Time" min={0} max={40} step={1} unit="ms" {...K("humanTime")} />
          <Knob label="Hum Vel" min={0} max={1} step={0.01} {...K("humanVel")} />
        </Row>
        <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
          <button onClick={() => send("command", { name: "reseed" })} style={{
            flex: 1, padding: "7px 0", border: `2px solid ${RED}`, borderRadius: 6, background: "transparent",
            color: RED, fontFamily: FONT, fontSize: 9, fontWeight: 900, cursor: "pointer", letterSpacing: 1,
          }}>⟳ RESEED</button>
          <button onClick={() => send("command", { name: "resetEvo" })} style={{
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
          <Knob label="Detune" min={0} max={50} step={1} unit="¢" {...K("detune")} />
          <Knob label="Attack" min={0.0015} max={1.5} step={0.001} unit="s" {...K("attack")} />
          <Knob label="Decay" min={0.005} max={2} step={0.005} unit="s" {...K("decay")} />
          <Knob label="Sustain" min={0} max={1} step={0.01} {...K("sustain")} />
          <Knob label="Release" min={0.01} max={3} step={0.01} unit="s" {...K("release")} />
        </Row>
      </SectionPanel>

      {/* ===== FILTER ===== */}
      <SectionPanel title="FILTER" hint={`resonance compensated by ${gainToDb(qCompensation(P.reso)).toFixed(1)} dB to protect headroom`}>
        <Row>
          <Knob label="Cutoff" min={80} max={20000} step={20} unit="Hz" {...K("cutoff")} />
          <Knob label="Reso" min={0.1} max={18} step={0.1} {...K("reso")} />
          <Knob label="Env Amt" min={0} max={1} step={0.01} {...K("filterEnv")} />
          <Knob label="Env Dec" min={0.02} max={2} step={0.01} unit="s" {...K("filterDecay")} />
          <Knob label="Low Cut" min={10} max={400} step={5} unit="Hz" {...K("lowCut")} />
        </Row>
      </SectionPanel>

      {/* ===== SPACE ===== */}
      <SectionPanel title="SPACE" hint="delay is tempo-synced; both sends are equal-power so mix never adds level">
        <Row>
          <Knob label="Delay" min={0} max={1} step={0.01} {...K("delayMix")} />
          <Toggle label="Time" small options={Object.keys(DELAY_DIVS)} value={P.delayDiv} onChange={(v) => set("delayDiv", v)} />
          <Knob label="Feedbk" min={0} max={0.85} step={0.01} {...K("delayFb")} />
          <Knob label="Damp" min={300} max={18000} step={100} unit="Hz" {...K("delayDamp")} />
        </Row>
        <Row>
          <Knob label="Reverb" min={0} max={1} step={0.01} {...K("verbMix")} />
          <Knob label="Size" min={0.2} max={8} step={0.1} unit="s" {...K("verbSize")} />
          <Knob label="Decay" min={0.5} max={6} step={0.1} {...K("verbDecay")} />
          <Knob label="Tone" min={0.03} max={1} step={0.01} {...K("verbTone")} />
        </Row>
      </SectionPanel>

      {/* ===== OUTPUT ===== */}
      <SectionPanel
        title="OUTPUT"
        hint={`auto trim ${gainToDb(voiceCompensation(P.voiceCount) * (1 - 0.25 * P.drive)).toFixed(1)} dB · limiter ${P.limiterOn ? "-2 dBFS" : "BYPASS"} · ceiling -0.2 dBFS always on`}
      >
        <Row>
          <Knob label="Osc Gain" min={0} max={1} step={0.01} {...K("oscGain")} />
          <Knob label="Drive" min={0} max={1} step={0.01} {...K("drive")} />
          <Knob label="Headroom" min={-24} max={0} step={0.5} unit="dB" {...K("headroom")} />
          <Knob label="Master" min={0} max={1} step={0.01} {...K("masterGain")} />
        </Row>
        <Row>
          <Knob label="Spread" min={0} max={1} step={0.01} {...K("spread")} />
          <Knob label="Pan" min={-1} max={1} step={0.01} {...K("pan")} />
          <Toggle label="Limiter" small options={["on", "off"]} value={P.limiterOn ? "on" : "off"}
            onChange={(v) => set("limiterOn", v === "on")} />
        </Row>
      </SectionPanel>

      {/* ===== MIDI ===== */}
      <div style={{
        background: AMBER, borderRadius: 10, padding: 12, position: "relative", overflow: "hidden",
        border: `3px solid ${midi.rec ? RED : "#B8111188"}`,
      }}>
        {midi.rec && <div style={{
          position: "absolute", top: 0, left: 0, right: 0, height: 3,
          background: `linear-gradient(90deg,${RED},${GOLD},${RED})`,
          animation: "midiPulse 1.5s ease-in-out infinite",
        }} />}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div>
            <span style={{ fontSize: 14, fontWeight: 900, color: RED, letterSpacing: 2 }}>MIDI REC</span>
            {midi.rec && <span style={{ fontSize: 9, color: RED, marginLeft: 8, fontWeight: 700 }}>● REC</span>}
          </div>
          <div style={{ fontSize: 9, color: "#B8111188", fontWeight: 700 }}>
            {midiCount} notes · {(midi.dur || 0).toFixed(1)}s · {bpmNow}bpm
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={() => send("midi", { action: midi.rec ? "stop" : "arm" })} style={{
            flex: 1, padding: "8px 0", border: `2px solid ${RED}`, borderRadius: 6,
            background: midi.rec ? RED : "transparent", color: midi.rec ? GOLD : RED,
            fontFamily: FONT, fontSize: 10, fontWeight: 900, cursor: "pointer", letterSpacing: 1,
          }}>{midi.rec ? "■ STOP REC" : "● ARM REC"}</button>
          <button onClick={() => send("midi", { action: "export" })} disabled={midiCount === 0} style={{
            flex: 1, padding: "8px 0", border: `2px solid ${RED}`, borderRadius: 6,
            background: midiCount > 0 ? "#B8111122" : "transparent",
            color: midiCount > 0 ? RED : "#B8111144", fontFamily: FONT, fontSize: 10, fontWeight: 900,
            cursor: midiCount > 0 ? "pointer" : "default", letterSpacing: 1, opacity: midiCount > 0 ? 1 : 0.5,
          }}>↓ EXPORT .MID</button>
          <button onClick={() => send("midi", { action: "clear" })} disabled={midiCount === 0} style={{
            padding: "8px 12px", border: `2px solid ${RED}`, borderRadius: 6, background: "transparent",
            color: midiCount > 0 ? RED : "#B8111144", fontFamily: FONT, fontSize: 10, fontWeight: 900,
            cursor: midiCount > 0 ? "pointer" : "default", opacity: midiCount > 0 ? 1 : 0.5,
          }}>✕</button>
        </div>
        <div style={{ fontSize: 8, color: "#B8111166", textAlign: "center", marginTop: 6, fontWeight: 700 }}>
          Captures real velocity, gate length, ratchets and every evolution step · the notes also go out live as MIDI (voices on ch 1-3)
        </div>
      </div>

      {/* ===== FOOTER ===== */}
      <div style={{
        fontSize: 7, color: "#B8111155", textAlign: "center", letterSpacing: 1.5, padding: "8px 0",
        borderTop: "2px solid #B8111122", fontWeight: 700,
      }}>
        DRAG KNOBS ↕ · WHEEL TO NUDGE · SHIFT = FINE · DOUBLE-CLICK = DEFAULT · EVERY CONTROL IS DAW-AUTOMATABLE
        <br />★ BIGGIE SIZE YOUR SOUND ★ WHERE'S THE BEEF? ★
      </div>
    </div>
  );
}
