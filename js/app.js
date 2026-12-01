// UI: settings state, persistence, controls, export button.
// All sound lives in engine.js / export.js; this file only edits `state`
// (same shape as DEFAULT_SETTINGS) and hands it to the Player.

import { DEFAULT_SETTINGS, Player } from './engine.js';
import { renderLoop, encodeWav } from './export.js';

const STORE_KEY = 'hush.settings.v1';

// Drives the layer cards. Each control key is a 0..1 value in state[layer.id].
const LAYERS = [
  { id: 'rain', name: 'Rain', icon: '🌧️', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'intensity', label: 'Intensity', lo: 'Drizzle', hi: 'Downpour' },
  ] },
  { id: 'thunder', name: 'Thunder', icon: '⛈️', action: 'Strike now', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'freq', label: 'Strike timing', lo: 'Rare', hi: 'Constant' },
    { k: 'dist', label: 'Distance', lo: 'Overhead', hi: 'Far away' },
  ] },
  { id: 'wind', name: 'Wind', icon: '🍃', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'harsh', label: 'Harshness', lo: 'Breeze', hi: 'Howling' },
    { k: 'gust', label: 'Gust speed', lo: 'Slow swells', hi: 'Restless' },
  ] },
  { id: 'fire', name: 'Fire', icon: '🔥', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'crackle', label: 'Crackle', lo: 'Glowing embers', hi: 'Snapping logs' },
  ] },
  { id: 'insects', name: 'Insects', icon: '🦗', controls: [
    { k: 'vol', label: 'Volume' },
    { k: 'density', label: 'Density', lo: 'One cricket', hi: 'Full chorus' },
    { k: 'pitch', label: 'Pitch', lo: 'Lower / slower', hi: 'Higher / faster' },
  ] },
];

// Presets override layer settings only; master volume and tone are kept.
const PRESETS = {
  'Thunderstorm': {
    rain: { on: true, vol: 0.75, intensity: 0.7 }, wind: { on: true, vol: 0.5, harsh: 0.45, gust: 0.5 },
    thunder: { on: true, vol: 0.75, freq: 0.55, dist: 0.4 }, fire: { on: false }, insects: { on: false },
  },
  'Gentle rain': {
    rain: { on: true, vol: 0.7, intensity: 0.25 }, wind: { on: true, vol: 0.25, harsh: 0.1, gust: 0.2 },
    thunder: { on: false }, fire: { on: false }, insects: { on: false },
  },
  'Distant storm by the fire': {
    rain: { on: true, vol: 0.4, intensity: 0.4 }, wind: { on: false },
    thunder: { on: true, vol: 0.6, freq: 0.35, dist: 0.9 }, fire: { on: true, vol: 0.7, crackle: 0.55 },
    insects: { on: false },
  },
  'Campfire night': {
    rain: { on: false }, wind: { on: true, vol: 0.2, harsh: 0.1, gust: 0.2 }, thunder: { on: false },
    fire: { on: true, vol: 0.7, crackle: 0.6 }, insects: { on: true, vol: 0.45, density: 0.5, pitch: 0.5 },
  },
  'Summer night': {
    rain: { on: false }, wind: { on: true, vol: 0.2, harsh: 0.05, gust: 0.15 }, thunder: { on: false },
    fire: { on: false }, insects: { on: true, vol: 0.6, density: 0.8, pitch: 0.5 },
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

const player = new Player(() => state, onStrike);

function changed() {
  player.update(state);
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
        <input type="range" min="0" max="100" data-k="${c.k}">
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
    for (const [k, v] of Object.entries(PRESETS[name])) Object.assign(state[k], v);
    render();
    changed();
  });
  presetsEl.append(b);
}

// Push state into the DOM.
function render() {
  for (const input of document.querySelectorAll('[data-top]')) {
    input.value = Math.round(state[input.dataset.top] * 100);
  }
  for (const card of layersEl.children) {
    const s = state[card.dataset.layer];
    card.classList.toggle('off', !s.on);
    for (const input of card.querySelectorAll('[data-k]')) {
      if (input.type === 'checkbox') input.checked = s.on;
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
  } else if (t.dataset.k) {
    const id = t.closest('.card').dataset.layer;
    state[id][t.dataset.k] = t.type === 'checkbox' ? t.checked : t.value / 100;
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
}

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

// Brief glow on the thunder card when a strike is heard.
function onStrike(time, near) {
  if (near < 0.15) return;
  const card = document.querySelector('[data-layer="thunder"]');
  const delay = Math.max(0, (time - player.ctx.currentTime) * 1000);
  setTimeout(() => {
    card.classList.add('flash');
    setTimeout(() => card.classList.remove('flash'), 120);
  }, delay);
}

// Sleep timer: fade out over 20 s, then pause.
let sleepTimer;
$('#sleep').addEventListener('change', (e) => {
  clearTimeout(sleepTimer);
  const minutes = Number(e.target.value);
  if (!minutes) return;
  sleepTimer = setTimeout(async () => {
    e.target.value = '0';
    await player.pause(20);
    syncPlayUi();
  }, minutes * 60000);
});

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
syncPlayUi();
