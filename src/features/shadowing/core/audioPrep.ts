// Preparing the ORIGINAL audio for speech-to-text, in the browser: the track
// is decoded at 16 kHz mono and cut into pieces of about 90 s, each cut placed
// at the quietest moment near the target (so a word is not split), then sent
// as 16-bit WAV. Also the waveform peaks. Pure functions on samples.

export const STT_SAMPLE_RATE = 16000;
export const STT_CHUNK_TARGET_SEC = 90;
/** hard upper bound of one piece (the server refuses more) */
export const STT_CHUNK_MAX_SEC = 115;

/** Sample index of the quietest 50 ms window in [from, to). */
export function quietestPoint(samples: Float32Array, sampleRate: number, from: number, to: number, windowMs = 50): number {
  const win = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(samples.length, Math.floor(to));
  let best = a;
  let bestE = Number.POSITIVE_INFINITY;
  for (let i = a; i + win <= b; i += Math.max(1, Math.floor(win / 2))) {
    let e = 0;
    for (let k = i; k < i + win; k++) e += samples[k] * samples[k];
    if (e < bestE) {
      bestE = e;
      best = i + Math.floor(win / 2);
    }
  }
  return best;
}

/** Cut points (sample indices, exclusive ends) for pieces of about `targetSec`, never longer than `maxSec`. */
export function splitPoints(samples: Float32Array, sampleRate: number, targetSec = STT_CHUNK_TARGET_SEC, maxSec = STT_CHUNK_MAX_SEC, searchSec = 15): number[] {
  const total = samples.length;
  const out: number[] = [];
  let start = 0;
  while (total - start > maxSec * sampleRate) {
    const target = start + targetSec * sampleRate;
    const lo = Math.max(start + sampleRate * 5, target - searchSec * sampleRate);
    const hi = Math.min(start + maxSec * sampleRate, target + searchSec * sampleRate);
    const cut = quietestPoint(samples, sampleRate, lo, hi);
    out.push(cut);
    start = cut;
  }
  out.push(total);
  return out;
}

/** Mono 16-bit PCM WAV. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** Max |amplitude| per bucket (waveform drawing). */
export function peaks(samples: Float32Array, buckets: number, from = 0, to = samples.length): number[] {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(samples.length, Math.floor(to));
  const n = Math.max(1, buckets);
  const size = Math.max(1, (b - a) / n);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let m = 0;
    const s = Math.floor(a + i * size);
    const e = Math.min(b, Math.floor(a + (i + 1) * size));
    for (let k = s; k < e; k++) {
      const x = Math.abs(samples[k]);
      if (x > m) m = x;
    }
    out.push(m);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(s);
}
