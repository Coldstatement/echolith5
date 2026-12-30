/**
 * Pure TypeScript 512-point radix-2 Cooley-Tukey FFT with Hann window.
 * Produces 256 magnitude bins scaled to [0..255] matching Web Audio AnalyserNode (fftSize = 512).
 */
export const FFT_SIZE = 512;
export const FFT_BINS = FFT_SIZE >> 1; // 256

const hannWindow = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

const bitRev = new Uint16Array(FFT_SIZE);
const BITS = 9; // log2(512)
for (let i = 0; i < FFT_SIZE; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < BITS; b++) {
    r = (r << 1) | (x & 1);
    x >>>= 1;
  }
  bitRev[i] = r;
}

const cosTable = new Float32Array(FFT_SIZE >> 1);
const sinTable = new Float32Array(FFT_SIZE >> 1);
for (let i = 0; i < FFT_SIZE >> 1; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  cosTable[i] = Math.cos(angle);
  sinTable[i] = Math.sin(angle);
}

const re = new Float32Array(FFT_SIZE);
const im = new Float32Array(FFT_SIZE);

export function computeMagnitudeBins(
  samples: Float32Array,
  offset: number,
  out: Float32Array,
  minDb = -82,
  maxDb = -16,
): void {
  const len = samples.length;
  for (let i = 0; i < FFT_SIZE; i++) {
    const idx = offset + i;
    const sample = idx >= 0 && idx < len ? samples[idx] : 0;
    const rev = bitRev[i];
    re[rev] = sample * hannWindow[i];
    im[rev] = 0;
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      let k = 0;
      for (let j = 0; j < half; j++) {
        const twRe = cosTable[k];
        const twIm = sinTable[k];
        const i1 = start + j;
        const i2 = i1 + half;
        const tRe = twRe * re[i2] - twIm * im[i2];
        const tIm = twRe * im[i2] + twIm * re[i2];
        re[i2] = re[i1] - tRe;
        im[i2] = im[i1] - tIm;
        re[i1] += tRe;
        im[i1] += tIm;
        k += step;
      }
    }
  }

  const invScale = 2 / FFT_SIZE;
  const dbSpan = maxDb - minDb;
  for (let i = 0; i < FFT_BINS; i++) {
    const mag = Math.hypot(re[i], im[i]) * invScale;
    const db = 20 * Math.log10(Math.max(mag, 1e-7));
    const norm = Math.min(1, Math.max(0, (db - minDb) / dbSpan));
    out[i] = norm;
  }
}

/**
 * Extract `sliceCount` evenly spaced 256-bin spectra from any mono audio buffer.
 */
export function extractSpectrogram(
  channelData: Float32Array,
  sliceCount: number,
  smoothing = 0.42,
): Float32Array[] {
  const slices: Float32Array[] = [];
  const totalSamples = Math.max(channelData.length, FFT_SIZE);
  const maxStart = Math.max(0, totalSamples - FFT_SIZE);
  const prev = new Float32Array(FFT_BINS);

  for (let s = 0; s < sliceCount; s++) {
    const t = sliceCount > 1 ? s / (sliceCount - 1) : 0;
    const offset = Math.floor(t * maxStart);
    const frame = new Float32Array(FFT_BINS);
    computeMagnitudeBins(channelData, offset, frame);

    if (s > 0 && smoothing > 0) {
      for (let b = 0; b < FFT_BINS; b++) {
        frame[b] = prev[b] * smoothing + frame[b] * (1 - smoothing);
        prev[b] = frame[b];
      }
    } else {
      prev.set(frame);
    }
    slices.push(frame);
  }
  return slices;
}

/**
 * Compute Sub, Mid, and Air normalized energies from a 256-bin normalized [0..1] spectrum.
 */
export function computeBandEnergy(bins: Float32Array): {
  sub: number;
  mid: number;
  air: number;
  total: number;
} {
  let subSum = 0;
  let subPeak = 0;
  for (let i = 0; i < 8; i++) {
    const w = i < 4 ? 1.3 : 0.9;
    const v = bins[i] * w;
    subSum += v;
    if (bins[i] > subPeak) subPeak = bins[i];
  }
  const sub = Math.min(1, (subSum / 8) * 0.65 + subPeak * 0.45);

  let midSum = 0;
  let midPeak = 0;
  for (let i = 8; i < 48; i++) {
    midSum += bins[i];
    if (bins[i] > midPeak) midPeak = bins[i];
  }
  const mid = Math.min(1, (midSum / 40) * 0.72 + midPeak * 0.48);

  let airSum = 0;
  let airPeak = 0;
  for (let i = 48; i < FFT_BINS; i++) {
    airSum += bins[i];
    if (bins[i] > airPeak) airPeak = bins[i];
  }
  const air = Math.min(1, (airSum / (FFT_BINS - 48)) * 0.9 + airPeak * 0.45);

  const total = Math.min(1, sub * 0.42 + mid * 0.36 + air * 0.22);
  return { sub, mid, air, total };
}

export function freqToNoteName(hz: number): string {
  if (!Number.isFinite(hz) || hz < 20) return '—';
  const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const note = notes[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

/**
 * Convert bin index [0..255] to frequency in Hz for a given sample rate.
 */
export function binToFreqHz(bin: number, sampleRate = 48000): number {
  return (bin / FFT_BINS) * (sampleRate * 0.5);
}

/**
 * Map a normalized radial/lateral axis u [0..1] to an FFT bin index [0..255] logarithmically
 * so sub-bass builds wide tectonic shoulders, mids occupy expansive terraced plateaus, and
 * highs etch crisp crystalline needles.
 */
export function uToBinIndex(u: number): number {
  const clamped = Math.min(1, Math.max(0, u));
  const minBin = 1;
  const maxBin = FFT_BINS - 1;
  const ratio = maxBin / minBin;
  return Math.min(maxBin, Math.max(0, Math.floor(minBin * Math.pow(ratio, clamped))));
}
