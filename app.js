/* =====================================================================
   AIRSONA — Touchless Air Canvas, Virtual Mouse & Musical Intelligence
   Stack: HTML · CSS · JavaScript · MediaPipe Hand Landmarker · Canvas API · Tone.js

   Pipeline
     webcam → MediaPipe Hand Landmarker (21 landmarks)
            → rule-based gesture classifier (+ hysteresis / debouncing)
            → mode controller  (Air Canvas | Virtual Mouse | Musical Canvas)
            → Canvas 2D drawing / synthetic DOM events / Tone.js synthesis
   ===================================================================== */
(() => {
'use strict';

/* ------------------------------------------------------------------ *
 * 1. CONFIG
 * ------------------------------------------------------------------ */
const MP_VERSION = '0.10.14';
const MP_BUNDLE  = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const MP_WASM    = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const MP_MODEL   = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
/* Local copies (optional). If these files sit in the project folder, the app loads them and needs no internet. See README → Offline files. */
const LOCAL = { bundle: './vendor/vision_bundle.mjs', wasm: './vendor/wasm', model: './models/hand_landmarker.task' };
async function isFile(url) {
  try {
    const r = await fetch(url, { method: 'HEAD' });
    const t = r.headers.get('content-type') || '';
    return r.ok && !t.includes('text/html');        // a server that answers unknown paths with index.html is not a file
  } catch (e) { return false; }
}
const PIANO_URL  = 'https://tonejs.github.io/audio/salamander/';

const ART_W = 1280;           // internal canvas width (height follows camera aspect)
let   ART_H = 720;
const PLAY_TOP = 96;          // pixels reserved for the colour palette bar
const PLAY_BOTTOM = 24;
const COLS = 32;              // composition time steps (8th notes)
const ROWS = 16;              // composition pitch rows (scale degrees)

/* ------------------------------------------------------------------ *
 * 2. HELPERS
 * ------------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const hexToRgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const tint = (hex, t) => { const [r, g, b] = hexToRgb(hex); return `rgb(${Math.round(lerp(r, 255, t))},${Math.round(lerp(g, 255, t))},${Math.round(lerp(b, 255, t))})`; };

function toast(msg, ms = 2600) {
  const box = $('toasts'); if (!box) return;
  while (box.children.length >= 2) box.firstChild.remove();        // never stack more than two
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; box.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
}

/* ------------------------------------------------------------------ *
 * 3. DATA TABLES
 * ------------------------------------------------------------------ */
const PALETTE = [
  { name: 'Rose',   hex: '#ff4d6d' },
  { name: 'Amber',  hex: '#ff9f1c' },
  { name: 'Sun',    hex: '#ffe14d' },
  { name: 'Mint',   hex: '#2ee59d' },
  { name: 'Cyan',   hex: '#35d0ff' },
  { name: 'Violet', hex: '#8b5cff' },
  { name: 'Pink',   hex: '#ff5fd2' },
  { name: 'White',  hex: '#f4f7ff' },
];

const VOICE_META = {
  piano:   { label: 'Grand Piano',    gm: 0,  ch: 0, min: 0.45 },
  marimba: { label: 'Marimba',        gm: 12, ch: 1, min: 0.22 },
  bell:    { label: 'Glass Bell',     gm: 14, ch: 2, min: 0.35 },
  harp:    { label: 'Harp Pluck',     gm: 46, ch: 3, min: 0.35 },
  pad:     { label: 'Warm Pad',       gm: 89, ch: 4, min: 1.0  },
  synth:   { label: 'Synth Lead',     gm: 81, ch: 5, min: 0.28 },
  epiano:  { label: 'Electric Piano', gm: 4,  ch: 6, min: 0.4  },
  bass:    { label: 'Bass',           gm: 33, ch: 7, min: 0.3  },
};

const SCALES = {
  'Major Pentatonic': [0, 2, 4, 7, 9],
  'Minor Pentatonic': [0, 3, 5, 7, 10],
  'Major':            [0, 2, 4, 5, 7, 9, 11],
  'Natural Minor':    [0, 2, 3, 5, 7, 8, 10],
  'Dorian':           [0, 2, 3, 5, 7, 9, 10],
  'Lydian':           [0, 2, 4, 6, 7, 9, 11],
  'Blues':            [0, 3, 5, 6, 7, 10],
};
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const BRUSHES = [
  { id: 'pen',    label: 'Pen',    icon: '✒️', artic: 'normal legato notes' },
  { id: 'marker', label: 'Marker', icon: '🖍️', artic: 'long sustained notes' },
  { id: 'neon',   label: 'Neon',   icon: '✨', artic: 'shimmering echo' },
  { id: 'spray',  label: 'Spray',  icon: '🎨', artic: 'scattered grace notes' },
  { id: 'dotted', label: 'Dotted', icon: '⚪', artic: 'short staccato notes' },
];
const ARTIC = {
  pen:    { dur: 0.42, echo: 0.00, scatter: 0 },
  marker: { dur: 1.05, echo: 0.00, scatter: 0 },
  neon:   { dur: 0.60, echo: 0.38, scatter: 0 },
  spray:  { dur: 0.28, echo: 0.05, scatter: 2 },
  dotted: { dur: 0.13, echo: 0.00, scatter: 0 },
};

const GESTURES = {
  pointing: { emoji: '☝️', name: 'Index finger', color: '#35d0ff' },
  size:     { emoji: '🤙', name: 'Thumb + index', color: '#ffd166' },
  three:    { emoji: '🫱', name: 'Three fingers', color: '#06d6a0' },
  palm:     { emoji: '✋', name: 'Open palm',    color: '#ffb020' },
  pinch:    { emoji: '🤏', name: 'Pinch',        color: '#2ee59d' },
  victory:  { emoji: '✌️', name: 'Two fingers',  color: '#8b5cff' },
  fist:     { emoji: '✊', name: 'Closed fist',  color: '#ff4d6d' },
  thumbsup: { emoji: '👍', name: 'Thumbs up',    color: '#ff5fd2' },
  none:     { emoji: '👀', name: 'No gesture',   color: '#6b7599' },
};
const GUIDE_ORDER = ['pointing', 'palm', 'pinch', 'victory', 'fist', 'thumbsup', 'size', 'three'];

const MODE_NAMES = { canvas: 'Air Canvas', mouse: 'Virtual Mouse', music: 'Musical Canvas', games: 'Games' };
const ACTIONS = {
  games: { pointing: 'Move the paddle', palm: 'Pause', pinch: 'Launch the ball', victory: 'Not used here', fist: 'Pause', thumbsup: 'Not used here', size: 'Not used here', three: 'Not used here' },
  canvas: { pointing: 'Draw on the canvas', palm: 'Eraser', pinch: 'Pick a colour', victory: 'Next brush style', fist: 'Stop drawing', thumbsup: 'Compose & play music', size: 'Index up = bigger brush, down = smaller', three: 'Next colour' },
  mouse:  { pointing: 'Move cursor', palm: 'Pause cursor', pinch: 'Left-click / drag', victory: 'Right-click', fist: 'Scroll', thumbsup: 'Not used here', size: 'Not used here', three: 'Not used here' },
  music:  { pointing: 'Draw + play notes', palm: 'Eraser', pinch: 'Pick colour = instrument', victory: 'Next articulation', fist: 'Stop (silence)', thumbsup: 'Compose from artwork', size: 'Index up = bigger brush, down = smaller', three: 'Next colour (instrument)' },
};
const HAND_LINES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

/* ------------------------------------------------------------------ *
 * 4. STATE
 * ------------------------------------------------------------------ */
const S = {
  mode: 'canvas', camOn: false, demo: false,
  colorIdx: 0, color: PALETTE[0].hex, voice: 'piano',
  brush: 0, brushSize: 8, eraserSize: 64,
  camOpacity: 0.55, showCam: true,
  hand: null, gesture: 'none', pendG: 'none', pendN: 0, lost: 0,
  pointer: null, mouseHover: false,
  scale: 'Major Pentatonic', root: 0, bpm: 104, accomp: true, loop: false, volume: 80,
  playing: false, lastComp: null, lastNote: '–',
  strokes: 0, notes: 0, shape: '—', lClicks: 0, rClicks: 0,
  fps: 0, latency: 0, delegate: '—', reach: 1, scrollGain: 1.6,
  responsiveness: 0.55, pinchEnter: 0.30, lead: 0.03,
  tiltComp: true, roll: 0, tilt: null,
  handRef: null, gain: 1,                              // distance calibration (hand length at the reference distance) + current gain
  pendT: 0, seenT: 0, frameT: 0, dt: 0.016, camAge: 0, infer: 0, camSince: 0, warnedFps: false,
};

/* ------------------------------------------------------------------ *
 * 5. DOM / CANVAS
 * ------------------------------------------------------------------ */
const stage = $('stage'), video = $('cam'), art = $('artCanvas'), fx = $('fxCanvas');
const actx = art.getContext('2d'), fctx = fx.getContext('2d');
art.width = fx.width = ART_W; art.height = fx.height = ART_H;

/* ------------------------------------------------------------------ *
 * 6. COLOUR → VOICE
 * ------------------------------------------------------------------ */
function voiceFromRGB(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d / 255 < 0.16) return 'piano';                       // white / grey
  let h;
  if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h >= 345 || h < 15) return 'piano';
  if (h < 45)  return 'marimba';
  if (h < 75)  return 'bell';
  if (h < 170) return 'harp';
  if (h < 245) return 'pad';
  if (h < 300) return 'synth';
  return 'epiano';
}
S.voice = voiceFromRGB(...hexToRgb(S.color));

/* ------------------------------------------------------------------ *
 * 7. PITCH MAPPING  (vertical position → scale degree)
 * ------------------------------------------------------------------ */
const baseMidi = () => 48 + (S.root > 6 ? S.root - 12 : S.root);
function pitchMidi(pi) {
  const iv = SCALES[S.scale], n = iv.length;
  return baseMidi() + 12 * Math.floor(pi / n) + iv[((pi % n) + n) % n];
}
const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
function piFromY(y) { const h = ART_H - PLAY_BOTTOM - PLAY_TOP; const t = clamp((y - PLAY_TOP) / h, 0, 0.9999); return ROWS - 1 - Math.floor(t * ROWS); }
function rowCenterY(pi) { const h = ART_H - PLAY_BOTTOM - PLAY_TOP, ch = h / ROWS; return PLAY_TOP + (clamp(ROWS - 1 - pi, 0, ROWS - 1) + 0.5) * ch; }

/* ------------------------------------------------------------------ *
 * 8. AUDIO ENGINE (Tone.js)
 * ------------------------------------------------------------------ */
const Snd = {
  ready: false, initing: false, v: {}, pan: {}, sampler: null, pianoState: 'idle',

  async init() {
    if (this.ready || this.initing) return;
    if (typeof Tone === 'undefined') { toast('Tone.js did not load — check your internet connection.'); return; }
    this.initing = true;
    try { await Tone.start(); } catch (e) { /* needs a user gesture */ }
    try {
      const bus = new Tone.Gain(0.9);
      const comp = new Tone.Compressor(-22, 3);
      this.delay = new Tone.FeedbackDelay({ delayTime: '8n.', feedback: 0.32, wet: 0 });
      this.rev = new Tone.Reverb({ decay: 2.8, wet: 0.22 });
      const lim = new Tone.Limiter(-2);
      bus.chain(comp, this.delay, this.rev, lim, Tone.Destination);
      try { await this.rev.generate(); } catch (e) { /* ignore */ }
      this.bus = bus;

      const add = (name, inst, vol, pre) => {
        const pn = new Tone.Panner(0);
        inst.volume.value = vol;
        if (pre) inst.chain(pre, pn, bus); else inst.chain(pn, bus);
        this.v[name] = inst; this.pan[name] = pn;
      };
      add('piano', new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.45, sustain: 0.15, release: 1.0 } }), -2);
      add('marimba', new Tone.PolySynth(Tone.FMSynth, { harmonicity: 3.5, modulationIndex: 1.2, oscillator: { type: 'sine' }, envelope: { attack: 0.001, decay: 0.45, sustain: 0, release: 0.4 }, modulation: { type: 'sine' }, modulationEnvelope: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.2 } }), -4);
      add('bell', new Tone.PolySynth(Tone.FMSynth, { harmonicity: 8, modulationIndex: 2, oscillator: { type: 'sine' }, envelope: { attack: 0.001, decay: 2, sustain: 0, release: 2 }, modulation: { type: 'square' }, modulationEnvelope: { attack: 0.002, decay: 0.2, sustain: 0, release: 0.2 } }), -9);
      add('harp', new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'triangle' }, envelope: { attack: 0.002, decay: 0.7, sustain: 0, release: 0.7 } }), -4);
      add('pad', new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'fatsine' }, envelope: { attack: 0.45, decay: 0.3, sustain: 0.7, release: 2.2 } }), -13);
      add('synth', new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'sawtooth' }, envelope: { attack: 0.01, decay: 0.2, sustain: 0.4, release: 0.4 } }), -15, new Tone.Filter(2600, 'lowpass'));
      add('epiano', new Tone.PolySynth(Tone.FMSynth, { harmonicity: 1, modulationIndex: 3, oscillator: { type: 'sine' }, envelope: { attack: 0.005, decay: 1.2, sustain: 0.1, release: 1 }, modulation: { type: 'sine' }, modulationEnvelope: { attack: 0.005, decay: 0.5, sustain: 0.1, release: 0.5 } }), -8);
      add('bass', new Tone.MonoSynth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.01, decay: 0.3, sustain: 0.6, release: 0.5 }, filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.4, baseFrequency: 120, octaves: 2.5 } }), -4);

      this.kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.28, sustain: 0, release: 0.1 } });
      this.kick.volume.value = -5; this.kick.connect(bus);
      this.hat = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.01 } });
      this.hat.volume.value = -24; this.hat.chain(new Tone.Filter(7000, 'highpass'), bus);

      // Real piano samples (Salamander Grand). Falls back to the synth piano if offline.
      this.pianoState = 'loading';
      const urls = { A1: 'A1.mp3', C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3', A2: 'A2.mp3', C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3', A3: 'A3.mp3', C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3', A4: 'A4.mp3', C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3', A5: 'A5.mp3', C6: 'C6.mp3' };
      try {
        this.sampler = new Tone.Sampler({ urls, release: 1, baseUrl: PIANO_URL, onload: () => { this.pianoState = 'samples'; } });
        this.sampler.connect(this.pan.piano);
        setTimeout(() => { if (this.pianoState === 'loading') this.pianoState = 'synth'; }, 15000);
      } catch (e) { this.pianoState = 'synth'; }

      this.setVolume(S.volume);
      this.ready = true;
    } catch (err) {
      console.error('Audio init failed', err);
      toast('Audio engine failed to start: ' + (err.message || err));
    }
    this.initing = false;
  },

  setVolume(pct) {
    if (typeof Tone === 'undefined') return;
    Tone.Destination.volume.value = pct <= 0 ? -60 : Tone.gainToDb(pct / 100);
  },
  setEcho(w) { if (this.ready) this.delay.wet.rampTo(w, 0.1); },

  play(name, midi, dur, time, vel, pan) {
    if (!this.ready) return;
    const when = (time === undefined || time === null) ? Tone.now() + 0.01 : time;
    let inst = this.v[name];
    if (name === 'piano' && this.sampler && this.sampler.loaded) inst = this.sampler;
    if (!inst) return;
    try {
      if (this.pan[name] && pan !== undefined) this.pan[name].pan.setValueAtTime(clamp(pan, -1, 1), when);
      inst.triggerAttackRelease(Tone.Frequency(midi, 'midi').toNote(), dur, when, clamp(vel, 0.05, 1));
    } catch (e) { /* scheduling collision on mono voices — ignore */ }
  },
  drum(kind, time, vel) {
    if (!this.ready) return;
    try {
      if (kind === 'kick') this.kick.triggerAttackRelease('C1', '8n', time, vel);
      else this.hat.triggerAttackRelease('32n', time, vel);
    } catch (e) { /* ignore */ }
  },
  stopAll() {
    if (!this.ready) return;
    const t = Tone.now();
    Object.values(this.v).forEach((v) => { try { if (v.releaseAll) v.releaseAll(t); else if (v.triggerRelease) v.triggerRelease(t); } catch (e) { /* ignore */ } });
    try { this.sampler && this.sampler.releaseAll(t); } catch (e) { /* ignore */ }
  },
};

/* ------------------------------------------------------------------ *
 * 9. DRAWING ENGINE
 * ------------------------------------------------------------------ */
const undoStack = [];
function pushUndo() {
  try { undoStack.push(actx.getImageData(0, 0, ART_W, ART_H)); if (undoStack.length > 10) undoStack.shift(); } catch (e) { /* ignore */ }
}
function undo() {
  const img = undoStack.pop();
  if (!img) { toast('Nothing to undo'); return; }
  actx.putImageData(img, 0, 0);
}
function clearArt() { pushUndo(); actx.clearRect(0, 0, ART_W, ART_H); toast('Canvas cleared — Ctrl+Z to undo'); }
function saveArt() {
  const c = document.createElement('canvas'); c.width = ART_W; c.height = ART_H;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, ART_W, ART_H); g.addColorStop(0, '#0b1334'); g.addColorStop(1, '#060a1b');
  x.fillStyle = g; x.fillRect(0, 0, ART_W, ART_H); x.drawImage(art, 0, 0);
  c.toBlob((b) => { download(b, `airsona-artwork-${Date.now()}.png`); toast('Artwork saved as PNG'); });
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const pen = { active: false, kind: null, last: null, pts: [], nextDot: 0, sid: -1 };

function line(c, a, b) { c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); }
function dot(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }

function drawSeg(a, b) {
  const id = BRUSHES[S.brush].id, col = S.color, s = S.brushSize;
  const c = actx; c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
  const same = a.x === b.x && a.y === b.y;
  switch (id) {
    case 'pen':
      c.strokeStyle = col; c.fillStyle = col; c.lineWidth = s;
      if (same) dot(c, a.x, a.y, s / 2); else line(c, a, b);
      break;
    case 'marker':
      c.strokeStyle = col; c.fillStyle = col; c.globalAlpha = 0.9; c.lineCap = 'square'; c.lineWidth = s * 2.2;
      if (same) c.fillRect(a.x - s * 1.1, a.y - s * 1.1, s * 2.2, s * 2.2); else line(c, a, b);
      break;
    case 'neon':
      c.shadowColor = col; c.shadowBlur = s * 3; c.strokeStyle = col; c.fillStyle = col; c.lineWidth = s * 0.9;
      if (same) dot(c, a.x, a.y, s * 0.45); else line(c, a, b);
      c.shadowBlur = 0; c.strokeStyle = tint(col, 0.55); c.fillStyle = tint(col, 0.55); c.lineWidth = Math.max(1.5, s * 0.35);
      if (same) dot(c, a.x, a.y, Math.max(1, s * 0.18)); else line(c, a, b);
      break;
    case 'spray': {
      const dist = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(8, Math.floor(dist * 0.9) + 8);
      c.fillStyle = col;
      for (let i = 0; i < n; i++) {
        const t = Math.random(), ang = Math.random() * 6.2832, rad = Math.sqrt(Math.random()) * s * 2.2;
        c.globalAlpha = 0.35 + Math.random() * 0.5;
        c.fillRect(a.x + (b.x - a.x) * t + Math.cos(ang) * rad, a.y + (b.y - a.y) * t + Math.sin(ang) * rad, 2.2, 2.2);
      }
      break;
    }
    case 'dotted': {
      const step = s * 2.4, dist = Math.hypot(b.x - a.x, b.y - a.y);
      c.fillStyle = col;
      if (same) { dot(c, a.x, a.y, s * 0.6); pen.nextDot = step; break; }
      let pos = pen.nextDot;
      while (pos <= dist) { const t = pos / dist; dot(c, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, s * 0.6); pos += step; }
      pen.nextDot = pos - dist;
      break;
    }
  }
  c.restore();
}
function eraseSeg(a, b) {
  const c = actx; c.save(); c.globalCompositeOperation = 'destination-out'; c.lineCap = 'round';
  c.lineWidth = S.eraserSize; c.strokeStyle = '#000'; c.fillStyle = '#000';
  if (a.x === b.x && a.y === b.y) dot(c, a.x, a.y, S.eraserSize / 2); else line(c, a, b);
  c.restore();
}

function beginStroke(kind, x, y) {
  pushUndo(); pen.active = true; pen.kind = kind; pen.last = { x, y }; pen.pts = [{ x, y, t: performance.now() }]; pen.nextDot = 0;
  if (kind === 'draw') {
    S.strokes++;
    drawSeg({ x, y }, { x, y });
    if (S.mode === 'music') { Snd.setEcho(ARTIC[BRUSHES[S.brush].id].echo); live.pi = -1; live.px = x; live.py = y; live.pt = performance.now(); liveNote(x, y, true); }
  } else eraseSeg({ x, y }, { x, y });
}
function extendStroke(x, y) {
  const l = pen.last; if (Math.hypot(x - l.x, y - l.y) < 1.2) return;
  const p = { x, y };
  if (pen.kind === 'erase') eraseSeg(l, p);
  else { drawSeg(l, p); pen.pts.push({ x, y, t: performance.now() }); if (S.mode === 'music') liveNote(x, y, false); }
  pen.last = p;
}
function endStroke() {
  if (!pen.active) return;
  pen.active = false;
  if (pen.kind === 'draw') {
    const info = classifyStroke(pen.pts);
    S.shape = SHAPE_LABEL[info.shape];
    S.shapeCounts[info.shape]++;
    if (S.mode === 'music') playMotif(info, pen.pts);
  }
}

/* ------------------------------------------------------------------ *
 * 10. SHAPE ANALYSIS  (drawing pattern → musical gesture)
 * ------------------------------------------------------------------ */
const SHAPE_LABEL = { dot: 'Dot → pluck', line: 'Line → scale run', loop: 'Loop → chord', zigzag: 'Zig-zag → trill', curve: 'Curve → phrase' };
S.shapeCounts = { dot: 0, line: 0, loop: 0, zigzag: 0, curve: 0 };

function classifyStroke(pts) {
  const n = pts.length;
  if (n < 2) return { shape: 'dot' };
  let L = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (let i = 0; i < n; i++) {
    if (i) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    minX = Math.min(minX, pts[i].x); maxX = Math.max(maxX, pts[i].x); minY = Math.min(minY, pts[i].y); maxY = Math.max(maxY, pts[i].y);
  }
  const w = maxX - minX, h = maxY - minY, D = d2(pts[0], pts[n - 1]);
  const base = { L, w, h, minY, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  if (L < 40) return { shape: 'dot', ...base };
  // resample every ≥14 px to measure turning
  const rs = [pts[0]];
  for (let i = 1; i < n; i++) if (d2(pts[i], rs[rs.length - 1]) >= 14) rs.push(pts[i]);
  let turn = 0, sharp = 0, lastSign = 0;
  for (let i = 2; i < rs.length; i++) {
    const a1 = Math.atan2(rs[i - 1].y - rs[i - 2].y, rs[i - 1].x - rs[i - 2].x);
    const a2 = Math.atan2(rs[i].y - rs[i - 1].y, rs[i].x - rs[i - 1].x);
    let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    turn += d;
    if (Math.abs(d) > 0.9) { const sg = Math.sign(d); if (sg !== lastSign) { sharp++; lastSign = sg; } }
  }
  if (D < 0.3 * Math.max(w, h) && L > 140 && Math.min(w, h) > 35 && Math.abs(turn) > 4.0) return { shape: 'loop', ...base };
  if (D / L > 0.86) return { shape: 'line', ...base };
  if (sharp >= 4) return { shape: 'zigzag', ...base };
  return { shape: 'curve', ...base };
}

/* Real-time notes while drawing (Musical Canvas) */
const live = { pi: -1, x: 0, y: 0, t: 0, px: 0, py: 0, pt: 0 };
function liveNote(x, y, force) {
  if (!Snd.ready || S.gesture === 'palm' || S.gesture === 'fist') return;   // palm erases, fist stops: both silent
  const now = performance.now();
  const speed = Math.hypot(x - live.px, y - live.py) / Math.max(1, now - live.pt) * 1000;
  live.px = x; live.py = y; live.pt = now;
  const pi = piFromY(y), moved = Math.hypot(x - live.x, y - live.y);
  const trig = force || (pi !== live.pi && now - live.t > 70) || (moved > 130 && now - live.t > 110);
  if (!trig) return;
  live.pi = pi; live.x = x; live.y = y; live.t = now;
  const a = ARTIC[BRUSHES[S.brush].id];
  const vel = clamp(0.4 + speed / 2200 * 0.6, 0.4, 1);
  const pan = (x / ART_W * 2 - 1) * 0.8;
  Snd.play(S.voice, pitchMidi(pi), a.dur, undefined, vel, pan);
  noteBookkeeping(S.voice, pitchMidi(pi));
  for (let k = 1; k <= a.scatter; k++) {
    const off = (Math.random() < 0.5 ? -1 : 1) * (1 + Math.floor(Math.random() * 3));
    Snd.play(S.voice, pitchMidi(clamp(pi + off, 0, ROWS + 4)), 0.18, Tone.now() + 0.05 * k, vel * 0.5, pan);
    S.notes++;
  }
  addRipple(x, y, S.color);
}
function noteBookkeeping(voice, midi) { S.notes++; S.lastNote = `${noteName(midi)} · ${VOICE_META[voice].label}`; }

/* Motif played when a stroke ends (shape → music) */
function playMotif(info, pts) {
  if (!Snd.ready || info.shape === 'dot') return;
  const v = S.voice, t0 = Tone.now() + 0.05, pan = 0;
  const seq = [];
  if (info.shape === 'loop') {
    const pi = piFromY(info.cy);
    [0, 2, 4].forEach((k, i) => seq.push({ pi: pi + k, t: t0 + i * 0.07, dur: 1.5, vel: 0.62 }));
  } else if (info.shape === 'line') {
    const a = piFromY(pts[0].y), b = piFromY(pts[pts.length - 1].y);
    if (a === b) for (let i = 0; i < 3; i++) seq.push({ pi: a, t: t0 + i * 0.12, dur: 0.2, vel: 0.55 });
    else { const dir = b > a ? 1 : -1; let k = 0; for (let p = a; p !== b + dir && k < 10; p += dir, k++) seq.push({ pi: p, t: t0 + k * 0.075, dur: 0.18, vel: 0.5 }); }
  } else if (info.shape === 'zigzag') {
    const hi = piFromY(info.minY), lo = piFromY(info.maxY);
    for (let i = 0; i < 8; i++) seq.push({ pi: i % 2 ? lo : hi, t: t0 + i * 0.07, dur: 0.09, vel: 0.5 });
  } else {
    const m = Math.min(8, pts.length);
    for (let i = 0; i < m; i++) { const p = pts[Math.floor(i * (pts.length - 1) / Math.max(1, m - 1))]; seq.push({ pi: piFromY(p.y), t: t0 + i * 0.13, dur: 0.4, vel: 0.55 }); }
  }
  seq.forEach((n) => { Snd.play(v, pitchMidi(n.pi), n.dur, n.t, n.vel, pan); S.notes++; });
  S.lastNote = `${SHAPE_LABEL[info.shape]}`;
}

/* ------------------------------------------------------------------ *
 * 11. MUSICAL INTELLIGENCE — artwork → composition
 *     x axis = time, y axis = pitch, colour = instrument,
 *     stroke thickness/brightness = dynamics, vertical strokes = chords / sweeps
 * ------------------------------------------------------------------ */
function analyzeArtwork() {
  const y0 = PLAY_TOP, h = ART_H - PLAY_BOTTOM - PLAY_TOP;
  const data = actx.getImageData(0, y0, ART_W, h).data;
  const cw = ART_W / COLS, ch = h / ROWS, N = COLS * ROWS;
  const cov = new Float32Array(N), R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N), cnt = new Float32Array(N);
  for (let y = 0; y < h; y++) {
    const rowBase = Math.min(ROWS - 1, (y / ch) | 0) * COLS;
    for (let x = 0; x < ART_W; x++) {
      const i = (y * ART_W + x) * 4, a = data[i + 3];
      if (a < 36) continue;
      const k = rowBase + Math.min(COLS - 1, (x / cw) | 0);
      cov[k] += a / 255; R[k] += data[i]; G[k] += data[i + 1]; B[k] += data[i + 2]; cnt[k]++;
    }
  }
  const area = cw * ch, active = new Uint8Array(N), rgb = new Float32Array(N * 3), c = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    c[k] = cov[k] / area; active[k] = c[k] > 0.03 ? 1 : 0;
    if (cnt[k]) { rgb[k * 3] = R[k] / cnt[k]; rgb[k * 3 + 1] = G[k] / cnt[k]; rgb[k * 3 + 2] = B[k] / cnt[k]; }
  }
  return { active, rgb, cov: c };
}

function buildComposition() {
  const A = analyzeArtwork();
  const iv = SCALES[S.scale], nScale = iv.length;
  const notes = [], open = new Map(), voices = new Map();
  let melodic = 0;

  for (let c = 0; c < COLS; c++) {
    const runs = [];
    let r = 0;
    while (r < ROWS) {
      if (A.active[r * COLS + c]) {
        const s = r; let cv = 0, rr = 0, gg = 0, bb = 0;
        while (r < ROWS && A.active[r * COLS + c]) {
          const k = r * COLS + c, w = A.cov[k]; cv += w; rr += A.rgb[k * 3] * w; gg += A.rgb[k * 3 + 1] * w; bb += A.rgb[k * 3 + 2] * w; r++;
        }
        runs.push({ s, e: r - 1, cov: cv, rgb: [rr / cv, gg / cv, bb / cv] });
      } else r++;
    }
    runs.sort((a, b) => b.cov - a.cov);
    for (const run of runs.slice(0, 3)) {
      const len = run.e - run.s + 1, voice = voiceFromRGB(...run.rgb);
      const lum = (0.299 * run.rgb[0] + 0.587 * run.rgb[1] + 0.114 * run.rgb[2]) / 255;
      const vel = clamp(0.42 + lum * 0.3 + clamp(run.cov / len * 3, 0, 1) * 0.25, 0.3, 0.95);
      const pan = ((c + 0.5) / COLS * 2 - 1) * 0.8;
      const mk = (step, dur, pi, kind) => ({ step, dur, pi, midi: pitchMidi(pi), voice, vel, pan, kind, rgb: run.rgb, endCol: c });
      if (len <= 2) {
        const pi = ROWS - 1 - Math.round((run.s + run.e) / 2), key = voice + '|' + pi, o = open.get(key);
        if (o && o.endCol === c - 1) { o.dur += 1; o.endCol = c; o.vel = Math.max(o.vel, vel); }
        else { const n = mk(c, 1, pi, 'melody'); notes.push(n); open.set(key, n); melodic++; }
      } else if (len <= 5) {
        const low = ROWS - 1 - run.e;
        [0, 2, 4].forEach((k, i) => notes.push(mk(c + i * 0.05, 2, low + k, 'chord')));
        melodic++;
      } else {
        const low = ROWS - 1 - run.e, high = ROWS - 1 - run.s; let k = 0;
        for (let pi = low; pi <= high && k < 6; pi += 2, k++) notes.push(mk(c + k * 0.12, 1.5, pi, 'sweep'));
        melodic++;
      }
      voices.set(voice, (voices.get(voice) || 0) + 1);
    }
  }
  if (!melodic) return null;

  // ---- accompaniment: bass root, pad triad, kick + hi-hat from drawing energy ----
  if (S.accomp) {
    const bars = COLS / 8;
    let prevDeg = 0;
    for (let b = 0; b < bars; b++) {
      const inBar = notes.filter((n) => (n.kind === 'melody' || n.kind === 'chord' || n.kind === 'sweep') && n.step >= b * 8 && n.step < b * 8 + 8);
      const energy = inBar.length;
      const deg = energy ? Math.round(inBar.reduce((s, n) => s + n.pi, 0) / energy) : prevDeg;
      prevDeg = deg;
      const rootIdx = ((deg % nScale) + nScale) % nScale;
      const bassMidi = baseMidi() - 12 + iv[rootIdx];
      const bv = energy ? 0.62 : 0.4;
      [0, 4].forEach((o) => notes.push({ step: b * 8 + o, dur: 3.5, midi: bassMidi, voice: 'bass', vel: bv, pan: 0, kind: 'bass' }));
      [0, 2, 4].forEach((k) => notes.push({ step: b * 8, dur: 7.5, midi: pitchMidi(rootIdx + k), voice: 'pad', vel: energy ? 0.4 : 0.28, pan: -0.2 + k * 0.1, kind: 'pad' }));
      if (energy) {
        const kv = clamp(0.5 + energy / 24, 0.5, 0.95);
        [0, 4].concat(energy > 6 ? [6] : []).forEach((o) => notes.push({ step: b * 8 + o, dur: 0.5, midi: 36, voice: 'kick', vel: kv, kind: 'kick' }));
        [1, 3, 5, 7].forEach((o) => notes.push({ step: b * 8 + o, dur: 0.25, midi: 42, voice: 'hat', vel: 0.35 + Math.min(0.4, energy / 30), kind: 'hat' }));
      }
    }
  }
  notes.sort((a, b) => a.step - b.step);
  const count = notes.filter((n) => ['melody', 'chord', 'sweep'].includes(n.kind)).length;
  return { notes, steps: COLS, bpm: S.bpm, key: `${NOTE_NAMES[S.root]} ${S.scale}`, melodic: count, voices, seconds: COLS * 60 / S.bpm / 2 };
}

const FX = { ripples: [] };
function addRipple(x, y, color) { FX.ripples.push({ x, y, t: performance.now(), color }); if (FX.ripples.length > 60) FX.ripples.shift(); }

function playComposition(comp) {
  stopMusic(false);
  const stepSec = 60 / comp.bpm / 2, total = comp.steps * stepSec;
  Tone.Transport.cancel(0); Tone.Transport.stop(); Tone.Transport.seconds = 0;
  Tone.Transport.bpm.value = comp.bpm;
  Snd.setEcho(0.12);
  comp.notes.forEach((n) => {
    Tone.Transport.schedule((time) => {
      if (n.kind === 'kick' || n.kind === 'hat') { Snd.drum(n.kind, time, n.vel); return; }
      const vm = VOICE_META[n.voice];
      Snd.play(n.voice, n.midi, Math.max(n.dur * stepSec * 0.95, vm.min), time, n.vel, n.pan);
      if (n.kind === 'melody' || n.kind === 'chord' || n.kind === 'sweep') {
        Tone.Draw.schedule(() => {
          addRipple((n.step + 0.5) / COLS * ART_W, rowCenterY(n.pi), `rgb(${n.rgb.map(Math.round).join(',')})`);
          S.lastNote = `${noteName(n.midi)} · ${vm.label}`;
        }, time);
      }
    }, n.step * stepSec);
  });
  if (S.loop) { Tone.Transport.loop = true; Tone.Transport.loopStart = 0; Tone.Transport.loopEnd = total; }
  else {
    Tone.Transport.loop = false;
    Tone.Transport.schedule((time) => { Tone.Draw.schedule(() => stopMusic(true), time); }, total + 1.4);
  }
  S.compTotal = total; S.playing = true;
  Tone.Transport.start('+0.1');
  updatePlayUI();
}
function stopMusic(announce) {
  if (typeof Tone !== 'undefined' && Snd.ready) {
    try { Tone.Transport.stop(); Tone.Transport.cancel(0); Tone.Transport.loop = false; } catch (e) { /* ignore */ }
    Snd.stopAll(); Snd.setEcho(0);
  }
  const was = S.playing; S.playing = false; updatePlayUI();
  if (announce && was) toast('Playback finished');
}
async function generateAndPlay() {
  if (typeof Tone === 'undefined') { toast('Tone.js failed to load — check your internet connection.'); return; }
  await Snd.init();
  if (Tone.context.state !== 'running') { try { await Tone.start(); } catch (e) { /* ignore */ } }
  if (Tone.context.state !== 'running') { toast('Click anywhere on the page once to unlock audio, then try again.'); return; }
  const comp = buildComposition();
  if (!comp) { toast('Draw something first ✍️ — then give a 👍'); return; }
  S.lastComp = comp; S.notes += comp.melodic;
  showSummary(comp); playComposition(comp);
  toast(`🎵 Playing ${comp.melodic} notes in ${comp.key}`);
}
let lastToggle = 0;
function toggleMusic() {
  const now = performance.now(); if (now - lastToggle < 1500) return; lastToggle = now;
  if (S.playing) { stopMusic(false); toast('Stopped'); } else generateAndPlay();
}
function updatePlayUI() {
  $('tbCompose').textContent = S.playing ? '⏹ Stop music' : '🎵 Compose';
  $('genBtn').textContent = S.playing ? '🔄 Regenerate' : '🎵 Generate & play';
}
function showSummary(c) {
  const chips = [...c.voices.keys()].map((v) => `<span>${VOICE_META[v].label}</span>`).join('');
  $('compSummary').innerHTML = `<b>${c.key}</b> · ${c.bpm} BPM · ${COLS / 8} bars · ${c.seconds.toFixed(1)} s<br>${c.melodic} melodic events${S.accomp ? ' + bass, pad, drums' : ''}<div class="vchips">${chips}</div>`;
}

/* MIDI export (single track, format 0) */
function exportMidi() {
  const comp = S.lastComp;
  if (!comp) { toast('Generate a composition first (👍 or the Generate button)'); return; }
  const PPQ = 480, ST = PPQ / 2, ev = [];
  comp.notes.forEach((n) => {
    const t0 = Math.round(n.step * ST);
    if (n.kind === 'kick' || n.kind === 'hat') {
      const note = n.kind === 'kick' ? 36 : 42, v = Math.round(40 + n.vel * 80);
      ev.push({ t: t0, on: 1, ch: 9, note, vel: v }, { t: t0 + Math.round(ST * 0.4), on: 0, ch: 9, note, vel: 0 });
    } else {
      const ch = VOICE_META[n.voice].ch, note = clamp(Math.round(n.midi), 0, 127), t1 = t0 + Math.max(Math.round(n.dur * ST * 0.95), 60);
      ev.push({ t: t0, on: 1, ch, note, vel: Math.round(40 + n.vel * 80) }, { t: t1, on: 0, ch, note, vel: 0 });
    }
  });
  ev.sort((a, b) => a.t - b.t || a.on - b.on);
  const vlq = (v) => { const out = [v & 0x7f]; v >>= 7; while (v > 0) { out.unshift((v & 0x7f) | 0x80); v >>= 7; } return out; };
  const tr = [];
  const mpq = Math.round(60000000 / comp.bpm);
  tr.push(0x00, 0xff, 0x51, 0x03, (mpq >> 16) & 255, (mpq >> 8) & 255, mpq & 255);
  Object.values(VOICE_META).forEach((m) => tr.push(0x00, 0xc0 | m.ch, m.gm));
  let last = 0;
  ev.forEach((e) => { tr.push(...vlq(e.t - last), (e.on ? 0x90 : 0x80) | e.ch, e.note, e.vel); last = e.t; });
  tr.push(0x00, 0xff, 0x2f, 0x00);
  const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255];
  const len = tr.length, trk = [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255];
  download(new Blob([new Uint8Array([...hdr, ...trk, ...tr])], { type: 'audio/midi' }), `airsona-composition-${Date.now()}.mid`);
  toast('MIDI file exported');
}

/* ------------------------------------------------------------------ *
 * 12. GESTURE RECOGNITION  (MediaPipe landmarks → 6 gestures)
 * ------------------------------------------------------------------ */
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

/* p = image-space landmarks (x aspect-corrected), w = MediaPipe *world* landmarks (metres, optional).
   Distances use the 3-D world points when present, so a pinch or a curled finger is recognised
   correctly even when the hand is tilted toward the camera. */
/* Per-finger memory for hysteresis (reset when the hand is lost). */
const FING = { idx: false, mid: false, rng: false, pky: false };
function classify(p, wasPinch, w) {
  const q = w || p;
  const palm = Math.max(d3(q[0], q[9]), 1e-4);
  const ratio = (tip, pip) => d3(q[tip], q[0]) / Math.max(d3(q[pip], q[0]), 1e-4);
  // Hysteresis: an extended finger stays extended until it clearly curls (ratio < 1.00);
  // a curled finger needs a clear stretch (ratio > 1.12) to count as extended. No flicker on the threshold.
  // A finger counts as extended only when clearly straight (ratio > 1.25), and stays that way until it clearly curls (< 1.10).
  // Partly curled fingers (common when pointing) therefore count as curled.
  const fin = (k, tip, pip) => (FING[k] = FING[k] ? ratio(tip, pip) > 1.10 : ratio(tip, pip) > 1.25);
  const idx = fin('idx', 8, 6), mid = fin('mid', 12, 10), rng = fin('rng', 16, 14), pky = fin('pky', 20, 18);
  const thumbOut = d3(q[4], q[5]) > palm * 0.8;          // thumb must be clearly out to the side (was 0.62: too easy to hit while pointing)
  const pinchD = d3(q[4], q[8]) / palm, indexReach = d3(q[8], q[0]) / palm;
  const pinch = (wasPinch ? pinchD < S.pinchEnter + 0.18 : pinchD < S.pinchEnter) && indexReach > 1.2;   // hysteresis
  S.dbg = { idx: ratio(8, 6), mid: ratio(12, 10), rng: ratio(16, 14), pky: ratio(20, 18), thumb: d3(q[4], q[5]) / palm, pinch: pinchD };
  if (pinch) return 'pinch';
  const vx = p[4].x - p[2].x, vy = p[4].y - p[2].y;                          // thumb direction in the image
  const thumbUp = thumbOut && vy < 0 && -vy > Math.abs(vx) * 0.7 && p[4].y < p[5].y;
  const curled = !idx && !mid && !rng && !pky;
  if (curled && thumbUp) return 'thumbsup';
  if (curled) return 'fist';
  if (idx && thumbOut && pinchD > 0.7 && !mid && !rng && !pky) return 'size';   // thumb clearly away from the index
  if (idx && mid && rng && !pky) return 'three';
  if (idx && mid && rng && pky) return 'palm';
  if (idx && mid && !rng && !pky) return 'victory';
  if (idx && !mid && !rng && !pky) return 'pointing';
  return 'none';
}

/* A gesture must persist this long (and ≥ 2 frames) before it fires — time based, so it behaves the same at 30 and 60 fps. */
const MIN_MS = { pinch: 25, pointing: 50, palm: 50, victory: 80, fist: 50, thumbsup: 220, none: 70, size: 80, three: 120 };

/* ------------------------------------------------------------------ *
 * AIR CANVAS GESTURE CONTROL (stable confirmation + drawing gate)
 * Only used when S.mode === 'canvas'. Virtual Mouse and Musical Canvas keep their original paths.
 * ------------------------------------------------------------------ */
const AC = {
  // Stable-confirmation windows (ms). A gesture must hold this long AND win a clear majority of recent readings.
  CONFIRM_MS: { pointing: 90, palm: 110, fist: 90, victory: 140, three: 160, size: 140, pinch: 120, thumbsup: 260, none: 80 },
  // Only these may START a drawing stroke. Everything else pauses it.
  DRAW_GESTURES: { pointing: true },
  // Cooldowns (ms) for discrete actions, to block accidental repeats.
  COOL: { colour: 700, brush: 700, eraser: 350, pinchClick: 260 },
  // Frames of uncertainty (no hand or conflicting readings) tolerated before a drawing stroke is paused.
  UNCERTAIN_MS: 250,
  drawEnabled: false,       // true only while pointing is confirmed
  confirmed: 'none',        // stable gesture for Air Canvas
  confirmedSince: 0,
  raw: 'none',
  progress: 0,              // 0..1 stabilization progress toward the next confirmation
  uncertainSince: 0,
  pend: null, pendT: 0,     // candidate gesture being confirmed, and when it first appeared
  lastAction: { colour: 0, brush: 0, eraser: 0, pinchClick: 0 },
  strokeId: 0,              // increments every new stroke: a stroke never reuses the previous one's anchor
  readings: [],             // {g, t} recent raw readings for the Air Canvas vote
  pinchD: 0,
  ext: { idx: 0, mid: 0, rng: 0, pky: 0 },
  pinchRef: null,           // {y, startSize, moved} while a pinch is held: index-tip movement changes brush size
  pinchOn: false,           // pinch hysteresis state
};
/* Hysteresis on finger extension, used by Air Canvas only. Wider band than the shared classifier so partly
   curled fingers cannot flip a pointing hand into victory/three. */
const AC_EXT = { on: 1.32, off: 1.08 };
const acExtFlag = {};
function acExtended(key, ratio) {
  const was = !!acExtFlag[key];
  const now = was ? ratio > AC_EXT.off : ratio > AC_EXT.on;
  acExtFlag[key] = now; return now;
}
/* Pure Air Canvas classifier. Stricter than classify(): the index must be clearly straight, the middle/ring/pinky
   must be clearly curled for pointing, and the thumb must be clearly away for pinch/size. */
function acClassify(p, q) {
  const palm = Math.max(d3(q[0], q[9]), 1e-4);
  const ratio = (tip, pip) => d3(q[tip], q[0]) / Math.max(d3(q[pip], q[0]), 1e-4);
  const rIdx = ratio(8, 6), rMid = ratio(12, 10), rRng = ratio(16, 14), rPky = ratio(20, 18);
  AC.ext = { idx: rIdx, mid: rMid, rng: rRng, pky: rPky };
  const idx = acExtended('idx', rIdx), mid = acExtended('mid', rMid), rng = acExtended('rng', rRng), pky = acExtended('pky', rPky);
  const pinchD = d3(q[4], q[8]) / palm, indexReach = d3(q[8], q[0]) / palm;
  AC.pinchD = pinchD;
  const thumbOut = d3(q[4], q[5]) > palm * 0.8;
  // Pinch needs a tight thumb–index contact AND a fully reached index finger. Strict, so pointing can't read as pinch.
  // Hysteresis: a pinch starts when the tips are within 0.40 of palm length and stays until they are 0.55 apart.
  const fingersOut = mid || rng || pky;                                   // a fist curls these; a pinch keeps them out
  const pinchNow = fingersOut && (AC.pinchOn ? (pinchD < 0.55 && indexReach > 0.8) : (pinchD < 0.40 && indexReach > 1.0));
  AC.pinchOn = pinchNow;
  if (pinchNow) return 'pinch';
  const curled = !idx && !mid && !rng && !pky;
  const vx = p[4].x - p[2].x, vy = p[4].y - p[2].y;
  const thumbUp = thumbOut && vy < 0 && -vy > Math.abs(vx) * 0.7 && p[4].y < p[5].y;
  if (curled && thumbUp) return 'thumbsup';
  if (curled) return 'fist';
  if (idx && !mid && !rng && !pky && pinchD > 0.7 && thumbOut) return 'size';
  if (idx && mid && rng && pky) return 'palm';
  if (idx && mid && rng && !pky) return 'three';
  if (idx && mid && !rng && !pky) return 'victory';
  if (idx && !mid && !rng && !pky) return 'pointing';
  return 'none';
}
/* Air Canvas stable confirmation. Majority over the last 500 ms of readings, plus a per-gesture hold time.
   Returns the confirmed gesture; updates AC.progress and AC.drawEnabled. */
function acConfirm(raw, tMs) {
  AC.raw = raw;
  AC.readings.push({ g: raw, t: tMs });
  while (AC.readings.length && tMs - AC.readings[0].t > 500) AC.readings.shift();
  const c = {}; let total = 0, best = 'none', bn = 0;
  for (const r of AC.readings) { total++; c[r.g] = (c[r.g] || 0) + 1; if (c[r.g] > bn) { bn = c[r.g]; best = r.g; } }
  const majority = bn >= Math.ceil(total * 0.6);            // 60 % of recent readings must agree
  const candidate = majority ? best : null;
  if (!candidate) {
    // Conflicting readings: do NOT switch gesture. Mark as uncertain so an active stroke pauses.
    AC.uncertainSince = AC.uncertainSince || tMs;
    AC.progress = 0;
    if (tMs - AC.uncertainSince >= AC.UNCERTAIN_MS) AC.drawEnabled = false;   // sustained doubt: pause the stroke
    return AC.confirmed;
  }
  AC.uncertainSince = 0;
  if (candidate !== AC.confirmed) {
    if (AC.pend !== candidate) { AC.pend = candidate; AC.pendT = tMs; }
    const need = AC.CONFIRM_MS[candidate] || 120;
    AC.progress = clamp((tMs - AC.pendT) / need, 0, 1);
    if (tMs - AC.pendT >= need) {
      const prev = AC.confirmed;
      AC.confirmed = candidate; AC.confirmedSince = tMs; AC.pend = null; AC.progress = 1;
      acOnConfirmed(prev, candidate);
    }
  } else {
    AC.pend = null; AC.progress = 1;
    AC.drawEnabled = !!AC.DRAW_GESTURES[AC.confirmed];         // stable again: restore the gate
  }
  return AC.confirmed;
}
/* Drawing gate + transition rules. Called once per confirmed change. */
function acOnConfirmed(prev, g) {
  // Any change of gesture ends the current stroke. The next stroke starts fresh (no shared anchor).
  endStroke();
  AC.drawEnabled = !!AC.DRAW_GESTURES[g];
  if (g === 'pinch' && S.hand) {
    AC.pinchRef = { y: S.hand.lms[8].y, startSize: S.brushSize, moved: false };
  }
  if (prev === 'pinch' && g !== 'pinch') {
    const r = AC.pinchRef; AC.pinchRef = null;
    const now = performance.now();
    // Released without moving up/down = a colour pick. Moving = it was a size change, so no colour pick.
    if (!(r && r.moved) && now - AC.lastAction.pinchClick > AC.COOL.pinchClick) {
      AC.lastAction.pinchClick = now;
      const a = preClosePos(); if (a) S.pointer = a;
      if (!pickColourAtPointer()) toast('Pinch while hovering a colour swatch at the top', 1800);
    }
  }
  if (g === 'victory') {
    const now = performance.now();
    if (now - AC.lastAction.brush > AC.COOL.brush) { AC.lastAction.brush = now; cycleBrush(); }
  }
  if (g === 'three') {
    const now = performance.now();
    if (now - AC.lastAction.colour > AC.COOL.colour) { AC.lastAction.colour = now; selectColor((S.colorIdx + 1) % PALETTE.length, true); }
  }
  if (g === 'size') S.sizeRef = null;
  if (g === 'thumbsup') toggleMusic();
}
/* Full reset of the Air Canvas gesture state (hand lost or mode change). */
function acReset() {
  AC.drawEnabled = false; AC.confirmed = 'none'; AC.raw = 'none'; AC.progress = 0; AC.pend = null;
  AC.uncertainSince = 0; AC.readings.length = 0; AC.strokeId++; AC.pinchRef = null;
  for (const k in acExtFlag) delete acExtFlag[k];
}
/* Majority vote over the last 6 frames: one noisy frame can no longer change the gesture. Pinch bypasses the vote,
   so clicks and drags stay instant. Falls back to the current gesture when there is no clear majority (4 of 6). */
const VOTE = [];           // recent readings {g, t}: a 400 ms window, so it behaves the same at 5 fps and at 30 fps
function vote(raw, tMs) {
  VOTE.push({ g: raw, t: tMs });
  while (VOTE.length && tMs - VOTE[0].t > 400) VOTE.shift();
  if (raw === 'pinch' || S.gesture === 'pinch') return raw;               // clicks stay instant
  const c = {}; let best = null, bn = 0, total = 0;
  for (const v of VOTE) {
    if (v.g === 'none') continue;                                          // an unreadable frame is not a vote for another gesture
    total++; c[v.g] = (c[v.g] || 0) + 1;
    if (c[v.g] > bn) { bn = c[v.g]; best = v.g; }
  }
  if (!best) return tMs - VOTE[0].t >= 380 ? 'none' : S.gesture;           // 'none' only after ~400 ms of nothing readable
  return bn >= Math.ceil(total * 0.6) ? best : S.gesture;                  // clear majority of the readings in the window
}
function stabilize(raw, tMs) {
  const g = vote(raw, tMs);
  if (g === S.pendG) S.pendN++; else { S.pendG = g; S.pendN = 1; S.pendT = tMs; }
  let need = S.gesture === 'pinch' ? MIN_MS.pinch : MIN_MS[g];              // releasing a pinch is fast
  if (S.gesture === 'pointing' && g !== 'pointing') need = 260;               // leaving 'drawing' must be deliberate
  if (g !== S.gesture && S.pendN >= 2 && tMs - S.pendT >= need - 1) { const prev = S.gesture; S.gesture = g; onGestureChange(prev, g); }
}

/* ---------- 1€ filter (Casiez, Roussel & Vogel, CHI 2012) ----------
   Heavy smoothing while the hand is nearly still (kills jitter), almost none while it moves fast (kills lag).
   A small dead-band on speed stops noise from opening the filter when the hand rests. Units: pixels / seconds. */
class OneEuro {
  constructor(minCutoff = 1.5, beta = 0.03, dCutoff = 5, floor = 40) { this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff; this.floor = floor; this.reset(); }
  reset() { this.t = null; this.x = 0; this.dx = 0; this.vo = 0; }
  static alpha(cutoff, dt) { return 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt); }
  filter(v, t) {
    if (this.t === null) { this.t = t; this.x = v; this.dx = 0; this.vo = 0; return v; }
    const dt = Math.max(t - this.t, 1e-3); this.t = t;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * ((v - this.x) / dt - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.max(0, Math.abs(this.dx) - this.floor);
    const prev = this.x;
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x);
    this.vo += 0.6 * ((this.x - prev) / dt - this.vo);        // velocity of the OUTPUT: collapses the instant the hand stops, so look-ahead never overshoots
    return this.x;
  }
}
class Pointer2D {
  constructor() { this.fx = new OneEuro(); this.fy = new OneEuro(); this.x = 0; this.y = 0; }
  tune(minCutoff, beta) { for (const f of [this.fx, this.fy]) { f.minCutoff = minCutoff; f.beta = beta; } }
  reset() { this.fx.reset(); this.fy.reset(); }
  update(x, y, t) { this.x = this.fx.filter(x, t); this.y = this.fy.filter(y, t); return this; }
  get vx() { return this.fx.vo; }
  get vy() { return this.fy.vo; }
}
const TR = {
  art: new Pointer2D(),     // drawing pointer, art-canvas pixels
  palm: new Pointer2D(),    // eraser / scroll anchor, art-canvas pixels
  vm: new Pointer2D(),      // virtual-mouse pointer, screen pixels
  mid: new Pointer2D(),     // thumb–index midpoint, screen pixels (drag anchor while pinching)
  hist: [],                 // recent {t, x, y, r} — used to find where the finger was BEFORE a pinch started
};
function tuneFilters() {
  const r = S.responsiveness;
  TR.art.tune(0.8 + 1.8 * r, 0.008 + 0.03 * r);
  TR.palm.tune(0.9, 0.01);
  const k = Math.sqrt(1 / (S.gain || 1));             // far hand (small in frame) → smoother filter, softer than linear
  TR.vm.tune((0.9 + 3.1 * r) * k, 0.012 + 0.05 * r);
  TR.mid.tune((0.7 + 2.4 * r) * k, 0.012 + 0.04 * r);
  S.lead = 0.05 * r;                                  // seconds of look-ahead to cancel camera + inference delay
}
function resetTracking() { TR.art.reset(); TR.palm.reset(); TR.vm.reset(); TR.mid.reset(); TR.hist.length = 0; if (typeof VM !== 'undefined') { VM.offX = VM.offY = 0; VM.vx = VM.vy = 0; } }

/* Where was the fingertip just before the pinch began? While two fingers close, the index tip itself drifts toward
   the thumb — clicking at the CURRENT tip would miss the button. We take the latest sample that still had ≥ 90 % of the
   widest thumb–index opening seen in the last 0.3 s, i.e. the moment the closing motion started. */
function preClosePos() {
  const now = S.frameT / 1000, H = TR.hist;
  let rmax = 0;
  for (let i = H.length - 1; i >= 0 && now - H[i].t <= 0.3; i--) rmax = Math.max(rmax, H[i].r);
  for (let i = H.length - 1; i >= 0 && now - H[i].t <= 0.3; i--) if (H[i].r >= rmax * 0.9) return { x: H[i].x, y: H[i].y };
  const p = H[H.length - 1];
  return p ? { x: p.x, y: p.y } : null;
}

let landmarker = null, lastVT = -1, lastTs = 0, fpsCount = 0, fpsT = performance.now();

function processDetection(res, tMs) {
  const lms = res && res.landmarks && res.landmarks[0];
  if (lms) {
    // Stability gate. A hand must be seen in 3 consecutive frames before it is accepted (kills the bad first
    // frames when a hand enters). Once tracked, a one-frame jump of the index tip is ignored; it is accepted only
    // if it persists for 3 frames (a genuine very fast move).
    const ix = 1 - lms[8].x, iy = lms[8].y;                  // mirrored like the on-screen video
    if (!S.hand) { S.acq = (S.acq || 0) + 1; if (S.acq < 3) return; }
    else {
      S.acq = 0;
      if (S.lastIx != null && Math.hypot(ix - S.lastIx, iy - S.lastIy) > 0.3) {
        S.jump = (S.jump || 0) + 1; if (S.jump < 3) return;
      }
      S.jump = 0;
    }
    S.lastIx = ix; S.lastIy = iy;
  } else {
    S.acq = 0;
  }
  if (!lms) {
    S.lost++;
    // Air Canvas: a missing hand pauses any stroke immediately; full release after the grace period.
    if (S.mode === 'canvas' && S.hand) { endStroke(); AC.drawEnabled = false; }
    if (S.hand && tMs - S.seenT > 350) handLost();
    return;
  }   // brief misses are ignored for other modes (350 ms grace)
  ingestHand(lms, res.worldLandmarks && res.worldLandmarks[0], tMs);
}
/* One tracked frame. tMs = camera capture time (ms). Also the entry point for the simulated-hand tests. */
/* Hand angles. roll: 0 = hand upright, + = tilted clockwise on screen (wrist → middle knuckle).
   tilt: 0 = palm facing the camera, 90 = palm edge-on (needs the 3-D world landmarks). */
function handAngles(lms, world, asp) {
  const wx = 1 - lms[0].x, wy = lms[0].y;
  const dx = ((1 - lms[9].x) - wx) * asp, dy = lms[9].y - wy;
  const roll = Math.atan2(dx, -dy) * 180 / Math.PI;
  let tilt = null;
  if (world) {
    const o = world[0], a = world[5], b = world[17];
    const v1 = [a.x - o.x, a.y - o.y, a.z - o.z], v2 = [b.x - o.x, b.y - o.y, b.z - o.z];
    const n = [v1[1] * v2[2] - v1[2] * v2[1], v1[2] * v2[0] - v1[0] * v2[2], v1[0] * v2[1] - v1[1] * v2[0]];
    const m = Math.hypot(n[0], n[1], n[2]);
    if (m > 1e-9) tilt = Math.acos(clamp(Math.abs(n[2]) / m, 0, 1)) * 180 / Math.PI;
  }
  return { roll, tilt };
}
/* Tilt compensation: rotate the fingertip about the wrist by -roll, so a sideways-tilted hand moves the cursor as if upright. */
function tiltCompTip(lms, roll, asp) {
  const wx = 1 - lms[0].x, wy = lms[0].y, tx = 1 - lms[8].x, ty = lms[8].y;
  if (!S.tiltComp || Math.abs(roll) < 0.5) return [tx, ty];
  const a = -roll * Math.PI / 180, dx = (tx - wx) * asp, dy = ty - wy, c = Math.cos(a), s = Math.sin(a);
  return [wx + (dx * c - dy * s) / asp, wy + (dx * s + dy * c)];
}
/* Distance compensation. The hand looks smaller the further it is from the camera, so the same physical movement
   covers fewer frame pixels. handScale() = wrist → middle knuckle length (aspect-corrected, frame units).
   S.handRef is captured at the first detection after the camera starts (press R to re-capture). gain = ref / now
   scales hand movement about the frame centre, so the cursor travels the same distance for the same hand movement
   at 0.5 m or 2 m. */
function handScale(lms, asp) { return Math.hypot((lms[9].x - lms[0].x) * asp, lms[9].y - lms[0].y); }
function distGain(lms, asp) {
  const hs = Math.max(handScale(lms, asp), 1e-4);
  if (!S.handRef) S.handRef = hs;
  return clamp(S.handRef / hs, 0.6, 3);
}
const aroundC = (v, g) => 0.5 + (v - 0.5) * g;

function ingestHand(lms, world, tMs) {
  S.lost = 0; S.seenT = tMs;
  const t = tMs / 1000, asp = video.videoWidth / video.videoHeight || 16 / 9;
  S.dt = clamp(S.frameT ? (tMs - S.frameT) / 1000 : 0.016, 0.004, 0.1); S.frameT = tMs;
  const pts = lms.map((p) => ({ x: p.x * asp, y: p.y, z: (p.z || 0) * asp }));
  const q = world || pts;
  const ratio = d3(q[4], q[8]) / Math.max(d3(q[0], q[9]), 1e-4);
  const g = classify(pts, S.gesture === 'pinch', world);

  const ang = handAngles(lms, world, asp); S.roll = ang.roll; S.tilt = ang.tilt;
  // Tilt compensation is only for the Virtual Mouse (its checkbox lives there). Drawing uses the real fingertip,
  // so the ink lands exactly where the skeleton and your finger are.
  const tipXY = S.mode === 'mouse' ? tiltCompTip(lms, ang.roll, asp) : [1 - lms[8].x, lms[8].y];
  const tipX = tipXY[0], tipY = tipXY[1];                               // mirrored like the on-screen video
  let tip;
  if (S.mode === 'mouse') {
    const g = distGain(lms, asp);
    if (Math.abs(g - S.gain) > 0.02) { S.gain = g; tuneFilters(); }
    const [sx, sy] = toScreen(aroundC(tipX, g), aroundC(tipY, g));
    const [mx, my] = toScreen(aroundC(1 - (lms[4].x + lms[8].x) / 2, g), aroundC((lms[4].y + lms[8].y) / 2, g));
    tip = TR.vm.update(sx, sy, t); TR.mid.update(mx, my, t); S.pointer = null;
  } else {
    const rx = tipX * ART_W, ry = tipY * ART_H;
    S.rawTip = S.rawTip ? { x: S.rawTip.x + (rx - S.rawTip.x) * 0.55, y: S.rawTip.y + (ry - S.rawTip.y) * 0.55 } : { x: rx, y: ry };
    tip = S.rawTip; S.pointer = { x: tip.x, y: tip.y };
  }
  TR.hist.push({ t, x: tip.x, y: tip.y, r: ratio }); if (TR.hist.length > 45) TR.hist.shift();
  const pcx = (lms[0].x + lms[5].x + lms[9].x + lms[13].x + lms[17].x) / 5, pcy = (lms[0].y + lms[5].y + lms[9].y + lms[13].y + lms[17].y) / 5;
  const palm = TR.palm.update((1 - pcx) * ART_W, pcy * ART_H, t);
  S.hand = { lms, ratio, palmN: { x: palm.x / ART_W, y: palm.y / ART_H } };
  if (S.mode === 'canvas') {
    // Air Canvas: stable confirmation + drawing gate. Pinch is confirmed like any other gesture (no bypass).
    const gA = acClassify(pts, world || pts);
    acConfirm(gA, tMs);
    S.gesture = AC.confirmed;
    S.pendG = AC.pend || AC.confirmed; S.pendN = 1;
  } else {
    stabilize(g, tMs);
  }
  const dbgEl = $('dbg');
  if (dbgEl && dbgEl.style.display === 'block') {
    if (S.mode === 'canvas') {
      const e = AC.ext;
      dbgEl.textContent = `raw        ${AC.raw}\nconfirmed  ${AC.confirmed}\nstabilise  ${Math.round(AC.progress * 100)}%${AC.pend ? ' → ' + AC.pend : ''}\ndraw on    ${AC.drawEnabled ? 'yes' : 'no'}\npinch dist ${AC.pinchD.toFixed(2)}\nindex      ${e.idx.toFixed(2)}\nmiddle     ${e.mid.toFixed(2)}\nring       ${e.rng.toFixed(2)}\npinky      ${e.pky.toFixed(2)}`;
    } else if (S.dbg) {
      const d = S.dbg; dbgEl.textContent = `gesture  ${S.gesture}\nreading  ${g}\nindex    ${d.idx.toFixed(2)}\nmiddle   ${d.mid.toFixed(2)}\nring     ${d.rng.toFixed(2)}\npinky    ${d.pky.toFixed(2)}\nthumb    ${d.thumb.toFixed(2)}\npinch    ${d.pinch.toFixed(2)}`;
    }
  }
  act();
}
function handLost() {
  FING.idx = FING.mid = FING.rng = FING.pky = false; VOTE.length = 0;
  endStroke(); acReset();                                    // Air Canvas: release drawing state immediately
  S.hand = null; S.gesture = 'none'; S.pendG = 'none'; S.pendN = 0; S.pointer = null; S.frameT = 0; S.sizeRef = null; S.rawTip = null;
  S.lastIx = null; S.lastIy = null; S.jump = 0; S.acq = 0;
  endStroke(); VM.scrollRef = null; if (VM.down) vmUp(); VM.lock = null; resetTracking();
}

/* ------------------------------------------------------------------ *
 * 13. ACTIONS PER FRAME / ON GESTURE CHANGE
 * ------------------------------------------------------------------ */
let lastBrushSwitch = 0;
function onGestureChange(prev, g) {
  if (S.mode === 'games') return;                             // games never trigger colour, brush or music actions
  if (S.mode === 'mouse') {
    if (g === 'pinch') { lockPinch(); vmDown(); }
    if (prev === 'pinch' && g !== 'pinch') { vmUp(); releasePinch(); }
    if (g === 'victory') vmRightClick();
    return;
  }
  if (g === 'pinch') {
    const a = preClosePos(); if (a) S.pointer = a;                              // pick what you were pointing at, not where the tip drifted
    if (!pickColourAtPointer()) toast('Pinch while hovering a colour swatch at the top', 1800);
  }
  if (g === 'victory') { const now = performance.now(); if (now - lastBrushSwitch > 700) { lastBrushSwitch = now; cycleBrush(); } }
  if (g === 'thumbsup') toggleMusic();
  if (g === 'three') selectColor((S.colorIdx + 1) % PALETTE.length, true);   // fires once when the gesture starts
  if (g === 'size') S.sizeRef = null;
}

/* Air Canvas per-frame action. Draws ONLY while the drawing gate is open (pointing confirmed).
   Any uncertain or non-drawing frame pauses the stroke; a stroke is never continued across a gesture change. */
function actCanvas(h, g) {
  const now = performance.now();
  if (g === 'pointing' && AC.drawEnabled) {
    const { x, y } = S.pointer;
    if (!pen.active || pen.kind !== 'draw' || pen.sid !== AC.strokeId) {
      endStroke(); beginStroke('draw', x, y); pen.sid = AC.strokeId;
    } else extendStroke(x, y);
    return;
  }
  if (g === 'palm') {                                        // eraser, rate-limited to avoid flicker starts
    const x = h.palmN.x * ART_W, y = h.palmN.y * ART_H;
    S.pointer = { x, y };
    if (now - AC.lastAction.eraser < AC.COOL.eraser && !pen.active) return;
    if (!pen.active || pen.kind !== 'erase' || pen.sid !== AC.strokeId) {
      endStroke(); AC.lastAction.eraser = now; beginStroke('erase', x, y); pen.sid = AC.strokeId;
    } else extendStroke(x, y);
    return;
  }
  if (g === 'pinch' && AC.pinchRef) {                        // pinch held: index up = bigger, down = smaller
    endStroke();
    const r = AC.pinchRef, ty = h.lms[8].y;
    if (Math.abs(ty - r.y) > 0.02) r.moved = true;           // small jitter is not a size change
    const v = Math.round(clamp(r.startSize - (ty - r.y) * 120, 2, 40));
    if (v !== S.brushSize) setBrushSize(v);
    return;
  }
  if (g === 'size') {                                        // thumb + index: index up = bigger, down = smaller
    endStroke();
    const ty = h.lms[8].y;
    if (S.sizeRef == null) { S.sizeRef = ty; S.sizeStart = S.brushSize; }
    const v = Math.round(clamp(S.sizeStart - (ty - S.sizeRef) * 120, 2, 40));
    if (v !== S.brushSize) setBrushSize(v);
    return;
  }
  // Pointing not yet confirmed, uncertain, or a non-drawing gesture: pause, never draw.
  endStroke();
}

function act() {
  const h = S.hand; if (!h) return;
  const g = S.gesture;
  if (S.mode === 'mouse') { mouseAct(g, h); return; }
  if (S.mode === 'canvas') { actCanvas(h, g); return; }
  if (S.mode === 'games') return;                              // games read the fingertip directly in gameFrame
  if (g === 'pointing') {
    const { x, y } = S.pointer;
    if (!pen.active || pen.kind !== 'draw') { endStroke(); beginStroke('draw', x, y); } else extendStroke(x, y);
  } else if (g === 'size') {                                   // thumb + index: index up = bigger, down = smaller
    const ty = h.lms[8].y;
    if (S.sizeRef == null) { S.sizeRef = ty; S.sizeStart = S.brushSize; }
    const v = Math.round(clamp(S.sizeStart - (ty - S.sizeRef) * 120, 2, 40));
    if (v !== S.brushSize) setBrushSize(v);
    endStroke();
  } else if (g === 'palm') {                                   // open palm = eraser
    const x = h.palmN.x * ART_W, y = h.palmN.y * ART_H;
    S.pointer = { x, y };
    if (!pen.active || pen.kind !== 'erase') { endStroke(); beginStroke('erase', x, y); } else extendStroke(x, y);
  } else {                                                     // closed fist = stop: end any stroke, draw nothing
    endStroke();
  }
}

/* ---------- palette ---------- */
const PAL = { gap: 64, y: 40, r: 20 };
function palGeom() {
  const n = PALETTE.length, total = n * PAL.gap, x0 = (ART_W - total) / 2 + PAL.gap / 2;
  return { total, items: PALETTE.map((p, i) => ({ x: x0 + i * PAL.gap, y: PAL.y, r: PAL.r })) };
}
function hitSwatch(px, py) {
  const { items } = palGeom(); let best = -1, bd = 1e9;
  items.forEach((s, i) => { const d = Math.hypot(px - s.x, py - s.y); if (d < s.r + 14 && d < bd) { bd = d; best = i; } });
  return best;
}
function pickColourAtPointer() {
  if (!S.pointer) return false;
  const i = hitSwatch(S.pointer.x, S.pointer.y);
  if (i < 0) return false;
  selectColor(i, true); return true;
}
function selectColor(i, announce) {
  S.colorIdx = i; S.color = PALETTE[i].hex; S.voice = voiceFromRGB(...hexToRgb(S.color));
  document.querySelectorAll('.swatch').forEach((el, k) => el.classList.toggle('sel', k === i));
  if (announce) toast(`${PALETTE[i].name} · ${VOICE_META[S.voice].label}`, 1600);
  if (S.mode === 'music' && Snd.ready) Snd.play(S.voice, pitchMidi(5), 0.5, undefined, 0.7, 0);   // colour preview
}
function setBrushSize(v) { S.brushSize = v; const r = $('sizeRange'); if (r) r.value = v; const l = $('sizeVal'); if (l) l.textContent = v; }
function cycleBrush() { setBrush((S.brush + 1) % BRUSHES.length, true); }
function setBrush(i, announce) {
  S.brush = i;
  document.querySelectorAll('.brush').forEach((el, k) => el.classList.toggle('sel', k === i));
  if (announce) toast(`${BRUSHES[i].icon} ${BRUSHES[i].label}${S.mode === 'music' ? ' — ' + BRUSHES[i].artic : ''}`, 1600);
}

/* ------------------------------------------------------------------ *
 * 14. VIRTUAL MOUSE
 * ------------------------------------------------------------------ */
const VM = {
  x: innerWidth / 2, y: innerHeight / 2,            // what is drawn / clicked (after look-ahead)
  tx: innerWidth / 2, ty: innerHeight / 2,          // filtered target from the last camera frame
  vx: 0, vy: 0, tt: 0,                              // target velocity (px/s) and when it was set
  offX: 0, offY: 0,                                 // glide-back offset after a pinch is released
  lock: null, down: false, downEl: null, downPos: null, state: 'move', shown: '',
  scrollRef: null, hoverEl: null, lastR: 0, sentX: -1, sentY: -1,
};
const vcur = $('vcursor'), vring = vcur.firstElementChild;
const HOVER_SEL = 'button, a, input, select, label, .swatch, .tab, .target, [data-vclick]';
const MARGIN = 0.0;           // whole camera frame maps to the whole screen (was a 12% dead border)
const DEADZONE = 14;          // px a pinched hand may wander before it turns into a drag
const smooth01 = (x, a, b) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function toScreen(nx, ny) {
  const m = (n) => clamp((n - MARGIN) / (1 - 2 * MARGIN), 0, 1);
  return [clamp(0.5 + (m(nx) - 0.5) * S.reach, 0, 1) * (innerWidth - 1), clamp(0.5 + (m(ny) - 0.5) * S.reach, 0, 1) * (innerHeight - 1)];
}
function aim(x, y, vx, vy) { VM.tx = x; VM.ty = y; VM.vx = vx; VM.vy = vy; VM.tt = performance.now(); }

/* Pinch → freeze the cursor where the finger WAS before the fingers started closing, then follow the thumb–index
   midpoint (soft dead-zone) so a click never slides off the button and a deliberate drag still works. */
function lockPinch() {
  const p = preClosePos() || { x: VM.tx, y: VM.ty };
  VM.lock = { x: p.x, y: p.y, mx: TR.mid.x, my: TR.mid.y };
  VM.tx = VM.x = p.x; VM.ty = VM.y = p.y; VM.vx = VM.vy = 0; VM.tt = performance.now();
}
function releasePinch() {
  if (VM.lock) { VM.offX = VM.tx - TR.vm.x; VM.offY = VM.ty - TR.vm.y; }       // glide back to the fingertip instead of jumping
  VM.lock = null;
}

function mouseAct(g, h) {
  const v = TR.vm, decay = Math.exp(-S.dt / 0.09);
  VM.offX *= decay; VM.offY *= decay;
  if (g === 'pointing' || g === 'pinch' || g === 'none' || g === 'size' || g === 'three') {   // a misread frame must not freeze the cursor
    VM.scrollRef = null;
    if (g === 'pinch' && VM.lock) {
      if (h.ratio > S.pinchEnter + 0.08) aim(VM.tx, VM.ty, 0, 0);               // fingers are separating → release is imminent: freeze, so letting go can never slide the cursor
      else {
        const dx = TR.mid.x - VM.lock.mx, dy = TR.mid.y - VM.lock.my, d = Math.hypot(dx, dy), k = d > DEADZONE ? (d - DEADZONE) / d : 0;
        aim(VM.lock.x + dx * k, VM.lock.y + dy * k, 0, 0);
      }
    } else aim(v.x + VM.offX, v.y + VM.offY, v.vx, v.vy);
    VM.state = g === 'pinch' ? 'down' : 'move';
  } else if (g === 'fist') {
    VM.state = 'scroll'; VM.vx = VM.vy = 0;
    const py = h.palmN.y;
    if (VM.scrollRef === null) VM.scrollRef = py;
    const dy = py - VM.scrollRef; VM.scrollRef = py;
    scrollAt(VM.x, VM.y, -dy * innerHeight * S.scrollGain * 2.2);
  } else {
    VM.scrollRef = null; VM.vx = VM.vy = 0;
    VM.state = g === 'victory' ? 'rclick' : 'paused';
  }
}

/* Runs every display frame (60–144 Hz), independent of the camera rate: the cursor is extrapolated along the
   filtered velocity — by the camera/inference delay plus the age of the last sample — and faded out at low
   speed so a resting hand never shakes. */
function renderCursor(now) {
  if (S.mode !== 'mouse' || !S.hand) { if (vcur.style.display !== 'none') hideCursor(); return; }
  if (vcur.style.display !== 'block') vcur.style.display = 'block';
  const age = Math.max(0, Math.min((now - VM.tt) / 1000, 0.035));
  const pf = smooth01(Math.hypot(VM.vx, VM.vy), 60, 240);
  let ox = VM.vx * (S.lead + age) * pf, oy = VM.vy * (S.lead + age) * pf;
  const mag = Math.hypot(ox, oy); if (mag > 80) { ox *= 80 / mag; oy *= 80 / mag; }
  VM.x = clamp(VM.tx + ox, 0, innerWidth - 1); VM.y = clamp(VM.ty + oy, 0, innerHeight - 1);
  vcur.style.transform = `translate3d(${VM.x.toFixed(1)}px,${VM.y.toFixed(1)}px,0)`;
  if (VM.shown !== VM.state) { VM.shown = VM.state; vcur.dataset.state = VM.state; vring.textContent = VM.state === 'paused' ? '⏸' : VM.state === 'scroll' ? '↕' : VM.state === 'rclick' ? '⋮' : ''; }
  updateHover();
  if (VM.down && (Math.abs(VM.x - VM.sentX) > 0.5 || Math.abs(VM.y - VM.sentY) > 0.5)) {
    VM.sentX = VM.x; VM.sentY = VM.y;
    const el = document.elementFromPoint(VM.x, VM.y);
    fireMouse(el, 'pointermove', 0, 1); fireMouse(el, 'mousemove', 0, 1);
    if (VM.downEl && VM.downEl.matches && VM.downEl.matches('input[type=range]')) setRange(VM.downEl);
  }
}
/* Sticky hover: if the cursor drifts a few pixels off a control into empty space, the control stays highlighted
   (and clickable) — the click always goes to what is lit up. A different control under the cursor wins immediately. */
function updateHover() {
  const el = document.elementFromPoint(VM.x, VM.y);
  let hv = el && el.closest ? el.closest(HOVER_SEL) : null;
  const cur = VM.hoverEl;
  if (!hv && cur && cur.isConnected && Math.hypot(VM.vx, VM.vy) < 260) {
    const r = cur.getBoundingClientRect();
    if (VM.x > r.left - 10 && VM.x < r.right + 10 && VM.y > r.top - 10 && VM.y < r.bottom + 10) hv = cur;
  }
  if (hv !== cur) { if (cur) cur.classList.remove('v-hover'); if (hv) hv.classList.add('v-hover'); VM.hoverEl = hv; vcur.classList.toggle('over', !!hv); }
}
function targetAt() {
  const h = VM.hoverEl;
  if (h && h.isConnected) return h;
  return document.elementFromPoint(VM.x, VM.y);
}
function hideCursor() { vcur.style.display = 'none'; if (VM.hoverEl) { VM.hoverEl.classList.remove('v-hover'); VM.hoverEl = null; } vcur.classList.remove('over'); }

function fireMouse(el, type, button, buttons) {
  if (!el) return;
  const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: VM.x, clientY: VM.y, button, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  try { el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, init) : new MouseEvent(type, init)); } catch (e) { /* ignore */ }
}
function clickRipple(x, y, color) {
  const r = document.createElement('div'); r.className = 'v-ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
  if (color) r.style.borderColor = color; document.body.appendChild(r); setTimeout(() => r.remove(), 600);
}
function setRange(input) {
  const r = input.getBoundingClientRect(), t = clamp((VM.x - r.left) / r.width, 0, 1);
  const min = parseFloat(input.min) || 0, max = isNaN(parseFloat(input.max)) ? 100 : parseFloat(input.max), step = parseFloat(input.step) || 1;
  input.value = Math.round((min + t * (max - min)) / step) * step;
  input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
}
function vmDown() {
  const el = targetAt();
  VM.down = true; VM.sentX = VM.x; VM.sentY = VM.y; VM.downEl = el; VM.downPos = { x: VM.x, y: VM.y };
  fireMouse(el, 'pointerdown', 0, 1); fireMouse(el, 'mousedown', 0, 1);
  if (el && el.matches && el.matches('input[type=range]')) setRange(el);
  VM.state = 'down'; renderCursor(performance.now());
}
function vmUp() {
  if (!VM.down) return;
  VM.down = false;
  const el = targetAt();
  fireMouse(el, 'pointerup', 0, 0); fireMouse(el, 'mouseup', 0, 0);
  const moved = VM.downPos ? Math.hypot(VM.x - VM.downPos.x, VM.y - VM.downPos.y) : 0;
  const isRange = el && el.matches && el.matches('input[type=range]');
  if (el && moved < 40 && !isRange) clickEl(el);
  S.lClicks++; clickRipple(VM.x, VM.y); VM.downEl = null;
}
function clickEl(el) {
  const sel = el.closest ? el.closest('select') : null;
  if (sel) { sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length; sel.dispatchEvent(new Event('change', { bubbles: true })); toast('Selected: ' + sel.options[sel.selectedIndex].text, 1400); return; }
  const t = (el.closest && el.closest('button,a,label,input,[data-vclick]')) || el;
  if (typeof t.click === 'function') t.click(); else t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: VM.x, clientY: VM.y }));
}
function vmRightClick() {
  const now = performance.now(); if (now - VM.lastR < 700) return; VM.lastR = now;
  const el = targetAt() || document.body;
  fireMouse(el, 'pointerdown', 2, 2); fireMouse(el, 'mousedown', 2, 2); fireMouse(el, 'mouseup', 2, 0);
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: VM.x, clientY: VM.y, button: 2 }));
  S.rClicks++; clickRipple(VM.x, VM.y, '#ff5fd2');
}
function scrollableAt(x, y) {
  let el = document.elementFromPoint(x, y);
  while (el && el !== document.body && el !== document.documentElement) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2) return el;
    el = el.parentElement;
  }
  return null;
}
function scrollAt(x, y, dy) { const t = scrollableAt(x, y); if (t) t.scrollTop += dy; else window.scrollBy(0, dy); }

/* Custom context menu */
const menu = $('ctxmenu');
const MENU_ITEMS = [
  ['🎨 Air Canvas', () => setMode('canvas')],
  ['🎹 Musical Canvas', () => setMode('music')],
  ['🧹 Clear artwork', () => clearArt()],
  ['👁 Toggle camera feed', () => toggleCamView()],
  ['✖ Close menu', () => {}],
];
MENU_ITEMS.forEach(([label, fn]) => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('role', 'menuitem');
  b.addEventListener('click', () => { closeMenu(); fn(); }); menu.appendChild(b);
});
function openMenu(x, y) {
  menu.style.display = 'block'; menu.setAttribute('aria-hidden', 'false');
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = clamp(x, 4, innerWidth - w - 4) + 'px'; menu.style.top = clamp(y, 4, innerHeight - h - 4) + 'px';
}
function closeMenu() { menu.style.display = 'none'; menu.setAttribute('aria-hidden', 'true'); if (menu.querySelector('.v-hover')) menu.querySelector('.v-hover').classList.remove('v-hover'); }
document.addEventListener('contextmenu', (e) => { if (S.mode === 'mouse') { e.preventDefault(); openMenu(e.clientX, e.clientY); } });
document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) closeMenu(); }, true);

/* ------------------------------------------------------------------ *
 * 15. MOUSE LAB (practice area)
 * ------------------------------------------------------------------ */
function initLab() {
  const grid = $('targetGrid'); let lit = -1, litAt = 0, hits = 0, misses = 0, best = null;
  const btns = [];
  const light = () => { btns.forEach((b) => { b.classList.remove('lit'); b.textContent = ''; }); let n; do { n = Math.floor(Math.random() * 9); } while (n === lit); lit = n; btns[n].classList.add('lit'); btns[n].textContent = '🎯'; litAt = performance.now(); };
  const stats = () => { $('labScore').textContent = hits; $('labAcc').textContent = hits + misses ? Math.round(hits / (hits + misses) * 100) + '%' : '—'; $('labBest').textContent = best === null ? '—' : (best / 1000).toFixed(2) + 's'; };
  for (let i = 0; i < 9; i++) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'target'; b.setAttribute('aria-label', 'Target ' + (i + 1));
    b.addEventListener('click', () => { if (i === lit) { hits++; const rt = performance.now() - litAt; best = best === null ? rt : Math.min(best, rt); light(); } else misses++; stats(); });
    grid.appendChild(b); btns.push(b);
  }
  light(); stats();

  const rc = $('rcZone');
  rc.addEventListener('contextmenu', () => { rc.classList.add('hit'); rc.textContent = '✅ Right-click detected!'; setTimeout(() => { rc.classList.remove('hit'); rc.textContent = '✌️ Right-click zone — show two fingers here'; }, 1400); });

  const sl = $('labSlider'); sl.addEventListener('input', () => { $('labSliderVal').textContent = sl.value; });

  const chip = $('dragChip'), area = $('dragArea'); let drag = null;
  chip.addEventListener('mousedown', (e) => { const r = chip.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }; chip.style.cursor = 'grabbing'; });
  document.addEventListener('mousemove', (e) => {
    if (!drag) return; const a = area.getBoundingClientRect();
    chip.style.left = clamp(e.clientX - a.left - drag.dx, 0, a.width - chip.offsetWidth) + 'px';
    chip.style.top = clamp(e.clientY - a.top - drag.dy, 0, a.height - chip.offsetHeight) + 'px';
  });
  document.addEventListener('mouseup', () => { drag = null; chip.style.cursor = 'grab'; });
}

/* ------------------------------------------------------------------ *
 * 16. FX OVERLAY RENDERING
 * ------------------------------------------------------------------ */
function rrect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

function drawPalette() {
  const c = fctx, { total, items } = palGeom();
  c.save();
  rrect(c, ART_W / 2 - total / 2 - 14, 6, total + 28, 82, 24); c.fillStyle = 'rgba(8,12,28,.62)'; c.fill(); c.strokeStyle = 'rgba(255,255,255,.12)'; c.lineWidth = 1.5; c.stroke();
  const hov = S.pointer && (S.hand || S.mouseHover) ? hitSwatch(S.pointer.x, S.pointer.y) : -1;
  items.forEach((s, i) => {
    const r = s.r + (i === hov ? 5 : 0);
    c.beginPath(); c.arc(s.x, s.y, r, 0, 6.2832); c.fillStyle = PALETTE[i].hex; c.shadowColor = PALETTE[i].hex; c.shadowBlur = i === hov ? 22 : 8; c.fill(); c.shadowBlur = 0;
    if (i === S.colorIdx) { c.beginPath(); c.arc(s.x, s.y, r + 5, 0, 6.2832); c.strokeStyle = '#fff'; c.lineWidth = 3; c.stroke(); }
  });
  c.font = '600 12px "Space Grotesk",system-ui,sans-serif'; c.textAlign = 'center'; c.fillStyle = 'rgba(232,237,255,.85)';
  const li = hov >= 0 ? hov : S.colorIdx;
  c.fillText(`${PALETTE[li].name} → ${VOICE_META[voiceFromRGB(...hexToRgb(PALETTE[li].hex))].label}`, ART_W / 2, 78);
  c.restore();
}
function drawPitchGuides() {
  const c = fctx, top = PLAY_TOP, h = ART_H - PLAY_BOTTOM - PLAY_TOP, rh = h / ROWS, n = SCALES[S.scale].length;
  c.save(); c.font = '11px "JetBrains Mono",monospace'; c.textAlign = 'left';
  const act = S.pointer && S.pointer.y >= PLAY_TOP ? ROWS - 1 - piFromY(S.pointer.y) : -1;
  for (let r = 0; r < ROWS; r++) {
    const pi = ROWS - 1 - r, tonic = pi % n === 0, y = top + r * rh;
    if (tonic) { c.fillStyle = 'rgba(255,255,255,.055)'; c.fillRect(0, y, ART_W, rh); }
    if (r === act) { c.fillStyle = 'rgba(53,208,255,.15)'; c.fillRect(0, y, ART_W, rh); }
    c.fillStyle = tonic ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.38)';
    c.fillText(noteName(pitchMidi(pi)), 8, y + rh / 2 + 4);
  }
  c.strokeStyle = 'rgba(255,255,255,.09)'; c.lineWidth = 1;
  for (let b = 1; b < COLS / 8; b++) { const x = b * ART_W / (COLS / 8); c.beginPath(); c.moveTo(x, top); c.lineTo(x, top + h); c.stroke(); }
  c.restore();
}
function drawPlayhead(now) {
  if (!S.playing || !Snd.ready) return;
  let pos = Tone.Transport.seconds / (S.compTotal || 1); pos = S.loop ? pos % 1 : Math.min(pos, 1);
  const x = pos * ART_W, c = fctx;
  c.save(); const g = c.createLinearGradient(x - 40, 0, x, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,.18)');
  c.fillStyle = g; c.fillRect(x - 40, PLAY_TOP, 40, ART_H - PLAY_TOP - PLAY_BOTTOM);
  c.strokeStyle = '#fff'; c.lineWidth = 3; c.shadowColor = '#35d0ff'; c.shadowBlur = 16; c.beginPath(); c.moveTo(x, PLAY_TOP); c.lineTo(x, ART_H - PLAY_BOTTOM); c.stroke(); c.restore();
}
function drawRipples(now) {
  const c = fctx; c.save();
  FX.ripples = FX.ripples.filter((r) => now - r.t < 750);
  FX.ripples.forEach((r) => { const a = (now - r.t) / 750; c.globalAlpha = 1 - a; c.strokeStyle = r.color; c.lineWidth = 3; c.beginPath(); c.arc(r.x, r.y, 8 + a * 54, 0, 6.2832); c.stroke(); });
  c.restore();
}
function drawSkeleton() {
  const l = S.hand.lms, col = (GESTURES[S.gesture] || GESTURES.none).color, c = fctx;
  const X = (i) => (1 - l[i].x) * ART_W, Y = (i) => l[i].y * ART_H;
  c.save(); c.lineWidth = 3; c.strokeStyle = col; c.shadowColor = col; c.shadowBlur = 12; c.globalAlpha = 0.9;
  HAND_LINES.forEach(([a, b]) => { c.beginPath(); c.moveTo(X(a), Y(a)); c.lineTo(X(b), Y(b)); c.stroke(); });
  c.shadowBlur = 0; c.fillStyle = '#fff';
  for (let i = 0; i < 21; i++) { c.beginPath(); c.arc(X(i), Y(i), i % 4 === 0 && i > 0 ? 5 : 3, 0, 6.2832); c.fill(); }
  c.restore();
}
function drawPointer() {
  const p = S.pointer; if (!p) return;
  const g = S.hand ? S.gesture : 'pointing', c = fctx, gc = (GESTURES[g] || GESTURES.none).color;
  c.save();
  if (g === 'palm') { c.setLineDash([9, 6]); c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.fillStyle = 'rgba(255,255,255,.08)'; c.beginPath(); c.arc(p.x, p.y, S.eraserSize / 2, 0, 6.2832); c.fill(); c.stroke(); }
  else if (g === 'pointing') { const r = Math.max(7, S.brushSize / 2 + 4); c.strokeStyle = S.color; c.lineWidth = 2.5; c.fillStyle = S.color + '55'; c.beginPath(); c.arc(p.x, p.y, r, 0, 6.2832); c.fill(); c.stroke(); }
  else if (g === 'pinch') { c.strokeStyle = gc; c.lineWidth = 3; c.beginPath(); c.arc(p.x, p.y, 15, 0, 6.2832); c.stroke(); c.fillStyle = gc; c.beginPath(); c.arc(p.x, p.y, 6, 0, 6.2832); c.fill(); }
  else { c.setLineDash([4, 5]); c.strokeStyle = gc; c.lineWidth = 2.5; c.beginPath(); c.arc(p.x, p.y, 16, 0, 6.2832); c.stroke(); }
  if (S.hand) { c.setLineDash([]); c.font = '22px system-ui'; c.textAlign = 'center'; c.fillText((GESTURES[g] || GESTURES.none).emoji, p.x, p.y - 28); }
  c.restore();
}
function drawActiveRegion() {
  const c = fctx; c.save(); c.setLineDash([10, 8]); c.strokeStyle = 'rgba(53,208,255,.65)'; c.lineWidth = 2;
  c.strokeRect(MARGIN * ART_W, MARGIN * ART_H, (1 - 2 * MARGIN) * ART_W, (1 - 2 * MARGIN) * ART_H);
  c.setLineDash([]); c.fillStyle = 'rgba(53,208,255,.85)'; c.font = '600 14px "Space Grotesk",system-ui,sans-serif'; c.textAlign = 'left';
  c.fillText('Active area — the whole camera view is your working space', MARGIN * ART_W + 10, 18); c.restore();
}

/* ------------------------------------------------------------------ *
 * 16b. GAMES — Brick Breaker. Paddle follows the index fingertip; pinch launches the ball.
 * ------------------------------------------------------------------ */
const GM = { score: 0, lives: 3, over: false, level: 1, speed: 520, bricks: [], paddleX: 640, prevPinch: false, kbLaunch: false, lastT: 0,
  ball: { x: 0, y: 0, vx: 0, vy: 0, stuck: true } };
const GM_COLS = 10, GM_ROWS = 5, GM_PW = 190, GM_PH = 16, GM_R = 11;
function gameBallToPaddle() { GM.ball.stuck = true; GM.ball.vx = GM.ball.vy = 0; GM.ball.x = GM.paddleX; GM.ball.y = ART_H - 48 - GM_R; }
function gameLevelSetup() {
  GM.bricks = [];
  const bw = ART_W / GM_COLS, bh = 32, top = PLAY_TOP + 40;
  for (let r = 0; r < GM_ROWS; r++) for (let c = 0; c < GM_COLS; c++)
    GM.bricks.push({ x: c * bw + 5, y: top + r * (bh + 8), w: bw - 10, h: bh, col: PALETTE[r % PALETTE.length].hex, alive: true });
  gameBallToPaddle();
}
function gameReset() { GM.score = 0; GM.lives = 3; GM.over = false; GM.level = 1; GM.speed = 520; gameLevelSetup(); }
function brickFrame(now) {
  const c = fctx, W = ART_W, H = ART_H, B = GM.ball;
  const dt = Math.min(0.05, Math.max(0.001, (now - (GM.lastT || now)) / 1000)); GM.lastT = now;
  if (!GM.bricks.length) gameLevelSetup();
  const pinch = !!(S.hand && S.gesture === 'pinch');
  const launch = FRAME.launch;
  const tracked = !!(S.hand && S.pointer);

  if (tracked && !GM.over) {
    const target = clamp(S.pointer.x, GM_PW / 2, W - GM_PW / 2);
    GM.paddleX += (target - GM.paddleX) * Math.min(1, dt * 18);
  }
  if (GM.over) { if (launch) gameReset(); }
  else if (tracked) {
    if (B.stuck) {
      B.x = GM.paddleX; B.y = H - 48 - GM_R;
      if (launch) { const a = (Math.random() - 0.5) * 0.9; B.stuck = false; B.vx = Math.sin(a) * GM.speed; B.vy = -Math.cos(a) * GM.speed; }
    } else {
      B.x += B.vx * dt; B.y += B.vy * dt;
      if (B.x < GM_R) { B.x = GM_R; B.vx = Math.abs(B.vx); }
      if (B.x > W - GM_R) { B.x = W - GM_R; B.vx = -Math.abs(B.vx); }
      if (B.y < PLAY_TOP + GM_R) { B.y = PLAY_TOP + GM_R; B.vy = Math.abs(B.vy); }
      const py = H - 48;
      if (B.vy > 0 && B.y + GM_R >= py && B.y + GM_R <= py + GM_PH + 14 && Math.abs(B.x - GM.paddleX) <= GM_PW / 2 + GM_R) {
        const a = clamp((B.x - GM.paddleX) / (GM_PW / 2), -1, 1) * 1.0;     // steer by where the ball hits the paddle
        B.vx = Math.sin(a) * GM.speed; B.vy = -Math.cos(a) * GM.speed; B.y = py - GM_R;
      }
      for (const b of GM.bricks) {
        if (!b.alive) continue;
        if (B.x + GM_R < b.x || B.x - GM_R > b.x + b.w || B.y + GM_R < b.y || B.y - GM_R > b.y + b.h) continue;
        const ox = Math.min(B.x + GM_R - b.x, b.x + b.w - (B.x - GM_R));
        const oy = Math.min(B.y + GM_R - b.y, b.y + b.h - (B.y - GM_R));
        if (ox < oy) B.vx = -B.vx; else B.vy = -B.vy;
        b.alive = false; GM.score += 10; break;
      }
      if (B.y > H + GM_R) {
        GM.lives--;
        if (GM.lives <= 0) { GM.over = true; gameBallToPaddle(); } else gameBallToPaddle();
      }
      if (GM.bricks.every((b) => !b.alive)) { GM.level++; GM.speed = Math.min(900, GM.speed * 1.12); gameLevelSetup(); }
    }
  }

  // ---- draw ----
  c.save();
  c.fillStyle = 'rgba(6,10,26,0.78)'; c.fillRect(0, 0, W, H);
  for (const b of GM.bricks) {
    if (!b.alive) continue;
    rrect(c, b.x, b.y, b.w, b.h, 8); c.fillStyle = b.col; c.shadowColor = b.col; c.shadowBlur = 10; c.fill(); c.shadowBlur = 0;
  }
  const g = c.createLinearGradient(GM.paddleX - GM_PW / 2, 0, GM.paddleX + GM_PW / 2, 0);
  g.addColorStop(0, S.color); g.addColorStop(1, '#ffffff');
  rrect(c, GM.paddleX - GM_PW / 2, H - 48, GM_PW, GM_PH, 8); c.fillStyle = g; c.fill();
  c.beginPath(); c.arc(B.x, B.y, GM_R, 0, 6.2832); c.fillStyle = '#fff'; c.shadowColor = '#35d0ff'; c.shadowBlur = 16; c.fill(); c.shadowBlur = 0;
  c.font = '600 16px "Space Grotesk",system-ui,sans-serif'; c.textAlign = 'left'; c.fillStyle = 'rgba(232,237,255,.92)';
  c.fillText(`Score ${GM.score}   Lives ${GM.lives}   Level ${GM.level}`, 16, 30);
  c.textAlign = 'center'; c.font = '600 18px "Space Grotesk",system-ui,sans-serif';
  const msg = !tracked ? 'Show your hand to play' : GM.over ? 'Game over — pinch to play again' : B.stuck ? 'Pinch to launch the ball' : '';
  if (msg) { c.fillStyle = 'rgba(232,237,255,.9)'; c.fillText(msg, W / 2, H / 2); }
  c.restore();
}

/* ---------- Game picker ---------- */
const GAME = { current: 'brick', prevPinch: false, lastT: 0 };
const FRAME = { launch: false };
function gameHud(left, msg) {
  const c = fctx; c.save(); c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  c.font = '600 16px "Space Grotesk",system-ui,sans-serif'; c.fillStyle = 'rgba(232,237,255,.92)'; c.fillText(left, 16, 30);
  if (msg) { c.textAlign = 'center'; c.font = '600 18px "Space Grotesk",system-ui,sans-serif'; c.fillText(msg, ART_W / 2, ART_H / 2); }
  c.restore();
}
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? clamp(((px - ax) * dx + (py - ay) * dy) / L, 0, 1) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/* ---------- Fruit Ninja: swipe your fingertip fast through the fruit ---------- */
const FN = { score: 0, lives: 3, over: false, items: [], trail: [], prev: null, spawnT: 0.4 };
const FN_FRUITS = ['🍉', '🍎', '🍊', '🍇', '🍌', '🍑'];
function fruitReset() { FN.score = 0; FN.lives = 3; FN.over = false; FN.items = []; FN.trail = []; FN.prev = null; FN.spawnT = 0.4; }
function fruitFrame(dt, tracked, launch) {
  const c = fctx, W = ART_W, H = ART_H;
  if (FN.over) { if (launch) fruitReset(); }
  else {
    FN.spawnT -= dt;
    if (FN.spawnT <= 0) {
      FN.spawnT = 0.7 + Math.random() * 0.6;
      const bomb = Math.random() < 0.15, x = 140 + Math.random() * (W - 280);
      FN.items.push({ x, y: H + 40, vx: (W / 2 - x) * 0.4 + (Math.random() - 0.5) * 160, vy: -(1000 + Math.random() * 250),
        r: 42, bomb, emoji: bomb ? '💣' : FN_FRUITS[Math.floor(Math.random() * FN_FRUITS.length)], alive: true });
    }
    for (const it of FN.items) { it.vy += 1400 * dt; it.x += it.vx * dt; it.y += it.vy * dt; }
  }
  const p = tracked ? S.pointer : null;
  if (p && FN.prev && !FN.over) {
    const speed = Math.hypot(p.x - FN.prev.x, p.y - FN.prev.y) / Math.max(dt, 0.001);
    if (speed > 900) {                                            // only a fast swipe slices, so slow hovering does not
      for (const it of FN.items) {
        if (!it.alive || distToSeg(it.x, it.y, FN.prev.x, FN.prev.y, p.x, p.y) > it.r) continue;
        it.alive = false;
        if (it.bomb) { FN.lives--; if (FN.lives <= 0) FN.over = true; } else FN.score += 10;
      }
    }
  }
  FN.items = FN.items.filter((it) => it.alive && it.y < H + 120);
  FN.prev = p;
  const now = performance.now();
  if (p) FN.trail.push({ x: p.x, y: p.y, t: now });
  FN.trail = FN.trail.filter((t) => now - t.t < 220);

  c.save();                                                       // draw: dim the camera, then fruit, then the slice trail
  c.fillStyle = 'rgba(6,10,26,0.55)'; c.fillRect(0, 0, W, H);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '64px "Apple Color Emoji","Segoe UI Emoji",system-ui,sans-serif';
  for (const it of FN.items) c.fillText(it.emoji, it.x, it.y);
  c.lineCap = 'round'; c.lineJoin = 'round'; c.shadowColor = '#35d0ff'; c.shadowBlur = 16;
  for (let i = 1; i < FN.trail.length; i++) {
    const a = FN.trail[i - 1], b = FN.trail[i], k = Math.max(0, 1 - (now - b.t) / 220);
    c.strokeStyle = `rgba(255,255,255,${(k * 0.9).toFixed(3)})`; c.lineWidth = 2 + 10 * k;
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
  }
  c.restore();
  gameHud(`Score ${FN.score}   Lives ${FN.lives}`,
    !tracked ? 'Show your hand to play' : FN.over ? 'Game over · pinch to play again' : 'Swipe fast through the fruit · avoid 💣');
}

/* ---------- Temple Run: move your hand left/right to change lane, pinch to jump ---------- */
const RN = { lane: 1, laneX: 0, dist: 0, stripe: 0, shake: 0, lives: 3, over: false, score: 0, coinsGot: 0,
  hitT: 0, jumpT: 0, spawnT: 0.8, obs: [], coins: [], parts: [] };
const RN_JUMP = 0.75;                                              // seconds in the air
function runReset() {
  Object.assign(RN, { lane: 1, laneX: 0, dist: 0, stripe: 0, shake: 0, lives: 3, over: false, score: 0, coinsGot: 0,
    hitT: 0, jumpT: 0, spawnT: 0.8, obs: [], coins: [], parts: [] });
}
function runWidth(z) { return ART_W * (0.06 + 0.94 * z); }         // road width on screen at depth z (0 = horizon, 1 = player)
function runSX(u, z) { return ART_W / 2 + u * runWidth(z) / 3; }   // u = lane offset, -1 / 0 / 1 are the three lanes
function runSY(z) { return (PLAY_TOP + 60) + z * ((ART_H - 30) - (PLAY_TOP + 60)); }
function runHeight() { return RN.jumpT > 0 ? Math.sin(Math.PI * (1 - RN.jumpT / RN_JUMP)) : 0; }   // 0 on the ground, 1 at the top of a jump
function runBurst(x, y, col, n) {
  for (let i = 0; i < n; i++) RN.parts.push({ x, y, vx: (Math.random() - 0.5) * 320, vy: -80 - Math.random() * 260, life: 0.8, col });
}
function runFrame(dt, tracked, launch) {
  const c = fctx, W = ART_W, H = ART_H;
  if (RN.over) { if (launch) runReset(); }
  else if (tracked) {
    const spd = 0.45 + Math.min(0.5, RN.dist / 5000);
    const px = S.pointer.x; RN.lane = px < W / 3 ? 0 : px < 2 * W / 3 ? 1 : 2;                 // hand position picks the lane
    RN.laneX += (RN.lane - 1 - RN.laneX) * Math.min(1, dt * 12);                                // smooth slide between lanes
    if (launch && RN.jumpT <= 0) RN.jumpT = RN_JUMP;
    RN.jumpT = Math.max(0, RN.jumpT - dt); RN.hitT = Math.max(0, RN.hitT - dt);
    RN.dist += spd * dt * 140;
    RN.spawnT -= dt;
    if (RN.spawnT <= 0) {
      RN.spawnT = (0.9 + Math.random() * 0.7) / (0.6 + spd);
      const lane = Math.floor(Math.random() * 3);
      RN.obs.push({ lane, z: 0, type: Math.random() < 0.6 ? 'block' : 'bar' });
      if (Math.random() < 0.7) { const cl = (lane + 1 + Math.floor(Math.random() * 2)) % 3; for (let i = 0; i < 3; i++) RN.coins.push({ lane: cl, z: -i * 0.06, got: false }); }
    }
    for (const o of RN.obs) o.z += spd * dt * 0.55;
    for (const k of RN.coins) k.z += spd * dt * 0.55;
    const h = runHeight();
    for (const o of RN.obs) {                                                                    // collisions at the player's depth
      if (o.hit || o.z < 0.86 || o.z > 1.02 || o.lane !== RN.lane) continue;
      if (h > 0.35 || RN.hitT > 0) continue;                                                     // jumped over it, or still flashing
      o.hit = true; RN.lives--; RN.hitT = 1.2; RN.shake = 1; runBurst(runSX(RN.laneX, 1), runSY(1), '#ff4d6d', 22);
      if (RN.lives <= 0) RN.over = true;
    }
    for (const k of RN.coins) {
      if (k.got || k.z < 0.86 || k.z > 1.02 || k.lane !== RN.lane || h > 0.8) continue;
      k.got = true; RN.coinsGot++; runBurst(runSX(k.lane - 1, 1), runSY(1) - H * 0.08, '#ffe14d', 8);
    }
    RN.obs = RN.obs.filter((o) => o.z < 1.15); RN.coins = RN.coins.filter((k) => k.z < 1.15 && !k.got);
  }


  const t = performance.now() / 1000, speedNow = 0.45 + Math.min(0.5, RN.dist / 5000);
  const horizon = PLAY_TOP + 60, ground = H - 30, h = runHeight();
  if (tracked && !RN.over) RN.stripe = (RN.stripe + speedNow * dt) % 1;
  RN.shake = Math.max(0, RN.shake - dt * 2);
  c.save();
  if (RN.shake > 0) c.translate((Math.random() - 0.5) * RN.shake * 26, (Math.random() - 0.5) * RN.shake * 26);
  const sky = c.createLinearGradient(0, 0, 0, horizon);                  // sky + sunset glow at the horizon
  sky.addColorStop(0, '#05081a'); sky.addColorStop(1, '#2b1452');
  c.fillStyle = sky; c.fillRect(-40, -40, W + 80, horizon + 40);
  const sun = c.createRadialGradient(W / 2, horizon, 6, W / 2, horizon, W * 0.32);
  sun.addColorStop(0, 'rgba(255,176,32,.65)'); sun.addColorStop(0.35, 'rgba(255,95,210,.25)'); sun.addColorStop(1, 'rgba(255,95,210,0)');
  c.fillStyle = sun; c.fillRect(-40, -40, W + 80, horizon + 120);
  const road = c.createLinearGradient(0, horizon, 0, ground);            // road
  road.addColorStop(0, 'rgba(139,92,255,.45)'); road.addColorStop(1, 'rgba(53,208,255,.14)');
  c.beginPath(); c.moveTo(runSX(-1.5, 0), horizon); c.lineTo(runSX(1.5, 0), horizon); c.lineTo(runSX(1.5, 1), ground); c.lineTo(runSX(-1.5, 1), ground); c.closePath();
  c.fillStyle = road; c.fill();
  for (let k = 0; k < 10; k++) {                                          // cross-stripes rushing toward you
    const z = Math.pow((k / 10 + RN.stripe) % 1, 2);
    c.globalAlpha = 0.05 + z * 0.3; c.strokeStyle = '#ffffff'; c.lineWidth = 1 + z * 5;
    c.beginPath(); c.moveTo(runSX(-1.5, z), runSY(z)); c.lineTo(runSX(1.5, z), runSY(z)); c.stroke();
  }
  c.globalAlpha = 1;
  c.shadowColor = '#35d0ff'; c.shadowBlur = 14; c.strokeStyle = 'rgba(53,208,255,.75)'; c.lineWidth = 3;
  for (const u of [-1.5, 1.5]) { c.beginPath(); c.moveTo(runSX(u, 0), horizon); c.lineTo(runSX(u, 1), ground); c.stroke(); }
  c.shadowBlur = 0; c.strokeStyle = 'rgba(255,255,255,.2)'; c.lineWidth = 2;
  for (const u of [-0.5, 0.5]) { c.beginPath(); c.moveTo(runSX(u, 0), horizon); c.lineTo(runSX(u, 1), ground); c.stroke(); }
  c.strokeStyle = '#ffffff';                                              // speed lines at the edges
  for (let i = 0; i < 6; i++) {
    const z2 = Math.pow((i / 10 + RN.stripe) % 1, 2), x = i % 2 ? W * 0.06 : W * 0.94, y0 = horizon + z2 * (ground - horizon);
    c.globalAlpha = Math.min(0.3, speedNow * 0.6) * z2; c.lineWidth = 2;
    c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y0 + 30 + 80 * speedNow * z2); c.stroke();
  }
  c.globalAlpha = 1;
  for (const o of RN.obs) {                                               // obstacles with a lit top edge and a shadow
    const s2 = 0.2 + 0.8 * o.z, x = runSX(o.lane - 1, o.z), y = runSY(o.z), w = runWidth(o.z) * 0.24;
    const block = o.type === 'block', hgt = block ? H * 0.2 * s2 : H * 0.05 * s2, col = block ? '#ff4d6d' : '#ffb020';
    c.fillStyle = 'rgba(0,0,0,.4)'; c.beginPath(); c.ellipse(x, y, w * 0.6, 5 * s2 + 2, 0, 0, 6.2832); c.fill();
    const g = c.createLinearGradient(0, y - hgt, 0, y);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.25, col); g.addColorStop(1, col);
    c.shadowColor = col; c.shadowBlur = 18 * s2;
    rrect(c, x - w / 2, y - hgt, w, hgt, 10); c.fillStyle = g; c.fill(); c.shadowBlur = 0;
  }
  for (const k of RN.coins) {                                             // spinning coins
    if (k.got || k.z < 0) continue;
    const s2 = 0.2 + 0.8 * k.z, x = runSX(k.lane - 1, k.z), y = runSY(k.z) - H * 0.08 * s2, spin = Math.abs(Math.cos(t * 4 + k.lane));
    c.beginPath(); c.ellipse(x, y, (10 * s2 + 4) * spin + 1, 10 * s2 + 4, 0, 0, 6.2832);
    c.fillStyle = '#ffe14d'; c.shadowColor = '#ffe14d'; c.shadowBlur = 14; c.fill(); c.shadowBlur = 0;
  }
  const rx = runSX(RN.laneX, 1), footY = runSY(1), ry = footY - h * H * 0.18 - (h === 0 ? Math.abs(Math.sin(t * 12)) * 6 : 0);
  c.fillStyle = 'rgba(0,0,0,.45)';                                        // runner shadow shrinks while airborne
  c.beginPath(); c.ellipse(rx, footY + 4, 30 * (1 - h * 0.5), 8 * (1 - h * 0.5), 0, 0, 6.2832); c.fill();
  if (h === 0 && tracked && !RN.over && Math.random() < 0.6) runBurst(rx + (Math.random() - 0.5) * 20, footY, 'rgba(255,255,255,.8)', 1);
  c.save(); c.translate(rx, ry); c.rotate((RN.lane - 1 - RN.laneX) * -0.25);   // lean into lane changes
  c.globalAlpha = RN.hitT > 0 ? 0.4 : 1; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = `${Math.round(H * 0.12)}px "Apple Color Emoji","Segoe UI Emoji",system-ui,sans-serif`;
  c.shadowColor = '#35d0ff'; c.shadowBlur = 24; c.fillText('🏃', 0, 0); c.shadowBlur = 0;
  c.restore();
  const uC = RN.lane - 1, zb = 0.55;                                      // lane you are in
  c.fillStyle = 'rgba(255,255,255,.09)';
  c.beginPath(); c.moveTo(runSX(uC - 0.5, 1), runSY(1)); c.lineTo(runSX(uC + 0.5, 1), runSY(1));
  c.lineTo(runSX(uC + 0.5, zb), runSY(zb)); c.lineTo(runSX(uC - 0.5, zb), runSY(zb)); c.closePath(); c.fill();
  c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.font = '600 13px "Space Grotesk",system-ui,sans-serif';
  c.fillStyle = 'rgba(232,237,255,.75)';
  c.fillText('🟥 red block: move to another lane    🟧 amber bar: pinch to jump', W / 2, H - 6);
  for (const p of RN.parts) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 500 * dt; }
  RN.parts = RN.parts.filter((p) => p.life > 0);
  for (const p of RN.parts) { c.globalAlpha = Math.max(0, p.life / 0.8); c.fillStyle = p.col; c.fillRect(p.x - 2, p.y - 2, 4, 4); }
  c.globalAlpha = 1;
  if (RN.hitT > 0) { c.fillStyle = `rgba(255,77,109,${(RN.hitT / 1.2 * 0.28).toFixed(3)})`; c.fillRect(-40, -40, W + 80, H + 80); }
  c.restore();
  RN.score = Math.floor(RN.dist) + RN.coinsGot * 50;
  gameHud(`Score ${RN.score}   Lives ${RN.lives}`,
    !tracked ? 'Show your hand to play' : RN.over ? 'Game over — pinch to play again' : 'Move lanes with your hand · pinch to jump');
}

/* ---------- Tic-Tac-Toe: point at a square and pinch. You are X, the computer is O. ---------- */
const TT = { board: Array(9).fill(''), turn: 'X', winner: null, wait: 0, cell: 150 };
const TT_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
function tttReset() { TT.board = Array(9).fill(''); TT.turn = 'X'; TT.winner = null; TT.wait = 0; }
function tttWinner(b) {
  for (const [i, j, k] of TT_LINES) if (b[i] && b[i] === b[j] && b[i] === b[k]) return b[i];
  return b.every(Boolean) ? 'draw' : null;
}
function tttOrigin() { return { x: ART_W / 2 - TT.cell * 1.5, y: (PLAY_TOP + ART_H) / 2 - TT.cell * 1.5 }; }
function tttAI() {
  const b = TT.board, free = b.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  const pick = (mark) => { for (const i of free) { const t = b.slice(); t[i] = mark; if (tttWinner(t) === mark) return i; } return -1; };
  let m = pick('O'); if (m < 0) m = pick('X');                       // win if possible, else block the player
  if (m < 0) m = free[Math.floor(Math.random() * free.length)];
  return m;
}
function tttFrame(dt, tracked, launch) {
  const c = fctx, W = ART_W, H = ART_H, p = tracked ? S.pointer : null, o = tttOrigin(), cs = TT.cell;
  if (TT.winner) { if (launch) tttReset(); }
  else if (TT.turn === 'O') {
    TT.wait -= dt;
    if (TT.wait <= 0) { const m = tttAI(); TT.board[m] = 'O'; TT.winner = tttWinner(TT.board); TT.turn = 'X'; }
  } else if (tracked && launch && p) {
    const col = Math.floor((p.x - o.x) / cs), row = Math.floor((p.y - o.y) / cs);
    if (col >= 0 && col < 3 && row >= 0 && row < 3 && !TT.board[row * 3 + col]) {
      TT.board[row * 3 + col] = 'X'; TT.winner = tttWinner(TT.board);
      if (!TT.winner) { TT.turn = 'O'; TT.wait = 0.6; }
    }
  }
  c.save();
  c.fillStyle = 'rgba(6,10,26,0.78)'; c.fillRect(0, 0, W, H);
  if (p && tracked && !TT.winner && TT.turn === 'X') {                  // highlight the square under the fingertip
    const col = Math.floor((p.x - o.x) / cs), row = Math.floor((p.y - o.y) / cs);
    if (col >= 0 && col < 3 && row >= 0 && row < 3) { c.fillStyle = 'rgba(53,208,255,.15)'; c.fillRect(o.x + col * cs, o.y + row * cs, cs, cs); }
  }
  c.strokeStyle = 'rgba(255,255,255,.35)'; c.lineWidth = 4; c.lineCap = 'round';
  for (let i = 1; i < 3; i++) {
    c.beginPath(); c.moveTo(o.x + i * cs, o.y); c.lineTo(o.x + i * cs, o.y + 3 * cs); c.stroke();
    c.beginPath(); c.moveTo(o.x, o.y + i * cs); c.lineTo(o.x + 3 * cs, o.y + i * cs); c.stroke();
  }
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `600 ${Math.round(cs * 0.7)}px "Space Grotesk",system-ui,sans-serif`;
  TT.board.forEach((v, i) => {
    if (!v) return;
    c.fillStyle = v === 'X' ? '#35d0ff' : '#ff5fd2';
    c.fillText(v === 'X' ? '✕' : '◯', o.x + (i % 3 + 0.5) * cs, o.y + (Math.floor(i / 3) + 0.5) * cs);
  });
  c.restore();
  const msg = !tracked ? 'Show your hand to play'
    : TT.winner === 'draw' ? 'Draw · pinch to play again'
    : TT.winner === 'X' ? 'You win · pinch to play again'
    : TT.winner === 'O' ? 'Computer wins · pinch to play again'
    : TT.turn === 'X' ? 'Your turn: point at a square and pinch' : 'Computer is thinking…';
  gameHud('Tic-Tac-Toe   You ✕   Computer ◯', msg);
}

/* ---------- Balloon pop: pinch the balloon nearest your fingertip before it escapes ---------- */
const BP = { lives: 3, score: 0, over: false, balloons: [], spawnT: 0.6 };
const BP_COLS = ['#ff4d6d', '#ffb020', '#35d0ff', '#8b5cff', '#2ee59d', '#ff5fd2'];
function balloonReset() { Object.assign(BP, { lives: 3, score: 0, over: false, balloons: [], spawnT: 0.6 }); }
function balloonFrame(dt, tracked, launch) {
  const c = fctx, W = ART_W, H = ART_H, p = tracked ? S.pointer : null;
  if (BP.over) { if (launch) balloonReset(); }
  else if (tracked) {
    BP.spawnT -= dt;
    if (BP.spawnT <= 0) {
      BP.spawnT = Math.max(0.4, 0.9 - BP.score / 400);
      BP.balloons.push({ x: 60 + Math.random() * (W - 120), y: H + 50, vy: 90 + Math.random() * 60 + BP.score / 5, r: 42, sway: Math.random() * 6, t: 0, col: BP_COLS[Math.floor(Math.random() * BP_COLS.length)] });
    }
    for (const b of BP.balloons) { b.t += dt; b.y -= b.vy * dt; b.x += Math.sin(b.t * 2 + b.sway) * 40 * dt; }
    if (FRAME.pointing && p) {
      let best = null, bd = 1e9;
      for (const b of BP.balloons) { const d = Math.hypot(p.x - b.x, p.y - b.y); if (d < b.r + 30 && d < bd) { bd = d; best = b; } }
      if (best) { BP.balloons = BP.balloons.filter((b) => b !== best); BP.score += 10; }
    }
    BP.balloons = BP.balloons.filter((b) => { if (b.y < PLAY_TOP - 60) { BP.lives--; return false; } return true; });
    if (BP.lives <= 0) BP.over = true;
  }
  c.save();
  c.fillStyle = 'rgba(6,10,26,0.78)'; c.fillRect(0, 0, W, H);
  for (const b of BP.balloons) {
    c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(b.x, b.y + b.r); c.lineTo(b.x, b.y + b.r + 40); c.stroke();
    c.beginPath(); c.arc(b.x, b.y, b.r, 0, 6.2832); c.fillStyle = b.col; c.shadowColor = b.col; c.shadowBlur = 14; c.fill(); c.shadowBlur = 0;
  }
  c.restore();
  gameHud(`Score ${BP.score}   Lives ${BP.lives}`,
    !tracked ? 'Show your hand to play' : BP.over ? 'Game over · pinch to play again' : 'Point your index finger at a balloon to pop it');
}

/* Route each frame to the chosen game. The Brick Breaker launch flag is shared here. */
function gameFrame(now) {
  const pinch = !!(S.hand && S.gesture === 'pinch');
  FRAME.launch = (pinch && !GAME.prevPinch) || GM.kbLaunch; GAME.prevPinch = pinch; GM.kbLaunch = false;
  const dt = Math.min(0.05, Math.max(0.001, (now - (GAME.lastT || now)) / 1000)); GAME.lastT = now;
  const tracked = !!(S.hand && S.pointer);
  FRAME.pinch = pinch; FRAME.pointing = S.gesture === 'pointing';
  const fn = { fruit: fruitFrame, run: runFrame, ttt: tttFrame, balloon: balloonFrame }[GAME.current];
  if (fn) fn(dt, tracked, FRAME.launch); else brickFrame(now);
}
function setGame(id) {
  GAME.current = id;
  const reset = { fruit: fruitReset, run: runReset, ttt: tttReset, balloon: balloonReset }[id];
  if (reset) reset(); else gameReset();
  document.querySelectorAll('#gamePick .btn').forEach((b) => b.classList.toggle('sel', b.dataset.game === id));
  toast({ brick: '🧱 Brick Breaker', fruit: '🍉 Fruit Ninja', run: '🏃 Temple Run', ttt: '❌ Tic-Tac-Toe', balloon: '🎈 Balloon pop' }[id], 1500);
}

function renderFx(now) {
  fctx.clearRect(0, 0, ART_W, ART_H);
  if (S.mode === 'games') { gameFrame(now); if (S.hand) drawSkeleton(); return; }
  if (S.mode === 'music') drawPitchGuides();
  if (S.mode !== 'mouse') drawPalette();
  if (S.mode !== 'music') drawActiveRegion();      // full camera frame = active area (Air Canvas + Virtual Mouse)
  if (S.mode !== 'mouse') { drawPlayhead(now); drawRipples(now); }
  if (S.hand) drawSkeleton();
  if (S.mode !== 'mouse' && (S.hand || S.mouseHover)) drawPointer();
}

/* ------------------------------------------------------------------ *
 * 17. HUD / STATUS
 * ------------------------------------------------------------------ */
const ui = {};
const setText = (el, key, val) => { if (ui[key] !== val) { ui[key] = val; el.textContent = val; } };
let angKey = '';
function updateAngleUI() {
  const key = S.hand ? Math.round(S.roll) + '|' + (S.tilt === null ? '' : Math.round(S.tilt)) : 'off';
  if (key === angKey) return; angKey = key;
  const on = !!S.hand;
  $('angNeedle').style.transform = `rotate(${on ? Math.round(S.roll) : 0}deg)`;
  $('angRoll').textContent = on ? `${Math.round(S.roll)}°` : '—';
  $('angTilt').textContent = on && S.tilt !== null ? `${Math.round(S.tilt)}°` : '—';
}
function updateHud() {
  const g = S.hand ? S.gesture : 'none', meta = GESTURES[g];
  setText($('gEmoji'), 'ge', meta.emoji);
  setText($('gName'), 'gn', S.hand ? meta.name : (S.camOn ? 'Searching for hand…' : 'No hand detected'));
  setText($('gAct'), 'ga', S.hand ? (ACTIONS[S.mode][g] || 'Hold a gesture steadily') : (S.camOn ? 'Show your open hand to the camera' : 'Start the camera to begin'));
  const m = $('gMeter'); const w = S.hand ? (S.pendG === S.gesture ? 100 : Math.round(Math.min(100, (S.frameT - S.pendT) / MIN_MS[S.pendG] * 100))) : 0; if (ui.mw !== w) { ui.mw = w; m.style.width = w + '%'; }
  const gKey = (S.hand ? S.gesture : '-') + S.mode;                              // only touch the guide DOM when something changed
  if (ui.gKey !== gKey) { ui.gKey = gKey; document.querySelectorAll('.gc').forEach((el) => { const on = S.hand && el.dataset.g === S.gesture; el.classList.toggle('active', !!on); }); }
  let a;
  if (S.mode === 'mouse') a = `🖱️ ${S.camOn ? 'Cursor ' + VM.state : 'Start camera to use'}`;
  else { const b = BRUSHES[S.brush]; a = `${S.hand && S.gesture === 'palm' ? '🧽 Eraser' : b.icon + ' ' + b.label} · ${PALETTE[S.colorIdx].name}`; }
  setText($('hudA'), 'ha', a);
  const bTxt = S.mode === 'music' ? `♪ ${S.lastNote}` : (S.mode === 'canvas' ? `◇ ${S.shape}` : `L ${S.lClicks} · R ${S.rClicks}`);
  setText($('hudB'), 'hb', bTxt);
}
function setPill(id, on, text, warn) { const el = $(id); el.className = 'pill' + (on ? ' on' : '') + (warn ? ' warn' : ''); const t = text; if (ui[id] !== t) { ui[id] = t; el.lastChild.textContent = t; } }
function refreshStatus() {
  const now = performance.now(); S.fps = Math.round(fpsCount / ((now - fpsT) / 1000)); fpsCount = 0; fpsT = now;
  setPill('pCam', S.camOn, S.camOn ? 'Camera live' : (S.demo ? 'Mouse demo' : 'Camera off'), S.demo && !S.camOn);
  setPill('pHand', !!S.hand, S.hand ? 'Hand tracked' : 'No hand');
  setPill('pFps', S.camOn, S.camOn ? `${S.fps} fps` : '– fps');
  const ps = Snd.pianoState;
  setPill('pAudio', Snd.ready, Snd.ready ? (S.playing ? 'Playing' : (ps === 'samples' ? 'Audio · piano' : ps === 'loading' ? 'Audio · loading piano' : 'Audio ready')) : 'Audio idle', Snd.ready && ps === 'loading');
  setText($('stStrokes'), 's1', String(S.strokes)); setText($('stNotes'), 's2', String(S.notes));
  setText($('stShape'), 's3', S.shape.split(' ')[0]); setText($('stClicks'), 's4', `${S.lClicks} / ${S.rClicks}`);
  if (S.camOn && S.fps > 0 && S.fps < 22 && !S.warnedFps && now - S.camSince > 4000) { S.warnedFps = true; toast(`Tracking runs at ${S.fps} fps — brighter, even lighting makes most webcams faster.`, 5500); }
  setText($('stLat'), 's5', S.camOn ? `${S.latency.toFixed(0)} ms` : '—'); setText($('stDelegate'), 's6', S.delegate);
}

/* ------------------------------------------------------------------ *
 * 18. CAMERA + MEDIAPIPE
 * ------------------------------------------------------------------ */
const Model = { state: 'idle', promise: null, error: null };
const splash = $('splash');
let splashT0 = performance.now(), splashSlowT = 0;
function setSplash(state, msg) {
  if (!splash) return;
  splash.dataset.state = state;
  if (msg) $('splashMsg').textContent = msg;
  $('splashActs').hidden = !(state === 'error' || state === 'slow');
  $('splashRetry').hidden = state !== 'error';
  $('splashSkip').textContent = state === 'error' ? 'Continue without camera' : 'Continue without waiting';
}
function dismissSplash() {
  if (!splash || splash.classList.contains('out')) return;
  const wait = Math.max(0, 1300 - (performance.now() - splashT0));      // always show the floating dots long enough to be seen
  setTimeout(() => { splash.classList.add('out'); document.body.classList.add('ready'); placeTabInd(true); setTimeout(() => { splash.hidden = true; }, 900); }, wait);
}
async function loadLandmarker() {
  if (landmarker) return;
  const local = (await isFile(LOCAL.bundle)) && (await isFile(LOCAL.wasm + '/vision_wasm_internal.js')) && (await isFile(LOCAL.model));
  try { await createLandmarker(local); }
  catch (e) {
    if (!local) throw e;
    console.warn('Local model files failed, using the internet instead:', e);
    await createLandmarker(false);
  }
}
async function createLandmarker(local) {
  const bundleUrl = local ? LOCAL.bundle : MP_BUNDLE, wasmUrl = local ? LOCAL.wasm : MP_WASM, modelUrl = local ? LOCAL.model : MP_MODEL;
  const src = local ? 'local' : 'CDN';
  setSplash('loading', local ? 'Loading the hand-tracking engine (local files)…' : 'Downloading the hand-tracking engine…');
  Model.step = `engine file (${src})`;
  const mod = await import(bundleUrl);
  Model.step = `WebAssembly files (${src})`;
  const fileset = await mod.FilesetResolver.forVisionTasks(wasmUrl);
  setSplash('loading', 'Loading the hand model…');
  Model.step = `hand model file (${src})`;
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: modelUrl, delegate }, runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.35 });
  try { landmarker = await mod.HandLandmarker.createFromOptions(fileset, opts('GPU')); S.delegate = 'GPU'; }
  catch (e) { landmarker = await mod.HandLandmarker.createFromOptions(fileset, opts('CPU')); S.delegate = 'CPU'; }
}
/* Two throw-away inferences so the GPU shaders are compiled before the first real camera frame (no first-frame stall). */
async function warmUp() {
  try {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const g = c.getContext('2d'); g.fillStyle = '#222'; g.fillRect(0, 0, 320, 240);
    for (let i = 0; i < 2; i++) { lastTs = Math.max(performance.now(), lastTs + 1); landmarker.detectForVideo(c, lastTs); }
  } catch (e) { /* warm-up is best effort */ }
}
/* Starts on page load, so by the time you press Start the model is usually already in memory. Never rejects. */
function preloadModel() {
  if (Model.state === 'ready' || Model.state === 'loading') return Model.promise;
  Model.state = 'loading'; Model.error = null;
  setSplash('loading', 'Loading hand-tracking model…');
  clearTimeout(splashSlowT);
  splashSlowT = setTimeout(() => { if (Model.state === 'loading') setSplash('slow', 'Still loading — the first visit downloads about 12 MB…'); }, 7000);
  Model.promise = (async () => {
    try {
      await loadLandmarker(); setSplash('loading', 'Warming up the GPU…'); await warmUp();
      Model.state = 'ready'; clearTimeout(splashSlowT); setSplash('ready', 'Ready'); dismissSplash(); return true;
    } catch (e) {
      console.error(e); Model.state = 'error'; Model.error = e; clearTimeout(splashSlowT);
      setSplash('error', 'Couldn’t load the hand-tracking model (' + (Model.step || 'startup') + ' failed: ' + (e && e.message ? e.message.slice(0, 120) : 'unknown error') + '). Check your internet connection or the local files in README → Offline files. The mouse demo still works without them.'); return false;
    }
  })();
  return Model.promise;
}

const HAS_RVFC = typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
let frameToken = 0;
/* Detection is driven by the camera itself (requestVideoFrameCallback): every new frame is processed the moment it
   arrives instead of waiting for the next screen refresh — up to one display frame of latency saved. */
function startFrameLoop() {
  const token = ++frameToken;
  if (!HAS_RVFC) return;                                   // fallback: loop() polls once per display frame
  const cb = (now, meta) => { if (token !== frameToken) return; video.requestVideoFrameCallback(cb); detectFrame(now, meta); };
  video.requestVideoFrameCallback(cb);
}
/* Edge fix: the palm detector misses hands that are cut off by the frame border. We feed it a copy of the frame
   with a black border PAD on every side, so a hand at the edge sits fully inside the image. Landmarks are mapped
   back to the real frame afterwards, so the rest of the app is unchanged. */
const PAD = 0.12, SC = 0.8;   // border per side as a fraction of the frame; downscale keeps the pixel count close to the original
let padC = null, padX = null;
function padInput() {
  const w = video.videoWidth, h = video.videoHeight;
  const W = Math.round(w * (1 + 2 * PAD) * SC), H = Math.round(h * (1 + 2 * PAD) * SC);
  if (!padC) { padC = document.createElement('canvas'); padX = padC.getContext('2d'); }
  if (padC.width !== W || padC.height !== H) { padC.width = W; padC.height = H; }
  padX.fillStyle = '#000'; padX.fillRect(0, 0, W, H);
  padX.drawImage(video, Math.round(w * PAD * SC), Math.round(h * PAD * SC), Math.round(w * SC), Math.round(h * SC));
  return padC;
}
function unpadResult(res) {
  if (!res || !res.landmarks) return;
  const k = 1 + 2 * PAD;
  for (const hand of res.landmarks) for (const p of hand) { p.x = p.x * k - PAD; p.y = p.y * k - PAD; }   // image coords only (world landmarks are metres)
}
/* Landmark smoothing: MediaPipe points jitter by a few pixels even when the hand is still, and that jitter flips
   finger-curl checks near their thresholds. Blend each point toward the new reading: heavy when still, light when moving. */
let SMP = null, SMW = null;
function smoothResult(res) {
  if (!res || !res.landmarks || !res.landmarks.length) { SMP = SMW = null; return; }
  const cur = res.landmarks[0];
  if (!SMP || SMP.length !== cur.length) {
    SMP = cur.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
    SMW = res.worldLandmarks && res.worldLandmarks[0] ? res.worldLandmarks[0].map((p) => ({ x: p.x, y: p.y, z: p.z || 0 })) : null;
    return;
  }
  let mv = 0; for (let i = 0; i < cur.length; i++) mv += Math.hypot(cur[i].x - SMP[i].x, cur[i].y - SMP[i].y);
  const a = clamp(0.3 + (mv / cur.length) * 20, 0.3, 0.9);
  const blend = (arr, prev) => arr.map((p, i) => ({ x: prev[i].x + (p.x - prev[i].x) * a, y: prev[i].y + (p.y - prev[i].y) * a, z: prev[i].z + ((p.z || 0) - prev[i].z) * a }));
  SMP = blend(cur, SMP); res.landmarks[0] = SMP;
  if (SMW && res.worldLandmarks && res.worldLandmarks[0]) { SMW = blend(res.worldLandmarks[0], SMW); res.worldLandmarks[0] = SMW; }
}
function detectFrame(now, meta) {
  if (!S.camOn || !landmarker || video.readyState < 2) return;
  const t0 = performance.now();
  lastTs = Math.max(t0, lastTs + 1);
  let res = null;
  try { res = landmarker.detectForVideo(padInput(), lastTs); unpadResult(res); smoothResult(res); } catch (e) { console.warn('detect error', e); }
  const t1 = performance.now();
  let cap = meta && meta.captureTime; if (!(cap > 0) || cap > t0 || t0 - cap > 400) cap = t0;     // capture time → regular filter timestamps
  S.infer = lerp(S.infer, t1 - t0, 0.15); S.camAge = lerp(S.camAge, Math.max(0, t0 - cap), 0.15); S.latency = S.infer + S.camAge;
  fpsCount++;
  processDetection(res, cap);
}

let stream = null;
function setStartMsg(msg, err) { const m = $('startMsg'); m.textContent = msg; m.classList.toggle('err', !!err); }
function resizeArt(newH) {
  const tmp = document.createElement('canvas'); tmp.width = ART_W; tmp.height = ART_H; tmp.getContext('2d').drawImage(art, 0, 0);
  ART_H = newH; art.height = newH; fx.height = newH; actx.drawImage(tmp, 0, 0, ART_W, newH); undoStack.length = 0; resetTracking();
}
function toggleFull() { if (document.fullscreenElement) document.exitFullscreen(); else if (stage.requestFullscreen) stage.requestFullscreen(); }
function fitToVideo() {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720, nh = Math.round(ART_W * vh / vw);
  stage.style.aspectRatio = `${vw} / ${vh}`; stage.style.setProperty('--sr', (vw / vh).toFixed(4)); if (nh !== ART_H) resizeArt(nh);
}
async function startCamera() {
  const btn = $('startBtn'); btn.disabled = true; $('startDots').hidden = false;
  const audioP = Snd.init();                      // inside the click handler → unlocks audio
  try {
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1' && location.protocol !== 'file:') throw new Error('The camera needs https:// or http://localhost — see the README.');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser has no camera API. Use Chrome, Edge, Firefox or Safari.');
    setStartMsg('Requesting camera permission…');
    const modelP = preloadModel();                // normally already finished
    // Ask for 60 fps when the camera can do it. 960×540 keeps the detector fast enough for a smooth frame rate.
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 60 }, facingMode: 'user' }, audio: false });
    video.srcObject = stream; await video.play();
    if (video.readyState < 1) await new Promise((r) => { video.onloadedmetadata = r; });
    fitToVideo();
    if (Model.state !== 'ready') setStartMsg('Loading hand-tracking model…');
    if (!(await modelP)) throw (Model.error || new Error('The hand-tracking model failed to load.'));
    S.camOn = true; S.demo = false; S.camSince = performance.now(); S.warnedFps = false; S.handRef = null; S.gain = 1; resetTracking(); applyCamView(); startFrameLoop();
    $('startOverlay').classList.add('hidden'); setStartMsg('');
    toast('Hand tracking ready — show your hand ✋');
  } catch (err) {
    console.error(err);
    let msg = err && err.message ? err.message : String(err);
    if (err && err.name === 'NotAllowedError') msg = 'Camera permission was denied. Allow camera access in the address bar and try again.';
    else if (err && err.name === 'NotFoundError') msg = 'No camera found on this device.';
    else if (/import|fetch|network|Failed to load/i.test(msg)) msg += ' (Could not download MediaPipe — check your internet connection.)';
    setStartMsg(msg, true); stopStream();
  }
  $('startDots').hidden = true; btn.disabled = false; await audioP;
}
function stopStream() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } video.srcObject = null; }
function stopCamera() {
  frameToken++; stopStream(); S.camOn = false; handLost(); hideCursor(); applyCamView();
  $('startOverlay').classList.remove('hidden'); setStartMsg('Camera stopped.');
}
function startDemo() {
  Snd.init(); S.demo = true; $('startOverlay').classList.add('hidden');
  toast('Mouse demo: drag to draw · Shift+drag erases · click a colour · B changes brush', 4200);
}
function applyCamView() { video.style.opacity = S.camOn && S.showCam ? S.camOpacity : 0; }
function toggleCamView() { S.showCam = !S.showCam; applyCamView(); }

/* ------------------------------------------------------------------ *
 * 19. MODES
 * ------------------------------------------------------------------ */
function setMode(m) {
  if (m === S.mode) return;
  endStroke(); acReset(); if (VM.down) vmUp(); closeMenu(); hideCursor(); VM.lock = null; resetTracking();
  if (S.mode === 'music' || m === 'mouse') { if (S.playing) stopMusic(false); }
  S.mode = m; document.body.dataset.mode = m;
  art.style.opacity = m === 'games' ? '0' : '';               // games draw over the camera, not over the artwork
  document.querySelectorAll('.tab').forEach((t) => { const on = t.dataset.mode === m; t.classList.toggle('active', on); t.setAttribute('aria-selected', String(on)); });
  placeTabInd(false); updateGuide();
  if (m === 'mouse' && !S.camOn) toast('Virtual Mouse needs the camera — start it from the stage.');
  if (m === 'music') toast('Musical Canvas — height = pitch, colour = instrument, left→right = time');
  if (m === 'mouse') toast('Virtual Mouse — ☝️ move · 🤏 click · ✌️ right-click');
}
function updateGuide() {
  $('guideMode').textContent = MODE_NAMES[S.mode];
  GUIDE_ORDER.forEach((g) => { const el = document.querySelector(`.gc[data-g="${g}"] .ga`); if (el) el.textContent = ACTIONS[S.mode][g]; });
}

/* ------------------------------------------------------------------ *
 * 20. UI WIRING
 * ------------------------------------------------------------------ */
function buildUI() {
  // guide
  const guide = $('guide');
  GUIDE_ORDER.forEach((g) => { const m = GESTURES[g], d = document.createElement('div'); d.className = 'gc'; d.dataset.g = g; d.style.setProperty('--gc', m.color); d.innerHTML = `<span class="ge">${m.emoji}</span><span class="gn">${m.name}</span><span class="ga"></span>`; guide.appendChild(d); });
  updateGuide();
  // swatches
  const sw = $('swatches');
  PALETTE.forEach((p, i) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'swatch' + (i === 0 ? ' sel' : ''); b.style.background = p.hex; b.title = `${p.name} → ${VOICE_META[voiceFromRGB(...hexToRgb(p.hex))].label}`; b.setAttribute('aria-label', p.name); b.addEventListener('click', () => selectColor(i, true)); sw.appendChild(b); });
  // brushes
  const br = $('brushes');
  BRUSHES.forEach((b, i) => { const el = document.createElement('button'); el.type = 'button'; el.className = 'brush' + (i === 0 ? ' sel' : ''); el.innerHTML = `<span>${b.icon}</span>${b.label}`; el.title = b.artic; el.addEventListener('click', () => setBrush(i, true)); br.appendChild(el); });
  // selects
  const ss = $('scaleSel'); Object.keys(SCALES).forEach((k) => { const o = document.createElement('option'); o.value = k; o.textContent = k; ss.appendChild(o); });
  const rs = $('rootSel'); NOTE_NAMES.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; rs.appendChild(o); });
  // legend
  const lg = $('legend');
  PALETTE.forEach((p) => { const d = document.createElement('div'); d.innerHTML = `<i style="background:${p.hex}"></i>${p.name} → ${VOICE_META[voiceFromRGB(...hexToRgb(p.hex))].label}`; lg.appendChild(d); });

  // tabs
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  // sliders & toggles
  const bind = (id, fn) => $(id).addEventListener('input', (e) => fn(e.target));
  document.getElementById('tbFull')?.addEventListener('click', toggleFull);
  bind('sizeRange', (e) => { S.brushSize = +e.value; $('sizeVal').textContent = e.value; });
  bind('eraserRange', (e) => { S.eraserSize = +e.value; $('eraserVal').textContent = e.value; });
  bind('bpmRange', (e) => { S.bpm = +e.value; $('bpmVal').textContent = e.value; });
  bind('volRange', (e) => { S.volume = +e.value; $('volVal').textContent = e.value; Snd.setVolume(S.volume); });
  bind('reachRange', (e) => { S.reach = +e.value / 100; $('reachVal').textContent = (S.reach).toFixed(1) + '×'; });
  bind('scrollRange', (e) => { S.scrollGain = +e.value / 10; $('scrollVal').textContent = S.scrollGain.toFixed(1) + '×'; });
  bind('camOpacity', (e) => { S.camOpacity = +e.value / 100; applyCamView(); });
  bind('respRange', (e) => { S.responsiveness = +e.value / 100; $('respVal').textContent = e.value; tuneFilters(); });
  bind('pinchRange', (e) => { S.pinchEnter = +e.value / 100; $('pinchVal').textContent = e.value; });
  $('splashRetry').addEventListener('click', () => preloadModel()); $('splashSkip').addEventListener('click', dismissSplash);
  $('scaleSel').addEventListener('change', (e) => { S.scale = e.target.value; });
  $('rootSel').addEventListener('change', (e) => { S.root = +e.target.value; });
  $('accompChk').addEventListener('change', (e) => { S.accomp = e.target.checked; });
  $('tiltChk').addEventListener('change', (e) => { S.tiltComp = e.target.checked; });
  $('loopChk').addEventListener('change', (e) => { S.loop = e.target.checked; });
  // buttons
  $('startBtn').addEventListener('click', startCamera);
  $('demoBtn').addEventListener('click', startDemo);
  $('tbUndo').addEventListener('click', undo); $('tbClear').addEventListener('click', clearArt); $('tbSave').addEventListener('click', saveArt);
  $('tbCompose').addEventListener('click', () => { if (S.playing) { stopMusic(false); } else generateAndPlay(); });
  $('tbCam').addEventListener('click', toggleCamView); $('tbStop').addEventListener('click', stopCamera);
  $('genBtn').addEventListener('click', () => generateAndPlay()); $('stopBtn').addEventListener('click', () => stopMusic(false)); $('midiBtn').addEventListener('click', exportMidi);

  // mouse-demo input on the stage (works without a camera)
  let md = null;
  const toArt = (e) => { const r = fx.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * ART_W, y: (e.clientY - r.top) / r.height * ART_H }; };
  const handDrawing = () => !!S.hand && (S.gesture === 'pointing' || S.gesture === 'palm');
  fx.addEventListener('pointerdown', (e) => {
    if (S.mode === 'mouse' || S.mode === 'games' || handDrawing() || e.button !== 0) return;
    const p = toArt(e); S.pointer = p; S.mouseHover = true;
    { const i = hitSwatch(p.x, p.y); if (i >= 0) { selectColor(i, true); return; } }   // only the swatch circles are clickable
    try { fx.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    md = e.shiftKey ? 'erase' : 'draw'; S.gesture = md === 'erase' ? 'palm' : 'pointing'; beginStroke(md, p.x, p.y);
  });
  fx.addEventListener('pointermove', (e) => { if (S.mode === 'mouse' || S.mode === 'games' || handDrawing()) return; const p = toArt(e); S.pointer = p; S.mouseHover = true; if (md) extendStroke(p.x, p.y); });
  const up = () => { if (md) { endStroke(); md = null; S.gesture = 'none'; } };
  fx.addEventListener('pointerup', up); fx.addEventListener('pointercancel', up);
  fx.addEventListener('pointerleave', () => { if (!S.hand) { S.mouseHover = false; if (!md) S.pointer = null; } });

  // keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') closeMenu();
    else if (k === '1') setMode('canvas'); else if (k === '2') setMode('mouse'); else if (k === '3') setMode('music');
    else if (k === 'c') clearArt(); else if (k === 's') saveArt(); else if (k === 'b') cycleBrush();
    else if (k === 'd') { const el = $('dbg'); if (el) el.style.display = el.style.display === 'block' ? 'none' : 'block'; }
    else if (k === 'r') { S.handRef = null; toast('Distance re-calibrated — hold your hand where you will use it'); }
    else if (k === ' ' && tag !== 'button') { e.preventDefault(); if (S.mode === 'games') GM.kbLaunch = true; else toggleMusic(); }
  });
  document.querySelectorAll('#gamePick .btn').forEach((b) => b.addEventListener('click', () => setGame(b.dataset.game)));
  initLab();
  updatePlayUI();
}

/* ------------------------------------------------------------------ *
 * 21. MAIN LOOP
 * ------------------------------------------------------------------ */
function loop(now) {
  requestAnimationFrame(loop);
  if (S.camOn && landmarker && !HAS_RVFC && video.readyState >= 2 && video.currentTime !== lastVT) { lastVT = video.currentTime; detectFrame(now, null); }
  renderCursor(now);
  renderFx(now); updateHud(); updateAngleUI();
}

/* ------------------------------------------------------------------ *
 * 22. MOTION — inertial scrolling, scroll motion blur, press feedback, sliding tab indicator
 * ------------------------------------------------------------------ */
const Motion = (() => {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let target = 0, cur = 0, animating = false, last = 0, lastY = 0, vel = 0, shown = -1;
  const blurEl = $('mbYBlur'), maxY = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
  function innerCanScroll(el, dy) {                       // let nested scroll boxes / dropdowns keep native scrolling
    while (el && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) {
        const top = el.scrollTop <= 0, bot = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if ((dy < 0 && !top) || (dy > 0 && !bot)) return true;
      }
      el = el.parentElement;
    }
    return false;
  }
  function onWheel(e) {
    if (e.ctrlKey || e.defaultPrevented || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    let dy = e.deltaY; if (e.deltaMode === 1) dy *= 32; else if (e.deltaMode === 2) dy *= innerHeight;
    if (maxY() <= 0 || innerCanScroll(e.target, dy)) return;
    e.preventDefault();
    if (!animating) cur = target = window.scrollY;
    target = clamp(target + dy, 0, maxY()); animating = true;
  }
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - (last || now)) / 1000)); last = now;
    if (animating) {                                      // exponential ease toward the wheel target (frame-rate independent)
      cur += (target - cur) * (1 - Math.exp(-dt / 0.085));
      if (Math.abs(target - cur) < 0.4) { cur = target; animating = false; }
      window.scrollTo(0, cur);
    }
    const y = window.scrollY, v = (y - lastY) / dt; lastY = y;
    vel += (v - vel) * (1 - Math.exp(-dt / 0.05));
    const b = clamp(Math.abs(vel) / 420, 0, 3.2);        // vertical blur radius in px, proportional to scroll speed
    const on = b > 0.35;
    if (on !== document.body.classList.contains('mb')) document.body.classList.toggle('mb', on);
    if (on && blurEl && Math.abs(b - shown) > 0.06) { shown = b; blurEl.setAttribute('stdDeviation', '0 ' + b.toFixed(2)); }
  }
  function init() {
    if (reduce || typeof window.addEventListener !== 'function') return;
    target = cur = lastY = window.scrollY || 0;
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('scroll', () => { if (!animating) cur = target = window.scrollY; }, { passive: true });
    requestAnimationFrame(tick);
  }
  return { init };
})();

function placeTabInd(instant) {
  const act = document.querySelector('.tab.active'), ind = $('tabInd'); if (!act || !ind || !ind.style) return;
  if (instant) ind.style.transition = 'none';
  ind.style.width = act.offsetWidth + 'px'; ind.style.transform = `translateX(${act.offsetLeft}px)`;
  if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
  else { ind.classList.add('moving'); clearTimeout(placeTabInd.t); placeTabInd.t = setTimeout(() => ind.classList.remove('moving'), 430); }
}
/* squash + blur on every press — also fires for clicks made by the virtual mouse, because those dispatch real pointer events */
document.addEventListener('pointerdown', (e) => {
  const t = e.target && e.target.closest ? e.target.closest('.btn,.tab,.swatch,.brush,.target,#ctxmenu button') : null;
  if (!t) return; t.classList.remove('pressed'); void t.offsetWidth; t.classList.add('pressed');
}, true);
document.addEventListener('animationend', (e) => { if (e.animationName === 'pressFx') e.target.classList.remove('pressed'); });
if (typeof window.addEventListener === 'function') window.addEventListener('resize', () => placeTabInd(true));
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => placeTabInd(true));

/* boot */
buildUI(); tuneFilters(); Motion.init(); placeTabInd(true);
requestAnimationFrame(loop);
setInterval(refreshStatus, 500);
if (location.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.protocol !== 'file:') setStartMsg('Heads-up: browsers only allow the camera on https:// or http://localhost.', true);
preloadModel();                                  // start downloading + warming the model immediately
setTimeout(dismissSplash, 25000);                // never trap the user behind the splash

// Debug hooks for the console / automated tests (feed() injects a hand frame exactly like the camera would)
window.AIRSONA = {
  state: S, VM, TR, handAngles, tiltCompTip, classify, classifyStroke, buildComposition, pitchMidi, voiceFromRGB, SCALES, setMode, tuneFilters, toScreen,
  feed: (lms, world, tMs) => ingestHand(lms, world || null, tMs === undefined ? performance.now() : tMs), lose: handLost, version: '1.2',
};
})();
