// Soundscape synthesis engine.
//
// One graph builder (Soundscape) serves both live playback (AudioContext) and
// loop export (OfflineAudioContext). Everything is synthesised; there are no
// audio assets.
//
// Two buses matter for seamless export (see export.js):
//   bedBus   - continuous textures (rain, wind, fire, insect drone). On export
//              this bus is equal-power crossfaded across the loop point.
//   eventBus - discrete events with tails (thunder, cricket bouts). On export
//              these are never faded; their tails wrap around the loop point.

import { loadSamples, prefetchSamples, dropSamples, sampleBytes, groupFor, SAMPLE_LAYERS } from './samples.js';

// Layers with a synthesised stand-in that plays until their recordings arrive.
const STANDIN = ['rain', 'waves'];
// Unloading recordings that are not in use (Player._unload): the layers and
// groups it applies to (the long looping ones; thunder, owls and the train
// are short), the total decoded size above which it starts, and how long a
// layer must have been off first.
const UNLOADABLE = ['rain', 'fire', 'waves', 'insects', 'stream', 'frogs'];
const UNLOAD_GROUPS = ['rain', 'rainRoof', 'rainTent', 'fire', 'fireCamp', 'waves', 'insects', 'stream', 'frogs'];
const MEM_BUDGET = 150e6;
const UNLOAD_AFTER = 60e3;

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
// Look up x (0..1) in a table of evenly spaced values, interpolating.
const tab = (t, x) => {
  const p = clamp(x) * (t.length - 1), i = Math.min(t.length - 2, Math.floor(p));
  return lerp(t[i], t[i + 1], p - i);
};

// Loudness compensation, measured at slider positions 0, .25, .5, .75, 1.
// The character sliders reshape a sound a great deal (filters, which parts
// are mixed in), and without this each one mostly came across as a volume
// control. These keep the level change across a slider small and deliberate.
// Re-measure (see CLAUDE.md) after changing what a slider does.
const COMP = {
  windHarsh: [0.47, 0.587, 0.865, 1.092, 1.637],
  windGust: [1.131, 1.068, 0.959, 0.921, 0.799],
  rain: [1.4, 1.156, 0.895, 0.789, 0.754],
  fire: [0.758, 0.901, 1.027, 1.01, 0.974],
  waves: [0.718, 0.836, 0.964, 1.072, 1.108],
  insects: [2.113, 0.857, 0.884, 0.871, 0.908],
};
const rnd = Math.random;

// Tinnitus focus pitch slider (0..1) to Hz: 500 Hz to 14 kHz.
export const focusHz = (v) => 500 * Math.pow(14000 / 500, clamp(v));

export const DEFAULT_SETTINGS = {
  master: 0.8,
  tone: 1,
  // Tinnitus focus: a boost or cut centred on a chosen pitch (see _applyFocus).
  focus: { on: false, freq: 0.6, amt: 0.75 },
  rain: { on: true, vol: 0.7, intensity: 0.5, surface: 'open' },
  wind: { on: true, vol: 0.45, harsh: 0.3, gust: 0.4 },
  thunder: { on: true, vol: 0.7, freq: 0.45, dist: 0.5, roll: 0 },
  fire: { on: false, vol: 0.6, crackle: 0.5, kind: 'hearth' },
  waves: { on: false, vol: 0.6, surf: 0.35 },
  insects: { on: false, vol: 0.5, density: 0.5, pitch: 0.5 },
  stream: { on: false, vol: 0.6, flow: 0.3 },
  frogs: { on: false, vol: 0.5, dist: 0.4 },
  owls: { on: false, vol: 0.5, freq: 0.4, dist: 0.5 },
  train: { on: false, vol: 0.5, freq: 0.3, dist: 0.6 },
};

// Every layer, in build order.
export const LAYER_IDS = ['rain', 'wind', 'thunder', 'fire', 'waves', 'insects', 'stream', 'frogs', 'owls', 'train'];

// Occasional single sounds (owls, train): the usual gap between them in
// seconds at "How often" 0 and at 1.
const EVENT_GAP = { owls: [150, 8], train: [600, 40] };

// Per-layer output trims, balanced by measuring solo offline renders.
const TRIM = {
  wind: 0.5, insects: 0.5, waves: 1.0, wavesSynth: 0.55, insectsSampled: 1.0, stream: 1.0, frogs: 1.0, owls: 1.0, train: 1.0,
  rain: 0.3, rainSampled: 1.2,
  thunder: 0.11, thunderSampled: 1.0, // synthesised fallback / recordings
  fire: 0.5, fireSampled: 1.4,
};

// ---------------------------------------------------------------- buffers --

// Stereo noise that loops without a click: the tail is crossfaded into the head.
function loopedNoise(ctx, kind, seconds) {
  const sr = ctx.sampleRate;
  const len = Math.floor(seconds * sr);
  const fade = Math.floor(0.25 * sr);
  const pre = 4000; // filter warm-up, discarded
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(len + fade);
    let b0 = 0, b1 = 0, b2 = 0, br = 0;
    for (let i = -pre; i < len + fade; i++) {
      const w = rnd() * 2 - 1;
      let v;
      if (kind === 'white') {
        v = w;
      } else if (kind === 'pink') {
        // Paul Kellet's economy pink filter
        b0 = 0.99765 * b0 + w * 0.0990460;
        b1 = 0.96300 * b1 + w * 0.2965164;
        b2 = 0.57000 * b2 + w * 1.0526913;
        v = (b0 + b1 + b2 + w * 0.1848) * 0.12;
      } else {
        br = br * 0.997 + w * 0.05; // brown (leaky integrator)
        v = br;
      }
      if (i >= 0) raw[i] = v;
    }
    const out = buf.getChannelData(ch);
    out.set(raw.subarray(0, len));
    for (let i = 0; i < fade; i++) {
      const th = (i / fade) * Math.PI / 2;
      out[i] = raw[i] * Math.sin(th) + raw[len + i] * Math.cos(th);
    }
  }
  return buf;
}

// A loopable texture of short decaying pops (rain drops, fire crackle).
// Pops are written modulo the buffer length so the loop has no seam.
function popsBuffer(ctx, o) {
  const sr = ctx.sampleRate;
  const len = Math.floor(o.seconds * sr);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  const add = (pos, amp) => {
    const f = lerp(o.fMax, o.fMin, Math.pow(rnd(), 1 / (1 + amp * 2))); // louder -> lower
    const tau = lerp(o.tauMin, o.tauMax, rnd() * (0.3 + 0.7 * amp)) * sr;
    const n = Math.min(len, Math.ceil(tau * 7));
    const pan = rnd() * Math.PI / 2;
    const gl = Math.cos(pan), gr = Math.sin(pan);
    const w = TAU * f / sr, ph = rnd() * TAU;
    // Optional per-pop band-pass (state-variable filter) on the noise part:
    // gives each pop its own "size" instead of a uniform white click.
    const fc = 2 * Math.sin(Math.PI * Math.min(f, 7000) / sr), damp = o.bp ? 1 / o.bp : 0;
    let lo = 0, bd = 0;
    for (let i = 0; i < n; i++) {
      let x = rnd() * 2 - 1;
      if (o.bp) {
        lo += fc * bd;
        bd += fc * (x - lo - damp * bd);
        x = 0.8 * bd + 0.2 * x;
      }
      const s = amp * Math.exp(-i / tau) * (o.tone * Math.sin(w * i + ph) + (1 - o.tone) * x);
      const idx = (pos + i) % len;
      L[idx] += s * gl;
      R[idx] += s * gr;
    }
  };
  const count = Math.floor(o.seconds * o.rate);
  for (let k = 0; k < count; k++) {
    const pos = Math.floor(rnd() * len);
    const amp = o.ampMin + (1 - o.ampMin) * Math.pow(rnd(), o.ampPow);
    add(pos, amp);
    if (rnd() < o.cluster) {
      let p = pos;
      const m = 2 + Math.floor(rnd() * 4);
      for (let j = 0; j < m; j++) {
        p += Math.floor(rnd() * 0.05 * sr);
        add(p % len, amp * (0.2 + 0.5 * rnd()));
      }
    }
  }
  return buf;
}

// One chirp cycle of a cricket (a few fast pulses, then silence). Looped.
function cricketBuffer(ctx, c) {
  const sr = ctx.sampleRate;
  const len = Math.round(c.period * sr);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const pp = sr / c.pulseRate;
  const pl = Math.floor(pp * 0.7);
  for (let p = 0; p < c.pulses; p++) {
    const start = Math.floor(p * pp);
    let ph = 0;
    for (let i = 0; i < pl && start + i < len; i++) {
      const env = Math.sin(Math.PI * i / pl) ** 2;
      ph += TAU * c.freq * (1 - 0.03 * i / pl) / sr;
      d[start + i] += env * (Math.sin(ph) + 0.1 * Math.sin(2 * ph)) * (0.7 + 0.3 * p / c.pulses);
    }
  }
  return buf;
}

// Dark, long impulse response that gives thunder its roll.
function reverbIR(ctx, seconds) {
  const sr = ctx.sampleRate;
  const len = Math.floor(seconds * sr);
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const k = 0.25 * Math.exp(-t / 1.5) + 0.03; // gets darker over time
      lp += k * ((rnd() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t / 1.1) * Math.min(1, t / 0.02);
    }
  }
  return buf;
}

// Amplitude envelope for one thunder strike: attack, rolling bumps, decay.
function thunderCurve(dur, d) {
  const rate = 50;
  const n = Math.ceil(dur * rate);
  const a = new Float32Array(n);
  const attack = lerp(0.02, 1.0, d * d);
  const tau = dur * 0.3;
  const rollHz = lerp(6, 2.5, d);
  const pts = Array.from({ length: Math.ceil(dur * rollHz) + 2 }, () => 0.25 + 0.75 * rnd());
  pts[0] = pts[1] = 1; // always open at full strength
  const hit = lerp(1.0, 0.3, d); // extra weight on the first second
  const t2 = 0.8 + rnd() * 2.5;
  const boost = rnd() < 0.6 ? 0.6 + rnd() : 0; // a second peal
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const x = t * rollHz, k = Math.floor(x), fr = x - k;
    const roll = lerp(pts[k], pts[k + 1], fr * fr * (3 - 2 * fr));
    let e = Math.min(1, t / attack) * Math.exp(-t / tau) * roll *
      (1 + boost * Math.exp(-(((t - t2) / 0.45) ** 2)) + hit * Math.exp(-t / 0.9));
    const rem = dur - t;
    if (rem < 1) e *= rem;
    a[i] = e;
  }
  a[n - 1] = 0;
  return a;
}

// ------------------------------------------------------------- soundscape --

export class Soundscape {
  // opts: { offline, loopLen, tail, xfade, onStrike, samples }
  constructor(ctx, settings, opts = {}) {
    this.ctx = ctx;
    this.s = structuredClone(settings);
    this.offline = !!opts.offline;
    this.loopLen = opts.loopLen ?? Infinity;
    this.tail = opts.tail ?? 0;
    this.onStrike = opts.onStrike;
    // Recordings from samples.js, keyed by layer. A key that is present but
    // null means the files failed to load: rain, fire and thunder then use
    // their synthesised versions. A missing key means "not loaded yet".
    this.samples = { ...opts.samples };
    this.t0 = ctx.currentTime;
    this._built = false;

    // Lengths are deliberately not round numbers so that loop exports never
    // line a noise buffer up with itself across the crossfade.
    this.noise = {
      white: loopedNoise(ctx, 'white', 7.31),
      pink: loopedNoise(ctx, 'pink', 9.17),
      brown: loopedNoise(ctx, 'brown', 11.03),
    };

    this.bedBus = ctx.createGain();
    this.eventBus = ctx.createGain();
    // The creatures (insects, frogs, owls) reach their bus through these, so
    // that a close thunder strike can hush them for a while (see _scare).
    this.hushBed = ctx.createGain();
    this.hushEv = ctx.createGain();
    // Everything outdoors except the rain itself goes through these: they
    // muffle it when the rain is heard from under a roof or inside a tent
    // (see _applyShelter). The fire is beside the listener and bypasses them.
    this.outBed = this._bq('lowpass', 20000, 0.5);
    this.outEv = this._bq('lowpass', 20000, 0.5);
    this.outBedLvl = ctx.createGain();
    this.outEvLvl = ctx.createGain();
    this._chain(this.hushBed, this.outBed, this.outBedLvl, this.bedBus);
    this._chain(this.hushEv, this.outEv, this.outEvLvl, this.eventBus);
    // Weather that follows the thunder. rainGush: the rain surges for a while
    // after a close strike. stormRain/stormWind: with thunder set to come and
    // go, rain and wind build as the storm arrives and ease as it leaves.
    // All three carry automation only, never a user setting.
    this.rainGush = ctx.createGain();
    this.stormRain = ctx.createGain();
    this.stormWind = ctx.createGain();
    this._chain(this.rainGush, this.stormRain, this.bedBus);
    this.stormWind.connect(this.outBed);
    this._scares = []; // offline: every scare in the loop
    this._pans = {}; // see _to
    this._hush = { low: 1, until: 0 }; // live: the scare in progress
    this.hp = this._bq('highpass', 28, 0.7);
    this.tone = this._bq('lowpass', 20000, 0.5);
    this.master = ctx.createGain();
    this.bedBus.connect(this.hp);
    this.eventBus.connect(this.hp);
    this.hp.connect(this.tone);
    this.focus = this._bq('peaking', 6000, 2.2);
    this.focus.gain.value = 0;
    this.tone.connect(this.focus);
    this.focus.connect(this.master);
    this.output = this.master;

    if (this.offline) {
      // Fade the bed in at the start and out just past the loop point; when
      // export.js folds the tail back onto the head this becomes an
      // equal-power crossfade.
      const X = opts.xfade, N = 256;
      const up = new Float32Array(N), down = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const th = (i / (N - 1)) * Math.PI / 2;
        up[i] = Math.sin(th);
        down[i] = Math.cos(th);
      }
      down[N - 1] = 0;
      this.bedBus.gain.setValueCurveAtTime(up, 0, X);
      this.bedBus.gain.setValueCurveAtTime(down, this.loopLen, X);
    }

    // Offline, layers that are switched off are not built at all. Live, a
    // layer that uses recordings is built only once its group has resolved
    // (to data, or to null if it failed); attach() builds the rest later.
    // Rain and waves are the exception: live, they start at once as a
    // synthesised stand-in, which attach() swaps for the recording.
    const want = (k) => (this.offline ? this.s[k].on
      : !SAMPLE_LAYERS.includes(k) || groupFor(k, this.s) in this.samples || STANDIN.includes(k));
    for (const k of LAYER_IDS) if (want(k)) this[`_build${k[0].toUpperCase()}${k.slice(1)}`]();

    this._apply();
    this._built = true;
  }

  // -- helpers --

  _bq(type, freq, q = 0.707) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  _gain(v = 1) {
    const g = this.ctx.createGain();
    g.gain.value = v;
    return g;
  }

  // Looping source started at a random offset.
  _src(buffer) {
    const n = this.ctx.createBufferSource();
    n.buffer = buffer;
    n.loop = true;
    n.start(this.t0, rnd() * buffer.duration);
    return n;
  }

  // The recordings for a layer's current variant (e.g. rain on a roof), or
  // null/undefined if they failed or have not loaded.
  _data(layer) {
    return this.samples[groupFor(layer, this.s)];
  }

  // How much rain and wind there is right now (0..1 each), for the layers
  // that react to the weather.
  _weather() {
    const r = this.s.rain, w = this.s.wind;
    return {
      rain: r.on ? clamp(r.vol * 1.3) * r.intensity : 0,
      wind: w.on ? clamp(w.vol * 1.6) * (0.5 + 0.5 * w.harsh) : 0,
    };
  }

  // Stop a param's queued automation at time t, keeping its value there.
  _hold(p, t) {
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
    else { const v = p.value; p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
  }

  _const(v) {
    const n = this.ctx.createConstantSource();
    n.offset.setValueAtTime(v, this.t0);
    n.start(this.t0);
    return n;
  }

  _chain(...nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  }

  // Where a layer that has a place sends its output: a stereo panner in
  // front of `dest`, set from the layer's optional `pan` setting (-1 left to
  // 1 right; the scene page uses it, the mixer leaves it at 0). Forced to
  // stereo so that at 0 it passes mono and stereo sound through unchanged.
  // Linear, so it is safe in the export graph.
  _to(layer, dest) {
    if (!this.ctx.createStereoPanner) return dest;
    const key = dest === this.hushEv || dest === this.outEv ? `${layer}|ev` : layer;
    let p = this._pans[key];
    if (!p) {
      p = this._pans[key] = this.ctx.createStereoPanner();
      p.channelCount = 2;
      p.channelCountMode = 'explicit';
      p.connect(dest);
    }
    return p;
  }

  _applyPan() {
    for (const [key, p] of Object.entries(this._pans)) {
      this._set(p.pan, Math.max(-1, Math.min(1, this.s[key.split('|')[0]].pan ?? 0)));
    }
  }

  // User-controlled params only. Params driven by scheduled automation
  // (gusts, gates, envelopes) live on separate nodes and are never set here.
  _set(param, v) {
    if (!this._built) param.value = v;
    else param.setTargetAtTime(v, this.ctx.currentTime, 0.06);
  }

  // -- rain --

  _buildRain() {
    const rec = this._data('rain');
    const n = (this._rain = { srcs: [], group: rec ? groupFor('rain', this.s) : 'synth' });
    const src = (b) => { const x = this._src(b); n.srcs.push(x); return x; };
    n.out = this._gain(0);
    // Wind-driven stage: gusts swell the rain and brighten it (see
    // _linkWindRain). With no wind it is a plain unity gain and a flat shelf.
    n.blow = this._gain();
    n.shelf = this._bq('highshelf', 2500);
    n.shelf.gain.value = 0;
    // Weight: thin and light at low Intensity, a low roar at high.
    n.low = this._bq('lowshelf', 300);
    this._chain(n.blow, n.low, n.shelf, n.out, this.rainGush);
    // How strongly the wind's gust and flutter signals reach the rain. These
    // are user-controlled depths; the gust signal itself belongs to the wind.
    n.gustToBlow = this._gain(0);
    n.flutToBlow = this._gain(0);
    n.gustToShelf = this._gain(0);
    n.gustToHeavy = this._gain(0);
    n.gustToBlow.connect(n.blow.gain);
    n.flutToBlow.connect(n.blow.gain);
    n.gustToShelf.connect(n.shelf.gain);

    if (rec) {
      // Two recordings, each already a seamless loop, crossfaded by Intensity.
      n.sampled = true;
      n.light = this._gain();
      n.heavy = this._gain();
      this._chain(src(rec.light), n.light, n.blow);
      this._chain(src(rec.heavy), n.heavy, n.blow);
      n.gustToHeavy.connect(n.heavy.gain);
      this._linkWindRain();
      return;
    }

    // ---- synthesised: the stand-in while loading, and the fallback ----
    n.body = this._gain();
    n.lp = this._bq('lowpass', 8000);
    this._chain(src(this.noise.pink), this._bq('highpass', 400), n.lp, n.body, n.blow);
    n.hiss = this._gain();
    this._chain(src(this.noise.white), this._bq('highpass', 3000, 0.5), n.hiss, n.blow);
    n.rumble = this._gain();
    this._chain(src(this.noise.brown), this._bq('lowpass', 220), n.rumble, n.blow);
    n.drops = this._gain();
    const drops = popsBuffer(this.ctx, {
      seconds: 9.37, rate: 180, fMin: 1800, fMax: 9000, tauMin: 0.0004, tauMax: 0.003,
      ampMin: 0.05, ampPow: 3, cluster: 0, tone: 0.5,
    });
    this._chain(src(drops), n.drops, n.blow);
    this._linkWindRain();
  }

  // Feed the wind's gust signals into the rain. Either layer can be built
  // first (rain may be attached late), so both builders call this.
  _linkWindRain() {
    const r = this._rain, w = this._wind;
    if (!r || !w || r.linked) return;
    r.linked = true;
    w.gust.connect(r.gustToBlow);
    w.gust.connect(r.gustToShelf);
    w.gust.connect(r.gustToHeavy);
    w.flut.connect(r.flutToBlow);
    r.unlink = () => {
      w.gust.disconnect(r.gustToBlow);
      w.gust.disconnect(r.gustToShelf);
      w.gust.disconnect(r.gustToHeavy);
      w.flut.disconnect(r.flutToBlow);
    };
  }

  // Same idea for the fire (see _buildFire).
  _linkWindFire() {
    const f = this._fire, w = this._wind;
    if (!f || !w || f.linked || !f.flare) return;
    f.linked = true;
    w.gust.connect(f.gustToFlare);
    w.gust.connect(f.gustToCrack);
    f.unlink = () => { w.gust.disconnect(f.gustToFlare); w.gust.disconnect(f.gustToCrack); };
  }

  _applyRain() {
    const n = this._rain, r = this.s.rain, i = r.intensity;
    if (!n) return;
    // Wind on rain: a gust (0..1) drives the rain harder and brighter, and
    // mixes in some of the heavy recording; between gusts it eases back. The
    // depth follows the wind's volume and harshness, and is zero with no wind.
    const w = this.s.wind;
    const d = w.on ? clamp(w.vol * 1.6) * (0.5 + 0.5 * w.harsh) : 0;
    this._set(n.blow.gain, 1 - 0.5 * d);
    this._set(n.gustToBlow.gain, 1.0 * d);
    this._set(n.flutToBlow.gain, 0.2 * d * w.harsh);
    this._set(n.shelf.gain, -2 * d);
    this._set(n.gustToShelf.gain, 6 * d);
    this._set(n.gustToHeavy.gain, 0.15 * d * Math.cos(i * Math.PI / 2));
    if (n.sampled) {
      // Equal-power crossfade. The heavy recording is also louder on file,
      // so the level rises with intensity as it would outdoors.
      this._set(n.out.gain, (r.on ? r.vol : 0) * TRIM.rainSampled * tab(COMP.rain, i));
      this._set(n.low.gain, lerp(-6, 6, i));
      this._set(n.light.gain, Math.cos(i * Math.PI / 2));
      this._set(n.heavy.gain, Math.sin(i * Math.PI / 2));
      return;
    }
    this._set(n.out.gain, (r.on ? r.vol : 0) * TRIM.rain);
    this._set(n.low.gain, 0);
    this._set(n.body.gain, 0.8 + 3.2 * i * i);
    this._set(n.lp.frequency, 3500 + 8500 * i);
    this._set(n.hiss.gain, 0.01 + 0.12 * i * i);
    this._set(n.rumble.gain, 0.6 * i);
    this._set(n.drops.gain, 0.9 - 0.3 * i);
  }

  // -- wind --

  _buildWind() {
    const n = (this._wind = {});
    n.out = this._gain(0);
    n.vca = this._gain(0.25);
    n.gust = this._const(0.3); // slow swell, 0..1
    n.flut = this._const(0); // fast flutter, 0..1
    n.bp1 = this._bq('bandpass', 300, 1);
    n.bp2 = this._bq('bandpass', 1100, 3);
    n.g1 = this._gain();
    n.g2 = this._gain();
    n.g3 = this._gain();
    n.g4 = this._gain(0);
    this._chain(this._src(this.noise.pink), n.bp1, n.g1, n.vca); // body
    this._chain(this._src(this.noise.pink), n.bp2, n.g2, n.vca); // whistle
    this._chain(this._src(this.noise.brown), this._bq('lowpass', 140), n.g3, n.vca); // rumble
    this._chain(this._src(this.noise.white), this._bq('highpass', 3500, 0.5), n.g4, n.vca); // air
    n.gustToVca = this._gain(); n.gust.connect(n.gustToVca).connect(n.vca.gain);
    n.flutToVca = this._gain(); n.flut.connect(n.flutToVca).connect(n.vca.gain);
    n.gustToF1 = this._gain(); n.gust.connect(n.gustToF1).connect(n.bp1.frequency);
    n.gustToF2 = this._gain(); n.gust.connect(n.gustToF2).connect(n.bp2.frequency);
    this._chain(n.vca, n.out, this.stormWind);
    n.tSlow = this.t0;
    n.tFast = this.t0;
    this._linkWindRain();
    this._linkWindFire();
  }

  // Harshness is what the wind is made of: at 0 a low, soft breeze (rumble
  // and a dull body); at 1 a high, whistling howl with hissing air, the
  // whistle sweeping up with every gust. Gusts is how it moves: at 0 a steady
  // flow, at 1 fast, deep surges that almost die away in between. Neither
  // changes the overall level much (COMP).
  _applyWind() {
    const n = this._wind, w = this.s.wind, h = w.harsh, g = w.gust;
    if (!n) return;
    this._set(n.out.gain, (w.on ? w.vol : 0) * TRIM.wind * tab(COMP.windHarsh, h) * tab(COMP.windGust, g));
    // movement
    this._set(n.vca.gain, lerp(0.75, 0.04, g));
    this._set(n.gustToVca.gain, lerp(0.08, 1.6, g));
    this._set(n.flutToVca.gain, lerp(0, 0.4, g));
    const sweep = 0.3 + 0.7 * g;
    // tone
    this._set(n.bp1.frequency, lerp(160, 520, h));
    this._set(n.bp1.Q, lerp(0.6, 1.6, h));
    this._set(n.gustToF1.gain, lerp(60, 500, h) * sweep);
    this._set(n.bp2.frequency, lerp(500, 1500, h));
    this._set(n.bp2.Q, lerp(1.5, 9, h));
    this._set(n.gustToF2.gain, lerp(200, 1800, h) * sweep);
    this._set(n.g1.gain, lerp(1, 0.6, h));
    this._set(n.g2.gain, 2.5 * Math.pow(h, 1.5));
    this._set(n.g3.gain, lerp(1.1, 0.2, h));
    this._set(n.g4.gain, 0.05 * h * h);

    // Live: gusts are scheduled a few seconds ahead, so a slider change
    // would otherwise only be heard once those had played out. Drop what is
    // queued and schedule again from now with the new settings.
    const key = `${h}|${g}`;
    if (this._built && !this.offline && n.key !== undefined && n.key !== key) {
      const now = this.ctx.currentTime;
      for (const p of [n.gust.offset, n.flut.offset]) {
        if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now);
        else { const v = p.value; p.cancelScheduledValues(now); p.setValueAtTime(v, now); }
      }
      n.tSlow = n.tFast = now;
      n.key = key;
      this._schedWind(now + 4);
    }
    n.key = key;
  }

  _schedWind(until) {
    const n = this._wind, w = this.s.wind;
    if (!n) return;
    const now = this.ctx.currentTime;
    if (n.tSlow < now) n.tSlow = now;
    if (n.tFast < now) n.tFast = now;
    while (n.tSlow < until) {
      n.tSlow += lerp(9, 1.4, w.gust) * (0.5 + rnd());
      const v = Math.pow(rnd(), lerp(1.6, 0.7, w.harsh));
      n.gust.offset.linearRampToValueAtTime(v, n.tSlow);
    }
    while (n.tFast < until) {
      n.tFast += lerp(1.2, 0.25, w.gust) * (0.5 + rnd());
      n.flut.offset.linearRampToValueAtTime(rnd(), n.tFast);
    }
  }

  // -- thunder --

  _buildThunder() {
    const n = (this._thunder = {});
    n.in = this._gain();
    n.out = this._gain(0);
    const conv = this.ctx.createConvolver();
    conv.buffer = reverbIR(this.ctx, 4.5);
    n.sampled = !!this.samples.thunder;
    n.last = -1;
    const shelf = this._bq('lowshelf', 130); // weight for the whole strike
    shelf.gain.value = n.sampled ? 3 : 5;
    n.in.connect(shelf);
    // Recordings carry their own space, so they get only a little reverb.
    this._chain(n.in, conv, this._gain(n.sampled ? 0.15 : 0.6), shelf);
    shelf.connect(n.out);
    n.out.connect(this.outEv);
    n.next = this.ctx.currentTime + 2 + rnd() * this._thunderInterval() * 0.6;
    n.lastFreq = this.s.thunder.freq;
  }

  _thunderInterval() {
    // freq 0 -> roughly every 90 s, freq 1 -> roughly every 6 s
    return 90 * Math.pow(0.07, this.s.thunder.freq) * (0.45 + 1.1 * rnd());
  }

  _applyThunder() {
    const n = this._thunder, th = this.s.thunder;
    if (!n) return;
    this._set(n.out.gain, (th.on ? th.vol : 0) * (n.sampled ? TRIM.thunderSampled : TRIM.thunder));
    if (this._built && !this.offline && (Math.abs(th.freq - n.lastFreq) > 0.005 || th.roll !== n.lastRoll)) {
      // Timing changed: re-roll the pending strike so the change is heard
      // soon, and start a fresh storm rather than sit out an old quiet spell.
      n.storm = null;
      n.next = this.ctx.currentTime + 0.5 + rnd() * this._thunderInterval();
    }
    if (this._built && !this.offline && (th.roll !== n.lastRoll || th.on !== n.lastOn)) {
      // Back to full rain and wind; a new storm, if any, schedules its own.
      const now = this.ctx.currentTime;
      n.storm = null;
      for (const p of [this.stormRain.gain, this.stormWind.gain]) { this._hold(p, now); p.linearRampToValueAtTime(1, now + 4); }
    }
    n.lastFreq = th.freq;
    n.lastRoll = th.roll;
    n.lastOn = th.on;
  }

  // "Comes and goes" (thunder.roll above 0): the storm arrives from far off
  // with sparse strikes, passes at the set distance, moves away again, and is
  // followed by a spell with no thunder at all; then the next one rolls in.
  // Live: where the storm is at time t. Returns { edge } (0 at its height, 1
  // at its far edges) or { resume } (the time the next storm starts) during a
  // quiet spell.
  _stormAt(t) {
    const n = this._thunder, roll = this.s.thunder.roll;
    if (!roll) return { edge: 0 };
    const make = (start) => ({ start, len: 150 + rnd() * 180, quiet: roll * (90 + rnd() * 330) });
    // The first storm is already under way, so thunder is heard soon after Play.
    if (!n.storm) { n.storm = make(t); n.storm.start -= 0.3 * n.storm.len; this._schedStorm(n.storm); }
    let st = n.storm;
    if (t >= st.start + st.len + st.quiet) { st = n.storm = make(t); this._schedStorm(st); }
    const p = t - st.start;
    if (p > st.len) return { resume: st.start + st.len + st.quiet };
    return { edge: 1 - Math.sin(Math.PI * p / st.len) };
  }

  // Rain and wind follow the storm: full at its height, eased off at its
  // edges and through the quiet spell. [rain, wind] levels at the low point.
  _stormLow() {
    const roll = this.s.thunder.roll;
    return [lerp(1, 0.6, roll), lerp(1, 0.5, roll)];
  }

  _schedStorm(st) {
    const now = this.ctx.currentTime, mid = st.start + st.len / 2, end = st.start + st.len;
    const low = this._stormLow();
    [this.stormRain.gain, this.stormWind.gain].forEach((p, i) => {
      this._hold(p, now);
      if (now < mid) p.linearRampToValueAtTime(1, mid);
      p.linearRampToValueAtTime(low[i], Math.max(end, now + 5));
    });
  }

  _schedThunder(until) {
    const n = this._thunder, th = this.s.thunder;
    if (!n) return;
    const now = this.ctx.currentTime;
    if (!th.on) { n.next = Math.max(n.next, now + 2); return; }
    while (n.next < until) {
      const t = Math.max(n.next, now + 0.05), st = this._stormAt(t);
      if (st.resume !== undefined) { n.next = st.resume + rnd() * 8; continue; } // quiet spell
      this.strike(t, st.edge);
      // Strikes are sparser while the storm is still far off or leaving.
      n.next = t + this._thunderInterval() * (1 + 1.5 * th.roll * st.edge);
    }
  }

  // Offline: lay out every strike in [0, loopLen), keeping the gap across the
  // loop point (last strike -> first strike) from being unnaturally short.
  _schedThunderLoop() {
    const n = this._thunder;
    if (!n) return;
    const L = this.loopLen;
    const mean = 90 * Math.pow(0.07, this.s.thunder.freq);
    // With "Comes and goes", the loop holds one storm passing through, with
    // the quiet spell split between the end of the file and its start.
    const roll = this.s.thunder.roll, A = L * (1 - 0.55 * roll), a0 = (L - A) / 2;
    const times = [];
    let t = a0 + rnd() * Math.min(mean, A * 0.5);
    while (t < a0 + A) {
      const edge = roll ? 1 - Math.sin(Math.PI * (t - a0) / A) : 0;
      times.push([t, edge]);
      t += this._thunderInterval() * (1 + 1.5 * roll * edge);
    }
    if (!roll && times.length > 1 && L - times[times.length - 1][0] + times[0][0] < mean * 0.4) times.pop();
    for (const [x, edge] of times) this.strike(x, edge);
    if (roll) {
      // Rain and wind follow the storm through the loop (see _schedStorm).
      const D = L + this.tail, m = Math.ceil(D * 4) + 1, low = this._stormLow();
      [this.stormRain.gain, this.stormWind.gain].forEach((p, i) => {
        const curve = new Float32Array(m);
        for (let k = 0; k < m; k++) {
          const tt = ((k / (m - 1)) * D) % L;
          curve[k] = low[i] + (1 - low[i]) * Math.sin(Math.PI * clamp((tt - a0) / A));
        }
        p.setValueCurveAtTime(curve, 0, D);
      });
    }
  }

  // One thunder strike at time t. Nodes are created per strike and discarded.
  // `edge` (0..1) pushes the strike farther away: see _stormAt.
  strike(t = this.ctx.currentTime + 0.05, edge = 0) {
    const n = this._thunder;
    if (!n) return;
    const c = this.ctx;
    const d = clamp(this.s.thunder.dist + 0.6 * this.s.thunder.roll * edge + (rnd() - 0.5) * 0.4);
    const near = 1 - d;
    // Light arrives before sound: live, the flash (onStrike) comes at t and
    // the thunder follows, later the farther away it is.
    const flashAt = t;
    if (!this.offline) t += lerp(0.05, 3.5, d * d);
    this._scare(t, near);
    const pan = c.createStereoPanner();
    pan.pan.value = (rnd() * 2 - 1) * 0.6;
    pan.connect(n.in);
    const nodes = [pan];

    if (n.sampled) {
      // Play one recorded clap. Choose among the recordings whose closeness
      // is nearest to the requested distance, never the same one twice running.
      const list = this.samples.thunder;
      const w = list.map((s, i) => (i === n.last ? 0 : Math.exp(-(((s.near - near) / 0.25) ** 2))));
      let r = rnd() * w.reduce((a, b) => a + b, 0), pick = 0;
      for (let i = 0; i < w.length; i++) { r -= w[i]; if (r <= 0) { pick = i; break; } }
      n.last = pick;
      const src = c.createBufferSource();
      src.buffer = list[pick].buffer;
      // Distance: farther strikes are quieter and duller.
      this._chain(src, this._bq('lowpass', lerp(250, 16000, near * near)), this._gain(lerp(0.3, 1.2, near)), pan);
      src.start(t);
      if (!this.offline) {
        src.onended = () => { src.disconnect(); pan.disconnect(); };
        this.onStrike?.(flashAt, near);
      }
      return;
    }

    // ---- synthesised fallback ----
    const dur = lerp(5, 9, rnd()) + d * 3; // <= 12 s
    const shot = (buffer, stopAt) => {
      const s = c.createBufferSource();
      s.buffer = buffer;
      s.loop = true;
      s.start(t, rnd() * buffer.duration);
      s.stop(stopAt);
      nodes.push(s);
      return s;
    };

    // rolling rumble
    const lp = this._bq('lowpass', 200);
    lp.frequency.setValueAtTime(lerp(260, 1400, near * near), t);
    lp.frequency.exponentialRampToValueAtTime(lerp(90, 170, near), t + 0.8 + dur * 0.35);
    const env = this._gain(0);
    env.gain.setValueCurveAtTime(thunderCurve(dur, d), t, dur);
    const rumble = shot(this.noise.brown, t + dur + 0.1);
    this._chain(rumble, lp, env, this._gain(lerp(0.9, 3.2, near)), pan);
    nodes.push(lp, env);

    // Impact: a swell of low noise under the crack. Every strike gets one;
    // distance makes it softer and slower. Keep it noise-only with a soft
    // attack and a long decay: anything pitched or short reads as a drum hit.
    {
      const attack = lerp(0.06, 0.3, d);
      const g = this._gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(lerp(1.2, 5, near), t + attack);
      g.gain.setTargetAtTime(0, t + attack + 0.02, 1.0);
      this._chain(shot(this.noise.brown, t + 7), this._bq('lowpass', 180), g, pan);
      nodes.push(g);
    }

    // sharp crack(s) for close strikes
    if (near > 0.35) {
      const g = this._gain(0);
      const amt = Math.pow((near - 0.35) / 0.65, 1.3);
      // The closer the strike, the more cracks and the longer they spread:
      // overhead thunder tears for most of a second rather than clicking once.
      const count = 2 + Math.floor(rnd() * 3 + amt * 6);
      const spread = lerp(0.25, 0.7, amt);
      const cracks = Array.from({ length: count }, (_, i) => (i ? rnd() * spread : 0))
        .sort((a, b) => a - b);
      for (const off of cracks) {
        g.gain.setValueAtTime(amt * 1.6 * (0.5 + 0.5 * rnd()), t + off);
        g.gain.setTargetAtTime(0, t + off + 0.004, lerp(0.02, 0.1, rnd()));
      }
      this._chain(shot(this.noise.white, t + 2), this._bq('highpass', 600),
        this._bq('lowpass', lerp(3000, 9000, near)), g, pan);
      nodes.push(g);
    }

    if (!this.offline) {
      rumble.onended = () => nodes.forEach((x) => x.disconnect());
      this.onStrike?.(flashAt, near);
    }
  }

  // -- fire --

  _buildFire() {
    const rec = this._data('fire');
    const n = (this._fire = { srcs: [], group: rec ? groupFor('fire', this.s) : 'synth' });
    const src = (b) => { const x = this._src(b); n.srcs.push(x); return x; };
    n.out = this._gain(0);
    n.out.connect(this._to('fire', this.bedBus));

    if (rec) {
      // Two fireplace recordings, each already made into a seamless loop.
      // Their lengths differ, so the combination takes a long time to repeat.
      n.sampled = true;
      n.crack = this._gain();
      n.bodyLp = this._bq('lowpass', 16000, 0.5);
      n.body = this._gain();
      // Wind fans the fire: each gust makes it roar and spit, then it settles.
      n.flare = this._gain();
      n.gustToFlare = this._gain(0);
      n.gustToCrack = this._gain(0);
      n.gustToFlare.connect(n.flare.gain);
      n.gustToCrack.connect(n.crack.gain);
      this._chain(src(rec.body), n.bodyLp, n.body, n.flare);
      this._chain(src(rec.crackle), n.crack, n.flare);
      n.flare.connect(n.out);
      this._linkWindFire();
      return;
    }

    // ---- synthesised fallback ----
    // A fire is mostly crackle over a soft, fluttering bed. Four parts:

    // 1. Lapping flames: very narrow low-frequency noise driven into a soft
    //    clipper, which turns it into an irregular low "flap-flap".
    const shaper = this.ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < 1025; i++) curve[i] = Math.tanh(3 * (i / 512 - 1));
    shaper.curve = curve;
    this._chain(this._src(this.noise.white), this._bq('bandpass', 38, 4), this._gain(20), shaper,
      this._bq('highpass', 30), this._bq('lowpass', 500), this._gain(0.08), n.out);

    // 2. Body: mid-low roar with fast, irregular flutter.
    n.roar = this._gain(0.13);
    n.flick = this._const(0.5);
    n.flick.connect(this._gain(0.3)).connect(n.roar.gain);
    this._chain(this._src(this.noise.brown), this._bq('bandpass', 300, 0.6), n.roar, n.out);

    // 3. Hiss: escaping gas, silent most of the time with occasional swells.
    n.hissVca = this._gain(0);
    n.hissEnv = this._const(0);
    n.hissEnv.connect(this._gain(0.12)).connect(n.hissVca.gain);
    this._chain(this._src(this.noise.white), this._bq('highpass', 2500), n.hissVca, n.out);

    // 4. Crackle: very short bursts of plain white noise, high-passed. They
    //    must stay unpitched, bright and a few milliseconds at most: any
    //    resonance, low end or length turns a crack into a mouth-like "pop".
    //    A constant fine ticking plus sparser, louder snaps; the two snap
    //    loops have unrelated lengths so together they take minutes to repeat.
    const snaps = (seconds) => popsBuffer(this.ctx, {
      seconds, rate: 8, fMin: 1000, fMax: 1000, tauMin: 0.0003, tauMax: 0.004,
      ampMin: 0.03, ampPow: 4, cluster: 0.3, tone: 0,
    });
    const hp = this._bq('highpass', 700);
    n.crack = this._gain();
    this._src(snaps(11.3)).connect(hp);
    this._src(snaps(17.9)).connect(hp);
    this._chain(hp, n.crack, n.out);
    n.dense = this._gain();
    const ticks = popsBuffer(this.ctx, {
      seconds: 7.7, rate: 90, fMin: 1000, fMax: 1000, tauMin: 0.0001, tauMax: 0.0008,
      ampMin: 0.02, ampPow: 3, cluster: 0.1, tone: 0,
    });
    this._chain(this._src(ticks), this._bq('highpass', 1500), n.dense, n.out);
    n.t = this.t0;
    n.tHiss = this.t0;
  }

  _applyFire() {
    const n = this._fire, f = this.s.fire;
    if (!n) return;
    if (n.sampled) {
      // Crackle: at 0 a low, muffled bed of embers with no snaps; at 1 a
      // bright, lively fire that spits and pops.
      const c = f.crackle;
      this._set(n.out.gain, (f.on ? f.vol : 0) * TRIM.fireSampled * tab(COMP.fire, c));
      this._set(n.bodyLp.frequency, 900 * Math.pow(16000 / 900, c));
      this._set(n.body.gain, lerp(1.6, 0.8, c));
      this._set(n.crack.gain, 1.9 * Math.pow(c, 1.3));
      const d = this._weather().wind;
      this._set(n.flare.gain, 1 - 0.3 * d);
      this._set(n.gustToFlare.gain, 0.7 * d);
      this._set(n.gustToCrack.gain, 0.9 * d * c);
      return;
    }
    this._set(n.out.gain, (f.on ? f.vol : 0) * TRIM.fire);
    this._set(n.crack.gain, 0.4 + 1.2 * f.crackle);
    this._set(n.dense.gain, 0.4 + 2.0 * f.crackle * f.crackle);
  }

  _schedFire(until) {
    const n = this._fire;
    if (!n || n.sampled) return;
    const now = this.ctx.currentTime;
    if (n.t < now) n.t = now;
    if (n.tHiss < now) n.tHiss = now;
    while (n.t < until) {
      n.t += 0.04 + rnd() * 0.26;
      n.flick.offset.linearRampToValueAtTime(rnd(), n.t);
    }
    while (n.tHiss < until) {
      n.tHiss += 0.15 + rnd() * 0.75;
      n.hissEnv.offset.linearRampToValueAtTime(Math.pow(rnd(), 5), n.tHiss);
    }
  }

  // -- waves --

  _buildWaves() {
    const w = this.samples.waves;
    const n = (this._waves = { group: w ? 'waves' : 'synth' });
    n.out = this._gain(0);
    n.out.connect(this._to('waves', this.outBed));

    if (w) {
      // Two recordings, each already a seamless loop, crossfaded by Surf.
      n.sampled = true;
      n.calm = this._gain();
      n.surf = this._gain();
      n.lp = this._bq('lowpass', 16000, 0.5);
      n.low = this._bq('lowshelf', 220);
      this._chain(this._src(w.calm), n.calm, n.lp);
      this._chain(this._src(w.surf), n.surf, n.lp);
      this._chain(n.lp, n.low, n.out);
      return;
    }

    // ---- synthesised: the stand-in while loading, and the fallback ----
    // Noise through a low-pass that opens as each wave comes in, plus a hiss
    // of foam. Two slow sines of unrelated periods make the swell; simple,
    // since it is normally heard for a second or two before the recording.
    n.srcs = [];
    const src = (b) => { const x = this._src(b); n.srcs.push(x); return x; };
    n.swell = this._gain(); // sum of the two sines, about -0.5..0.5
    for (const [hz, amt] of [[0.109, 0.34], [0.067, 0.16]]) {
      const o = this.ctx.createOscillator();
      o.frequency.value = hz;
      o.start(this.t0);
      n.srcs.push(o);
      this._chain(o, this._gain(amt), n.swell);
    }
    n.lp = this._bq('lowpass', 700, 0.5);
    n.body = this._gain(0.65); // never falls silent between waves
    n.foam = this._gain(0.55);
    n.foamLvl = this._gain();
    n.swellToLp = this._gain(900);
    n.swell.connect(n.body.gain);
    n.swell.connect(n.foam.gain);
    n.swell.connect(n.swellToLp).connect(n.lp.frequency);
    this._chain(src(this.noise.pink), n.lp, n.body, n.out);
    this._chain(src(this.noise.white), this._bq('highpass', 2200, 0.5), this._bq('lowpass', 7000, 0.5),
      n.foam, n.foamLvl, n.out);
  }

  _applyWaves() {
    const n = this._waves, w = this.s.waves;
    if (!n) return;
    if (!n.sampled) {
      this._set(n.out.gain, (w.on ? w.vol : 0) * TRIM.wavesSynth);
      this._set(n.lp.frequency, lerp(600, 1100, w.surf));
      this._set(n.foamLvl.gain, lerp(0.06, 0.2, w.surf));
      return;
    }
    // Surf: at 0 small waves heard softly from a distance; at 1 open, heavy
    // surf with its full hiss and a deep low end. The two recordings are
    // close in tone on their own, so the filters do much of the work.
    this._set(n.out.gain, (w.on ? w.vol : 0) * TRIM.waves * tab(COMP.waves, w.surf));
    this._set(n.lp.frequency, 1400 * Math.pow(18000 / 1400, Math.sqrt(w.surf)));
    this._set(n.low.gain, lerp(-4, 8, w.surf));
    // Equal-power crossfade from lapping waves to heavy surf.
    this._set(n.calm.gain, Math.cos(w.surf * Math.PI / 2));
    this._set(n.surf.gain, Math.sin(w.surf * Math.PI / 2));
  }

  // -- insects --

  _buildInsects() {
    const c = this.ctx;
    const n = (this._insects = {});
    const rec = this._data('insects');
    if (rec) {
      // Recordings: one cricket close by, and a full night chorus. Density
      // crossfades between them; Pitch changes the playback speed.
      n.sampled = true;
      n.group = 'insects';
      n.out = this._gain(0);
      n.out.connect(this._to('insects', this.hushBed));
      n.single = this._gain();
      n.chorus = this._gain();
      n.srcs = [this._src(rec.single), this._src(rec.chorus)];
      this._chain(n.srcs[0], n.single, n.out);
      this._chain(n.srcs[1], n.chorus, n.out);
      return;
    }
    // ---- synthesised fallback ----
    n.evOut = this._gain(0);
    n.evOut.connect(this._to('insects', this.hushEv));
    n.bedOut = this._gain(0);
    n.bedOut.connect(this._to('insects', this.hushBed));

    // Individual crickets, nearest first. Each sings in bouts (see _bout).
    const dist = [1, 0.7, 0.5, 0.4, 0.3, 0.25];
    n.crickets = dist.map((g, i) => {
      const src = this._src(cricketBuffer(c, {
        period: 0.38 + rnd() * 0.35,
        pulses: rnd() < 0.4 ? 4 : 3,
        pulseRate: 50 + rnd() * 18,
        freq: 4300 + rnd() * 900,
      }));
      const gate = this._gain(0);
      const lvl = this._gain(0);
      const pan = c.createStereoPanner();
      pan.pan.value = (rnd() * 2 - 1) * 0.8;
      this._chain(src, gate, lvl, this._bq('lowpass', lerp(12000, 5000, i / 5)), pan, n.evOut);
      return { src, gate, lvl, g, rateMul: 0.96 + rnd() * 0.08, t: this.t0 + rnd() * 6 };
    });

    // Distant trill: narrow noise bands with fast tremolo.
    n.drone = this._gain();
    n.bands = [[5300, 31], [6700, 43]].map(([f, am]) => {
      const bp = this._bq('bandpass', f, 30);
      const vca = this._gain(0.5);
      const osc = c.createOscillator();
      // On export, fit a whole number of tremolo cycles into the loop.
      osc.frequency.value = this.offline ? Math.round(am * this.loopLen) / this.loopLen : am;
      osc.connect(this._gain(0.5)).connect(vca.gain);
      osc.start(this.t0);
      this._chain(this._src(this.noise.white), bp, vca, n.drone);
      return { bp, f };
    });
    n.drone.connect(n.bedOut);
  }

  _applyInsects() {
    const n = this._insects, s = this.s.insects;
    if (!n) return;
    if (n.sampled) {
      this._set(n.out.gain, (s.on ? s.vol : 0) * TRIM.insectsSampled * this._calm('insects'));
      this._set(n.single.gain, Math.cos(s.density * Math.PI / 2));
      this._set(n.chorus.gain, Math.sin(s.density * Math.PI / 2));
      for (const x of n.srcs) this._set(x.playbackRate, 0.84 + 0.32 * s.pitch);
      return;
    }
    const lvl = (s.on ? s.vol : 0) * TRIM.insects * tab(COMP.insects, s.density) * this._calm('insects');
    const rate = 0.72 + 0.56 * s.pitch; // pitch and chirp speed move together
    this._set(n.evOut.gain, lvl);
    this._set(n.bedOut.gain, lvl);
    n.crickets.forEach((k, i) => {
      this._set(k.src.playbackRate, rate * k.rateMul);
      this._set(k.lvl.gain, clamp(s.density * 6.5 - i) * k.g);
    });
    for (const b of n.bands) this._set(b.bp.frequency, b.f * rate);
    this._set(n.drone.gain, 2.5 * (0.15 + 0.85 * s.density));
  }

  _bout(k, start, end) {
    const g = k.gate.gain;
    g.setValueAtTime(0, start);
    g.linearRampToValueAtTime(1, start + 0.25);
    g.setValueAtTime(1, end - 0.5);
    g.linearRampToValueAtTime(0, end);
  }

  _schedInsects(until) {
    const n = this._insects;
    if (!n || n.sampled) return;
    const now = this.ctx.currentTime;
    for (const k of n.crickets) {
      while (k.t < until) {
        const start = Math.max(k.t, now + 0.02);
        const end = start + 5 + rnd() * 25;
        this._bout(k, start, end);
        k.t = end + 1 + rnd() * 6;
      }
    }
  }

  // Offline: a bout may run past the loop point into the tail (which wraps
  // back to the start), but must end before that cricket's first bout begins.
  _schedInsectsLoop() {
    const n = this._insects;
    if (!n || n.sampled) return;
    const L = this.loopLen;
    for (const k of n.crickets) {
      const s0 = rnd() * 6;
      const maxEnd = L + s0 - 1.5;
      let s = s0;
      while (s < L - 3) {
        const e = Math.min(s + 5 + rnd() * 25, maxEnd);
        if (e - s >= 2) this._bout(k, s, e);
        s = e + 1 + rnd() * 6;
      }
    }
  }

  // -- stream --

  // Recordings only: a trickling brook and a rushing river, crossfaded.
  _buildStream() {
    const rec = this._data('stream');
    if (!rec) return;
    const n = (this._stream = { group: 'stream' });
    n.out = this._gain(0);
    n.calm = this._gain();
    n.rush = this._gain();
    n.srcs = [this._src(rec.calm), this._src(rec.rush)];
    this._chain(n.srcs[0], n.calm, n.out);
    this._chain(n.srcs[1], n.rush, n.out);
    n.out.connect(this._to('stream', this.outBed));
  }

  _applyStream() {
    const n = this._stream, s = this.s.stream;
    if (!n) return;
    this._set(n.out.gain, (s.on ? s.vol : 0) * TRIM.stream);
    this._set(n.calm.gain, Math.cos(s.flow * Math.PI / 2));
    this._set(n.rush.gain, Math.sin(s.flow * Math.PI / 2));
  }

  // -- frogs --

  // Recordings only: one chorus. Distance dulls and softens it.
  _buildFrogs() {
    const rec = this._data('frogs');
    if (!rec) return;
    const n = (this._frogs = { group: 'frogs' });
    n.out = this._gain(0);
    n.lp = this._bq('lowpass', 12000, 0.5);
    n.srcs = [this._src(rec.chorus)];
    this._chain(n.srcs[0], n.lp, n.out, this._to('frogs', this.hushBed));
  }

  _applyFrogs() {
    const n = this._frogs, s = this.s.frogs;
    if (!n) return;
    this._set(n.out.gain, (s.on ? s.vol : 0) * TRIM.frogs * lerp(1.2, 0.85, s.dist) * this._calm('frogs'));
    this._set(n.lp.frequency, 12000 * Math.pow(2600 / 12000, s.dist));
  }

  // -- owls, train: occasional single sounds --

  // Recordings only. Each sound is played once, now and then, on the event
  // bus; Distance dulls it, quietens it and adds reverb. None may be longer
  // than about 30 s (the export tail, TAIL in export.js, depends on it).
  _buildEvents(layer) {
    const rec = this._data(layer);
    if (!rec) return;
    const n = (this[`_${layer}`] = { group: layer, buffers: rec, last: -1, next: null });
    n.in = this._gain();
    n.lp = this._bq('lowpass', 8000, 0.5);
    n.wet = this._gain(0.2);
    n.out = this._gain(0);
    const conv = this.ctx.createConvolver();
    conv.buffer = (this._eventIR ??= reverbIR(this.ctx, 3));
    this._chain(n.in, n.lp, n.out, this._to(layer, layer === 'owls' ? this.hushEv : this.outEv));
    this._chain(n.lp, conv, n.wet, n.out);
  }

  _applyEvents(layer) {
    const n = this[`_${layer}`], s = this.s[layer];
    if (!n) return;
    this._set(n.out.gain, (s.on ? s.vol : 0) * TRIM[layer] * lerp(1.3, 0.45, s.dist) * this._calm(layer));
    this._set(n.lp.frequency, 9000 * Math.pow(900 / 9000, s.dist));
    this._set(n.wet.gain, lerp(0.02, 0.35, s.dist));
  }

  _eventGap(layer, random = true) {
    const [a, b] = EVENT_GAP[layer];
    // Owls call less often in rain and wind.
    const { rain, wind } = this._weather();
    const weather = layer === 'owls' ? 1 + 2 * rain + 1.5 * wind : 1;
    return a * Math.pow(b / a, this.s[layer].freq) * weather * (random ? 0.5 + rnd() : 1);
  }

  // Pick a recording (not the same one twice running) and play it at `t`.
  _pickEvent(layer) {
    const n = this[`_${layer}`];
    let i;
    do { i = Math.floor(rnd() * n.buffers.length); } while (n.buffers.length > 1 && i === n.last);
    n.last = i;
    return n.buffers[i];
  }

  _playEvent(layer, buffer, t) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this[`_${layer}`].in);
    src.start(t);
  }

  _schedEvents(layer, until) {
    const n = this[`_${layer}`], s = this.s[layer];
    if (!n) return;
    const now = this.ctx.currentTime;
    if (!s.on) { n.next = null; return; }
    // The first one comes fairly soon after switching on, so it can be heard.
    if (n.next === null) n.next = now + 1 + 0.25 * this._eventGap(layer);
    // "How often" was moved: don't sit out a long gap chosen at the old setting.
    if (n.key !== undefined && n.key !== s.freq) n.next = Math.min(n.next, now + 0.5 + this._eventGap(layer));
    n.key = s.freq;
    // Owls keep quiet for a while after a close thunder strike.
    if (layer === 'owls' && n.next < this._hush.until) n.next = this._hush.until + rnd() * 0.3 * this._eventGap(layer);
    while (n.next < until) {
      const b = this._pickEvent(layer), t = Math.max(n.next, now + 0.05);
      this._playEvent(layer, b, t);
      n.next = t + b.duration + this._eventGap(layer);
    }
  }

  // Offline: at least one per loop. A sound may run past the loop point into
  // the tail (which wraps), but must leave a decent gap before the first one.
  _schedEventsLoop(layer) {
    const n = this[`_${layer}`];
    if (!n) return;
    const L = this.loopLen, mean = this._eventGap(layer, false);
    const first = rnd() * Math.min(mean, L * 0.5);
    let t = first, count = 0;
    while (t < L) {
      if (layer === 'owls' && this._hushAt(t) < 0.7) { t += 1; continue; } // scared quiet by thunder
      const b = this._pickEvent(layer);
      if (count && t + b.duration + 0.4 * mean > L + first) break;
      this._playEvent(layer, b, t);
      count++;
      t += b.duration + this._eventGap(layer);
    }
  }

  _buildOwls() { this._buildEvents('owls'); }
  _applyOwls() { this._applyEvents('owls'); }
  _buildTrain() { this._buildEvents('train'); }
  _applyTrain() { this._applyEvents('train'); }

  // -- the creatures and the weather --

  // How lively a creature layer is in the current rain and wind (a level
  // factor). Insects and owls quieten in both; frogs like rain, up to a
  // point, and mind the wind less. The train is not a creature.
  _calm(layer) {
    const { rain, wind } = this._weather();
    if (layer === 'insects') return (1 - 0.6 * rain) * (1 - 0.4 * wind);
    if (layer === 'owls') return (1 - 0.3 * rain) * (1 - 0.2 * wind);
    if (layer === 'frogs') return (1 + 0.3 * clamp(rain * 2.5) - 0.3 * clamp(rain * 2 - 1)) * (1 - 0.25 * wind);
    return 1;
  }

  // Under a roof or in a tent (the rain's "Heard from"), everything else
  // outdoors is heard through it: duller and a little quieter.
  _applyShelter() {
    // `shelter` (optional, set by the scene page) says where the listener is
    // even when it is not raining.
    const where = this.s.shelter ?? (this.s.rain.on ? this.s.rain.surface : 'open');
    const [hz, lvl] = where === 'roof' ? [3200, 0.75] : where === 'tent' ? [9000, 0.92] : [20000, 1];
    for (const f of [this.outBed, this.outEv]) this._set(f.frequency, hz);
    for (const g of [this.outBedLvl, this.outEvLvl]) this._set(g.gain, lvl);
  }

  // -- thunder scares the creatures --

  // A close strike makes the insects, frogs and owls fall silent, then come
  // back gradually; the closer the strike, the longer the hush. Distant
  // rumbles don't bother them. The envelope lives on hushBed/hushEv, apart
  // from every user-controlled gain.
  _scare(t, near) {
    const x = clamp((near - 0.3) / 0.6);
    if (x <= 0) return;
    const e = { t, low: lerp(0.5, 0.02, x), hold: lerp(2, 8, x) * (0.8 + 0.4 * rnd()), rise: lerp(5, 12, x), gush: 0.35 * x };
    if (this.offline) { this._scares.push(e); return; }
    // The rain surges a moment after the strike, then settles over a while.
    const g = this.rainGush.gain;
    this._hold(g, t + 1);
    g.linearRampToValueAtTime(1 + e.gush, t + 4);
    g.setValueAtTime(1 + e.gush, t + 9);
    g.linearRampToValueAtTime(1, t + 24);
    // Live. If an earlier scare is still playing out, never get louder than it.
    const h = this._hush;
    const low = t < h.until ? Math.min(e.low, h.low) : e.low;
    const end = Math.max(t + 0.5 + e.hold + e.rise, h.until);
    for (const p of [this.hushBed.gain, this.hushEv.gain]) {
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
      else { const v = p.value; p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
      p.linearRampToValueAtTime(low, t + 0.5);
      p.setValueAtTime(low, end - e.rise);
      p.linearRampToValueAtTime(1, end);
    }
    this._hush = { low, until: end };
  }

  // Offline: the hush level at time t, from every scare in the loop. It
  // repeats with the loop, so a hush that starts near the end carries on at
  // the start, and the bed crossfade and wrapped event tails stay consistent.
  _hushAt(t) {
    const L = this.loopLen, tt = ((t % L) + L) % L;
    let v = 1;
    for (const e of this._scares) {
      for (const dt of [tt - e.t, tt - e.t + L]) {
        if (dt < 0) continue;
        if (dt < 0.5) v = Math.min(v, lerp(1, e.low, dt / 0.5));
        else if (dt < 0.5 + e.hold) v = Math.min(v, e.low);
        else if (dt < 0.5 + e.hold + e.rise) v = Math.min(v, lerp(e.low, 1, (dt - 0.5 - e.hold) / e.rise));
      }
    }
    return v;
  }

  // Offline: the rain surge at time t (see _scare), repeating with the loop.
  _gushAt(t) {
    const L = this.loopLen, tt = ((t % L) + L) % L;
    let v = 1;
    for (const e of this._scares) {
      for (const dt of [tt - e.t, tt - e.t + L]) {
        if (dt < 1 || dt > 24) continue;
        const k = dt < 4 ? (dt - 1) / 3 : dt < 9 ? 1 : (24 - dt) / 15;
        v = Math.max(v, 1 + e.gush * k);
      }
    }
    return v;
  }

  _scareLoop() {
    if (!this._scares.length) return;
    const D = this.loopLen + this.tail, n = Math.ceil(D * 10) + 1;
    const curve = new Float32Array(n), gush = new Float32Array(n);
    for (let i = 0; i < n; i++) gush[i] = this._gushAt((i / (n - 1)) * D);
    this.rainGush.gain.setValueCurveAtTime(gush, 0, D);
    for (let i = 0; i < n; i++) curve[i] = this._hushAt((i / (n - 1)) * D);
    this.hushBed.gain.setValueCurveAtTime(curve, 0, D);
    this.hushEv.gain.setValueCurveAtTime(curve, 0, D);
  }

  // -- tinnitus focus --

  // One peaking band on the whole mix, centred on a pitch the user chooses
  // (ideally that of their tinnitus): boosted to mask it better at a lower
  // overall volume, or cut if that region is uncomfortable. Linear, so it is
  // safe in the export graph.
  _applyFocus() {
    const f = this.s.focus;
    this._set(this.focus.frequency, focusHz(f.freq));
    this._set(this.focus.gain, f.on ? (f.amt - 0.5) * 24 : 0);
  }

  // -- public --

  _apply() {
    const s = this.s;
    this._set(this.master.gain, this.offline ? 1 : s.master);
    this._set(this.tone.frequency, 1200 * Math.pow(20000 / 1200, clamp(s.tone)));
    this._applyFocus();
    this._applyShelter();
    this._applyPan();
    for (const k of LAYER_IDS) this[`_apply${k[0].toUpperCase()}${k.slice(1)}`]();
  }

  update(settings) {
    this.s = structuredClone(settings);
    // Rain surface or fire type changed: swap to that variant if it is loaded.
    if (!this.offline) for (const k of ['rain', 'fire']) this._rebuild(k);
    this._apply();
  }

  // Live: has this group of recordings resolved (loaded, or failed)?
  has(group) {
    return group in this.samples;
  }

  // Live: a group of recordings finished loading after construction. `data`
  // is null if the files failed to load. Any layer currently set to use that
  // group is built (or rebuilt) from it.
  attach(group, data) {
    if (this.has(group)) return;
    this.samples[group] = data;
    for (const k of LAYER_IDS) if (groupFor(k, this.s) === group) this._rebuild(k);
  }

  // Live: let go of a group of recordings so their memory can be reclaimed
  // (see Player._unload). A layer playing them is faded out and taken down;
  // rain and waves go back to their synthesised stand-in. Afterwards the
  // group counts as "not loaded yet", so it is loaded again when wanted.
  detach(group) {
    if (!this.samples[group]) return;
    delete this.samples[group];
    const now = this.ctx.currentTime;
    for (const k of UNLOADABLE) {
      const old = this[`_${k}`];
      if (!old || old.group !== group) continue;
      this[`_${k}`] = undefined;
      if (STANDIN.includes(k)) {
        const cap = k[0].toUpperCase() + k.slice(1);
        this._built = false;
        this[`_build${cap}`]();
        this[`_apply${cap}`]();
        this._built = true;
      }
      old.out.gain.cancelScheduledValues(now);
      old.out.gain.setTargetAtTime(0, now, 0.3);
      setTimeout(() => {
        old.unlink?.();
        for (const x of old.srcs ?? []) x.stop();
        old.out.disconnect();
      }, 2500);
    }
  }

  // Build a layer from the recordings its settings now call for, fading it
  // in over whatever was playing before: the synthesised stand-in (rain,
  // waves) or another variant (rain surface, fire type). If those recordings
  // are not loaded yet, or failed, what is playing is left alone.
  _rebuild(layer) {
    const group = groupFor(layer, this.s);
    if (!(group in this.samples)) return;
    const data = this.samples[group], old = this[`_${layer}`];
    if (old && (!data || old.group === group)) return;
    const cap = layer[0].toUpperCase() + layer.slice(1);
    this._built = false; // set the new layer's starting values directly
    this[`_build${cap}`]();
    this[`_apply${cap}`]();
    this._built = true;
    const cur = this[`_${layer}`];
    if (!cur || cur === old) return;
    const now = this.ctx.currentTime;
    if (cur.out) {
      const level = cur.out.gain.value;
      cur.out.gain.value = 0;
      cur.out.gain.setTargetAtTime(level, now, old ? 0.6 : 0.3);
    }
    if (old?.out) {
      old.out.gain.cancelScheduledValues(now);
      old.out.gain.setTargetAtTime(0, now, 0.6);
      setTimeout(() => {
        old.unlink?.();
        for (const x of old.srcs ?? []) x.stop();
        old.out.disconnect();
      }, 5000);
    }
  }

  // Live: call a few times a second to keep automation scheduled ahead.
  tick() {
    const now = this.ctx.currentTime;
    this._schedWind(now + 4);
    this._schedFire(now + 4);
    this._schedInsects(now + 2);
    this._schedThunder(now + 1); // short lookahead so timing changes apply fast
    this._schedEvents('owls', now + 1);
    this._schedEvents('train', now + 1);
  }

  // Offline: schedule the entire render up front.
  scheduleAll() {
    const end = this.loopLen + this.tail;
    this._schedWind(end);
    this._schedFire(end);
    this._schedThunderLoop();
    this._scareLoop(); // after the strikes are known, before the owls are placed
    this._schedInsectsLoop();
    this._schedEventsLoop('owls');
    this._schedEventsLoop('train');
  }
}

// ------------------------------------------------------------ live player --

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Player {
  // onPending(layer, isLoading) is called when a layer's recordings start
  // and finish loading after playback has begun.
  constructor(getSettings, onStrike, onPending) {
    this.getSettings = getSettings;
    this.onStrike = onStrike;
    this.onPending = onPending;
    this.playing = false;
    this.loading = false; // kept for the UI; playback no longer waits for downloads
    this.pending = new Set(); // layers whose recordings are loading
    this.ctx = null;
  }

  // iOS (every browser there is WebKit) treats Web Audio as "ambient" sound
  // and mutes it when the ring/silent switch is on silent. Declaring the
  // page a media player lifts that. Must run inside the Play click.
  _unmuteIos() {
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iOS 16.4+
    } catch { /* older iOS relies on the media element below */ }
    // A silent, looping media element. On older iOS it puts the page into
    // media playback mode, which Web Audio then shares. Everywhere, it is
    // what makes the system treat the page as a player: lock-screen and
    // headphone controls (Media Session, set up in app.js) need one.
    const n = 80000, wav = new DataView(new ArrayBuffer(44 + n)); // 10 s
    const str = (o, s) => { for (let i = 0; i < s.length; i++) wav.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); wav.setUint32(4, 36 + n, true); str(8, 'WAVEfmt ');
    wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, 8000, true); wav.setUint32(28, 8000, true);
    wav.setUint16(32, 1, true); wav.setUint16(34, 8, true);
    str(36, 'data'); wav.setUint32(40, n, true);
    for (let i = 0; i < n; i++) wav.setUint8(44 + i, 128); // 8-bit silence
    const el = new Audio(URL.createObjectURL(new Blob([wav.buffer], { type: 'audio/wav' })));
    el.loop = true;
    el.setAttribute('playsinline', '');
    el.play().catch(() => {});
    this._silent = el;
  }

  // Load recordings for any layer that is switched on and doesn't have them
  // yet, then build that layer. Until then rain and waves
  // play their stand-in and thunder and fire are silent. Returns the loads
  // it started.
  _ensure(settings) {
    const started = [];
    for (const k of SAMPLE_LAYERS) {
      const g = groupFor(k, settings);
      if (!settings[k].on || this.sc.has(g) || this.pending.has(g)) continue;
      this.pending.add(g);
      this.onPending?.(k, true);
      started.push(loadSamples([g], this.ctx).then((r) => {
        this.pending.delete(g);
        this.sc.attach(g, r[g]);
        this.onPending?.(k, false);
      }));
    }
    return started;
  }

  // Create the audio context and graph. Must be called inside a click.
  _init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'playback' });
    this.ctx.resume(); // must be requested inside the click, before any await
    this._unmuteIos();
    // Start at once: nothing waits for a download. Recordings for the
    // layers that are on load now and join in as they arrive (rain and
    // waves play a synthesised stand-in until then). After those, the rest
    // are fetched quietly so switching a layer on later is immediate.
    this.sc = new Soundscape(this.ctx, this.getSettings(), { onStrike: this.onStrike, samples: {} });
    Promise.all(this._ensure(this.getSettings())).then(() => prefetchSamples());
    this.fader = this.ctx.createGain();
    this.fader.gain.value = 0;
    // Safety limiter for live playback only (exports are levelled in
    // export.js). It only catches what would clip: a lower threshold
    // squashes thunder strikes and takes away their impact.
    const lim = this.ctx.createDynamicsCompressor();
    lim.threshold.value = -1.5;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.003;
    lim.release.value = 0.25;
    this.sc.output.connect(this.fader).connect(lim).connect(this.ctx.destination);
  }

  // `rise` is the fade-in time constant in seconds: the default is a quick
  // fade; the wake-up timer passes a long one.
  async play(rise = 0.4) {
    this._init();
    this.playing = true;
    this._silent?.play().catch(() => {});
    await this.ctx.resume();
    const t = this.ctx.currentTime;
    this.fader.gain.cancelScheduledValues(t);
    this.fader.gain.setTargetAtTime(1, t, rise);
    clearInterval(this.timer);
    this.sc.tick();
    this.timer = setInterval(() => { this.sc.tick(); this._unload(); }, 400);
  }

  // A quiet steady tone at the tinnitus focus pitch, to help set that slider
  // by ear. Bypasses the mix. Call inside a click.
  testTone(on) {
    if (on) {
      this._init();
      this.ctx.resume();
      if (this._tone) return;
      const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
      osc.frequency.value = focusHz(this.getSettings().focus.freq);
      g.gain.value = 0;
      g.gain.setTargetAtTime(0.02 * this.getSettings().master, this.ctx.currentTime, 0.05);
      osc.connect(g).connect(this.ctx.destination);
      osc.start();
      this._tone = { osc, g };
    } else if (this._tone) {
      const { osc, g } = this._tone;
      this._tone = null;
      g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      osc.stop(this.ctx.currentTime + 0.4);
      if (!this.playing) setTimeout(() => { if (!this.playing && !this._tone) this.ctx.suspend(); }, 450);
    }
  }

  async pause(fade = 0.25) {
    if (!this.playing) return;
    this.playing = false;
    const t = this.ctx.currentTime;
    this.fader.gain.cancelScheduledValues(t);
    this.fader.gain.setTargetAtTime(0, t, fade / 4);
    await sleep(fade * 1000 + 50);
    if (this.playing) return; // resumed during the fade
    clearInterval(this.timer);
    this._silent?.pause();
    if (!this._tone) await this.ctx.suspend();
  }

  // iOS stops the audio when the page is backgrounded, a call comes in or
  // the screen locks, and doesn't restart it by itself. Call this when the
  // page becomes visible again.
  recover() {
    if (this.playing && this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  update(settings) {
    if (!this.sc) return;
    this._tone?.osc.frequency.setTargetAtTime(focusHz(settings.focus.freq), this.ctx.currentTime, 0.03);
    this.sc.update(settings);
    this._ensure(settings);
  }

  // Decoded recordings are large (about 20 MB for each minute-long file),
  // and a phone will close a page that holds too many. Once the total goes
  // over MEM_BUDGET, recordings whose layer has been off for a while are
  // let go, longest-unused first. Nothing that is playing is ever dropped.
  // They load again (from the device's cache) if the layer comes back on.
  _unload() {
    const s = this.getSettings(), now = performance.now(), sc = this.sc;
    this._used ??= {};
    for (const k of SAMPLE_LAYERS) if (s[k].on) this._used[groupFor(k, s)] = now;
    const sizes = Object.entries(sc.samples).map(([g, d]) => [g, sampleBytes(d)]);
    let total = sizes.reduce((a, [, b]) => a + b, 0);
    if (total <= MEM_BUDGET) return;
    const idle = sizes
      .filter(([g, b]) => b && UNLOAD_GROUPS.includes(g) && now - (this._used[g] ?? 0) > UNLOAD_AFTER)
      .sort((a, b) => (this._used[a[0]] ?? 0) - (this._used[b[0]] ?? 0));
    for (const [g, b] of idle) {
      if (total <= MEM_BUDGET) break;
      sc.detach(g);
      dropSamples(g);
      total -= b;
    }
  }

  strikeNow() {
    if (this.playing) this.sc.strike();
  }
}
