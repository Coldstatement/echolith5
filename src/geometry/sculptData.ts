import { computeBandEnergy, FFT_BINS, uToBinIndex } from '../audio/fft';
import type { BandEnergy } from '../types';

export const TIME_SLICES = 128;
export const FREQ_STEPS = 72;

/**
 * Geological strata buffer holding both:
 * - raw 256-bin FFT slices for faithful Laser Needle resynthesis
 * - computed elevation + per-cell band weights (Sub / Mid / Air) for sculpting & GLSL shaders
 */
export class SculptData {
  public readonly timeSlices = TIME_SLICES;
  public readonly freqSteps = FREQ_STEPS;

  // Raw FFT slices (TIME_SLICES x 256)
  public readonly rawSlices: Float32Array[] = [];
  // Per-slice band summaries
  public readonly sliceEnergy: BandEnergy[] = [];
  // Displaced elevation grid (TIME_SLICES x FREQ_STEPS) in [0..1+]
  public readonly elevation = new Float32Array(TIME_SLICES * FREQ_STEPS);
  // Per-cell dominant bands (TIME_SLICES x FREQ_STEPS x 3: sub, mid, air)
  public readonly bands = new Float32Array(TIME_SLICES * FREQ_STEPS * 3);

  public writeHead = 0;
  public maxElevation = 0.01;
  public latestEnergy: BandEnergy = { sub: 0, mid: 0, air: 0, total: 0 };

  constructor() {
    for (let s = 0; s < this.timeSlices; s++) {
      this.rawSlices.push(new Float32Array(FFT_BINS));
      this.sliceEnergy.push({ sub: 0, mid: 0, air: 0, total: 0 });
    }
  }

  public clear(): void {
    for (let s = 0; s < this.timeSlices; s++) {
      this.rawSlices[s].fill(0);
      this.sliceEnergy[s] = { sub: 0, mid: 0, air: 0, total: 0 };
    }
    this.elevation.fill(0);
    this.bands.fill(0);
    this.writeHead = 0;
    this.maxElevation = 0.01;
    this.latestEnergy = { sub: 0, mid: 0, air: 0, total: 0 };
  }

  /**
   * Loads an entire array of FFT slices (e.g., from a procedural preset or decoded audio upload).
   */
  public loadSpectrogram(slices: Float32Array[], roughness: number): void {
    const count = Math.min(slices.length, this.timeSlices);
    for (let s = 0; s < this.timeSlices; s++) {
      const srcIdx = count > 1 ? Math.floor((s / (this.timeSlices - 1)) * (count - 1)) : 0;
      const src = slices[srcIdx];
      this.rawSlices[s].set(src);
      this.sliceEnergy[s] = computeBandEnergy(src);
    }
    this.writeHead = this.timeSlices - 1;
    this.latestEnergy = { ...this.sliceEnergy[this.writeHead] };
    this.recomputeAll(roughness);
  }

  /**
   * Appends a single live FFT slice (from mic recording), advancing the geological strata head.
   */
  public pushLiveSlice(bins: Float32Array, roughness: number): number {
    // Shift existing slices backward gently so newest strata always carve cleanly across the ridge
    const sIdx = this.writeHead % this.timeSlices;
    this.rawSlices[sIdx].set(bins);
    const e = computeBandEnergy(bins);
    this.sliceEnergy[sIdx] = e;
    this.latestEnergy = e;
    this.recomputeSlice(sIdx, roughness);
    this.writeHead = (this.writeHead + 1) % this.timeSlices;
    return sIdx;
  }

  /**
   * Quantized terrace shaping for mid-range plateaus.
   */
  private terrace(val: number, steps: number, strength: number): number {
    if (strength <= 0.001) return val;
    const scaled = val * steps;
    const floored = Math.floor(scaled);
    const frac = scaled - floored;
    // Smooth step shoulder so geological ledges catch crisp rim lighting without jagged aliasing
    const smoothFrac = frac * frac * (3 - 2 * frac);
    const sharpFrac = smoothFrac * smoothFrac * (3 - 2 * smoothFrac);
    const terraced = (floored + sharpFrac * 0.42 + frac * 0.18) / steps;
    return val * (1 - strength) + terraced * strength;
  }

  public recomputeSlice(s: number, roughness: number): void {
    const raw = this.rawSlices[s];
    const energy = this.sliceEnergy[s];
    const baseOffset = s * this.freqSteps;
    const bandOffset = baseOffset * 3;

    // Silence erosion factor: quiet moments carve smooth deep canyons
    const silenceFactor = Math.max(0, 1 - energy.total * 4.2);
    const erosionDepth = silenceFactor * 0.24;

    let localPeak = 0.01;
    const prevRow = s > 0 ? this.rawSlices[s - 1] : raw;

    for (let f = 0; f < this.freqSteps; f++) {
      const u = f / (this.freqSteps - 1);
      const bin = uToBinIndex(u);
      const nextBin = Math.min(FFT_BINS - 1, bin + 1);
      const prevBin = Math.max(0, bin - 1);

      // Blend local neighborhood lightly for coherent mineral massing
      const mag = raw[bin] * 0.58 + raw[prevBin] * 0.21 + raw[nextBin] * 0.21;
      const prevMag = prevRow[bin];

      // Band-specific geological sculpting rules:
      // 1) Sub-bass builds broad tectonic base ridges
      const subProfile = Math.exp(-Math.pow((u - 0.16) / 0.28, 2));
      const tectonicRidge = energy.sub * subProfile * 0.72;

      // 2) Mids carve terraced plateaus
      const midProfile = Math.exp(-Math.pow((u - 0.48) / 0.30, 2));
      const rawPlateau = mag * 0.75 + energy.mid * midProfile * 0.42;
      const terracedMid = this.terrace(rawPlateau, 6.5, 0.35 + roughness * 0.52) * midProfile;

      // 3) Highs etch sharp crystalline needles
      const airProfile = Math.pow(Math.max(0, (u - 0.38) / 0.62), 1.35);
      const transient = Math.max(0, mag - prevMag * 0.62);
      const needleSpike = (Math.pow(mag, 1.45) * 0.78 + transient * 0.55) * airProfile * (0.65 + roughness * 0.75);

      // Combine strata with subtle deterministic mineral layering and canyon erosion
      const microStrata = Math.sin(u * 26.0 + s * 0.19) * 0.018 * (0.3 + roughness * 0.7);
      let h = tectonicRidge + terracedMid * 0.92 + needleSpike * 1.12 + mag * 0.28 + microStrata - erosionDepth;

      // Soft lateral shoulder decay at very outer edges so monolith frames cleanly
      const edgeTaper = 0.86 + 0.14 * Math.sin(u * Math.PI);
      h = Math.max(-0.18, h * edgeTaper);

      this.elevation[baseOffset + f] = h;
      if (h > localPeak) localPeak = h;

      // Compute normalized band dominance for shader coloring
      const wSub = Math.max(0.02, energy.sub * (1 - u * 0.65) + (u < 0.26 ? mag * 0.95 : 0.0));
      const wMid = Math.max(0.02, energy.mid * Math.exp(-Math.pow((u - 0.46) / 0.34, 2)) + (u >= 0.2 && u < 0.68 ? mag * 0.8 : 0.0));
      const wAir = Math.max(0.02, energy.air * Math.pow(u, 1.15) + (u >= 0.52 ? mag * 1.25 : 0.0));
      const sum = wSub + wMid + wAir;

      const bi = bandOffset + f * 3;
      this.bands[bi] = wSub / sum;
      this.bands[bi + 1] = wMid / sum;
      this.bands[bi + 2] = wAir / sum;
    }

    if (localPeak > this.maxElevation) {
      this.maxElevation = localPeak;
    }
  }

  public recomputeAll(roughness: number): void {
    this.maxElevation = 0.05;
    for (let s = 0; s < this.timeSlices; s++) {
      this.recomputeSlice(s, roughness);
    }
  }

  /**
   * Sample elevation & bands smoothly with bilinear interpolation for arbitrary (timeNorm, freqNorm).
   */
  public sample(timeNorm: number, freqNorm: number): {
    elevation: number;
    sub: number;
    mid: number;
    air: number;
    sliceIndex: number;
  } {
    const t = Math.min(1, Math.max(0, timeNorm));
    const f = Math.min(1, Math.max(0, freqNorm));
    const sFloat = t * (this.timeSlices - 1);
    const fFloat = f * (this.freqSteps - 1);

    const s0 = Math.floor(sFloat);
    const s1 = Math.min(this.timeSlices - 1, s0 + 1);
    const sf = sFloat - s0;

    const f0 = Math.floor(fFloat);
    const f1 = Math.min(this.freqSteps - 1, f0 + 1);
    const ff = fFloat - f0;

    const idx = (s: number, k: number) => s * this.freqSteps + k;
    const e00 = this.elevation[idx(s0, f0)];
    const e10 = this.elevation[idx(s1, f0)];
    const e01 = this.elevation[idx(s0, f1)];
    const e11 = this.elevation[idx(s1, f1)];
    const elevation =
      (e00 * (1 - sf) + e10 * sf) * (1 - ff) +
      (e01 * (1 - sf) + e11 * sf) * ff;

    const bi = idx(Math.round(sFloat), Math.round(fFloat)) * 3;
    return {
      elevation,
      sub: this.bands[bi],
      mid: this.bands[bi + 1],
      air: this.bands[bi + 2],
      sliceIndex: Math.round(sFloat),
    };
  }
}
