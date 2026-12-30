export type SculptMode = 'canyon' | 'monolith' | 'shard';
export type PaletteId = 'obsidian' | 'copper' | 'glacial';
export type PresetId = 'faultline' | 'cathedral' | 'glassrain';
export type SourceKind = 'preset' | 'mic' | 'upload';

export interface SculptureParams {
  mode: SculptMode;
  palette: PaletteId;
  preset: PresetId;
  heightScale: number; // 0.5 .. 2.2
  roughness: number; // 0.0 .. 1.0 (terrace sharpness & crystalline etching)
  contours: number; // 8 .. 40
  reverb: boolean;
  seed: number;
}

export interface PresetMeta {
  id: PresetId;
  name: string;
  shortName: string;
  subtitle: string;
  durationSec: number;
  recommendedMode: SculptMode;
}

export interface BandEnergy {
  sub: number; // 0..1
  mid: number; // 0..1
  air: number; // 0..1
  total: number; // 0..1
}

export interface SculptTelemetry {
  sub: number;
  mid: number;
  air: number;
  elevation: number; // peak or sampled elevation in meters (virtual units)
  polyCount: number;
  vertexCount: number;
  sliceCount: number;
  sourceLabel: string;
  sampleFreqHz: number;
  sampleSlice: number;
  sampleNote: string;
  isRecording: boolean;
  isScrubbing: boolean;
  isAutoPlaying: boolean;
}

export interface LaserHitInfo {
  active: boolean;
  timeNorm: number; // 0..1
  freqNorm: number; // 0..1
  sliceIndex: number;
  freqBin: number;
  freqHz: number;
  elevation: number;
  sub: number;
  mid: number;
  air: number;
  worldX: number;
  worldY: number;
  worldZ: number;
}
