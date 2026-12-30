import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AudioEngine, type MicResult } from '../audio/engine';
import { binToFreqHz, computeBandEnergy, FFT_BINS, freqToNoteName, uToBinIndex } from '../audio/fft';
import { buildPresetSpectrogram, PRESET_META } from '../audio/presets';
import { buildBinarySTL, triggerSTLDownload, type STLStats } from '../export/stlExporter';
import { buildSculptureGeometry, type BuiltSculpture } from '../geometry/builders';
import { SculptData } from '../geometry/sculptData';
import {
  applyPaletteToMaterial,
  createMineralMaterial,
  PALETTES,
} from '../shaders/mineralShader';
import type {
  LaserHitInfo,
  PaletteId,
  PresetId,
  SculptMode,
  SculptTelemetry,
  SculptureParams,
} from '../types';

export interface AppCallbacks {
  onTelemetry: (t: SculptTelemetry) => void;
  onLaserInfo: (info: LaserHitInfo) => void;
  onStatus: (msg: string, tone?: 'info' | 'warn' | 'ok') => void;
}

export class SculptureApp {
  private container: HTMLElement;
  private canvas: HTMLCanvasElement;
  private callbacks: AppCallbacks;
  public params: SculptureParams;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private audio = new AudioEngine();
  private data = new SculptData();

  private sculptureMesh: THREE.Mesh;
  private mineralMaterial: THREE.ShaderMaterial;
  private built: BuiltSculpture | null = null;
  private stageGroup = new THREE.Group();
  private dustPoints: THREE.Points;

  // Laser needle visual assembly
  private laserGroup = new THREE.Group();
  private laserCore: THREE.Mesh;
  private laserHalo: THREE.Mesh;
  private laserReticle: THREE.Mesh;
  private laserTip: THREE.Mesh;
  private laserColor = new THREE.Color('#6ef0ff');
  private laserTargetPos = new THREE.Vector3(0, 0.5, 0);
  private laserCurrentPos = new THREE.Vector3(0, 0.5, 0);
  private laserVisibility = 0;

  // Interaction state
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private isScrubMode = false;
  private isAutoPlaying = false;
  private isPointerDownOnMesh = false;
  private autoPlayPhase = 0;
  private sourceLabel = 'Sub-Bass Faultline';

  // Animation & timing
  private rafId = 0;
  private lastFrameTime = 0;
  private elapsedTime = 0;
  private carveProgress = 1.0;
  private lastMicRebuild = 0;
  private lastTelemetryTime = 0;
  private rebuildTimer = 0;
  private pendingRebuild = false;

  // Latest sampled laser info
  private lastLaserInfo: LaserHitInfo = {
    active: false,
    timeNorm: 0,
    freqNorm: 0.5,
    sliceIndex: 0,
    freqBin: 0,
    freqHz: 0,
    elevation: 0,
    sub: 0,
    mid: 0,
    air: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };

  private resizeObserver: ResizeObserver;
  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerDown: (e: PointerEvent) => void;
  private boundPointerUp: () => void;
  private boundPointerLeave: () => void;

  constructor(
    container: HTMLElement,
    canvas: HTMLCanvasElement,
    initialParams: SculptureParams,
    callbacks: AppCallbacks,
  ) {
    this.container = container;
    this.canvas = canvas;
    this.params = { ...initialParams };
    this.callbacks = callbacks;

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor('#07080a', 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    // Scene & subtle obsidian volumetric fog
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#07080a');
    this.scene.fog = new THREE.FogExp2('#07080a', 0.034);

    // Camera
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 120);
    this.setDefaultCameraForMode(this.params.mode, false);

    // OrbitControls
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 4.2;
    this.controls.maxDistance = 28;
    this.controls.maxPolarAngle = Math.PI * 0.88;
    this.controls.target.set(0, 0.2, 0);

    // Mineral shader material & sculpture mesh
    this.mineralMaterial = createMineralMaterial(this.params.palette, this.params.contours);
    this.sculptureMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mineralMaterial);
    this.sculptureMesh.name = 'echolith-sculpture';
    this.scene.add(this.sculptureMesh);

    // Subtle precision instrument turntable stage
    this.buildStage();
    this.scene.add(this.stageGroup);

    // Sparse ambient obsidian dust motes
    this.dustPoints = this.buildDustMotes();
    this.scene.add(this.dustPoints);

    // Laser needle assembly
    const { group, core, halo, reticle, tip } = this.buildLaserNeedle();
    this.laserGroup = group;
    this.laserCore = core;
    this.laserHalo = halo;
    this.laserReticle = reticle;
    this.laserTip = tip;
    this.laserGroup.visible = false;
    this.scene.add(this.laserGroup);

    // Resize handling
    this.renderer.setSize(w, h, false);
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    // Pointer interaction listeners for Laser Needle Scrubbing
    this.boundPointerMove = (e) => this.handlePointerMove(e);
    this.boundPointerDown = (e) => this.handlePointerDown(e);
    this.boundPointerUp = () => this.handlePointerUp();
    this.boundPointerLeave = () => this.handlePointerLeave();

    canvas.addEventListener('pointermove', this.boundPointerMove);
    canvas.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointerup', this.boundPointerUp);
    canvas.addEventListener('pointerleave', this.boundPointerLeave);

    // Immediately carve initial preset so first frame is sculpted and breathtaking
    this.loadPreset(this.params.preset, false);
    this.audio.setReverb(this.params.reverb);

    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private buildStage(): void {
    // Precision concentric hairline rings under the sculpture (instrument dial feel)
    const radii = [4.9, 5.8, 7.2];
    radii.forEach((r, idx) => {
      const segs = 128;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: idx === 0 ? 0xe2a14c : 0x5f7484,
        transparent: true,
        opacity: idx === 0 ? 0.22 : idx === 1 ? 0.11 : 0.06,
      });
      const ring = new THREE.Line(geo, mat);
      this.stageGroup.add(ring);
    });

    // Cardinal tick marks along inner bezel ring
    const tickPts: THREE.Vector3[] = [];
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const major = i % 9 === 0;
      const r0 = 4.92;
      const r1 = major ? 5.26 : 5.06;
      tickPts.push(new THREE.Vector3(Math.cos(a) * r0, 0, Math.sin(a) * r0));
      tickPts.push(new THREE.Vector3(Math.cos(a) * r1, 0, Math.sin(a) * r1));
    }
    const tickGeo = new THREE.BufferGeometry().setFromPoints(tickPts);
    const tickMat = new THREE.LineBasicMaterial({
      color: 0xaab4be,
      transparent: true,
      opacity: 0.16,
    });
    this.stageGroup.add(new THREE.LineSegments(tickGeo, tickMat));
    this.stageGroup.position.y = -1.02;
  }

  private buildDustMotes(): THREE.Points {
    const count = 160;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 3.5 + Math.random() * 14.0;
      const a = Math.random() * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = -2.2 + Math.random() * 9.5;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x9ec9d4,
      size: 0.048,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return new THREE.Points(geo, mat);
  }

  private buildLaserNeedle() {
    const group = new THREE.Group();

    // Inner white-hot slender laser shaft
    const coreGeo = new THREE.CylinderGeometry(0.012, 0.012, 5.4, 8);
    coreGeo.translate(0, 2.7, 0);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xeaffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    group.add(core);

    // Outer translucent atmospheric beam halo
    const haloGeo = new THREE.CylinderGeometry(0.075, 0.045, 5.4, 12, 1, true);
    haloGeo.translate(0, 2.7, 0);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x56e2ef,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    group.add(halo);

    // Surface reticle ring
    const retGeo = new THREE.RingGeometry(0.18, 0.24, 32);
    retGeo.rotateX(-Math.PI / 2);
    const retMat = new THREE.MeshBasicMaterial({
      color: 0x56e2ef,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const reticle = new THREE.Mesh(retGeo, retMat);
    reticle.position.y = 0.06;
    group.add(reticle);

    // Sharp glowing diamond stylus tip
    const tipGeo = new THREE.OctahedronGeometry(0.085, 0);
    tipGeo.scale(0.85, 1.5, 0.85);
    const tipMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const tip = new THREE.Mesh(tipGeo, tipMat);
    tip.position.y = 0.14;
    group.add(tip);

    return { group, core, halo, reticle, tip };
  }

  public setDefaultCameraForMode(mode: SculptMode, smooth = true): void {
    const dest =
      mode === 'canyon'
        ? new THREE.Vector3(0.4, 6.2, 12.2)
        : mode === 'shard'
          ? new THREE.Vector3(6.4, 3.8, 9.8)
          : new THREE.Vector3(4.8, 7.6, 10.6);
    if (!smooth) {
      this.camera.position.copy(dest);
    } else {
      this.camera.position.lerp(dest, 0.92);
    }
    this.controls?.target.set(0, mode === 'shard' ? 0.15 : 0.1, 0);
    this.controls?.update();
  }

  public resetCamera(): void {
    this.setDefaultCameraForMode(this.params.mode, false);
  }

  private handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  /**
   * Cleanly rebuilds the sculpture mesh and disposes previous BufferGeometry.
   */
  private rebuildGeometry(): void {
    const next = buildSculptureGeometry(this.params.mode, this.data, this.params.heightScale);
    const prevGeo = this.sculptureMesh.geometry;
    this.sculptureMesh.geometry = next.geometry;
    if (prevGeo) prevGeo.dispose();

    this.built = next;
    this.stageGroup.position.y = Math.min(-0.95, next.baseY - 0.18);
    this.emitTelemetry();
  }

  private scheduleRebuild(debounceMs = 40): void {
    this.pendingRebuild = true;
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => {
      if (!this.pendingRebuild) return;
      this.pendingRebuild = false;
      this.rebuildGeometry();
    }, debounceMs);
  }

  public loadPreset(preset: PresetId, playAudio = true): void {
    this.audio.stopMic();
    this.params.preset = preset;
    this.sourceLabel = PRESET_META[preset].name;

    const slices = buildPresetSpectrogram(preset, this.params.seed, this.data.timeSlices);
    this.data.loadSpectrogram(slices, this.params.roughness);
    this.carveProgress = 0.0;
    this.rebuildGeometry();

    if (playAudio) {
      void this.audio.playPresetAudio(preset, this.params.seed);
      this.callbacks.onStatus(`Carved "${PRESET_META[preset].name}" — sweep or scrub to hear strata`, 'ok');
    }
  }

  public async toggleMic(): Promise<boolean> {
    if (this.audio.isRecording) {
      this.audio.stopMic();
      this.callbacks.onStatus('Microphone stopped. Sculpture locked & ready to scrub or export.', 'info');
      this.emitTelemetry();
      return false;
    }

    this.isAutoPlaying = false;
    this.audio.releaseLaser();
    const result: MicResult = await this.audio.startMic();
    if (!result.ok) {
      this.callbacks.onStatus(
        result.error ?? 'Microphone unavailable. Falling back to procedural presets.',
        'warn',
      );
      this.emitTelemetry();
      return false;
    }

    this.sourceLabel = 'Live Microphone';
    this.data.clear();
    this.rebuildGeometry();
    this.callbacks.onStatus('Listening… speak, clap, or sing to carve mineral strata in real time.', 'ok');
    this.emitTelemetry();
    return true;
  }

  public async loadAudioFile(file: File): Promise<boolean> {
    const allowed = /\.(mp3|wav|ogg|m4a|flac|webm)$/i;
    if (!allowed.test(file.name) && !file.type.startsWith('audio/')) {
      this.callbacks.onStatus('Unsupported file format. Please select an .mp3 or .wav audio file.', 'warn');
      return false;
    }

    try {
      this.callbacks.onStatus(`Analyzing ${file.name}…`, 'info');
      const decoded = await this.audio.decodeAudioFile(file, this.data.timeSlices);
      this.sourceLabel = file.name.replace(/\.[^.]+$/, '').slice(0, 26);
      this.data.loadSpectrogram(decoded.slices, this.params.roughness);
      this.carveProgress = 0.0;
      this.rebuildGeometry();
      this.callbacks.onStatus(
        `Carved "${this.sourceLabel}" (${decoded.duration.toFixed(1)}s) — scrub any ridge to play.`,
        'ok',
      );
      return true;
    } catch {
      this.callbacks.onStatus(
        'Could not decode that audio file. Try a standard .mp3 or .wav recording.',
        'warn',
      );
      return false;
    }
  }

  public setMode(mode: SculptMode): void {
    if (this.params.mode === mode) return;
    this.params.mode = mode;
    this.rebuildGeometry();
    this.setDefaultCameraForMode(mode, true);
    this.callbacks.onStatus(
      `Mode: ${mode === 'canyon' ? 'Canyon (linear)' : mode === 'monolith' ? 'Monolith (radial spiral)' : 'Floating Shard (double-sided)'}`,
      'info',
    );
  }

  public setPalette(palette: PaletteId): void {
    this.params.palette = palette;
    applyPaletteToMaterial(this.mineralMaterial, palette);
    this.callbacks.onStatus(`Mineral palette: ${PALETTES[palette].label}`, 'info');
  }

  public setHeightScale(scale: number): void {
    this.params.heightScale = Math.max(0.5, Math.min(2.2, scale));
    this.scheduleRebuild(32);
  }

  public setRoughness(roughness: number): void {
    this.params.roughness = Math.max(0.0, Math.min(1.0, roughness));
    this.data.recomputeAll(this.params.roughness);
    this.scheduleRebuild(40);
  }

  public setContours(count: number): void {
    this.params.contours = Math.max(8, Math.min(40, Math.round(count)));
    this.mineralMaterial.uniforms.uContours.value = this.params.contours;
  }

  public setReverb(enabled: boolean): void {
    this.params.reverb = enabled;
    this.audio.setReverb(enabled);
  }

  public setScrubMode(active: boolean): void {
    this.isScrubMode = active;
    if (!active && !this.isAutoPlaying) {
      this.laserVisibility = 0;
      this.audio.releaseLaser();
      this.lastLaserInfo = { ...this.lastLaserInfo, active: false };
      this.callbacks.onLaserInfo(this.lastLaserInfo);
    }
    this.controls.enableRotate = true;
    this.canvas.style.cursor = active ? 'crosshair' : 'grab';
    this.emitTelemetry();
  }

  public toggleAutoPlay(): boolean {
    this.isAutoPlaying = !this.isAutoPlaying;
    if (this.isAutoPlaying) {
      this.audio.stopMic();
      this.audio.stopSourcePlayback();
      void this.audio.resume();
      this.isScrubMode = true;
      this.callbacks.onStatus('Laser needle sweep active — drag on sculpture to jump anywhere.', 'ok');
    } else {
      this.audio.releaseLaser();
      this.lastLaserInfo = { ...this.lastLaserInfo, active: false };
      this.callbacks.onLaserInfo(this.lastLaserInfo);
    }
    this.emitTelemetry();
    return this.isAutoPlaying;
  }

  public exportSTL(): STLStats | null {
    if (!this.built) return null;
    const { buffer, stats } = buildBinarySTL(this.built.stlPositions, this.built.stlIndices, {
      targetMaxSizeMm: 140,
      mode: this.params.mode,
      preset: this.sourceLabel.replace(/\s+/g, '-').toLowerCase(),
    });
    const safeName = this.sourceLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sculpture';
    const filename = `echolith-${this.params.mode}-${safeName}.stl`;
    triggerSTLDownload(buffer, filename);
    this.callbacks.onStatus(
      `Exported ${filename} (${stats.triangleCount.toLocaleString()} tris · ${(stats.byteLength / 1024 / 1024).toFixed(2)} MB · watertight)`,
      'ok',
    );
    return stats;
  }

  public exportPNG(): void {
    // Render one clean synchronous frame so preserveDrawingBuffer stays false for peak GPU perf
    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    const safeName = this.sourceLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sculpture';
    a.download = `echolith-${this.params.mode}-${safeName}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.callbacks.onStatus(`Saved high-resolution screenshot (${a.download}).`, 'ok');
  }

  /**
   * Public read-only helper for automated tests & telemetry.
   */
  public getDebugStats() {
    return {
      mode: this.params.mode,
      palette: this.params.palette,
      preset: this.params.preset,
      polyCount: this.built?.polyCount ?? 0,
      vertexCount: this.built?.vertexCount ?? 0,
      stlTriangles: this.built ? this.built.stlIndices.length / 3 : 0,
      maxElevation: this.data.maxElevation,
      isScrubMode: this.isScrubMode,
      isAutoPlaying: this.isAutoPlaying,
    };
  }

  private updatePointerNDC(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private castLaserAtPointer(triggerAudio: boolean): boolean {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.sculptureMesh, false);
    if (hits.length === 0) return false;

    const hit = hits[0];
    const uv = hit.uv ?? new THREE.Vector2(0.5, 0.5);
    const timeNorm = Math.min(1, Math.max(0, uv.x));
    const freqNorm = Math.min(1, Math.max(0, uv.y));
    const samp = this.data.sample(timeNorm, freqNorm);
    const slice = this.data.rawSlices[samp.sliceIndex];

    this.laserTargetPos.copy(hit.point);
    this.laserVisibility = 1.0;

    // Color laser needle by dominant mineral frequency band
    const pal = PALETTES[this.params.palette];
    const cSub = new THREE.Color(pal.subColor);
    const cMid = new THREE.Color(pal.midColor);
    const cAir = new THREE.Color(pal.airColor);
    this.laserColor.setRGB(
      (cSub.r * samp.sub + cMid.r * samp.mid + cAir.r * samp.air) * 1.35,
      (cSub.g * samp.sub + cMid.g * samp.mid + cAir.g * samp.air) * 1.35,
      (cSub.b * samp.sub + cMid.b * samp.mid + cAir.b * samp.air) * 1.35,
    );

    const pan = Math.max(-0.9, Math.min(0.9, hit.point.x / 4.5));
    let freqHz = Math.round(binToFreqHz(uToBinIndex(freqNorm), this.audio.getSampleRate()));

    if (triggerAudio && slice) {
      const synthRes = this.audio.triggerLaserSlice(slice, freqNorm, pan, 1.0);
      freqHz = synthRes.freqHz;
    }

    this.lastLaserInfo = {
      active: true,
      timeNorm,
      freqNorm,
      sliceIndex: samp.sliceIndex,
      freqBin: uToBinIndex(freqNorm),
      freqHz,
      elevation: samp.elevation,
      sub: samp.sub,
      mid: samp.mid,
      air: samp.air,
      worldX: hit.point.x,
      worldY: hit.point.y,
      worldZ: hit.point.z,
    };
    this.callbacks.onLaserInfo(this.lastLaserInfo);
    return true;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.isScrubMode || e.button !== 0) return;
    this.updatePointerNDC(e);
    void this.audio.resume();
    this.audio.stopSourcePlayback();
    const hit = this.castLaserAtPointer(true);
    if (hit) {
      this.isPointerDownOnMesh = true;
      this.isAutoPlaying = false;
      this.controls.enableRotate = false;
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.isScrubMode) return;
    this.updatePointerNDC(e);
    if (this.isPointerDownOnMesh) {
      this.castLaserAtPointer(true);
    } else if (!this.isAutoPlaying) {
      // Hovering in scrub mode tracks the laser indicator and auditions softly
      const hit = this.castLaserAtPointer(true);
      if (!hit) {
        this.laserVisibility = Math.max(0, this.laserVisibility - 0.15);
        this.audio.releaseLaser();
      }
    }
  }

  private handlePointerUp(): void {
    if (this.isPointerDownOnMesh) {
      this.isPointerDownOnMesh = false;
      this.controls.enableRotate = true;
      if (!this.isAutoPlaying) {
        this.audio.releaseLaser();
      }
    }
  }

  private handlePointerLeave(): void {
    if (!this.isPointerDownOnMesh && !this.isAutoPlaying) {
      this.laserVisibility = 0;
      this.audio.releaseLaser();
      this.lastLaserInfo = { ...this.lastLaserInfo, active: false };
      this.callbacks.onLaserInfo(this.lastLaserInfo);
    }
  }

  private stepAutoPlay(dt: number): void {
    const durationSec = 7.5;
    this.autoPlayPhase = (this.autoPlayPhase + dt / durationSec) % 1;
    const tNorm = this.autoPlayPhase;
    // Gently meander radially across sub/mid/air strata as needle orbits/sweeps
    const fNorm = 0.22 + 0.56 * (0.5 + 0.5 * Math.sin(tNorm * Math.PI * 6.0));
    const samp = this.data.sample(tNorm, fNorm);
    const slice = this.data.rawSlices[samp.sliceIndex];

    const hScale =
      this.params.mode === 'shard' ? 1.65 * this.params.heightScale : 2.05 * this.params.heightScale;

    let wx = 0;
    let wy = 0.4;
    let wz = 0;

    if (this.params.mode === 'canyon') {
      wx = (tNorm - 0.5) * 9.2;
      wz = (fNorm - 0.5) * 6.2;
      wy = samp.elevation * hScale + 0.18;
    } else if (this.params.mode === 'shard') {
      const theta = tNorm * Math.PI * 2;
      const phi = Math.PI * 0.42 + 0.16 * Math.sin(tNorm * Math.PI * 4);
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const elevClamped = Math.min(1.15, Math.max(-0.22, samp.elevation));
      const disp = elevClamped * Math.min(1.5, hScale) * (0.22 + 0.58 * sinP);
      const facet = 1 + 0.075 * Math.cos(theta * 3.0 + phi * 1.4);
      const r = (1.0 + disp * 0.21) * facet;
      const keelTaper = cosP < 0 ? 1.0 - 0.34 * Math.pow(-cosP, 1.35) : 1.0;
      wx = Math.cos(theta) * sinP * 2.68 * r * keelTaper;
      wz = Math.sin(theta) * sinP * 2.08 * r * keelTaper;
      wy = cosP * 1.62 * (1 + Math.max(0, elevClamped) * 0.16 * this.params.heightScale) + 0.28;
    } else {
      const angle = tNorm * Math.PI * 2;
      const rad = 0.62 + (4.45 - 0.62) * fNorm;
      wx = Math.cos(angle) * rad;
      wz = Math.sin(angle) * rad;
      wy = Math.max(-0.08, samp.elevation * hScale) + 0.24;
    }

    const localPt = new THREE.Vector3(wx, wy, wz);
    this.sculptureMesh.updateMatrixWorld();
    const worldPt = this.sculptureMesh.localToWorld(localPt);

    this.laserTargetPos.copy(worldPt);
    this.laserVisibility = 1.0;

    const pal = PALETTES[this.params.palette];
    const cSub = new THREE.Color(pal.subColor);
    const cMid = new THREE.Color(pal.midColor);
    const cAir = new THREE.Color(pal.airColor);
    this.laserColor.setRGB(
      (cSub.r * samp.sub + cMid.r * samp.mid + cAir.r * samp.air) * 1.4,
      (cSub.g * samp.sub + cMid.g * samp.mid + cAir.g * samp.air) * 1.4,
      (cSub.b * samp.sub + cMid.b * samp.mid + cAir.b * samp.air) * 1.4,
    );

    const pan = Math.max(-0.9, Math.min(0.9, worldPt.x / 4.5));
    const synthRes = slice
      ? this.audio.triggerLaserSlice(slice, fNorm, pan, 0.92)
      : { freqHz: 0, note: '—' };

    this.lastLaserInfo = {
      active: true,
      timeNorm: tNorm,
      freqNorm: fNorm,
      sliceIndex: samp.sliceIndex,
      freqBin: uToBinIndex(fNorm),
      freqHz: synthRes.freqHz,
      elevation: samp.elevation,
      sub: samp.sub,
      mid: samp.mid,
      air: samp.air,
      worldX: worldPt.x,
      worldY: worldPt.y,
      worldZ: worldPt.z,
    };
    this.callbacks.onLaserInfo(this.lastLaserInfo);
  }

  private emitTelemetry(): void {
    const energy = this.lastLaserInfo.active
      ? { sub: this.lastLaserInfo.sub, mid: this.lastLaserInfo.mid, air: this.lastLaserInfo.air }
      : this.data.latestEnergy;

    this.callbacks.onTelemetry({
      sub: energy.sub,
      mid: energy.mid,
      air: energy.air,
      elevation: this.lastLaserInfo.active ? this.lastLaserInfo.elevation : this.data.maxElevation,
      polyCount: this.built?.polyCount ?? 0,
      vertexCount: this.built?.vertexCount ?? 0,
      sliceCount: this.data.timeSlices,
      sourceLabel: this.sourceLabel,
      sampleFreqHz: this.lastLaserInfo.active ? this.lastLaserInfo.freqHz : 0,
      sampleSlice: this.lastLaserInfo.sliceIndex,
      sampleNote: this.lastLaserInfo.active ? freqToNoteName(this.lastLaserInfo.freqHz) : '—',
      isRecording: this.audio.isRecording,
      isScrubMode: this.isScrubMode,
      isScrubbing: this.isScrubMode,
      isAutoPlaying: this.isAutoPlaying,
    } as SculptTelemetry);
  }

  private tick = (now: number): void => {
    this.rafId = requestAnimationFrame(this.tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    this.elapsedTime += dt;

    // Gentle ambient drift for obsidian dust motes
    this.dustPoints.rotation.y += dt * 0.012;

    // Advance carving wavefront animation after loading preset or file
    if (this.carveProgress < 1.0) {
      this.carveProgress = Math.min(1.0, this.carveProgress + dt * 0.72);
    }

    // Live microphone capture & sculpting (throttled cleanly to ~28 Hz rebuild)
    if (this.audio.isRecording) {
      const frame = this.audio.readMicFrame();
      if (frame) {
        this.data.pushLiveSlice(frame.bins, this.params.roughness);
        if (now - this.lastMicRebuild > 36) {
          this.rebuildGeometry();
          this.lastMicRebuild = now;
        }
      }
    }

    // Auto-play laser needle sweep
    if (this.isAutoPlaying && !this.isPointerDownOnMesh) {
      this.stepAutoPlay(dt);
    }

    // Smooth subtle floating bob for Shard mode
    if (this.params.mode === 'shard') {
      this.sculptureMesh.position.y = Math.sin(this.elapsedTime * 0.8) * 0.14;
      this.sculptureMesh.rotation.y += dt * (this.isScrubMode ? 0.0 : 0.045);
    } else {
      this.sculptureMesh.position.y = 0;
      if (!this.isScrubMode && !this.isAutoPlaying) {
        this.sculptureMesh.rotation.y += dt * 0.022;
      }
    }

    // Update Laser Needle 3D visuals
    if (this.laserVisibility > 0.01) {
      this.laserCurrentPos.lerp(this.laserTargetPos, Math.min(1, dt * 18));
      this.laserGroup.visible = true;
      this.laserGroup.position.copy(this.laserCurrentPos);

      const pulse = 1 + 0.18 * Math.sin(this.elapsedTime * 8.0);
      this.laserReticle.scale.set(pulse, 1, pulse);
      this.laserTip.rotation.y += dt * 2.6;

      (this.laserHalo.material as THREE.MeshBasicMaterial).color.copy(this.laserColor);
      (this.laserReticle.material as THREE.MeshBasicMaterial).color.copy(this.laserColor);
      (this.laserHalo.material as THREE.MeshBasicMaterial).opacity = 0.25 * this.laserVisibility;
      (this.laserCore.material as THREE.MeshBasicMaterial).opacity = 0.92 * this.laserVisibility;
      (this.laserReticle.material as THREE.MeshBasicMaterial).opacity = 0.88 * this.laserVisibility;
    } else {
      this.laserGroup.visible = false;
    }

    // Update GLSL shader uniforms
    const u = this.mineralMaterial.uniforms;
    u.uTime.value = this.elapsedTime;
    u.uCarveProgress.value = this.carveProgress;
    u.uLaserPos.value.copy(this.laserCurrentPos);
    u.uLaserActive.value = this.laserVisibility;
    u.uLaserColor.value.copy(this.laserColor);

    this.controls.update();
    this.renderer.render(this.scene, this.camera);

    // Throttle DOM telemetry updates to ~18 Hz for silky 60fps rendering
    if (now - this.lastTelemetryTime > 55) {
      this.emitTelemetry();
      this.lastTelemetryTime = now;
    }
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.rebuildTimer);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointermove', this.boundPointerMove);
    this.canvas.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('pointerup', this.boundPointerUp);
    this.canvas.removeEventListener('pointerleave', this.boundPointerLeave);

    this.audio.dispose();
    this.controls.dispose();
    this.sculptureMesh.geometry.dispose();
    this.mineralMaterial.dispose();
    this.dustPoints.geometry.dispose();
    (this.dustPoints.material as THREE.Material).dispose();
    this.laserCore.geometry.dispose();
    this.laserHalo.geometry.dispose();
    this.laserReticle.geometry.dispose();
    this.laserTip.geometry.dispose();
    this.renderer.dispose();
  }
}

export { computeBandEnergy, FFT_BINS };
