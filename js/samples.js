// Recorded audio for the layers that synthesis can't do convincingly.
// All files are CC0 (public domain) recordings from bigsoundbank.com and
// freesound.org; see audio/SOURCES.txt.
//
// Recordings are grouped by layer and loaded on demand: a layer's files are
// only downloaded and decoded when that layer is first switched on. Decoded
// audio is large (about 40 MB of memory per 100 s of stereo), so loading
// everything up front would be wasteful, especially on phones.
//
// If a group fails to load it resolves to null. Rain, waves, fire, thunder
// and insects then use their synthesised versions in the engine; the stream,
// frogs, owls and train have none and stay silent.

// Layers that use recordings.
export const SAMPLE_LAYERS = ['rain', 'thunder', 'fire', 'waves', 'insects', 'stream', 'frogs', 'owls', 'train'];

// The group of recordings a layer needs with these settings. Usually the
// layer's own name; rain and fire have variants, each its own group so that
// only the one in use is downloaded.
export function groupFor(layer, settings) {
  if (layer === 'rain') return { roof: 'rainRoof', tent: 'rainTent' }[settings.rain.surface] ?? 'rain';
  if (layer === 'fire') return settings.fire.kind === 'camp' ? 'fireCamp' : 'fire';
  return layer;
}

// Rain: soft rain on forest leaves, and a heavy downpour. The Intensity
// slider crossfades from one to the other.
// The roof and tent variants are the same idea heard from under cover.
const RAIN = { light: 'audio/rain-light.mp3', heavy: 'audio/rain-heavy.mp3' };
const RAIN_ROOF = { light: 'audio/rain-roof-light-2.mp3', heavy: 'audio/rain-roof-heavy-2.mp3' };
const RAIN_TENT = { light: 'audio/rain-tent-light.mp3', heavy: 'audio/rain-tent-heavy.mp3' };

// Fire: two fireplace recordings played together. `body` is always on;
// `crackle` is a brighter, snappier fire mixed in by the Crackle slider.
// The campfire variant is an open fire of branches outdoors.
const FIRE = { body: 'audio/fire-hearth.mp3', crackle: 'audio/fire-crackle.mp3' };
const FIRE_CAMP = { body: 'audio/fire-camp.mp3', crackle: 'audio/fire-camp-crackle.mp3' };

// Insects: one cricket close by, and a full night chorus (Density crossfades).
const INSECTS = { single: 'audio/crickets-single.mp3', chorus: 'audio/crickets-chorus.mp3' };

// Stream: a small brook and a rushing river (Flow crossfades).
const STREAM = { calm: 'audio/stream-brook.mp3', rush: 'audio/stream-river.mp3' };

const FROGS = { chorus: 'audio/frogs.mp3' };

// Single sounds played now and then. None may exceed 30 s (see THUNDER).
const OWLS = ['audio/owl-01.mp3', 'audio/owl-02.mp3'];
// Train: a train rolling over the tracks, faded in and out.
const TRAIN = ['audio/train-01.mp3'];

// Waves: small waves lapping on a beach, and open Atlantic surf. The Surf
// slider crossfades from one to the other.
const WAVES = { calm: 'audio/waves-calm.mp3', surf: 'audio/waves-surf.mp3' };

// Thunder: single claps without rain. `near` (1 = close, 0 = far) is a
// judgement from how fast each recording reaches its peak; the Distance
// slider picks among the recordings nearest to its value.
// No file may exceed 30 s: the export tail (TAIL in export.js) depends on it.
const THUNDER = [
  // Close strikes with a sharp crack (freesound.org, CC0).
  { file: 'audio/thunder-near-01.mp3', near: 1.0 },
  { file: 'audio/thunder-near-02.mp3', near: 1.0 },
  { file: 'audio/thunder-near-03.mp3', near: 0.95 },
  { file: 'audio/thunder-near-04.mp3', near: 0.95 },
  { file: 'audio/thunder-near-05.mp3', near: 0.9 },
  { file: 'audio/thunder-near-06.mp3', near: 0.85 },
  { file: 'audio/thunder-near-07.mp3', near: 0.85 },
  // Rumbling claps with no crack (bigsoundbank.com, CC0): mid to far.
  { file: 'audio/thunder-01.mp3', near: 0.7 },
  { file: 'audio/thunder-02.mp3', near: 0.65 },
  { file: 'audio/thunder-03.mp3', near: 0.6 },
  { file: 'audio/thunder-04.mp3', near: 0.55 },
  { file: 'audio/thunder-05.mp3', near: 0.5 },
  { file: 'audio/thunder-06.mp3', near: 0.5 },
  { file: 'audio/thunder-07.mp3', near: 0.4 },
  { file: 'audio/thunder-08.mp3', near: 0.35 },
  { file: 'audio/thunder-09.mp3', near: 0.25 },
  { file: 'audio/thunder-10.mp3', near: 0.15 },
  { file: 'audio/thunder-11.mp3', near: 0 },
];

// Turn a recording into a buffer that loops without a seam: drop `trim`
// seconds at each end (MP3 decoders leave a little silence there), then
// equal-power crossfade the last `fade` seconds into the first.
function seamless(buf, trim = 0.15, fade = 1.5) {
  const sr = buf.sampleRate;
  const t = Math.floor(trim * sr), f = Math.floor(fade * sr);
  const len = buf.length - 2 * t - f;
  const out = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: len, sampleRate: sr });
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const src = buf.getChannelData(ch), d = out.getChannelData(ch);
    d.set(src.subarray(t, t + len));
    for (let i = 0; i < f; i++) {
      const th = (i / f) * Math.PI / 2;
      d[i] = src[t + i] * Math.sin(th) + src[t + len + i] * Math.cos(th);
    }
  }
  return out;
}

// One loader per group; each receives get(url) -> decoded AudioBuffer.
// Rain and waves change slowly, so they get a long loop crossfade.
const pair = (files, fade) => async (get) => {
  const keys = Object.keys(files);
  const bufs = await Promise.all(keys.map((k) => get(files[k])));
  return Object.fromEntries(keys.map((k, i) => [k, seamless(bufs[i], 0.15, fade)]));
};
const list = (files) => (get) => Promise.all(files.map(get));
const LOADERS = {
  rain: pair(RAIN, 4),
  rainRoof: pair(RAIN_ROOF, 4),
  rainTent: pair(RAIN_TENT, 4),
  fire: pair(FIRE, 1.5),
  fireCamp: pair(FIRE_CAMP, 1.5),
  waves: pair(WAVES, 4),
  insects: pair(INSECTS, 3),
  stream: pair(STREAM, 4),
  frogs: pair(FROGS, 3),
  owls: list(OWLS),
  train: list(TRAIN),
  thunder: (get) => Promise.all(THUNDER.map(async (t) => ({ near: t.near, buffer: await get(t.file) }))),
};
// Files worth fetching ahead of need, by group. The rain and fire variants
// are left out: they are only downloaded if chosen.
const FILES = {
  waves: Object.values(WAVES), fire: Object.values(FIRE), rain: Object.values(RAIN),
  thunder: THUNDER.map((t) => t.file), insects: Object.values(INSECTS), stream: Object.values(STREAM),
  frogs: Object.values(FROGS), owls: OWLS, train: TRAIN,
};

const cache = {}; // group name -> promise of its data (or null if it failed)

// Load the named groups (each at most once) and resolve to { name: data }.
// AudioBuffers are not tied to the context that decoded them, so live
// playback and export share the same buffers.
export async function loadSamples(names, ctx) {
  const dec = ctx ?? new OfflineAudioContext(2, 1, 44100);
  const get = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return dec.decodeAudioData(await r.arrayBuffer());
  };
  const out = {};
  await Promise.all(names.map(async (name) => {
    cache[name] ??= LOADERS[name](get).catch((err) => {
      console.warn(`Recordings for ${name} unavailable.`, err);
      return null;
    });
    out[name] = await cache[name];
  }));
  return out;
}

// Forget a group's decoded recordings (the engine has let go of them too),
// so the memory can be reclaimed. It is loaded again if needed later; the
// files themselves stay in the browser's and the service worker's cache.
export function dropSamples(name) {
  delete cache[name];
}

// Roughly how much memory a group's decoded recordings take, in bytes.
export function sampleBytes(data) {
  if (!data) return 0;
  if (data instanceof AudioBuffer) return data.length * data.numberOfChannels * 4;
  if (typeof data !== 'object') return 0;
  return Object.values(data).reduce((a, v) => a + sampleBytes(v), 0);
}

// Download every recording that has not been loaded yet, without decoding
// it, so the browser (and the service worker's cache) has it ready when its
// layer is switched on. One file at a time, and not at all if the user has
// asked the browser to save data.
export async function prefetchSamples() {
  if (navigator.connection?.saveData) return;
  for (const [name, urls] of Object.entries(FILES)) {
    for (const url of urls) {
      if (name in cache) break; // being loaded properly now
      try { await (await fetch(url)).arrayBuffer(); } catch { return; } // offline: stop trying
    }
  }
}
