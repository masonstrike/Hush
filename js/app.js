// UI: settings state, persistence, controls, export button.
// All sound lives in engine.js / export.js; this file only edits `state`
// (same shape as DEFAULT_SETTINGS) and hands it to the Player.

import { DEFAULT_SETTINGS, Player, focusHz } from './engine.js';
import { renderLoop, encodeWav } from './export.js';

const STORE_KEY = 'hush.settings.v1';
const MIXES_KEY = 'hush.mixes.v1';
const WAKE_KEY = 'hush.wake';
const SLEEP_KEY = 'hush.sleep';

// Drives the layer cards. Each control key is a 0..1 value in state[layer.id],
// except controls with `options`, which are a choice stored as a string.
const LAYERS = [
  { id: 'rain', name: 'Rain', icon: '🌧️', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'intensity', label: 'Intensity', lo: 'Drizzle', hi: 'Downpour' },
    { k: 'surface', label: 'Heard from', options: [['open', 'Out in the open'], ['roof', 'Under a roof'], ['tent', 'Inside a tent']] },
  ] },
  { id: 'thunder', name: 'Thunder', icon: '⛈️', action: 'Strike now', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'freq', label: 'Strike timing', lo: 'Rare', hi: 'Constant' },
    { k: 'dist', label: 'Distance', lo: 'Overhead', hi: 'Far away' },
    { k: 'roll', label: 'Comes and goes', lo: 'Steady', hi: 'Long quiet spells' },
  ] },
  { id: 'wind', name: 'Wind', icon: '🍃', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'harsh', label: 'Harshness', lo: 'Breeze', hi: 'Howling' },
    { k: 'gust', label: 'Gust speed', lo: 'Slow swells', hi: 'Restless' },
  ] },
  { id: 'fire', name: 'Fire', icon: '🔥', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'crackle', label: 'Crackle', lo: 'Glowing embers', hi: 'Snapping logs' },
    { k: 'kind', label: 'Type', options: [['hearth', 'Fireplace'], ['camp', 'Campfire']] },
  ] },
  { id: 'waves', name: 'Waves', icon: '🌊', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'surf', label: 'Surf', lo: 'Gentle lapping', hi: 'Heavy surf' },
  ] },
  { id: 'insects', name: 'Insects', icon: '🦗', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'density', label: 'Density', lo: 'One cricket', hi: 'Full chorus' },
    { k: 'pitch', label: 'Pitch', lo: 'Lower / slower', hi: 'Higher / faster' },
  ] },
  { id: 'stream', name: 'Stream', icon: '🏞️', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'flow', label: 'Flow', lo: 'Trickling brook', hi: 'Rushing river' },
  ] },
  { id: 'frogs', name: 'Frogs', icon: '🐸', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'dist', label: 'Distance', lo: 'At the water\'s edge', hi: 'Across the pond' },
  ] },
  { id: 'owls', name: 'Owls', icon: '🦉', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'freq', label: 'How often', lo: 'Now and then', hi: 'Often' },
    { k: 'dist', label: 'Distance', lo: 'Nearby', hi: 'Far off' },
  ] },
  { id: 'train', name: 'Passing train', icon: '🚂', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'freq', label: 'How often', lo: 'Rarely', hi: 'Often' },
    { k: 'dist', label: 'Distance', lo: 'Nearer', hi: 'Far off' },
  ] },
];

// A preset that doesn't name a rain surface, fire type or thunder spells gets these.
const VARIANT_DEFAULTS = { rain: { surface: 'open' }, fire: { kind: 'hearth' }, thunder: { roll: 0 } };

// Presets list only the layers they use; every other layer is switched off
// (keeping its slider positions). Master volume and tone are left alone.
const PRESETS = {
  // storms
  'Close storm': {
    rain: { vol: 0.8, intensity: 0.8 }, wind: { vol: 0.55, harsh: 0.55, gust: 0.6 },
    thunder: { vol: 0.75, freq: 0.6, dist: 0.1 },
  },
  'Thunderstorm': {
    rain: { vol: 0.75, intensity: 0.7 }, wind: { vol: 0.5, harsh: 0.45, gust: 0.5 },
    thunder: { vol: 0.75, freq: 0.55, dist: 0.4 },
  },
  'Storm rolling in': {
    rain: { vol: 0.35, intensity: 0.2 }, wind: { vol: 0.5, harsh: 0.4, gust: 0.55 },
    thunder: { vol: 0.65, freq: 0.45, dist: 0.6, roll: 0.5 },
  },
  'Dry thunder': {
    wind: { vol: 0.35, harsh: 0.25, gust: 0.35 }, thunder: { vol: 0.7, freq: 0.5, dist: 0.6 },
    insects: { vol: 0.3, density: 0.4, pitch: 0.45 },
  },
  // rain
  'Gentle rain': {
    rain: { vol: 0.7, intensity: 0.25 }, wind: { vol: 0.25, harsh: 0.1, gust: 0.2 },
  },
  'Downpour': {
    rain: { vol: 0.85, intensity: 1 }, wind: { vol: 0.3, harsh: 0.3, gust: 0.4 },
  },
  'Rain on a summer night': {
    rain: { vol: 0.55, intensity: 0.2 }, insects: { vol: 0.4, density: 0.6, pitch: 0.5 },
  },
  'Windy night': {
    wind: { vol: 0.7, harsh: 0.65, gust: 0.5 }, rain: { vol: 0.25, intensity: 0.15 },
  },
  // fire
  'Distant storm by the fire': {
    rain: { vol: 0.4, intensity: 0.4 }, thunder: { vol: 0.6, freq: 0.35, dist: 0.9 },
    fire: { vol: 0.7, crackle: 0.55 },
  },
  'Rainy night by the fire': {
    rain: { vol: 0.5, intensity: 0.35 }, fire: { vol: 0.75, crackle: 0.5 },
  },
  'Campfire night': {
    wind: { vol: 0.2, harsh: 0.1, gust: 0.2 }, fire: { vol: 0.7, crackle: 0.6 },
    insects: { vol: 0.45, density: 0.5, pitch: 0.5 },
  },
  // sea
  'Fire on the beach': {
    waves: { vol: 0.6, surf: 0.25 }, fire: { vol: 0.7, crackle: 0.6 },
    wind: { vol: 0.2, harsh: 0.1, gust: 0.25 },
  },
  'Calm shore': {
    waves: { vol: 0.7, surf: 0.1 }, wind: { vol: 0.15, harsh: 0.05, gust: 0.15 },
  },
  'Ocean at night': {
    waves: { vol: 0.65, surf: 0.4 }, insects: { vol: 0.35, density: 0.5, pitch: 0.45 },
  },
  'Storm at sea': {
    waves: { vol: 0.8, surf: 1 }, rain: { vol: 0.6, intensity: 0.7 },
    wind: { vol: 0.65, harsh: 0.75, gust: 0.7 }, thunder: { vol: 0.7, freq: 0.5, dist: 0.35 },
  },
  // under cover
  'Rain on the roof': {
    rain: { vol: 0.75, intensity: 0.55, surface: 'roof' }, wind: { vol: 0.25, harsh: 0.2, gust: 0.3 },
    thunder: { vol: 0.5, freq: 0.3, dist: 0.85 },
  },
  'Storm in a tent': {
    rain: { vol: 0.75, intensity: 0.7, surface: 'tent' }, wind: { vol: 0.5, harsh: 0.45, gust: 0.6 },
    thunder: { vol: 0.65, freq: 0.45, dist: 0.5 },
  },
  'Night train in the rain': {
    rain: { vol: 0.6, intensity: 0.4, surface: 'roof' }, train: { vol: 0.55, freq: 0.45, dist: 0.65 },
    wind: { vol: 0.2, harsh: 0.15, gust: 0.25 },
  },
  // night
  'Summer night': {
    wind: { vol: 0.2, harsh: 0.05, gust: 0.15 }, insects: { vol: 0.6, density: 0.8, pitch: 0.5 },
  },
  'Pond at night': {
    frogs: { vol: 0.55, dist: 0.35 }, insects: { vol: 0.35, density: 0.6, pitch: 0.5 },
    owls: { vol: 0.5, freq: 0.4, dist: 0.6 },
  },
  'Forest stream': {
    stream: { vol: 0.65, flow: 0.25 }, wind: { vol: 0.2, harsh: 0.1, gust: 0.25 },
    owls: { vol: 0.4, freq: 0.3, dist: 0.7 },
  },
  'Camp by the river': {
    stream: { vol: 0.5, flow: 0.55 }, fire: { vol: 0.7, crackle: 0.6, kind: 'camp' },
    insects: { vol: 0.35, density: 0.5, pitch: 0.5 }, owls: { vol: 0.4, freq: 0.3, dist: 0.6 },
  },
};

const $ = (sel) => document.querySelector(sel);

function loadState() {
  const state = structuredClone(DEFAULT_SETTINGS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    for (const [k, v] of Object.entries(saved)) {
      if (!(k in state)) continue;
      if (typeof state[k] === 'object') Object.assign(state[k], v);
      else state[k] = v;
    }
  } catch { /* corrupt or unavailable storage: use defaults */ }
  return state;
}

let state = loadState();
let saveTimer;

const player = new Player(() => state, onStrike, (layer, isLoading) => {
  // Mark a layer's card while its recordings download.
  document.querySelector(`.card[data-layer="${layer}"]`)?.classList.toggle('loading', isLoading);
});

function changed() {
  player.update(state);
  syncMedia();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  }, 300);
}

// ------------------------------------------------------------------- build --

const layersEl = $('#layers');
for (const layer of LAYERS) {
  const el = document.createElement('section');
  el.className = 'card';
  el.dataset.layer = layer.id;
  el.innerHTML = `
    <header>
      <span class="icon" aria-hidden="true">${layer.icon}</span>
      <h2>${layer.name}</h2>
      <label class="switch"><input type="checkbox" data-k="on" aria-label="${layer.name} on/off"><span></span></label>
    </header>
    ${layer.controls.map((c) => `
      <label class="ctl">
        <span class="ctl-name">${c.label}</span>
        ${c.options
          ? `<select data-k="${c.k}">${c.options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`
          : `<input type="range" min="0" max="100" data-k="${c.k}">`}
        ${c.lo ? `<span class="ends"><i>${c.lo}</i><i>${c.hi}</i></span>` : ''}
      </label>`).join('')}
    ${layer.action ? `<button class="card-action" data-action="${layer.id}" disabled>${layer.action}</button>` : ''}`;
  layersEl.append(el);
}

const presetsEl = $('#presets');
for (const name of Object.keys(PRESETS)) {
  const b = document.createElement('button');
  b.textContent = name;
  b.addEventListener('click', () => {
    for (const { id } of LAYERS) {
      const p = PRESETS[name][id];
      state[id].on = !!p;
      if (p) Object.assign(state[id], VARIANT_DEFAULTS[id], p);
    }
    render();
    changed();
  });
  presetsEl.append(b);
}

// ------------------------------------------------------------- your mixes --

// A mix is the layer settings only (not master volume, tone or focus).
const snapshot = () => Object.fromEntries(LAYERS.map(({ id }) => [id, Object.fromEntries(
  Object.entries(state[id]).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]))]));

// Apply a mix from storage or a link. Only known layers and keys of the
// right type are taken, so a stale or hand-edited mix can't break the state.
function applyMix(mix) {
  if (!mix || typeof mix !== 'object') return false;
  for (const { id } of LAYERS) {
    const m = mix[id];
    if (!m || typeof m !== 'object') { state[id].on = false; continue; }
    for (const [k, v] of Object.entries(m)) {
      if (!(k in state[id]) || typeof v !== typeof state[id][k]) continue;
      state[id][k] = typeof v === 'number' ? Math.min(1, Math.max(0, v)) : v;
    }
  }
  render();
  changed();
  return true;
}

let mixes = {};
try { mixes = JSON.parse(localStorage.getItem(MIXES_KEY) || '{}') || {}; } catch { /* none */ }
const storeMixes = () => { try { localStorage.setItem(MIXES_KEY, JSON.stringify(mixes)); } catch { /* ignore */ } };

const mixesEl = $('#mixes');
function renderMixes() {
  mixesEl.replaceChildren();
  for (const name of Object.keys(mixes)) {
    const pill = document.createElement('span');
    pill.className = 'mix';
    const use = document.createElement('button');
    use.textContent = name;
    use.addEventListener('click', () => applyMix(mixes[name]));
    const del = document.createElement('button');
    del.textContent = '×';
    del.className = 'mix-del';
    del.setAttribute('aria-label', `Delete ${name}`);
    del.addEventListener('click', () => {
      if (!confirm(`Delete your mix "${name}"?`)) return;
      delete mixes[name];
      storeMixes();
      renderMixes();
    });
    pill.append(use, del);
    mixesEl.append(pill);
  }
}

const mixNote = (msg) => {
  const el = $('#mix-status');
  el.textContent = msg;
  clearTimeout(mixNote.t);
  mixNote.t = setTimeout(() => { el.textContent = ''; }, 4000);
};

$('#mix-save').addEventListener('click', () => {
  const name = (prompt('Name this mix:') || '').trim().slice(0, 40);
  if (!name) return;
  if (name in mixes && !confirm(`Replace your mix "${name}"?`)) return;
  mixes[name] = snapshot();
  storeMixes();
  renderMixes();
  mixNote(`Saved "${name}".`);
});

// Share link: the mix, base64url-encoded in the address after #mix=.
$('#mix-share').addEventListener('click', async () => {
  const code = btoa(JSON.stringify(snapshot())).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = `${location.origin}${location.pathname}#mix=${code}`;
  try {
    await navigator.clipboard.writeText(url);
    mixNote('Link copied. Opening it on any device loads this mix.');
  } catch {
    prompt('Copy this link:', url);
  }
});

function loadMixFromLink() {
  const m = location.hash.match(/^#mix=([\w-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    if (applyMix(JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))))) mixNote('Loaded the mix from the link.');
  } catch { mixNote('That link did not contain a mix.'); }
}

// Push state into the DOM.
function render() {
  for (const input of document.querySelectorAll('[data-top]')) {
    input.value = Math.round(state[input.dataset.top] * 100);
  }
  for (const input of document.querySelectorAll('[data-focus]')) {
    if (input.type === 'checkbox') input.checked = state.focus.on;
    else input.value = state.focus[input.dataset.focus] * 100;
  }
  const hz = focusHz(state.focus.freq);
  $('#focus-hz').textContent = hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`;
  $('#focus').classList.toggle('off', !state.focus.on);
  for (const card of layersEl.children) {
    const s = state[card.dataset.layer];
    card.classList.toggle('off', !s.on);
    for (const input of card.querySelectorAll('[data-k]')) {
      if (input.type === 'checkbox') input.checked = s.on;
      else if (input.tagName === 'SELECT') input.value = s[input.dataset.k];
      else input.value = Math.round(s[input.dataset.k] * 100);
    }
  }
  $('#download').disabled = exporting || !LAYERS.some((l) => state[l.id].on);
}

// ------------------------------------------------------------------ events --

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.top) {
    state[t.dataset.top] = t.value / 100;
  } else if (t.dataset.focus) {
    state.focus[t.dataset.focus] = t.type === 'checkbox' ? t.checked : t.value / 100;
    render();
  } else if (t.dataset.k) {
    const id = t.closest('.card').dataset.layer;
    state[id][t.dataset.k] = t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' ? t.value : t.value / 100;
    if (t.type === 'checkbox') render();
  } else {
    return;
  }
  changed();
});

const playBtn = $('#play');
const strikeBtn = document.querySelector('[data-action="thunder"]');

function syncPlayUi() {
  playBtn.textContent = player.loading ? 'Loading…' : player.playing ? 'Pause' : 'Play';
  playBtn.disabled = player.loading;
  playBtn.setAttribute('aria-pressed', String(player.playing));
  strikeBtn.disabled = !player.playing || player.loading;
  syncMedia();
}

// Lock-screen, notification and headphone controls (Media Session).
function syncMedia() {
  const ms = navigator.mediaSession;
  if (!ms || !window.MediaMetadata) return;
  const on = LAYERS.filter((l) => state[l.id].on).map((l) => l.name);
  ms.metadata = new MediaMetadata({
    title: 'Hush',
    artist: on.length ? on.join(', ') : 'Soundscape',
    artwork: [192, 512].map((n) => ({ src: `icons/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })),
  });
  ms.playbackState = player.playing ? 'playing' : 'paused';
}
if (navigator.mediaSession) {
  const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ } };
  set('play', () => { if (!player.playing) togglePlay(); });
  set('pause', () => { if (player.playing) togglePlay(); });
  set('stop', () => { if (player.playing) togglePlay(); });
}

// Tinnitus focus: a steady tone at the chosen pitch, for matching by ear.
const toneBtn = $('#focus-tone');
toneBtn.addEventListener('click', () => {
  const on = toneBtn.getAttribute('aria-pressed') !== 'true';
  player.testTone(on);
  toneBtn.setAttribute('aria-pressed', String(on));
  toneBtn.textContent = on ? 'Stop tone' : 'Play tone';
});

async function togglePlay() {
  const p = player.playing ? player.pause() : player.play();
  syncPlayUi();
  await p;
  syncPlayUi();
}

playBtn.addEventListener('click', togglePlay);
strikeBtn.addEventListener('click', () => player.strikeNow());

document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('button, input, select')) {
    e.preventDefault();
    togglePlay();
  }
});

// Called by the engine when a strike is scheduled: flash when it is heard.
function onStrike(time, near) {
  const delay = Math.max(0, (time - player.ctx.currentTime) * 1000);
  setTimeout(() => {
    if (night.active) {
      night.strike(near);
    } else if (near >= 0.15) {
      const card = document.querySelector('[data-layer="thunder"]');
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 120);
    }
  }, delay);
}

// ------------------------------------------------------------ night screen --

// A black full-screen layer for sleeping: it glows and flickers with the
// fire and flashes with thunder. Opt-in only. Flashes are kept to at most
// two per strike (well under three a second) and are dimmed when the system
// asks for reduced motion.
const night = {
  active: false,
  el: $('#night'),
  fireEl: document.querySelector('.night-fire'),
  flashEl: document.querySelector('.night-flash'),
  hintEl: document.querySelector('.night-hint'),
  themeEl: document.querySelector('meta[name="theme-color"]'),
  themeDefault: document.querySelector('meta[name="theme-color"]').content,
  flash: 0, // current lightning brightness, 0..1
  flick: 0.5, // current fire flicker, 0..1
  flickTarget: 0.5,
  flickUntil: 0,
  last: 0,
  wakeLock: null,
  calm: window.matchMedia('(prefers-reduced-motion: reduce)').matches,

  async open() {
    this.active = true;
    this.el.hidden = false;
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    document.documentElement.classList.add('night-on'); // stops the page scrolling behind
    this.themeEl.content = '#000000'; // black browser bars where they can't be hidden
    this.hintEl.textContent = 'Tap anywhere to return';
    this.hintEl.style.animationDelay = '';
    this.lock();

    // Full screen on the night layer itself, so it fills the display on any
    // device that allows it. iPhones don't: there the only way to lose the
    // browser bars is to run the site from the Home Screen.
    const el = this.el;
    const standalone = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches
      || navigator.standalone === true;
    try {
      if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      else if (!standalone) {
        this.hintEl.textContent = 'Tap anywhere to return. For a true full screen, add this site to your Home Screen.';
        this.hintEl.style.animationDelay = '8s'; // longer to read
      }
    } catch { /* refused: the layer still covers the whole page */ }
  },

  close() {
    if (!this.active) return;
    this.active = false;
    this.el.hidden = true;
    this.flash = 0;
    document.documentElement.classList.remove('night-on');
    this.themeEl.content = this.themeDefault;
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
  },

  // Keep the screen from sleeping while the night screen is showing.
  async lock() {
    try {
      this.wakeLock = await navigator.wakeLock?.request('screen');
    } catch { /* denied or unsupported: the screen may dim on its own */ }
  },

  strike(near) {
    const level = (0.12 + 0.88 * Math.pow(near, 1.5)) * (this.calm ? 0.3 : 1);
    this.flash = Math.max(this.flash, level);
    if (near > 0.5 && !this.calm) {
      setTimeout(() => { this.flash = Math.max(this.flash, level * 0.6); }, 140 + Math.random() * 80);
    }
  },

  frame(t) {
    if (!this.active) return;
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;

    // fire: wander between random brightness targets
    const fire = state.fire;
    let glow = 0;
    if (player.playing && fire.on) {
      if (t > this.flickUntil) {
        this.flickTarget = Math.random();
        this.flickUntil = t + 60 + Math.random() * 180;
      }
      this.flick += (this.flickTarget - this.flick) * Math.min(1, dt * 12);
      const depth = this.calm ? 0.15 : 0.45;
      glow = (0.2 + 0.6 * fire.vol) * (1 - depth + depth * this.flick);
    }
    this.fireEl.style.opacity = glow.toFixed(3);

    // lightning: instant on, quick fade
    this.flash *= Math.exp(-dt / 0.16);
    this.flashEl.style.opacity = (this.flash < 0.004 ? 0 : this.flash).toFixed(3);

    requestAnimationFrame((n) => this.frame(n));
  },
};

$('#night-btn').addEventListener('click', () => night.open());
night.el.addEventListener('click', () => night.close());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') night.close(); });
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) night.close(); });
document.addEventListener('webkitfullscreenchange', () => { if (!document.webkitFullscreenElement) night.close(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') player.recover();
  // The browser drops the wake lock when the page is hidden; take it again.
  if (night.active && document.visibilityState === 'visible') night.lock();
});

// Sleep timer: the chosen length is remembered, and the countdown starts
// afresh every time the sound starts (or the length is changed while it
// plays). When it runs out the sound fades out over 20 s and pauses; the
// setting stays as it was for next time. It goes by the clock rather than
// one long timeout, so it is still on time after a spell in the background.
// Sound started by the wake-up timer is not put back to sleep.
const sleepEl = $('#sleep'), sleepNote = $('#sleep-note');
let sleepAt = null, sleepWas = false, wakeStart = false;
try {
  const v = localStorage.getItem(SLEEP_KEY);
  if ([...sleepEl.options].some((o) => o.value === v)) sleepEl.value = v;
} catch { /* ignore */ }
const sleepArm = () => {
  const minutes = Number(sleepEl.value);
  sleepAt = minutes && player.playing && !wakeStart ? Date.now() + minutes * 60000 : null;
};
sleepEl.addEventListener('change', () => {
  try { localStorage.setItem(SLEEP_KEY, sleepEl.value); } catch { /* ignore */ }
  wakeStart = false;
  sleepArm();
  sleepShow();
});
function sleepShow() {
  const left = sleepAt === null ? 0 : Math.max(0, sleepAt - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor(left / 1000) % 60;
  sleepNote.textContent = sleepAt === null ? (Number(sleepEl.value) ? 'Starts when you press Play' : '')
    : `Stops in ${m >= 60 ? `${Math.floor(m / 60)} h ` : ''}${m % 60}:${String(s).padStart(2, '0')}`;
}
setInterval(() => {
  if (player.playing !== sleepWas) {
    sleepWas = player.playing;
    if (!player.playing) wakeStart = false;
    sleepArm();
  } else if (sleepAt !== null && Date.now() >= sleepAt) {
    sleepAt = null;
    sleepWas = false;
    player.pause(20).then(syncPlayUi);
    syncPlayUi();
  }
  sleepShow();
}, 500);
sleepShow();

// Wake-up: at the chosen time, fade the sound back in over a few minutes.
// Only possible if sound has already been played in this visit (browsers
// don't let a page start audio by itself) and the page is still open and
// awake, which the night screen takes care of.
const wakeEl = $('#wake');
try { wakeEl.value = localStorage.getItem(WAKE_KEY) || ''; } catch { /* ignore */ }
wakeEl.addEventListener('change', () => {
  try { localStorage.setItem(WAKE_KEY, wakeEl.value); } catch { /* ignore */ }
});
let wokeOn = '';
setInterval(() => {
  if (!wakeEl.value || !player.ctx || player.playing) return;
  const d = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (hm !== wakeEl.value || wokeOn === d.toDateString()) return;
  wokeOn = d.toDateString();
  wakeStart = true;
  const p = player.play(60); // time constant: most of the way up in about three minutes
  syncPlayUi();
  p.then(syncPlayUi);
}, 15000);

// ------------------------------------------------------------------ export --

let exporting = false;
const statusEl = $('#export-status');

function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', isError);
}

$('#download').addEventListener('click', async () => {
  const seconds = Number($('#loop-len').value);
  const snapshot = structuredClone(state);
  exporting = true;
  render();
  setStatus('Rendering… this can take up to a minute for long loops.');
  try {
    // Let the status paint before the (briefly blocking) setup work.
    await new Promise((r) => setTimeout(r, 50));
    const blob = encodeWav(await renderLoop(snapshot, seconds));
    const names = LAYERS.filter((l) => snapshot[l.id].on).map((l) => l.id).join('-');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `hush-${names}-${seconds / 60}min-loop.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    setStatus(`Done: ${a.download} (${(blob.size / 1048576).toFixed(1)} MB). Set your player to repeat one track.`);
  } catch (err) {
    console.error(err);
    setStatus(`Export failed: ${err.message}. Try a shorter loop.`, true);
  } finally {
    exporting = false;
    render();
  }
});

render();
renderMixes();
loadMixFromLink();
syncPlayUi();

// Keep the site and its recordings on the device (see sw.js): recordings
// download once, and the site works offline. Not on a local dev server,
// where stored copies would get in the way, unless the address has ?sw.
if ('serviceWorker' in navigator) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!local || new URLSearchParams(location.search).has('sw')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
