import type { PaletteId, PresetId, SculptMode, SculptureParams } from './types';

export const DEFAULT_PARAMS: SculptureParams = {
  mode: 'monolith',
  palette: 'obsidian',
  preset: 'faultline',
  heightScale: 1.25,
  roughness: 0.62,
  contours: 22,
  reverb: true,
  seed: 4108,
};

const VALID_MODES: readonly SculptMode[] = ['canyon', 'monolith', 'shard'];
const VALID_PALETTES: readonly PaletteId[] = ['obsidian', 'copper', 'glacial'];
const VALID_PRESETS: readonly PresetId[] = ['faultline', 'cathedral', 'glassrain'];

function clamp(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

export function encodeParamsToHash(params: SculptureParams): string {
  const sp = new URLSearchParams();
  sp.set('v', '1');
  sp.set('mode', params.mode);
  sp.set('palette', params.palette);
  sp.set('preset', params.preset);
  sp.set('scale', params.heightScale.toFixed(2));
  sp.set('rough', params.roughness.toFixed(2));
  sp.set('contours', String(Math.round(params.contours)));
  sp.set('reverb', params.reverb ? '1' : '0');
  sp.set('seed', String(Math.abs(Math.floor(params.seed)) % 99999));
  return `#${sp.toString()}`;
}

export function decodeParamsFromHash(hash: string): SculptureParams {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return { ...DEFAULT_PARAMS };

  const sp = new URLSearchParams(raw);
  const modeRaw = sp.get('mode') as SculptMode | null;
  const paletteRaw = sp.get('palette') as PaletteId | null;
  const presetRaw = sp.get('preset') as PresetId | null;

  const mode = modeRaw && VALID_MODES.includes(modeRaw) ? modeRaw : DEFAULT_PARAMS.mode;
  const palette = paletteRaw && VALID_PALETTES.includes(paletteRaw) ? paletteRaw : DEFAULT_PARAMS.palette;
  const preset = presetRaw && VALID_PRESETS.includes(presetRaw) ? presetRaw : DEFAULT_PARAMS.preset;

  const heightScale = clamp(parseFloat(sp.get('scale') ?? ''), 0.5, 2.2, DEFAULT_PARAMS.heightScale);
  const roughness = clamp(parseFloat(sp.get('rough') ?? ''), 0.0, 1.0, DEFAULT_PARAMS.roughness);
  const contours = Math.round(clamp(parseFloat(sp.get('contours') ?? ''), 8, 40, DEFAULT_PARAMS.contours));
  const reverbParam = sp.get('reverb');
  const reverb = reverbParam === null ? DEFAULT_PARAMS.reverb : reverbParam !== '0';
  const seedRaw = parseInt(sp.get('seed') ?? '', 10);
  const seed = Number.isFinite(seedRaw) ? Math.abs(seedRaw) % 99999 : DEFAULT_PARAMS.seed;

  return { mode, palette, preset, heightScale, roughness, contours, reverb, seed };
}

export function syncHashWithoutJump(params: SculptureParams): void {
  const next = encodeParamsToHash(params);
  if (window.location.hash !== next) {
    window.history.replaceState(null, '', next);
  }
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
