/**
 * Pure client-side watertight binary STL exporter.
 *
 * Converts indexed or non-indexed triangle geometry from Three.js Y-up coordinates
 * into standard Z-up millimeter coordinates ready for Blender, PrusaSlicer, Cura, or Bambu Studio.
 */

export interface STLStats {
  triangleCount: number;
  byteLength: number;
  signedVolumeMm3: number;
  boundsMm: { x: number; y: number; z: number };
}

/**
 * Generates an IEEE-754 little-endian binary STL ArrayBuffer.
 * If signed volume is negative (inverted winding), flips every triangle's winding
 * so all face normals strictly point outward.
 */
export function buildBinarySTL(
  positions: Float32Array,
  indices: Uint32Array | Uint16Array | null,
  options: {
    targetMaxSizeMm?: number;
    mode?: string;
    preset?: string;
  } = {},
): { buffer: ArrayBuffer; stats: STLStats } {
  const targetMaxSizeMm = options.targetMaxSizeMm ?? 140;
  const vertexCount = Math.floor(positions.length / 3);
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(vertexCount / 3);

  // Measure bounds in Y-up space, then convert to Z-up: (x, y, z) -> (x, -z, y)
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    // Convert Y-up -> Z-up for 3D printer build plate
    const sx = x;
    const sy = -z;
    const sz = y;
    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;
    if (sz < minZ) minZ = sz;
    if (sz > maxZ) maxZ = sz;
  }

  const spanX = Math.max(1e-5, maxX - minX);
  const spanY = Math.max(1e-5, maxY - minY);
  const spanZ = Math.max(1e-5, maxZ - minZ);
  const maxHorizontal = Math.max(spanX, spanY, spanZ * 0.85);
  const scale = targetMaxSizeMm / maxHorizontal;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  const getVert = (idx: number): [number, number, number] => {
    const x = positions[idx * 3];
    const y = positions[idx * 3 + 1];
    const z = positions[idx * 3 + 2];
    return [
      (x - cx) * scale,
      (-z - cy) * scale,
      (y - minZ) * scale, // rest flat at Z = 0 build plate
    ];
  };

  // Compute signed volume to verify outward winding
  let signedVolume = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;
    const a = getVert(i0);
    const b = getVert(i1);
    const c = getVert(i2);
    // V_tet = dot(a, cross(b, c)) / 6
    const bx = b[1] * c[2] - b[2] * c[1];
    const by = b[2] * c[0] - b[0] * c[2];
    const bz = b[0] * c[1] - b[1] * c[0];
    signedVolume += (a[0] * bx + a[1] * by + a[2] * bz) / 6;
  }

  const flipWinding = signedVolume < 0;
  const finalVolume = Math.abs(signedVolume);

  const byteLength = 84 + triCount * 50;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);
  const headerBytes = new Uint8Array(buffer, 0, 80);

  const headerText = `ECHOLITH v1.0 binary STL | mode=${options.mode ?? 'solid'} | src=${options.preset ?? 'audio'} | watertight`;
  for (let i = 0; i < Math.min(80, headerText.length); i++) {
    headerBytes[i] = headerText.charCodeAt(i);
  }

  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + (flipWinding ? 2 : 1)] : t * 3 + (flipWinding ? 2 : 1);
    const i2 = indices ? indices[t * 3 + (flipWinding ? 1 : 2)] : t * 3 + (flipWinding ? 1 : 2);

    const a = getVert(i0);
    const b = getVert(i1);
    const c = getVert(i2);

    // Outward face normal
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    view.setFloat32(offset, nx, true); offset += 4;
    view.setFloat32(offset, ny, true); offset += 4;
    view.setFloat32(offset, nz, true); offset += 4;

    view.setFloat32(offset, a[0], true); offset += 4;
    view.setFloat32(offset, a[1], true); offset += 4;
    view.setFloat32(offset, a[2], true); offset += 4;

    view.setFloat32(offset, b[0], true); offset += 4;
    view.setFloat32(offset, b[1], true); offset += 4;
    view.setFloat32(offset, b[2], true); offset += 4;

    view.setFloat32(offset, c[0], true); offset += 4;
    view.setFloat32(offset, c[1], true); offset += 4;
    view.setFloat32(offset, c[2], true); offset += 4;

    view.setUint16(offset, 0, true); offset += 2;
  }

  return {
    buffer,
    stats: {
      triangleCount: triCount,
      byteLength,
      signedVolumeMm3: finalVolume,
      boundsMm: {
        x: Math.round(spanX * scale * 10) / 10,
        y: Math.round(spanY * scale * 10) / 10,
        z: Math.round(spanZ * scale * 10) / 10,
      },
    },
  };
}

export function triggerSTLDownload(buffer: ArrayBuffer, filename: string): void {
  const blob = new Blob([buffer], { type: 'model/stl' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
