// Recorded audio for the layers that synthesis can't do convincingly.
// All files are CC0 (public domain) recordings from bigsoundbank.com and
// freesound.org; see audio/SOURCES.txt.
//
// Recordings are grouped by layer and loaded on demand: a layer's files are
// only downloaded and decoded when that layer is first switched on. Decoded
// audio is large (about 40 MB of memory per 100 s of stereo), so loading
// everything up front would be wasteful, especially on phones.
//
// If a group fails to load it resolves to null. Rain, waves, fire and
// thunder then use their synthesised versions in the engine.

// Layers that use recordings. The group name is the layer's settings key.
export const SAMPLE_LAYERS = ['rain', 'thunder', 'fire', 'waves'];

// Rain: soft rain on forest leaves, and a heavy downpour. The Intensity
// slider crossfades from one to the other.
const RAIN = { light: 'audio/rain-light.mp3', heavy: 'audio/rain-heavy.mp3' };

// Fire: two fireplace recordings played together. `body` is always on;
// `crackle` is a brighter, snappier fire mixed in by the Crackle slider.
const FIRE = { body: 'audio/fire-hearth.mp3', crackle: 'audio/fire-crackle.mp3' };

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
const LOADERS = {
  rain: pair(RAIN, 4),
  fire: pair(FIRE, 1.5),
  waves: pair(WAVES, 4),
  thunder: (get) => Promise.all(THUNDER.map(async (t) => ({ near: t.near, buffer: await get(t.file) }))),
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

// Download every recording that has not been loaded yet, without decoding
// it, so the browser (and the service worker's cache) has it ready when its
// layer is switched on. One file at a time, and not at all if the user has
// asked the browser to save data.
export async function prefetchSamples() {
  if (navigator.connection?.saveData) return;
  const groups = { waves: Object.values(WAVES), fire: Object.values(FIRE), rain: Object.values(RAIN), thunder: THUNDER.map((t) => t.file) };
  for (const [name, urls] of Object.entries(groups)) {
    for (const url of urls) {
      if (name in cache) break; // being loaded properly now
      try { await (await fetch(url)).arrayBuffer(); } catch { return; } // offline: stop trying
    }
  }
}
