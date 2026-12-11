// The scene page: a map seen from above. Where the listener stands decides
// what they hear. This file only turns a position (and the weather sliders)
// into ordinary layer settings, plus a `pan` per layer and a `shelter`; the
// sound itself is the same Soundscape the mixer uses.
//
// The map is 1000 x 1000 units, north up, and the listener always faces
// north, so west on the map is the left ear.

import { DEFAULT_SETTINGS, Player } from './engine.js';

const MIXER_KEY = 'hush.settings.v1'; // the mixer's settings: tone and focus are shared
const SCENE_KEY = 'hush.scene.v1';
const SPEED = 240; // map units per second when walking to a tapped spot

// Where things are. Keep in step with the drawing in scene.html.
const TRACK_Y = 70;
const WOODS = { x: 220, y: 330, r: 215 };
const MEADOW = { x: 770, y: 300, rx: 175, ry: 135 };
const POND = { x: 250, y: 700, r: 75 };
const CABIN = { x0: 300, y0: 440, x1: 440, y1: 540 };
const HEARTH = { x: 320, y: 490 };
const CAMP = { x: 800, y: 600 };
const TENT = { x0: 832, y0: 528, x1: 896, y1: 584 };
const SHORE_Y = 862;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
// Loudness against distance: 1 at the source, a quarter at twice `ref`.
const fall = (d, ref) => 1 / (1 + (d / ref) ** 2);
// Trim the far end of the curve to nothing, so a layer can be switched off
// (and its recordings left unloaded) when its source is out of earshot.
const cut = (g) => Math.max(0, (g - 0.04) / 0.96);
// Left/right placement of something dx to the east and dy to the south.
// `size` keeps the image central when the listener is on top of the source.
const panTo = (dx, dy, size) => 0.85 * dx / Math.hypot(dx, dy, size);
const inside = (p, r) => p.x > r.x0 && p.x < r.x1 && p.y > r.y0 && p.y < r.y1;

const map = document.getElementById('map');
const you = document.getElementById('you');
const whereEl = document.getElementById('where');
const playBtn = document.getElementById('play');

// The stream as a run of points, read from its drawn path.
const streamPath = document.getElementById('stream');
const STREAM = Array.from({ length: 60 }, (_, i) => {
  const p = streamPath.getPointAtLength((i / 59) * streamPath.getTotalLength());
  return { x: p.x, y: p.y };
});

// ---------------------------------------------------------------- state --

const scene = { x: 480, y: 500, master: 0.8, rain: 0.4, wind: 0.3, thunder: 0.3 };
let savedRoute = null, savedTravel = 'loop:300';
try {
  const mixer = JSON.parse(localStorage.getItem(MIXER_KEY) || '{}');
  if (typeof mixer.master === 'number') scene.master = mixer.master;
  const saved = JSON.parse(localStorage.getItem(SCENE_KEY) || '{}');
  for (const k of Object.keys(scene)) if (Number.isFinite(saved[k])) scene[k] = saved[k];
  if (Array.isArray(saved.route)) savedRoute = saved.route;
  if (typeof saved.travel === 'string') savedTravel = saved.travel;
} catch { /* defaults */ }
scene.x = clamp(scene.x, 0, 1000);
scene.y = clamp(scene.y, 0, 1000);

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const all = { ...scene, travel: travelEl.value, route: route ? route.raw.map(([x, y]) => [Math.round(x), Math.round(y)]) : null };
    try { localStorage.setItem(SCENE_KEY, JSON.stringify(all)); } catch { /* ignore */ }
  }, 400);
}

// Tone and tinnitus focus as set in the mixer.
function mixerSettings() {
  const out = { tone: DEFAULT_SETTINGS.tone, focus: { ...DEFAULT_SETTINGS.focus } };
  try {
    const m = JSON.parse(localStorage.getItem(MIXER_KEY) || '{}');
    if (typeof m.tone === 'number') out.tone = m.tone;
    if (m.focus && typeof m.focus === 'object') Object.assign(out.focus, m.focus);
  } catch { /* defaults */ }
  return out;
}
const shared = mixerSettings();

// ------------------------------------------------- position -> settings --

let heard = {}; // how audible each labelled place is (0..1), for the labels

function settingsAt(p) {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.master = scene.master;
  s.tone = shared.tone;
  s.focus = shared.focus;

  const inCabin = inside(p, CABIN), inTent = inside(p, TENT);
  s.shelter = inCabin ? 'roof' : inTent ? 'tent' : 'open';

  // How deep in the woods (1 at the centre) and how near the sea.
  const woods = clamp(1 - Math.hypot(p.x - WOODS.x, p.y - WOODS.y) / WOODS.r);
  const coast = clamp(1 - (SHORE_Y - p.y) / 260);

  // Weather: the same everywhere, but heard differently.
  const r = scene.rain, w = scene.wind, t = scene.thunder;
  Object.assign(s.rain, {
    on: r > 0.02, vol: lerp(0.5, 0.85, r) * (1 - 0.2 * woods), intensity: r, surface: s.shelter,
  });
  const exposure = (1 - 0.3 * woods + 0.3 * coast) * (inCabin ? 0.3 : inTent ? 0.75 : 1);
  Object.assign(s.wind, {
    on: w > 0.02, vol: clamp(lerp(0.25, 0.8, w) * exposure), harsh: lerp(0.15, 0.6, w), gust: lerp(0.3, 0.75, w),
  });
  Object.assign(s.thunder, {
    on: t > 0.02, vol: 0.75, freq: lerp(0.25, 0.85, t), dist: lerp(0.8, 0.25, t), roll: 0,
  });

  // Fire: the hearth in the cabin or the campfire, whichever is louder
  // here. Walls keep most of each from the other side.
  const dh = Math.hypot(HEARTH.x - p.x, HEARTH.y - p.y), dc = Math.hypot(CAMP.x - p.x, CAMP.y - p.y);
  const gh = fall(dh, 80) * (inCabin ? 1 : 0.15), gc = fall(dc, 90) * (inCabin ? 0.2 : 1);
  const hearth = gh >= gc, gf = Math.max(gh, gc), at = hearth ? HEARTH : CAMP;
  Object.assign(s.fire, {
    on: cut(gf) > 0, vol: 0.85 * cut(gf), kind: hearth ? 'hearth' : 'camp',
    crackle: lerp(0.35, 0.6, gf), pan: panTo(at.x - p.x, at.y - p.y, 40),
  });

  // Stream: the nearest stretch of it.
  let ds = Infinity, near = STREAM[0];
  for (const q of STREAM) {
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < ds) { ds = d; near = q; }
  }
  const gs = fall(ds, 85);
  Object.assign(s.stream, {
    on: cut(gs) > 0, vol: 0.8 * cut(gs), flow: 0.3, pan: panTo(near.x - p.x, near.y - p.y, 60),
  });

  // Sea: the shore runs right across, so it is all around, not to one side.
  const gw = fall(Math.max(0, SHORE_Y - p.y), 150);
  Object.assign(s.waves, { on: cut(gw) > 0, vol: 0.85 * cut(gw), surf: lerp(0.2, 0.6, gw) });

  // Frogs at the pond. The engine's own distance setting dulls them too.
  const dp = Math.max(0, Math.hypot(POND.x - p.x, POND.y - p.y) - POND.r);
  const gp = fall(dp, 130);
  Object.assign(s.frogs, {
    on: cut(gp) > 0, vol: 0.75 * cut(gp), dist: clamp(dp / 450), pan: panTo(POND.x - p.x, POND.y - p.y, 90),
  });

  // Crickets in the meadow: full anywhere inside it.
  const ex = (p.x - MEADOW.x) / MEADOW.rx, ey = (p.y - MEADOW.y) / MEADOW.ry, e = Math.hypot(ex, ey);
  const dm = e <= 1 ? 0 : (e - 1) * Math.min(MEADOW.rx, MEADOW.ry);
  const gm = fall(dm, 120);
  Object.assign(s.insects, {
    on: cut(gm) > 0, vol: 0.7 * cut(gm), density: 0.55, pitch: 0.5,
    pan: e <= 1 ? 0.5 * ex : panTo(MEADOW.x - p.x, MEADOW.y - p.y, 150),
  });

  // Owls somewhere in the woods: they carry a long way.
  const dw = Math.hypot(WOODS.x - p.x, WOODS.y - p.y);
  const go = fall(Math.max(0, dw - 80), 260);
  Object.assign(s.owls, {
    on: cut(go) > 0, vol: 0.75 * cut(go), freq: 0.5, dist: clamp(dw / 600), pan: panTo(WOODS.x - p.x, WOODS.y - p.y, 160),
  });

  // The railway along the north edge: loud enough to reach most of the map.
  const dt = Math.abs(p.y - TRACK_Y);
  const gt = fall(dt, 380);
  Object.assign(s.train, { on: cut(gt) > 0, vol: 0.8 * cut(gt), freq: 0.45, dist: clamp(dt / 800) });

  const wall = inCabin ? 0.6 : 1;
  heard = {
    hearth: hearth ? cut(gf) : 0, camp: hearth ? 0 : cut(gf), stream: cut(gs) * wall, waves: cut(gw) * wall,
    frogs: cut(gp) * wall, insects: cut(gm) * wall, owls: cut(go) * wall, train: cut(gt) * wall,
  };
  return s;
}

function whereText(p) {
  if (inside(p, CABIN)) return 'In the cabin, by the hearth';
  if (inside(p, TENT)) return 'Inside the tent';
  if (p.y > SHORE_Y) return 'In the shallows';
  if (p.y > SHORE_Y - 45) return 'On the beach';
  if (Math.hypot(CAMP.x - p.x, CAMP.y - p.y) < 70) return 'By the campfire';
  if (Math.hypot(POND.x - p.x, POND.y - p.y) < POND.r + 35) return 'At the pond';
  if (STREAM.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 40)) return 'Beside the stream';
  if (Math.abs(p.y - TRACK_Y) < 45) return 'By the railway';
  if (Math.hypot((p.x - MEADOW.x) / MEADOW.rx, (p.y - MEADOW.y) / MEADOW.ry) < 1) return 'In the meadow';
  if (Math.hypot(p.x - WOODS.x, p.y - WOODS.y) < WOODS.r) return 'In the woods';
  return 'Out in the open';
}

// --------------------------------------------------------------- player --

let state = settingsAt(scene);

function onStrike(time, near) {
  if (near < 0.15) return;
  const flash = document.getElementById('flash');
  setTimeout(() => {
    flash.setAttribute('opacity', String(lerp(0.12, 0.45, near)));
    setTimeout(() => flash.setAttribute('opacity', '0'), 110);
  }, Math.max(0, (time - player.ctx.currentTime) * 1000));
}

const player = new Player(() => state, onStrike);

// Moving sends many small changes; the engine smooths each one, so a few
// updates a second are enough.
let lastSent = 0, sendTimer;
function send() {
  state = settingsAt(scene);
  for (const el of document.querySelectorAll('[data-l]')) el.style.opacity = String(0.3 + 0.7 * clamp(heard[el.dataset.l] * 1.5));
  whereEl.textContent = whereText(scene) + routeNote();
  const wait = 90 - (performance.now() - lastSent);
  clearTimeout(sendTimer);
  if (wait > 0) { sendTimer = setTimeout(send, wait); return; }
  lastSent = performance.now();
  player.update(state);
  save();
}

function syncPlayUi() {
  playBtn.textContent = player.playing ? 'Pause' : 'Play';
  playBtn.setAttribute('aria-pressed', String(player.playing));
  whereEl.textContent = whereText(scene) + routeNote();
}
playBtn.addEventListener('click', async () => {
  if (player.playing) { const p = player.pause(); syncPlayUi(); await p; } else {
    if (finished) { finished = false; travelled = 0; follow(); }
    const p = player.play(); syncPlayUi(); await p;
  }
  syncPlayUi();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) player.recover(); });

// ------------------------------------------------------------- movement --

// A tap sets somewhere to walk to; dragging keeps moving it, so the marker
// follows the finger. Walking (rather than jumping) keeps the sound smooth.
const target = { x: scene.x, y: scene.y };
let raf = 0, lastT = 0;

function place() {
  you.setAttribute('transform', `translate(${scene.x.toFixed(1)} ${scene.y.toFixed(1)})`);
}

function step(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  const dx = target.x - scene.x, dy = target.y - scene.y, d = Math.hypot(dx, dy), go = SPEED * dt;
  if (d <= go) { scene.x = target.x; scene.y = target.y; raf = 0; } else {
    scene.x += (dx / d) * go;
    scene.y += (dy / d) * go;
    raf = requestAnimationFrame(step);
  }
  place();
  send();
}

function walkTo(x, y) {
  target.x = clamp(x, 10, 990);
  target.y = clamp(y, 10, 990);
  if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(step); }
}

function pointerPos(e) {
  const r = map.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * 1000, ((e.clientY - r.top) / r.height) * 1000];
}
let dragging = false;
map.addEventListener('pointerdown', (e) => {
  map.setPointerCapture(e.pointerId);
  if (drawing) { sketch = [pointerPos(e)]; return; }
  if (route) { hint('Clear the route to move by hand'); return; }
  dragging = true;
  walkTo(...pointerPos(e));
});
map.addEventListener('pointermove', (e) => {
  if (sketch) {
    const p = pointerPos(e), q = sketch[sketch.length - 1];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 12) return;
    sketch.push(p);
    routeEl.setAttribute('points', sketch.map((v) => v.map((n) => n.toFixed(0)).join(',')).join(' '));
  } else if (dragging) walkTo(...pointerPos(e));
});
for (const type of ['pointerup', 'pointercancel']) {
  map.addEventListener(type, () => {
    dragging = false;
    if (!sketch) return;
    const pts = sketch;
    sketch = null;
    setDrawing(false);
    if (!setRoute(pts)) { drawRoute(); hint('That route is too short: drag a longer path'); }
  });
}

const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
map.addEventListener('keydown', (e) => {
  const k = KEYS[e.key];
  if (!k) return;
  e.preventDefault();
  if (route) { hint('Clear the route to move by hand'); return; }
  walkTo(target.x + k[0] * 40, target.y + k[1] * 40);
});

// ---------------------------------------------------------------- route --

// A route is a path traced on the map. While the sound plays the listener is
// carried along it: round and round (a path that ends near its start is
// closed into a circuit, any other is walked there and back), or once from
// start to end over a set time, after which the sound fades out.
// Progress is counted in playing time on the wall clock, not in animation
// frames, so it keeps up when the page is in the background.
const routeEl = document.getElementById('route');
const startEl = document.getElementById('route-start');
const drawBtn = document.getElementById('route-draw');
const clearBtn = document.getElementById('route-clear');
const travelEl = document.getElementById('route-travel');
let route = null; // { raw, pts, cum, len, closed }
let drawing = false, sketch = null;
let travelled = 0, finished = false; // ms of playing time along the route
let hintText = '', hintTimer;

function hint(text) {
  hintText = text;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { hintText = ''; send(); }, 2500);
  send();
}

function setDrawing(on) {
  drawing = on;
  drawBtn.setAttribute('aria-pressed', String(on));
  drawBtn.textContent = on ? 'Drag on the map…' : route ? 'Redraw route' : 'Draw a route';
  map.classList.toggle('drawing', on);
}

function drawRoute() {
  routeEl.setAttribute('points', route ? route.pts.map((v) => v.map((n) => n.toFixed(0)).join(',')).join(' ') : '');
  startEl.setAttribute('opacity', route ? '0.9' : '0');
  if (route) { startEl.setAttribute('cx', route.pts[0][0]); startEl.setAttribute('cy', route.pts[0][1]); }
  clearBtn.disabled = !route;
  if (!drawing) setDrawing(false);
}

// Returns false if the path is too short to be a route.
function setRoute(raw) {
  let pts = (raw || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([x, y]) => [clamp(x, 10, 990), clamp(y, 10, 990)]);
  const length = (a) => a.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) : 0), 0);
  if (pts.length < 2 || length(pts) < 80) return false;
  const kept = pts;
  // Round the corners a little (one pass of corner cutting).
  if (pts.length > 2) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      out.push([lerp(a[0], b[0], 0.25), lerp(a[1], b[1], 0.25)], [lerp(a[0], b[0], 0.75), lerp(a[1], b[1], 0.75)]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  const a = pts[0], z = pts[pts.length - 1];
  const closed = Math.hypot(a[0] - z[0], a[1] - z[1]) < 130;
  if (closed) pts.push(a);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  route = { raw: kept, pts, cum, len: cum[cum.length - 1], closed };
  travelled = 0;
  finished = false;
  drawRoute();
  follow();
  return true;
}

function clearRoute() {
  route = null;
  travelled = 0;
  finished = false;
  target.x = scene.x;
  target.y = scene.y;
  drawRoute();
  send();
}

const travel = () => { const [mode, secs] = travelEl.value.split(':'); return { mode, ms: secs * 1000 }; };

// Put the listener where the route has got to.
function follow() {
  if (!route) return;
  const { mode, ms } = travel();
  const u = travelled / ms;
  let d;
  if (mode === 'once') d = route.len * clamp(u);
  else if (route.closed) d = route.len * (u % 1);
  else d = route.len * (1 - Math.abs(1 - 2 * (u % 1))); // there and back
  let i = 1;
  while (i < route.cum.length - 1 && route.cum[i] < d) i++;
  const seg = route.cum[i] - route.cum[i - 1], f = seg ? (d - route.cum[i - 1]) / seg : 0;
  scene.x = lerp(route.pts[i - 1][0], route.pts[i][0], f);
  scene.y = lerp(route.pts[i - 1][1], route.pts[i][1], f);
  target.x = scene.x;
  target.y = scene.y;
  place();
  send();
}

function routeNote() {
  if (hintText) return ` · ${hintText}`;
  if (drawing) return ' · drag on the map to trace your route';
  if (!route) return '';
  if (finished) return ' · end of the route';
  const { mode, ms } = travel();
  if (mode === 'loop') return player.playing ? ' · following your route' : ' · press Play to follow your route';
  const left = Math.max(0, ms - travelled) / 60000;
  const text = left >= 90 ? `${(left / 60).toFixed(1)} hours` : left >= 1.5 ? `${Math.round(left)} minutes` : 'about a minute';
  return ` · ${text} ${player.playing ? 'left' : 'of route: press Play'}`;
}

let lastClock = Date.now();
setInterval(() => {
  const now = Date.now(), dt = now - lastClock;
  lastClock = now;
  if (!route || !player.playing || drawing || finished) return;
  travelled += dt;
  follow();
  const { mode, ms } = travel();
  if (mode === 'once' && travelled >= ms) {
    finished = true;
    player.pause(20).then(syncPlayUi); // a slow fade at the end of the route
    syncPlayUi();
    send();
  }
}, 200);

drawBtn.addEventListener('click', () => { sketch = null; setDrawing(!drawing); drawRoute(); send(); });
clearBtn.addEventListener('click', clearRoute);
travelEl.value = [...travelEl.options].some((o) => o.value === savedTravel) ? savedTravel : 'loop:300';
travelEl.addEventListener('change', () => { travelled = 0; finished = false; follow(); send(); });

// ------------------------------------------------------------- controls --

for (const el of document.querySelectorAll('[data-w]')) {
  const k = el.dataset.w;
  el.value = Math.round(scene[k] * 100);
  el.addEventListener('input', () => { scene[k] = el.value / 100; send(); });
}

// ------------------------------------------------------------- scenery --

// Trees and grass are scattered by a fixed pseudo-random sequence, so the
// map looks the same on every visit.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const NS = 'http://www.w3.org/2000/svg';
function add(parent, tag, attrs) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.appendChild(el);
}
const trees = document.getElementById('trees');
for (let i = 0; i < 70; i++) {
  const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * (WOODS.r - 12);
  const x = WOODS.x + Math.cos(a) * d, y = WOODS.y + Math.sin(a) * d, r = 14 + rand() * 12;
  if (x < 8 || y < TRACK_Y + 30 || (x > CABIN.x0 - 30 && y > CABIN.y0 - 30)) continue;
  add(trees, 'circle', { cx: x.toFixed(0), cy: y.toFixed(0), r: r.toFixed(0), fill: '#1b3325' });
  add(trees, 'circle', { cx: (x - r * 0.2).toFixed(0), cy: (y - r * 0.2).toFixed(0), r: (r * 0.55).toFixed(0), fill: '#25432f' });
}
const tufts = document.getElementById('tufts');
for (let i = 0; i < 60; i++) {
  const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * 0.92;
  const x = MEADOW.x + Math.cos(a) * d * MEADOW.rx, y = MEADOW.y + Math.sin(a) * d * MEADOW.ry;
  add(tufts, 'path', { d: `M${x.toFixed(0)} ${y.toFixed(0)}l-4 -9m4 9l1 -11m-1 11l5 -8`, stroke: '#2f4a30', 'stroke-width': 2, fill: 'none' });
}

place();
if (!setRoute(savedRoute)) drawRoute();
send();
syncPlayUi();

// Same service worker as the mixer (see sw.js); not on a local dev server
// unless the address has ?sw.
if ('serviceWorker' in navigator) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!local || new URLSearchParams(location.search).has('sw')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
