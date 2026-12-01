// Recorded audio for the layers that synthesis can't do convincingly.
// All files are CC0 (public domain) recordings from bigsoundbank.com and
// freesound.org; see audio/SOURCES.txt. If a group fails to load, the engine falls back to its
// synthesised version of that layer.

// Fire: two fireplace recordings played together. `body` is always on;
// `crackle` is a brighter, snappier fire mixed in by the Crackle slider.
const FIRE = { body: 'audio/fire-hearth.mp3', crackle: 'audio/fire-crackle.mp3' };

// Waves: small waves lapping on a beach, and open Atlantic surf. The Surf
// slider crossfades from one to the other. There is no synthesised fallback:
// if these fail to load the Waves layer is silent.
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

let promise;

// Resolves to { fire: { body, crackle } | null, waves: { calm, surf } | null,
// thunder: [{ near, buffer }] | null }.
// Loaded and decoded once; AudioBuffers are not tied to the context that
// decoded them, so live playback and export share the same buffers.
export function loadSamples(ctx) {
  promise ??= (async () => {
    const dec = ctx ?? new OfflineAudioContext(2, 1, 44100);
    const get = async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      return dec.decodeAudioData(await r.arrayBuffer());
    };
    const group = async (name, fn) => {
      try {
        return await fn();
      } catch (err) {
        console.warn(`Recordings for ${name} unavailable; using synthesis instead.`, err);
        return null;
      }
    };
    const [waves, fire, thunder] = await Promise.all([
      group('waves', async () => {
        const [calm, surf] = await Promise.all([get(WAVES.calm), get(WAVES.surf)]);
        // A long crossfade: waves swell slowly, so a short one would be heard.
        return { calm: seamless(calm, 0.15, 4), surf: seamless(surf, 0.15, 4) };
      }),
      group('fire', async () => {
        const [body, crackle] = await Promise.all([get(FIRE.body), get(FIRE.crackle)]);
        return { body: seamless(body), crackle: seamless(crackle) };
      }),
      group('thunder', () => Promise.all(THUNDER.map(async (t) => ({ near: t.near, buffer: await get(t.file) })))),
    ]);
    return { waves, fire, thunder };
  })();
  return promise;
}
