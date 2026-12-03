// Seamless loop export.
//
// The render is loopLen + TAIL seconds long. Nothing new starts after loopLen,
// so the extra TAIL seconds only hold what is still ringing: thunder decays,
// reverb, cricket bouts, and the bed's fade-out. Folding (adding) that tail
// back onto the start of the loop makes the end flow into the beginning:
//   - event tails simply continue across the loop point;
//   - the bed, which Soundscape fades in over [0, XFADE] and out over
//     [loopLen, loopLen + XFADE], becomes an equal-power crossfade.
// Everything after the buses is linear (filters, gain), so this is exact.
// Do not put a compressor/limiter in the offline graph: it would break that.

import { Soundscape } from './engine.js';
import { loadSamples, groupFor, SAMPLE_LAYERS } from './samples.js';

export const SAMPLE_RATE = 44100;
const TAIL = 36; // s; must exceed the longest event tail (30 s thunder recording + 4.5 s reverb)
const XFADE = 6; // s; bed crossfade length
const PEAK = 0.89; // -1 dBFS

// Returns { channels: [Float32Array, Float32Array], sampleRate } holding
// exactly `seconds` of audio that loops without a seam.
export async function renderLoop(settings, seconds) {
  const sr = SAMPLE_RATE;
  const N = Math.round(seconds * sr);
  const samples = await loadSamples(SAMPLE_LAYERS.filter((k) => settings[k].on).map((k) => groupFor(k, settings)));
  const ctx = new OfflineAudioContext(2, N + TAIL * sr, sr);
  const sc = new Soundscape(ctx, settings, { offline: true, loopLen: seconds, tail: TAIL, xfade: XFADE, samples });
  sc.output.connect(ctx.destination);
  sc.scheduleAll();
  const buf = await ctx.startRendering();

  const channels = [];
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    const tailLen = d.length - N;
    for (let i = 0; i < tailLen; i++) d[i] += d[N + i];
    const out = d.subarray(0, N);
    for (let i = 0; i < N; i++) {
      const a = Math.abs(out[i]);
      if (a > peak) peak = a;
    }
    channels.push(out);
  }
  if (peak > 0) {
    // Level. Normally: one gain that puts the highest peak at PEAK. But fire
    // crackle has sample-long peaks far above everything else, and scaling
    // to those would leave the file very quiet. So if the 99.99th-percentile
    // level allows more gain, use it (at most 12 dB more) and round off the
    // few peaks above KNEE. Both steps act on each sample independently of
    // its neighbours, so they cannot disturb the loop point.
    const bins = new Uint32Array(2048);
    for (const c of channels) for (let i = 0; i < N; i++) bins[Math.min(2047, Math.floor(Math.abs(c[i]) / peak * 2047))]++;
    let idx = 2047;
    for (let over = bins[idx]; over < 2 * N * 1e-4 && idx > 0;) over += bins[--idx];
    const p9999 = (idx + 1) / 2047 * peak;
    const gPeak = PEAK / peak;
    const g = Math.max(gPeak, Math.min(0.6 / p9999, gPeak * 4));
    const KNEE = 0.7, room = PEAK - KNEE;
    for (const c of channels) {
      for (let i = 0; i < N; i++) {
        const y = c[i] * g, a = Math.abs(y);
        c[i] = a <= KNEE ? y : Math.sign(y) * (KNEE + room * Math.tanh((a - KNEE) / room));
      }
    }
  }
  return { channels, sampleRate: sr };
}

// 16-bit PCM WAV with TPDF dither. WAV (not MP3/AAC) because lossy encoders
// pad the start and end of the file, which leaves a gap when looped.
export function encodeWav({ channels, sampleRate }) {
  const nCh = channels.length;
  const N = channels[0].length;
  const dataBytes = N * nCh * 2;
  const ab = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(ab);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, nCh, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * 2, true); v.setUint16(32, nCh * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  const pcm = new Int16Array(ab, 44);
  for (let i = 0, o = 0; i < N; i++) {
    for (let ch = 0; ch < nCh; ch++) {
      const s = channels[ch][i] * 32767 + (Math.random() - Math.random());
      pcm[o++] = Math.max(-32768, Math.min(32767, Math.round(s)));
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}
