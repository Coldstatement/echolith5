import { mulberry32 } from '../state';
import type { PresetId, PresetMeta } from '../types';
import { extractSpectrogram, FFT_BINS } from './fft';

export const PRESET_META: Record<PresetId, PresetMeta> = {
  faultline: {
    id: 'faultline',
    name: 'Sub-Bass Faultline',
    shortName: 'Faultline',
    subtitle: 'Tectonic drones & seismic fracture ridges',
    durationSec: 6.5,
    recommendedMode: 'monolith',
  },
  cathedral: {
    id: 'cathedral',
    name: 'Choir Cathedral',
    shortName: 'Cathedral',
    subtitle: 'Harmonic organ chords & terraced plateaus',
    durationSec: 7.0,
    recommendedMode: 'canyon',
  },
  glassrain: {
    id: 'glassrain',
    name: 'Glass Rain',
    shortName: 'Glass Rain',
    subtitle: 'Crystalline arpeggios & needle spires',
    durationSec: 6.5,
    recommendedMode: 'shard',
  },
};

export const PRESET_LIST: PresetMeta[] = [
  PRESET_META.faultline,
  PRESET_META.cathedral,
  PRESET_META.glassrain,
];

/**
 * Generates deterministic high-craft procedural PCM audio for each preset
 * so it can BOTH play natively via Web Audio AND carve an exact FFT spectrogram!
 */
export function synthesizePresetPCM(
  preset: PresetId,
  seed: number,
  sampleRate = 24000,
): Float32Array {
  const meta = PRESET_META[preset];
  const totalSamples = Math.floor(meta.durationSec * sampleRate);
  const out = new Float32Array(totalSamples);
  const rng = mulberry32(seed + (preset === 'faultline' ? 11 : preset === 'cathedral' ? 29 : 53));

  if (preset === 'faultline') {
    // Deep tectonic sub-bass pulses, pitch-dropping seismic swells, brassy fracture harmonics
    const pulseTimes = [0.25, 1.35, 2.35, 3.65, 4.75, 5.55];
    const subFreqs = [41.2, 46.25, 38.89, 55.0, 43.65, 36.7]; // E1, F#1, D#1, A1, F1, D1

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      const envGlobal = Math.sin(Math.min(1, t / 0.35) * (Math.PI / 2)) *
        Math.sin(Math.min(1, (meta.durationSec - t) / 0.45) * (Math.PI / 2));

      // Continuous subterranean tectonic drone with slow FM wobble
      const wobble = Math.sin(2 * Math.PI * 0.28 * t) * 4.5 + Math.sin(2 * Math.PI * 0.71 * t) * 1.8;
      const drone =
        0.38 * Math.sin(2 * Math.PI * 48.0 * t + wobble * 0.14) +
        0.22 * Math.sin(2 * Math.PI * 96.0 * t + wobble * 0.25) +
        0.12 * Math.sin(2 * Math.PI * 192.5 * t);

      // Periodic canyon silence / fault rift between seismic events
      const rift =
        1.0 -
        0.65 * Math.exp(-Math.pow((t - 1.9) / 0.28, 2)) -
        0.72 * Math.exp(-Math.pow((t - 4.25) / 0.32, 2));

      let pulses = 0;
      for (let p = 0; p < pulseTimes.length; p++) {
        const dt = t - pulseTimes[p];
        if (dt >= 0 && dt < 1.25) {
          const attack = Math.min(1, dt / 0.045);
          const decay = Math.exp(-dt * 2.15);
          const fDrop = subFreqs[p] * (1 + 0.9 * Math.exp(-dt * 5.2));
          const sub = Math.sin(2 * Math.PI * fDrop * dt);
          const grit = Math.tanh(sub * 2.4 + 0.7 * Math.sin(2 * Math.PI * (fDrop * 3.02) * dt));
          const spark =
            Math.exp(-dt * 14.0) *
            (Math.sin(2 * Math.PI * (1450 + p * 310) * dt) * 0.35 +
              (rng() * 2 - 1) * 0.22);
          pulses += attack * decay * (0.58 * sub + 0.32 * grit + spark);
        }
      }

      // Soft shimmer crackles along ridge crests
      const crackleGate = Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * 1.1 * t + 0.7), 6);
      const crackle = crackleGate * 0.14 * Math.sin(2 * Math.PI * (2600 + 800 * Math.sin(t * 1.8)) * t);

      out[i] = Math.tanh((drone * rift + pulses + crackle) * envGlobal * 1.15) * 0.85;
    }
  } else if (preset === 'cathedral') {
    // Rich harmonic minor-9th & open-fifth cathedral organ/choir swells with quiet nave pauses
    const chords = [
      { start: 0.0, dur: 2.35, notes: [110.0, 164.81, 220.0, 261.63, 329.63, 493.88, 659.25] }, // Am9
      { start: 1.95, dur: 2.25, notes: [87.31, 130.81, 174.61, 220.0, 261.63, 392.0, 523.25] }, // Fmaj9
      { start: 3.85, dur: 1.9, notes: [98.0, 146.83, 196.0, 293.66, 392.0, 587.33, 739.99] }, // G6/9
      { start: 5.2, dur: 1.85, notes: [110.0, 164.81, 220.0, 329.63, 440.0, 659.25, 880.0] }, // A5
    ];

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      let sum = 0;
      for (let c = 0; c < chords.length; c++) {
        const ch = chords[c];
        const dt = t - ch.start;
        if (dt >= 0 && dt < ch.dur) {
          const u = dt / ch.dur;
          const env = Math.pow(Math.sin(u * Math.PI), 0.72);
          const vibrato = 1 + 0.0045 * Math.sin(2 * Math.PI * 4.8 * dt + c);
          for (let n = 0; n < ch.notes.length; n++) {
            const f = ch.notes[n] * vibrato;
            const detune = 1 + (n % 2 === 0 ? 0.003 : -0.003);
            const partial =
              Math.sin(2 * Math.PI * f * dt) * 0.55 +
              Math.sin(2 * Math.PI * f * detune * dt + 0.9) * 0.35 +
              Math.sin(2 * Math.PI * f * 2.0 * dt) * 0.24 +
              Math.sin(2 * Math.PI * f * 3.0 * dt) * 0.09;
            // Formant-like vocal sweep
            const formant = 0.65 + 0.35 * Math.sin(2 * Math.PI * 0.4 * dt + n * 0.6);
            sum += partial * formant * env * (0.2 / Math.sqrt(ch.notes.length));
          }
        }
      }

      // Dramatic quiet nave canyon between chord swells
      const pause = 1 - 0.58 * Math.exp(-Math.pow((t - 3.62) / 0.22, 2));
      // Subtle airborne rose-window shimmer
      const shimmer =
        0.06 *
        Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * 0.55 * t), 2) *
        (Math.sin(2 * Math.PI * 2637 * t) + 0.6 * Math.sin(2 * Math.PI * 3520 * t));

      out[i] = Math.tanh((sum * pause + shimmer) * 1.45) * 0.82;
    }
  } else {
    // Glass Rain: delicate crystalline bell strikes & high-frequency arpeggios carved above deep calm basins
    const scale = [523.25, 659.25, 783.99, 987.77, 1174.66, 1318.51, 1567.98, 1975.53, 2349.32, 3135.96];
    const events: { t: number; f: number; amp: number; decay: number }[] = [];
    const numDrops = 42;
    for (let d = 0; d < numDrops; d++) {
      const baseT = (d / numDrops) * (meta.durationSec - 0.55) + 0.08;
      // Cluster droplets leaving serene silent channels between clusters
      const gapOffset = Math.sin(baseT * 1.9) * 0.14;
      const t = Math.max(0.04, Math.min(meta.durationSec - 0.3, baseT + gapOffset + (rng() - 0.5) * 0.06));
      const f = scale[Math.floor(rng() * scale.length)] * (rng() > 0.72 ? 2.0 : 1.0);
      events.push({
        t,
        f,
        amp: 0.22 + rng() * 0.26,
        decay: 3.4 + rng() * 3.8,
      });
    }

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      // Soft glassy sub bed so the shard has a delicate core
      const bed =
        0.13 * Math.sin(2 * Math.PI * 130.81 * t) * (0.45 + 0.55 * Math.sin(2 * Math.PI * 0.32 * t)) +
        0.07 * Math.sin(2 * Math.PI * 196.0 * t);

      let chimes = 0;
      for (let e = 0; e < events.length; e++) {
        const ev = events[e];
        const dt = t - ev.t;
        if (dt >= 0 && dt < 1.1) {
          const attack = Math.min(1, dt / 0.004);
          const env = attack * Math.exp(-dt * ev.decay);
          // Inharmonic crystalline FM bell partial ratio (2.756)
          const fm = Math.sin(2 * Math.PI * (ev.f * 2.756) * dt) * 1.45 * Math.exp(-dt * 9.0);
          chimes += ev.amp * env * (Math.sin(2 * Math.PI * ev.f * dt + fm) + 0.38 * Math.sin(2 * Math.PI * (ev.f * 3.0) * dt));
        }
      }

      // Fade endpoints
      const fade = Math.min(1, t / 0.15) * Math.min(1, (meta.durationSec - t) / 0.35);
      out[i] = Math.tanh((bed + chimes) * fade * 1.1) * 0.84;
    }
  }

  return out;
}

/**
 * Generates deterministic sculpture-ready 256-bin FFT slices for a preset.
 * Augments the real FFT with subtle geological contrast enhancement so every preset
 * sculpts breathtaking silhouettes (sweeping ridges, terraced plateaus, crystalline needles).
 */
export function buildPresetSpectrogram(
  preset: PresetId,
  seed: number,
  sliceCount: number,
): Float32Array[] {
  const pcm = synthesizePresetPCM(preset, seed, 24000);
  const raw = extractSpectrogram(pcm, sliceCount, 0.32);

  // Enhance visual contrast slightly per band so FFT peaks map dramatically onto mineral strata
  for (let s = 0; s < sliceCount; s++) {
    const t = s / Math.max(1, sliceCount - 1);
    const frame = raw[s];
    for (let b = 0; b < FFT_BINS; b++) {
      const f = b / (FFT_BINS - 1);
      let v = frame[b];
      if (preset === 'faultline') {
        // Amplify sweeping low/sub tectonic ridges and keep crisp crackles
        const swell = 0.65 + 0.35 * Math.sin(t * Math.PI * 5.0 + seed * 0.01);
        if (b < 24) v = Math.min(1, v * 1.25 * swell + 0.06 * (1 - f) * swell);
        else if (b < 96) v = Math.min(1, Math.pow(v, 0.88) * 1.15);
      } else if (preset === 'cathedral') {
        // Emphasize harmonic terraced mid bands
        if (b >= 6 && b < 84) v = Math.min(1, Math.pow(v, 0.82) * 1.22);
      } else {
        // Glass Rain: razor-sharp crystalline spikes in upper bins + clean silence pools
        if (b >= 40) v = Math.min(1, Math.pow(v, 0.72) * 1.42);
        else v *= 0.78;
      }
      frame[b] = Math.min(1, Math.max(0, v));
    }
  }
  return raw;
}
