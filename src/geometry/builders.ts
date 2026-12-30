import * as THREE from 'three';
import type { SculptMode } from '../types';
import type { SculptData } from './sculptData';

export interface BuiltSculpture {
  geometry: THREE.BufferGeometry;
  stlPositions: Float32Array;
  stlIndices: Uint32Array;
  polyCount: number;
  vertexCount: number;
  baseY: number;
}

/**
 * Helper to compute triangle count & append clean flat/smooth normals onto a render mesh.
 * For STL export, we also maintain a welded, strictly watertight index mesh (zero T-junctions).
 */
function finalizeRenderGeometry(
  positions: number[],
  uvs: number[],
  elevations: number[],
  bands: number[],
  isSide: number[],
  indices: number[],
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aElevation', new THREE.Float32BufferAttribute(elevations, 1));
  geo.setAttribute('aBands', new THREE.Float32BufferAttribute(bands, 3));
  geo.setAttribute('aIsSide', new THREE.Float32BufferAttribute(isSide, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 1) CANYON MODE (Linear Time x Log Frequency)
 * High-res sculpted top terrain + 4 closed vertical cliff walls + solid flat bottom plate.
 * Strictly watertight 2-manifold mesh.
 */
function buildCanyon(data: SculptData, heightScale: number): BuiltSculpture {
  const nx = data.timeSlices; // 128
  const nz = data.freqSteps;  // 72
  const widthX = 9.2;
  const depthZ = 6.2;
  const baseDepth = 1.05;
  const baseY = -baseDepth;
  const hScale = 2.05 * heightScale;

  // --- Watertight welded STL mesh ---
  // Top grid: indices [0 .. nx*nz - 1]
  // Bottom perimeter ring mirrored directly below top perimeter, plus center bottom vertex for fan?
  // Wait: even simpler and strictly 2-manifold with zero distortion: a matching bottom grid or perimeter ring!
  // Let's use bottom grid edge vertices + single center bottom vertex for ultra-clean watertight fan.
  const stlPos: number[] = [];
  const stlIdx: number[] = [];

  // Push top vertices
  const topH = (s: number, f: number) => data.elevation[s * nz + f] * hScale + 0.16;
  const topIdx = (s: number, f: number) => s * nz + f;

  for (let s = 0; s < nx; s++) {
    const u = s / (nx - 1);
    const x = (u - 0.5) * widthX;
    for (let f = 0; f < nz; f++) {
      const v = f / (nz - 1);
      const z = (v - 0.5) * depthZ;
      stlPos.push(x, topH(s, f), z);
    }
  }

  // Build ordered perimeter ring (CCW when viewed from +Y)
  const topRing: number[] = [];
  // +Z edge: s from 0..nx-1 at f=nz-1
  for (let s = 0; s < nx; s++) topRing.push(topIdx(s, nz - 1));
  // +X edge: f from nz-2..0 at s=nx-1
  for (let f = nz - 2; f >= 0; f--) topRing.push(topIdx(nx - 1, f));
  // -Z edge: s from nx-2..0 at f=0
  for (let s = nx - 2; s >= 0; s--) topRing.push(topIdx(s, 0));
  // -X edge: f from 1..nz-2 at s=0
  for (let f = 1; f <= nz - 2; f++) topRing.push(topIdx(0, f));

  const ringLen = topRing.length;
  const botRing: number[] = [];
  for (let i = 0; i < ringLen; i++) {
    const ti = topRing[i];
    const bx = stlPos[ti * 3];
    const bz = stlPos[ti * 3 + 2];
    botRing.push(stlPos.length / 3);
    stlPos.push(bx, baseY, bz);
  }

  const botCenterIdx = stlPos.length / 3;
  stlPos.push(0, baseY, 0);

  // Top surface triangles (outward +Y)
  for (let s = 0; s < nx - 1; s++) {
    for (let f = 0; f < nz - 1; f++) {
      const a = topIdx(s, f);
      const b = topIdx(s + 1, f);
      const c = topIdx(s + 1, f + 1);
      const d = topIdx(s, f + 1);
      stlIdx.push(a, d, c);
      stlIdx.push(a, c, b);
    }
  }

  // Vertical side skirt walls connecting topRing to botRing (outward normals)
  for (let i = 0; i < ringLen; i++) {
    const next = (i + 1) % ringLen;
    const t0 = topRing[i];
    const t1 = topRing[next];
    const b0 = botRing[i];
    const b1 = botRing[next];
    stlIdx.push(t0, b0, b1);
    stlIdx.push(t0, b1, t1);
  }

  // Flat bottom cap fan (outward -Y)
  for (let i = 0; i < ringLen; i++) {
    const next = (i + 1) % ringLen;
    stlIdx.push(botCenterIdx, botRing[next], botRing[i]);
  }

  // --- Render geometry with crisp sidewall shading attributes ---
  const rPos: number[] = [];
  const rUv: number[] = [];
  const rElev: number[] = [];
  const rBands: number[] = [];
  const rSide: number[] = [];
  const rIdx: number[] = [];

  // Top grid render vertices
  for (let s = 0; s < nx; s++) {
    const u = s / (nx - 1);
    const x = (u - 0.5) * widthX;
    for (let f = 0; f < nz; f++) {
      const v = f / (nz - 1);
      const z = (v - 0.5) * depthZ;
      const cell = s * nz + f;
      const elev = data.elevation[cell];
      const bi = cell * 3;
      rPos.push(x, topH(s, f), z);
      rUv.push(u, v);
      rElev.push(elev);
      rBands.push(data.bands[bi], data.bands[bi + 1], data.bands[bi + 2]);
      rSide.push(0.0);
    }
  }
  for (let s = 0; s < nx - 1; s++) {
    for (let f = 0; f < nz - 1; f++) {
      const a = topIdx(s, f);
      const b = topIdx(s + 1, f);
      const c = topIdx(s + 1, f + 1);
      const d = topIdx(s, f + 1);
      rIdx.push(a, d, c);
      rIdx.push(a, c, b);
    }
  }

  // Side walls duplicated for razor-sharp edge normals & stratified geological cliff faces
  for (let i = 0; i < ringLen; i++) {
    const next = (i + 1) % ringLen;
    const ti0 = topRing[i];
    const ti1 = topRing[next];

    const x0 = rPos[ti0 * 3], y0 = rPos[ti0 * 3 + 1], z0 = rPos[ti0 * 3 + 2];
    const x1 = rPos[ti1 * 3], y1 = rPos[ti1 * 3 + 1], z1 = rPos[ti1 * 3 + 2];
    const e0 = rElev[ti0], e1 = rElev[ti1];
    const u0 = rUv[ti0 * 2], v0 = rUv[ti0 * 2 + 1];
    const u1 = rUv[ti1 * 2], v1 = rUv[ti1 * 2 + 1];
    const b0r = rBands[ti0 * 3], b0g = rBands[ti0 * 3 + 1], b0b = rBands[ti0 * 3 + 2];
    const b1r = rBands[ti1 * 3], b1g = rBands[ti1 * 3 + 1], b1b = rBands[ti1 * 3 + 2];

    const baseV = rPos.length / 3;
    rPos.push(
      x0, y0, z0,
      x1, y1, z1,
      x0, baseY, z0,
      x1, baseY, z1,
    );
    rUv.push(u0, v0, u1, v1, u0, v0, u1, v1);
    rElev.push(e0, e1, -0.55, -0.55);
    rBands.push(
      b0r, b0g, b0b,
      b1r, b1g, b1b,
      0.58, 0.32, 0.10,
      0.58, 0.32, 0.10,
    );
    rSide.push(1.0, 1.0, 1.0, 1.0);
    rIdx.push(baseV, baseV + 2, baseV + 3);
    rIdx.push(baseV, baseV + 3, baseV + 1);
  }

  // Bottom face render cap
  const bBase = rPos.length / 3;
  rPos.push(0, baseY, 0);
  rUv.push(0.5, 0.5);
  rElev.push(-0.6);
  rBands.push(0.65, 0.25, 0.1);
  rSide.push(1.0);
  const bStart = rPos.length / 3;
  for (let i = 0; i < ringLen; i++) {
    const ti = topRing[i];
    rPos.push(rPos[ti * 3], baseY, rPos[ti * 3 + 2]);
    rUv.push(rUv[ti * 2], rUv[ti * 2 + 1]);
    rElev.push(-0.6);
    rBands.push(0.65, 0.25, 0.1);
    rSide.push(1.0);
  }
  for (let i = 0; i < ringLen; i++) {
    const next = (i + 1) % ringLen;
    rIdx.push(bBase, bStart + next, bStart + i);
  }

  const geometry = finalizeRenderGeometry(rPos, rUv, rElev, rBands, rSide, rIdx);
  return {
    geometry,
    stlPositions: new Float32Array(stlPos),
    stlIndices: new Uint32Array(stlIdx),
    polyCount: rIdx.length / 3,
    vertexCount: rPos.length / 3,
    baseY,
  };
}

/**
 * 2) MONOLITH MODE (Radial Spiral Disc — Vinyl Record Meets Volcanic Core Sample)
 * Seamless closed 360° angular loop wrapping time around the azimuth, frequencies radiating outward
 * with a subtle carved vinyl spiral groove modulation, beveled obsidian rim, and solid flat base.
 * Strictly watertight 2-manifold mesh.
 */
function buildMonolith(data: SculptData, heightScale: number): BuiltSculpture {
  const segT = data.timeSlices; // 128 angular slices (periodic wrap!)
  const segR = 54;              // radial rings
  const innerR = 0.62;          // volcanic spindle caldera hole plateau
  const outerR = 4.45;
  const baseDepth = 0.92;
  const baseY = -baseDepth;
  const hScale = 2.05 * heightScale;

  // Helper: sample elevation + spiral vinyl groove carving
  const sampleMonolith = (s: number, rIdx: number) => {
    const tNorm = s / segT;
    const rNorm = rIdx / (segR - 1);
    // Subtle spiral groove shift connects adjacent rings like a stone phonograph record
    const spiralShift = (rNorm * 0.14) % 1;
    const tWrapped = (tNorm + spiralShift) % 1;
    const samp = data.sample(tWrapped, rNorm);
    const groove = Math.sin((rNorm * 32.0 + tNorm * 1.0) * Math.PI * 2) * 0.018;
    const rimFalloff = 1 - Math.pow(Math.max(0, (rNorm - 0.88) / 0.12), 2) * 0.55;
    const elev = samp.elevation * rimFalloff + groove;
    const y = Math.max(-0.08, elev * hScale) + 0.22;
    return { y, elev, sub: samp.sub, mid: samp.mid, air: samp.air, tNorm, rNorm };
  };

  // --- Watertight welded STL mesh ---
  const stlPos: number[] = [];
  const stlIdx: number[] = [];

  // Center top caldera vertex (index 0)
  let centerSum = 0;
  for (let s = 0; s < segT; s++) {
    centerSum += sampleMonolith(s, 0).y;
  }
  const centerTopY = Math.max(0.14, (centerSum / segT) * 0.42);
  const topCenterIdx = 0;
  stlPos.push(0, centerTopY, 0);

  // Rings r = 0 .. segR - 1, angular s = 0 .. segT - 1 (periodic wrap!)
  const ringVertex = (r: number, s: number) => 1 + r * segT + (s % segT);
  for (let r = 0; r < segR; r++) {
    const rNorm = r / (segR - 1);
    const rad = innerR + (outerR - innerR) * rNorm;
    for (let s = 0; s < segT; s++) {
      const angle = (s / segT) * Math.PI * 2;
      const x = Math.cos(angle) * rad;
      const z = Math.sin(angle) * rad;
      const m = sampleMonolith(s, r);
      stlPos.push(x, m.y, z);
    }
  }

  // Bottom outer ring + center bottom vertex
  const botRingStart = stlPos.length / 3;
  for (let s = 0; s < segT; s++) {
    const angle = (s / segT) * Math.PI * 2;
    stlPos.push(Math.cos(angle) * outerR, baseY, Math.sin(angle) * outerR);
  }
  const botCenterIdx = stlPos.length / 3;
  stlPos.push(0, baseY, 0);

  // Top center fan (outward +Y)
  for (let s = 0; s < segT; s++) {
    const next = (s + 1) % segT;
    stlIdx.push(topCenterIdx, ringVertex(0, next), ringVertex(0, s));
  }

  // Radial quads (outward +Y)
  for (let r = 0; r < segR - 1; r++) {
    for (let s = 0; s < segT; s++) {
      const next = (s + 1) % segT;
      const a = ringVertex(r, s);
      const b = ringVertex(r, next);
      const c = ringVertex(r + 1, next);
      const d = ringVertex(r + 1, s);
      stlIdx.push(a, b, c);
      stlIdx.push(a, c, d);
    }
  }

  // Outer cylindrical cliff rim (outward radial)
  for (let s = 0; s < segT; s++) {
    const next = (s + 1) % segT;
    const t0 = ringVertex(segR - 1, s);
    const t1 = ringVertex(segR - 1, next);
    const b0 = botRingStart + s;
    const b1 = botRingStart + next;
    stlIdx.push(t0, t1, b1);
    stlIdx.push(t0, b1, b0);
  }

  // Bottom cap fan (outward -Y)
  for (let s = 0; s < segT; s++) {
    const next = (s + 1) % segT;
    stlIdx.push(botCenterIdx, botRingStart + s, botRingStart + next);
  }

  // --- Render geometry (with seam-free UV + crisp rim normals) ---
  const rPos: number[] = [];
  const rUv: number[] = [];
  const rElev: number[] = [];
  const rBands: number[] = [];
  const rSide: number[] = [];
  const rIdx: number[] = [];

  // Duplicate seam column s = segT so UV wraps smoothly without stretching
  const rCols = segT + 1;
  const rCenterIdx = 0;
  rPos.push(0, centerTopY, 0);
  rUv.push(0.5, 0.0);
  rElev.push(-0.08);
  rBands.push(0.68, 0.24, 0.08);
  rSide.push(0.0);

  const rGrid = (r: number, s: number) => 1 + r * rCols + s;
  for (let r = 0; r < segR; r++) {
    const rNorm = r / (segR - 1);
    const rad = innerR + (outerR - innerR) * rNorm;
    for (let s = 0; s <= segT; s++) {
      const sMod = s % segT;
      const angle = (sMod / segT) * Math.PI * 2;
      const x = Math.cos(angle) * rad;
      const z = Math.sin(angle) * rad;
      const m = sampleMonolith(sMod, r);
      rPos.push(x, m.y, z);
      rUv.push(s / segT, rNorm);
      rElev.push(m.elev);
      rBands.push(m.sub, m.mid, m.air);
      rSide.push(0.0);
    }
  }

  for (let s = 0; s < segT; s++) {
    rIdx.push(rCenterIdx, rGrid(0, s + 1), rGrid(0, s));
  }
  for (let r = 0; r < segR - 1; r++) {
    for (let s = 0; s < segT; s++) {
      const a = rGrid(r, s);
      const b = rGrid(r, s + 1);
      const c = rGrid(r + 1, s + 1);
      const d = rGrid(r + 1, s);
      rIdx.push(a, b, c);
      rIdx.push(a, c, d);
    }
  }

  // Outer vertical rim wall with stacked horizontal geological strata
  const wallStart = rPos.length / 3;
  for (let s = 0; s <= segT; s++) {
    const sMod = s % segT;
    const angle = (sMod / segT) * Math.PI * 2;
    const x = Math.cos(angle) * outerR;
    const z = Math.sin(angle) * outerR;
    const m = sampleMonolith(sMod, segR - 1);

    rPos.push(x, m.y, z);
    rUv.push(s / segT, 1.0);
    rElev.push(m.elev);
    rBands.push(m.sub, m.mid, m.air);
    rSide.push(1.0);

    rPos.push(x, baseY, z);
    rUv.push(s / segT, 0.0);
    rElev.push(-0.55);
    rBands.push(0.55, 0.30, 0.15);
    rSide.push(1.0);
  }
  for (let s = 0; s < segT; s++) {
    const t0 = wallStart + s * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    rIdx.push(t0, t1, b1);
    rIdx.push(t0, b1, b0);
  }

  // Bottom cap
  const bCapCenter = rPos.length / 3;
  rPos.push(0, baseY, 0);
  rUv.push(0.5, 0.5);
  rElev.push(-0.6);
  rBands.push(0.65, 0.25, 0.1);
  rSide.push(1.0);
  const bCapStart = rPos.length / 3;
  for (let s = 0; s <= segT; s++) {
    const sMod = s % segT;
    const angle = (sMod / segT) * Math.PI * 2;
    rPos.push(Math.cos(angle) * outerR, baseY, Math.sin(angle) * outerR);
    rUv.push(s / segT, 0.0);
    rElev.push(-0.6);
    rBands.push(0.65, 0.25, 0.1);
    rSide.push(1.0);
  }
  for (let s = 0; s < segT; s++) {
    rIdx.push(bCapCenter, bCapStart + s, bCapStart + s + 1);
  }

  const geometry = finalizeRenderGeometry(rPos, rUv, rElev, rBands, rSide, rIdx);
  return {
    geometry,
    stlPositions: new Float32Array(stlPos),
    stlIndices: new Uint32Array(stlIdx),
    polyCount: rIdx.length / 3,
    vertexCount: rPos.length / 3,
    baseY,
  };
}

/**
 * 3) FLOATING SHARD MODE (Closed Double-Sided Sculptural Form)
 * An evocative suspended volcanic asteroid / acoustic obsidian shard displaced radially
 * across both hemispheres and sealed cleanly at both poles. Strictly watertight 2-manifold.
 */
function buildShard(data: SculptData, heightScale: number): BuiltSculpture {
  const segU = 112; // longitudinal slices (time)
  const segV = 54;  // latitudinal rings (frequency)
  const hScale = 1.65 * heightScale;

  // Parametric closed shard point
  const evalShard = (uIdx: number, vIdx: number) => {
    const tNorm = uIdx / segU;
    const vNorm = vIdx / segV; // 0 = north pole, 1 = south pole
    const phi = vNorm * Math.PI;
    const theta = tNorm * Math.PI * 2;

    // Map southern hemisphere symmetrically to frequency spectrum so both sides feel sculpted
    const freqNorm = Math.sin(phi); // 0 at poles, 1 at equator
    const samp = data.sample(tNorm, freqNorm);

    // Base elongated crystalline shard silhouette
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const aspectX = 2.68;
    const aspectY = 1.62;
    const aspectZ = 2.08;

    // Gentle faceted crystalline asymmetry with controlled sculptural strata displacement
    const facet = 1 + 0.075 * Math.cos(theta * 3.0 + phi * 1.4);
    const elevClamped = Math.min(1.15, Math.max(-0.22, samp.elevation));
    const disp = elevClamped * Math.min(1.5, hScale) * (0.22 + 0.58 * sinP);
    const r = (1.0 + disp * 0.21) * facet;

    // Slight upper crown flare & tapered bottom keel for unmistakable floating-relic silhouette
    const keelTaper = cosP < 0 ? 1.0 - 0.34 * Math.pow(-cosP, 1.35) : 1.0;

    const x = Math.cos(theta) * sinP * aspectX * r * keelTaper;
    const z = Math.sin(theta) * sinP * aspectZ * r * keelTaper;
    const y = cosP * aspectY * (1.0 + Math.max(0, elevClamped) * 0.16 * heightScale) + 0.28;

    return {
      x,
      y,
      z,
      elev: samp.elevation,
      sub: samp.sub,
      mid: samp.mid,
      air: samp.air,
      tNorm,
      freqNorm,
    };
  };

  // --- Watertight welded STL mesh ---
  const stlPos: number[] = [];
  const stlIdx: number[] = [];

  // North pole (0) and South pole (1)
  const north = evalShard(0, 0);
  const south = evalShard(0, segV);
  stlPos.push(0, north.y + 0.15, 0); // idx 0
  stlPos.push(0, south.y - 0.25, 0); // idx 1

  const interiorRings = segV - 1;
  const ringVert = (v: number, u: number) => 2 + (v - 1) * segU + (u % segU);

  for (let v = 1; v <= interiorRings; v++) {
    for (let u = 0; u < segU; u++) {
      const p = evalShard(u, v);
      stlPos.push(p.x, p.y, p.z);
    }
  }

  // North pole fan (outward)
  for (let u = 0; u < segU; u++) {
    const next = (u + 1) % segU;
    stlIdx.push(0, ringVert(1, next), ringVert(1, u));
  }

  // Middle quads (outward)
  for (let v = 1; v < interiorRings; v++) {
    for (let u = 0; u < segU; u++) {
      const next = (u + 1) % segU;
      const a = ringVert(v, u);
      const b = ringVert(v, next);
      const c = ringVert(v + 1, next);
      const d = ringVert(v + 1, u);
      stlIdx.push(a, b, c);
      stlIdx.push(a, c, d);
    }
  }

  // South pole fan (outward)
  for (let u = 0; u < segU; u++) {
    const next = (u + 1) % segU;
    stlIdx.push(1, ringVert(interiorRings, u), ringVert(interiorRings, next));
  }

  // --- Render geometry (with seam-free UV wrap) ---
  const rPos: number[] = [];
  const rUv: number[] = [];
  const rElev: number[] = [];
  const rBands: number[] = [];
  const rSide: number[] = [];
  const rIdx: number[] = [];

  const rCols = segU + 1;
  const rNorth = 0;
  const rSouth = 1;
  rPos.push(0, north.y + 0.15, 0);
  rUv.push(0.5, 0.0);
  rElev.push(0.35);
  rBands.push(0.15, 0.25, 0.60);
  rSide.push(0.0);

  rPos.push(0, south.y - 0.25, 0);
  rUv.push(0.5, 0.0);
  rElev.push(-0.2);
  rBands.push(0.65, 0.25, 0.10);
  rSide.push(0.0);

  const rVert = (v: number, u: number) => 2 + (v - 1) * rCols + u;
  for (let v = 1; v <= interiorRings; v++) {
    for (let u = 0; u <= segU; u++) {
      const p = evalShard(u % segU, v);
      rPos.push(p.x, p.y, p.z);
      rUv.push(u / segU, p.freqNorm);
      rElev.push(p.elev);
      rBands.push(p.sub, p.mid, p.air);
      // Mark lower underside subtly as strata band so shard shows rich geological underside
      rSide.push(v > segV * 0.54 ? 0.55 : 0.0);
    }
  }

  for (let u = 0; u < segU; u++) {
    rIdx.push(rNorth, rVert(1, u + 1), rVert(1, u));
  }
  for (let v = 1; v < interiorRings; v++) {
    for (let u = 0; u < segU; u++) {
      const a = rVert(v, u);
      const b = rVert(v, u + 1);
      const c = rVert(v + 1, u + 1);
      const d = rVert(v + 1, u);
      rIdx.push(a, b, c);
      rIdx.push(a, c, d);
    }
  }
  for (let u = 0; u < segU; u++) {
    rIdx.push(rSouth, rVert(interiorRings, u), rVert(interiorRings, u + 1));
  }

  const geometry = finalizeRenderGeometry(rPos, rUv, rElev, rBands, rSide, rIdx);
  return {
    geometry,
    stlPositions: new Float32Array(stlPos),
    stlIndices: new Uint32Array(stlIdx),
    polyCount: rIdx.length / 3,
    vertexCount: rPos.length / 3,
    baseY: south.y - 0.85,
  };
}

export function buildSculptureGeometry(
  mode: SculptMode,
  data: SculptData,
  heightScale: number,
): BuiltSculpture {
  if (mode === 'canyon') return buildCanyon(data, heightScale);
  if (mode === 'shard') return buildShard(data, heightScale);
  return buildMonolith(data, heightScale);
}
