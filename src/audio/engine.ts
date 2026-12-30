import {
  binToFreqHz,
  computeBandEnergy,
  extractSpectrogram,
  FFT_BINS,
  FFT_SIZE,
  freqToNoteName,
} from './fft';
import { PRESET_META, synthesizePresetPCM } from './presets';
import type { BandEnergy, PresetId } from '../types';

export interface MicResult {
  ok: boolean;
  error?: string;
}

/**
 * Generates an in-memory lush stone-cathedral impulse response for ConvolverNode reverb.
 */
function createImpulseResponse(ctx: AudioContext, duration = 2.6, decay = 2.8): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      // Slight pre-delay early reflections
      const early =
        i === Math.floor(sampleRate * (0.018 + ch * 0.004)) ? 0.55 :
        i === Math.floor(sampleRate * (0.037 + ch * 0.007)) ? 0.38 :
        i === Math.floor(sampleRate * (0.061 + ch * 0.005)) ? 0.25 : 0;
      const noise = (Math.random() * 2 - 1) * env;
      // Dark obsidian absorption lowpass
      lp = lp * 0.62 + noise * 0.38;
      data[i] = lp * 0.7 + early;
    }
  }
  return impulse;
}

interface SynthVoice {
  osc: OscillatorNode;
  gain: GainNode;
  filter: BiquadFilterNode;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private panner: StereoPannerNode | null = null;
  private reverbEnabled = true;

  // Live mic state
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micFreqData = new Uint8Array(FFT_BINS);
  private micFloatBuf = new Float32Array(FFT_BINS);
  public isRecording = false;

  // Active source playback (preset or uploaded file)
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private sourcePlayGain: GainNode | null = null;

  // Laser needle additive oscillator/filter bank (6 voices driven by real FFT peaks)
  private voices: SynthVoice[] = [];
  private synthBus: GainNode | null = null;
  private synthActive = false;
  private lastLaserFreq = 220;
  private lastLaserNote = 'A3';

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE; // strictly 512 as required
    analyser.smoothingTimeConstant = 0.72;
    analyser.minDecibels = -84;
    analyser.maxDecibels = -16;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.78;

    const dryGain = ctx.createGain();
    dryGain.gain.value = this.reverbEnabled ? 0.68 : 1.0;

    const wetGain = ctx.createGain();
    wetGain.gain.value = this.reverbEnabled ? 0.44 : 0.0;

    const convolver = ctx.createConvolver();
    convolver.buffer = createImpulseResponse(ctx, 2.6, 2.6);

    const panner = ctx.createStereoPanner();
    panner.pan.value = 0;

    const synthBus = ctx.createGain();
    synthBus.gain.value = 0.0;

    const sourcePlayGain = ctx.createGain();
    sourcePlayGain.gain.value = 0.62;

    // Routing: synthBus -> panner -> dry/wet -> master -> destination
    panner.connect(dryGain);
    panner.connect(convolver);
    convolver.connect(wetGain);
    dryGain.connect(masterGain);
    wetGain.connect(masterGain);

    synthBus.connect(panner);
    sourcePlayGain.connect(analyser);
    sourcePlayGain.connect(dryGain);
    sourcePlayGain.connect(convolver);

    masterGain.connect(ctx.destination);

    // Build 6-voice harmonic oscillator + filter bank for Laser Needle resynthesis
    const types: OscillatorType[] = ['sine', 'triangle', 'sine', 'triangle', 'sine', 'sine'];
    const voices: SynthVoice[] = [];
    for (let i = 0; i < 6; i++) {
      const osc = ctx.createOscillator();
      osc.type = types[i];
      osc.frequency.value = 110 * (i + 1);

      const filter = ctx.createBiquadFilter();
      filter.type = i === 0 ? 'lowpass' : 'bandpass';
      filter.frequency.value = i === 0 ? 420 : 220 * (i + 1);
      filter.Q.value = i === 0 ? 1.0 : 2.2;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(synthBus);
      osc.start();

      voices.push({ osc, gain, filter });
    }

    this.ctx = ctx;
    this.analyser = analyser;
    this.dryGain = dryGain;
    this.wetGain = wetGain;
    this.panner = panner;
    this.synthBus = synthBus;
    this.sourcePlayGain = sourcePlayGain;
    this.voices = voices;
    return ctx;
  }

  public async resume(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    return ctx.state === 'running';
  }

  public setReverb(enabled: boolean): void {
    this.reverbEnabled = enabled;
    if (!this.ctx || !this.dryGain || !this.wetGain) return;
    const now = this.ctx.currentTime;
    this.dryGain.gain.setTargetAtTime(enabled ? 0.68 : 1.0, now, 0.05);
    this.wetGain.gain.setTargetAtTime(enabled ? 0.44 : 0.0, now, 0.05);
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  public stopSourcePlayback(): void {
    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.stop();
        this.activeBufferSource.disconnect();
      } catch {
        // already stopped
      }
      this.activeBufferSource = null;
    }
  }

  public async startMic(): Promise<MicResult> {
    this.stopSourcePlayback();
    this.releaseLaser();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        ok: false,
        error: 'Microphone API unavailable in this browser. Loaded procedural preset instead.',
      };
    }

    try {
      const ctx = this.ensureContext();
      if (!ctx || !this.analyser) {
        return { ok: false, error: 'Web Audio API unavailable in this browser.' };
      }
      await this.resume();

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);
      this.micSource.connect(this.analyser);
      this.isRecording = true;
      return { ok: true };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      let msg = 'Microphone access was denied. Using preset audio instead.';
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        msg = 'No microphone detected. Try uploading an MP3/WAV or using a preset.';
      } else if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        msg = 'Microphone permission denied. Falling back cleanly to presets & file upload.';
      } else if (name === 'NotReadableError') {
        msg = 'Microphone is busy in another app. Try presets or upload an audio file.';
      }
      return { ok: false, error: msg };
    }
  }

  public stopMic(): void {
    this.isRecording = false;
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
  }

  /**
   * Captures the latest 256-bin FFT frame from the live AnalyserNode.
   */
  public readMicFrame(): { bins: Float32Array; energy: BandEnergy } | null {
    if (!this.isRecording || !this.analyser) return null;
    this.analyser.getByteFrequencyData(this.micFreqData);
    for (let i = 0; i < FFT_BINS; i++) {
      this.micFloatBuf[i] = this.micFreqData[i] / 255;
    }
    return {
      bins: this.micFloatBuf,
      energy: computeBandEnergy(this.micFloatBuf),
    };
  }

  /**
   * Decodes an uploaded MP3/WAV/OGG file into mono PCM and extracts `sliceCount` FFT slices.
   * Also keeps the AudioBuffer ready for live playback if requested.
   */
  public async decodeAudioFile(
    file: File,
    sliceCount: number,
  ): Promise<{ slices: Float32Array[]; duration: number; sampleRate: number }> {
    const ctx = this.ensureContext();
    if (!ctx) throw new Error('Web Audio API is unavailable.');
    await this.resume();

    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

    // Downmix to mono cleanly
    const len = audioBuffer.length;
    const mono = new Float32Array(len);
    const chCount = audioBuffer.numberOfChannels;
    for (let ch = 0; ch < chCount; ch++) {
      const data = audioBuffer.getChannelData(ch);
      const gain = 1 / chCount;
      for (let i = 0; i < len; i++) {
        mono[i] += data[i] * gain;
      }
    }

    // Play the uploaded audio gently through AnalyserNode while sculpting completes
    this.stopMic();
    this.stopSourcePlayback();
    if (this.sourcePlayGain) {
      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(this.sourcePlayGain);
      src.onended = () => {
        if (this.activeBufferSource === src) this.activeBufferSource = null;
      };
      this.activeBufferSource = src;
      src.start(0);
    }

    const slices = extractSpectrogram(mono, sliceCount, 0.36);
    return {
      slices,
      duration: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
    };
  }

  /**
   * Plays a procedural preset via Web Audio so users immediately hear what carved the monolith.
   */
  public async playPresetAudio(preset: PresetId, seed: number): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx || !this.sourcePlayGain) return;
    await this.resume();
    this.stopMic();
    this.stopSourcePlayback();

    const sampleRate = 24000;
    const pcm = synthesizePresetPCM(preset, seed, sampleRate);
    const buf = ctx.createBuffer(1, pcm.length, sampleRate);
    buf.getChannelData(0).set(pcm);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.sourcePlayGain);
    src.onended = () => {
      if (this.activeBufferSource === src) this.activeBufferSource = null;
    };
    this.activeBufferSource = src;
    src.start(0);
    void PRESET_META[preset];
  }

  /**
   * Drives the 6-voice oscillator/filter bank from the exact FFT slice under the Laser Needle.
   * Spatializes stereo panning from pan [-1..1] and shifts harmonic emphasis by freqNorm [0..1].
   */
  public triggerLaserSlice(
    slice: Float32Array,
    freqNorm: number,
    pan: number,
    intensity = 1.0,
  ): { freqHz: number; note: string } {
    const ctx = this.ensureContext();
    if (!ctx || !this.synthBus || !this.panner) {
      return { freqHz: this.lastLaserFreq, note: this.lastLaserNote };
    }
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const clampedPan = Math.max(-0.92, Math.min(0.92, pan));
    this.panner.pan.setTargetAtTime(clampedPan, now, 0.035);

    // Pick 6 strong spectral peaks spanning sub/mid/air with pitch bias toward hovered ridge
    const sampleRate = ctx.sampleRate || 48000;
    const focusBin = Math.max(1, Math.min(FFT_BINS - 2, Math.floor(Math.pow(freqNorm, 1.55) * (FFT_BINS - 4) + 1)));
    const pickedBins: { bin: number; mag: number }[] = [];

    // Sample 6 windows across spectrum, boosting sensitivity near the laser's radial frequency coordinate
    const ranges = [
      [1, 6],
      [6, 14],
      [14, 28],
      [28, 56],
      [56, 112],
      [112, 220],
    ];

    for (let r = 0; r < ranges.length; r++) {
      const [lo, hi] = ranges[r];
      let bestBin = lo;
      let bestScore = -1;
      for (let b = lo; b < hi; b++) {
        const dist = Math.abs(b - focusBin) / FFT_BINS;
        const prox = 0.55 + 0.9 * Math.exp(-dist * 7.5);
        const score = slice[b] * prox;
        if (score > bestScore) {
          bestScore = score;
          bestBin = b;
        }
      }
      pickedBins.push({ bin: bestBin, mag: slice[bestBin] });
    }

    let dominantBin = pickedBins[0].bin;
    let dominantWeight = -1;

    for (let i = 0; i < this.voices.length; i++) {
      const voice = this.voices[i];
      const { bin, mag } = pickedBins[i];
      let freq = binToFreqHz(bin, sampleRate);
      // Fold extreme highs slightly so laser playback stays musical & warm rather than piercing
      if (freq < 48) freq = 48 + freq * 0.5;
      if (freq > 3600) freq = 1800 + (freq - 3600) * 0.25;
      // Subtle pitch shift tied to user radial position
      const pitchShift = 0.72 + freqNorm * 0.78;
      freq = Math.max(42, Math.min(4200, freq * (i < 2 ? 0.85 + freqNorm * 0.35 : pitchShift)));

      const distToFocus = Math.abs(bin - focusBin) / FFT_BINS;
      const focusBoost = 0.45 + 0.85 * Math.exp(-distToFocus * 6.0);
      const voiceAmp = Math.min(0.32, Math.pow(mag, 0.9) * focusBoost * (i === 0 ? 0.28 : 0.16));

      voice.osc.frequency.setTargetAtTime(freq, now, 0.032);
      voice.filter.frequency.setTargetAtTime(Math.min(8000, freq * (i === 0 ? 2.4 : 1.8)), now, 0.045);
      voice.gain.gain.setTargetAtTime(voiceAmp, now, 0.035);

      if (voiceAmp > dominantWeight) {
        dominantWeight = voiceAmp;
        dominantBin = bin;
      }
    }

    const totalEnergy = computeBandEnergy(slice).total;
    const masterAmp = Math.min(0.75, Math.max(0.08, totalEnergy * 1.15) * intensity);
    this.synthBus.gain.setTargetAtTime(masterAmp, now, 0.035);
    this.synthActive = true;

    this.lastLaserFreq = Math.round(binToFreqHz(dominantBin, sampleRate));
    this.lastLaserNote = freqToNoteName(this.lastLaserFreq);
    return { freqHz: this.lastLaserFreq, note: this.lastLaserNote };
  }

  public releaseLaser(): void {
    if (!this.synthActive || !this.ctx || !this.synthBus) return;
    const now = this.ctx.currentTime;
    this.synthBus.gain.setTargetAtTime(0.0, now, 0.09);
    this.synthActive = false;
  }

  public dispose(): void {
    this.stopMic();
    this.stopSourcePlayback();
    this.releaseLaser();
    for (const v of this.voices) {
      try {
        v.osc.stop();
        v.osc.disconnect();
      } catch {
        // ignore
      }
    }
    this.voices = [];
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
  }
}
