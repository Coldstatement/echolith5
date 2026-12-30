import './style.css';
import { freqToNoteName } from './audio/fft';
import { SculptureApp } from './scene/SculptureApp';
import { decodeParamsFromHash, encodeParamsToHash, syncHashWithoutJump } from './state';
import type { LaserHitInfo, PaletteId, PresetId, SculptMode, SculptTelemetry } from './types';

// DOM references
const viewport = document.querySelector<HTMLElement>('.viewport')!;
const canvas = document.querySelector<HTMLCanvasElement>('#echolith-canvas')!;
const statusToast = document.querySelector<HTMLParagraphElement>('#status-toast')!;

// HUD Telemetry
const hudSource = document.querySelector<HTMLElement>('#hud-source')!;
const meterSub = document.querySelector<HTMLElement>('#meter-sub')!;
const meterMid = document.querySelector<HTMLElement>('#meter-mid')!;
const meterAir = document.querySelector<HTMLElement>('#meter-air')!;
const valSub = document.querySelector<HTMLElement>('#val-sub')!;
const valMid = document.querySelector<HTMLElement>('#val-mid')!;
const valAir = document.querySelector<HTMLElement>('#val-air')!;
const hudElev = document.querySelector<HTMLElement>('#hud-elev')!;
const hudPolys = document.querySelector<HTMLElement>('#hud-polys')!;
const hudFreq = document.querySelector<HTMLElement>('#hud-freq')!;

// Laser floating coordinate badge
const laserBadge = document.querySelector<HTMLElement>('#laser-badge')!;
const badgeNote = document.querySelector<HTMLElement>('#badge-note')!;
const badgeFreq = document.querySelector<HTMLElement>('#badge-freq')!;
const badgeElev = document.querySelector<HTMLElement>('#badge-elev')!;

// Toolbar & Top-Right controls
const toolbar = document.querySelector<HTMLElement>('#main-toolbar')!;
const btnMic = document.querySelector<HTMLButtonElement>('#btn-mic')!;
const btnUpload = document.querySelector<HTMLButtonElement>('#btn-upload')!;
const fileInput = document.querySelector<HTMLInputElement>('#audio-file-input')!;
const btnScrub = document.querySelector<HTMLButtonElement>('#btn-scrub')!;
const btnSweep = document.querySelector<HTMLButtonElement>('#btn-sweep')!;
const iconPlay = document.querySelector<SVGElement>('#icon-play')!;
const iconPause = document.querySelector<SVGElement>('#icon-pause')!;
const labelSweep = document.querySelector<HTMLElement>('#label-sweep')!;
const btnSTL = document.querySelector<HTMLButtonElement>('#btn-stl')!;
const btnPNG = document.querySelector<HTMLButtonElement>('#btn-png')!;
const btnTune = document.querySelector<HTMLButtonElement>('#btn-tune')!;
const tunePopover = document.querySelector<HTMLElement>('#tune-popover')!;
const btnResetCam = document.querySelector<HTMLButtonElement>('#btn-reset-cam')!;
const btnShareUrl = document.querySelector<HTMLButtonElement>('#btn-share-url')!;

const presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.preset-btn'));
const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));
const paletteBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.swatch-btn'));

const rangeScale = document.querySelector<HTMLInputElement>('#range-scale')!;
const rangeRough = document.querySelector<HTMLInputElement>('#range-rough')!;
const rangeContours = document.querySelector<HTMLInputElement>('#range-contours')!;
const valScale = document.querySelector<HTMLElement>('#val-scale')!;
const valRough = document.querySelector<HTMLElement>('#val-rough')!;
const valContours = document.querySelector<HTMLElement>('#val-contours')!;
const toggleReverb = document.querySelector<HTMLInputElement>('#toggle-reverb')!;

// Status toast helper
let toastTimer = 0;
function showStatus(msg: string, tone: 'info' | 'warn' | 'ok' = 'info', duration = 3600): void {
  statusToast.textContent = msg;
  statusToast.dataset.tone = tone;
  statusToast.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    statusToast.classList.remove('is-visible');
  }, duration);
}

// Track pointer position for subtle laser coordinate badge placement
let pointerX = window.innerWidth * 0.5;
let pointerY = window.innerHeight * 0.5;
canvas.addEventListener('pointermove', (e) => {
  pointerX = e.clientX;
  pointerY = e.clientY;
});

function updateTelemetry(t: SculptTelemetry): void {
  hudSource.textContent = t.sourceLabel;

  const sPct = Math.round(t.sub * 100);
  const mPct = Math.round(t.mid * 100);
  const aPct = Math.round(t.air * 100);

  meterSub.style.width = `${sPct}%`;
  meterMid.style.width = `${mPct}%`;
  meterAir.style.width = `${aPct}%`;
  valSub.textContent = String(sPct).padStart(2, '0');
  valMid.textContent = String(mPct).padStart(2, '0');
  valAir.textContent = String(aPct).padStart(2, '0');

  hudElev.textContent = `${t.elevation >= 0 ? '+' : ''}${t.elevation.toFixed(2)}m`;
  hudPolys.textContent = t.polyCount.toLocaleString();
  hudFreq.textContent = t.sampleFreqHz > 0 ? `${t.sampleFreqHz} Hz` : '—';

  btnMic.setAttribute('aria-pressed', String(t.isRecording));
  btnScrub.setAttribute('aria-pressed', String(t.isScrubbing));
  btnSweep.setAttribute('aria-pressed', String(t.isAutoPlaying));
  iconPlay.toggleAttribute('hidden', t.isAutoPlaying);
  iconPause.toggleAttribute('hidden', !t.isAutoPlaying);
  labelSweep.textContent = t.isAutoPlaying ? 'Pause' : 'Play';
}

function updateLaserBadge(info: LaserHitInfo): void {
  if (!info.active || !app.getDebugStats().isScrubMode) {
    laserBadge.hidden = true;
    return;
  }
  if (app.getDebugStats().isAutoPlaying) {
    // Keep readout cleanly anchored in the top-left HUD during auto-play
    laserBadge.hidden = true;
    return;
  }
  laserBadge.hidden = false;
  badgeNote.textContent = freqToNoteName(info.freqHz);
  badgeFreq.textContent = `${info.freqHz} Hz`;
  badgeElev.textContent = `${info.elevation >= 0 ? '+' : ''}${info.elevation.toFixed(2)}m`;

  const x = Math.min(window.innerWidth - 180, Math.max(12, pointerX));
  const y = Math.min(window.innerHeight - 90, Math.max(60, pointerY));
  laserBadge.style.left = `${x}px`;
  laserBadge.style.top = `${y}px`;
}

// Initialize from deterministic URL hash
const initialParams = decodeParamsFromHash(window.location.hash);

const app = new SculptureApp(viewport, canvas, initialParams, {
  onTelemetry: updateTelemetry,
  onLaserInfo: updateLaserBadge,
  onStatus: (msg, tone) => showStatus(msg, tone),
});

// Expose lightweight read-only inspection handle for verification
(window as unknown as { __echolith?: { getStats: () => ReturnType<SculptureApp['getDebugStats']>; app: SculptureApp } }).__echolith = {
  getStats: () => app.getDebugStats(),
  app,
};

// Sync initial UI state from URL hash params
function syncControlsFromParams(): void {
  const p = app.params;
  modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === p.mode)));
  presetBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === p.preset)));
  paletteBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.palette === p.palette)));

  rangeScale.value = String(p.heightScale);
  valScale.textContent = `${p.heightScale.toFixed(2)}×`;
  rangeRough.value = String(p.roughness);
  valRough.textContent = p.roughness.toFixed(2);
  rangeContours.value = String(p.contours);
  valContours.textContent = String(p.contours);
  toggleReverb.checked = p.reverb;
}
syncControlsFromParams();

// Wire Popover anchor fallback for browsers without CSS anchor positioning
if (tunePopover && btnTune) {
  tunePopover.addEventListener('toggle', (ev) => {
    const isOpen = (ev as ToggleEvent).newState === 'open';
    btnTune.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen || CSS.supports('position-area', 'block-end')) return;
    const t = btnTune.getBoundingClientRect();
    const m = tunePopover.getBoundingClientRect();
    tunePopover.style.top = `${Math.min(window.innerHeight - m.height - 12, t.bottom + 8)}px`;
    tunePopover.style.left = `${Math.max(12, Math.min(t.right - m.width, window.innerWidth - m.width - 12))}px`;
  });
}

// Conditional popover polyfill loader (only if native popover missing)
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  // Graceful fallback: simple toggle display
  btnTune.addEventListener('click', () => {
    const open = tunePopover.classList.toggle(':popover-open');
    btnTune.setAttribute('aria-expanded', String(open));
    const t = btnTune.getBoundingClientRect();
    tunePopover.style.top = `${t.bottom + 8}px`;
    tunePopover.style.right = `16px`;
    tunePopover.style.left = 'auto';
  });
}

// Roving tabindex fallback for toolbar ONLY when native focusgroup is unavailable
if (!('focusGroup' in HTMLElement.prototype)) {
  const items = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button'));
  items.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
  toolbar.addEventListener('focusin', (e) => {
    const target = e.target as HTMLButtonElement;
    if (items.includes(target)) {
      items.forEach((b) => (b.tabIndex = b === target ? 0 : -1));
    }
  });
  toolbar.addEventListener('keydown', (e) => {
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    const rtl = getComputedStyle(toolbar).direction === 'rtl';
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + (rtl ? -1 : 1) + items.length) % items.length;
    else if (e.key === 'ArrowLeft') next = (idx + (rtl ? 1 : -1) + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next !== -1) {
      e.preventDefault();
      items[next].focus();
    }
  });
}

// Wire toolbar controls
btnMic.addEventListener('click', async () => {
  await app.toggleMic();
});

btnUpload.addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const ok = await app.loadAudioFile(file);
  if (ok) {
    presetBtns.forEach((b) => b.setAttribute('aria-pressed', 'false'));
  }
});

presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.preset as PresetId;
    presetBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    app.loadPreset(preset, true);
    syncHashWithoutJump(app.params);
  });
});

modeBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode as SculptMode;
    modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    app.setMode(mode);
    syncHashWithoutJump(app.params);
  });
});

paletteBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const palette = btn.dataset.palette as PaletteId;
    paletteBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    app.setPalette(palette);
    syncHashWithoutJump(app.params);
  });
});

btnScrub.addEventListener('click', () => {
  const next = btnScrub.getAttribute('aria-pressed') !== 'true';
  app.setScrubMode(next);
  showStatus(
    next
      ? 'Laser Scrub active — hover or drag across any ridge to synthesize its strata.'
      : 'Orbit Mode — drag to inspect sculpture.',
    'info',
  );
});

btnSweep.addEventListener('click', () => {
  const playing = app.toggleAutoPlay();
  btnSweep.setAttribute('aria-pressed', String(playing));
});

btnSTL.addEventListener('click', () => {
  const stats = app.exportSTL();
  if (!stats) {
    showStatus('Nothing sculpted yet to export.', 'warn');
  }
});

btnPNG.addEventListener('click', () => {
  app.exportPNG();
});

// Range sliders with live CSS progress variable fallback
function bindSlider(
  input: HTMLInputElement,
  onChange: (val: number) => void,
): void {
  const updateProgress = () => {
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const v = parseFloat(input.value);
    const pct = ((v - min) / (max - min)) * 100;
    input.style.setProperty('--progress', `${pct}%`);
  };
  updateProgress();
  input.addEventListener('input', () => {
    updateProgress();
    onChange(parseFloat(input.value));
    syncHashWithoutJump(app.params);
  });
}

bindSlider(rangeScale, (v) => {
  valScale.textContent = `${v.toFixed(2)}×`;
  app.setHeightScale(v);
});

bindSlider(rangeRough, (v) => {
  valRough.textContent = v.toFixed(2);
  app.setRoughness(v);
});

bindSlider(rangeContours, (v) => {
  const c = Math.round(v);
  valContours.textContent = String(c);
  app.setContours(c);
});

toggleReverb.addEventListener('change', () => {
  app.setReverb(toggleReverb.checked);
  syncHashWithoutJump(app.params);
  showStatus(toggleReverb.checked ? 'Cathedral convolution reverb ON' : 'Reverb OFF (dry)', 'info');
});

btnResetCam.addEventListener('click', () => {
  app.resetCamera();
  showStatus('Camera reset.', 'info', 2000);
});

btnShareUrl.addEventListener('click', async () => {
  const hash = encodeParamsToHash(app.params);
  window.history.replaceState(null, '', hash);
  const fullUrl = `${window.location.origin}${window.location.pathname}${hash}`;
  try {
    await navigator.clipboard.writeText(fullUrl);
    showStatus('Snapshot link copied to clipboard.', 'ok');
  } catch {
    showStatus('Snapshot parameters saved to URL hash.', 'ok');
  }
});

// React to external URL hash changes (back/forward or pasted seed)
window.addEventListener('hashchange', () => {
  const p = decodeParamsFromHash(window.location.hash);
  app.setPalette(p.palette);
  app.setContours(p.contours);
  app.setReverb(p.reverb);
  app.setHeightScale(p.heightScale);
  app.setRoughness(p.roughness);
  if (p.mode !== app.params.mode) app.setMode(p.mode);
  if (p.preset !== app.params.preset) app.loadPreset(p.preset, false);
  syncControlsFromParams();
});

// Clean keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (e.code === 'Space') {
    e.preventDefault();
    app.toggleAutoPlay();
  } else if (e.key === 's' || e.key === 'S') {
    const next = btnScrub.getAttribute('aria-pressed') !== 'true';
    app.setScrubMode(next);
    showStatus(next ? 'Laser Scrub active.' : 'Orbit Mode.', 'info', 2200);
  } else if (e.key === 'r' || e.key === 'R') {
    app.resetCamera();
  } else if (e.key === '1') {
    app.loadPreset('faultline', true);
    syncControlsFromParams();
    syncHashWithoutJump(app.params);
  } else if (e.key === '2') {
    app.loadPreset('cathedral', true);
    syncControlsFromParams();
    syncHashWithoutJump(app.params);
  } else if (e.key === '3') {
    app.loadPreset('glassrain', true);
    syncControlsFromParams();
    syncHashWithoutJump(app.params);
  }
});

// Ensure URL hash reflects initial state subtly
syncHashWithoutJump(app.params);
showStatus('Drag to orbit · Press Play or Scrub to hear the mineral strata.', 'info', 4600);
