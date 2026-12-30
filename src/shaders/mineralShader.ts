import * as THREE from 'three';
import type { PaletteId } from '../types';

export interface MineralPalette {
  id: PaletteId;
  label: string;
  basalt: string;
  subColor: string;
  midColor: string;
  airColor: string;
  contourColor: string;
  rimColor: string;
}

export const PALETTES: Record<PaletteId, MineralPalette> = {
  obsidian: {
    id: 'obsidian',
    label: 'Obsidian Copper',
    basalt: '#12151a',
    subColor: '#9c4c2e',   // deep molten copper veins
    midColor: '#e2a14c',   // warm mineral amber terraces
    airColor: '#56e2ef',   // bioluminescent cyan needles
    contourColor: '#f5be6b',
    rimColor: '#69d9e6',
  },
  copper: {
    id: 'copper',
    label: 'Volcanic Bronze',
    basalt: '#141110',
    subColor: '#8d2f23',   // oxidized iron fault
    midColor: '#d97f36',   // glowing furnace bronze
    airColor: '#f5d483',   // pale molten gold crystal
    contourColor: '#f7a55b',
    rimColor: '#f5c27a',
  },
  glacial: {
    id: 'glacial',
    label: 'Glacial Slate',
    basalt: '#0e1419',
    subColor: '#255264',   // deep abyssal basalt teal
    midColor: '#4da3ad',   // mineral sea-slate plateau
    airColor: '#b8f3ff',   // luminous ice quartz needle
    contourColor: '#7be6f2',
    rimColor: '#a6efff',
  },
};

const VERTEX_SHADER = /* glsl */ `
  in float aElevation;
  in vec3 aBands;
  in float aIsSide;

  out vec3 vWorldPos;
  out vec3 vNormal;
  out float vElevation;
  out vec3 vBands;
  out float vIsSide;
  out vec2 vUv;

  void main() {
    vElevation = aElevation;
    vBands = aBands;
    vIsSide = aIsSide;
    vUv = uv;

    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform vec3 uBasalt;
  uniform vec3 uSubColor;
  uniform vec3 uMidColor;
  uniform vec3 uAirColor;
  uniform vec3 uContourColor;
  uniform vec3 uRimColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uContours;
  uniform float uTime;
  uniform float uCarveProgress;

  // Laser needle interaction uniforms
  uniform vec3 uLaserPos;
  uniform float uLaserActive;
  uniform vec3 uLaserColor;

  in vec3 vWorldPos;
  in vec3 vNormal;
  in float vElevation;
  in vec3 vBands;
  in float vIsSide;
  in vec2 vUv;

  out vec4 fragColor;

  // Subtle deterministic mineral grain hash
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // Dual-axis lighting: warm low mineral key + crisp cyan cool fill
    vec3 Lkey = normalize(vec3(0.55, 0.85, 0.50));
    vec3 Lfill = normalize(vec3(-0.65, 0.35, -0.55));
    vec3 H = normalize(Lkey + V);

    float ndlKey = max(dot(N, Lkey), 0.0);
    float ndlFill = max(dot(N, Lfill), 0.0);
    float spec = pow(max(dot(N, H), 0.0), 42.0);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.1);

    // Mineral micro-grain texture
    float grain = noise(vWorldPos.xz * 7.5 + vWorldPos.y * 4.0) * 0.55
                + noise(vWorldPos.xz * 22.0 - vWorldPos.y * 9.0) * 0.45;
    float elevNorm = clamp((vElevation + 0.18) / 1.15, 0.0, 1.0);

    // Dominant frequency band mineral coloration
    vec3 bandColor = (
      uSubColor * vBands.x +
      uMidColor * vBands.y +
      uAirColor * vBands.z
    );

    // Base basalt slate mixed gently with elevation & harmonic band (deep moody mineral contrast)
    float veinMask = smoothstep(0.18, 0.92, elevNorm);
    vec3 darkStone = uBasalt * (0.48 + grain * 0.36);
    vec3 mineralTint = bandColor * (0.38 + grain * 0.22);
    vec3 albedo = mix(darkStone, mineralTint, veinMask * 0.62);

    // Subtle geological strata veins along carved cliff walls
    float strataCoord = vWorldPos.y * 12.0 + grain * 0.38;
    float strataBand = smoothstep(0.42, 0.56, fract(strataCoord)) * (1.0 - smoothstep(0.84, 0.96, fract(strataCoord)));
    vec3 cliffColor = mix(uBasalt * 0.42, mix(uSubColor, uMidColor, clamp((vWorldPos.y + 0.9) * 0.65, 0.0, 1.0)) * 0.48, strataBand * 0.58);
    albedo = mix(albedo, cliffColor, smoothstep(0.25, 0.9, vIsSide));

    // Diffuse + ambient + crystalline specular highlight on high-frequency ridges
    float crystalShine = mix(0.12, 0.72, vBands.z * elevNorm);
    vec3 lit = albedo * (0.20 + 0.88 * ndlKey)
             + uRimColor * ndlFill * 0.14 * albedo
             + mix(uContourColor, uAirColor, vBands.z) * spec * crystalShine * 0.78;

    // Sharp glowing anti-aliased topographic contour lines: fract(elevation * N)
    float contourPhase = vElevation * uContours;
    float fw = max(fwidth(contourPhase), 0.005);
    float distMinor = abs(fract(contourPhase - 0.5) - 0.5) / fw;
    float minorLine = 1.0 - smoothstep(0.55, 1.45, distMinor);

    // Every 4th contour is a brighter index ridge line
    float majorPhase = vElevation * (uContours * 0.25);
    float fwMajor = max(fwidth(majorPhase), 0.005);
    float distMajor = abs(fract(majorPhase - 0.5) - 0.5) / fwMajor;
    float majorLine = 1.0 - smoothstep(0.52, 1.45, distMajor);

    float topMask = 1.0 - smoothstep(0.55, 0.95, vIsSide);
    vec3 lineTint = mix(uContourColor, uAirColor, smoothstep(0.35, 0.82, vBands.z));
    float contourGlow = (minorLine * 0.26 + majorLine * 0.72) * (0.28 + 0.72 * elevNorm) * topMask;
    lit += lineTint * contourGlow * (0.86 + 0.14 * sin(uTime * 0.9 + vElevation * 6.0));

    // Sidewall subtle glowing sediment line
    float wallLine = smoothstep(0.92, 0.985, abs(sin(vWorldPos.y * 28.0 + grain * 0.45)));
    lit += uSubColor * wallLine * 0.32 * vIsSide;

    // Silent canyon pool shimmer (deep low troughs catch faint obsidian cyan reflections)
    float canyonMask = 1.0 - smoothstep(-0.08, 0.14, vElevation);
    lit += uAirColor * canyonMask * topMask * fresnel * 0.16;

    // Subtle rim lighting separating the dark monolith cleanly from the void
    lit += mix(uRimColor, uContourColor, 0.35) * fresnel * (0.34 + 0.28 * elevNorm);

    // Subtle live carving wavefront glow during preset load / sweep
    if (uCarveProgress < 0.995) {
      float waveDist = abs(vUv.x - uCarveProgress);
      float waveGlow = exp(-waveDist * 38.0);
      lit += uContourColor * waveGlow * 0.85;
    }

    // Live interactive Laser Needle surface ring & glow
    if (uLaserActive > 0.01) {
      float d = length(vWorldPos.xz - uLaserPos.xz);
      float dy = abs(vWorldPos.y - uLaserPos.y);
      float radial = d * 0.85 + dy * 0.5;
      float coreSpot = exp(-radial * 16.0);
      float pulseRing = smoothstep(0.06, 0.0, abs(d - (0.36 + 0.08 * sin(uTime * 6.0)))) * exp(-dy * 1.4);
      float halo = exp(-radial * 2.6) * 0.32;
      lit += uLaserColor * (coreSpot * 1.35 + pulseRing * 1.1 + halo) * uLaserActive;
    }

    // Deep obsidian exponential volumetric fog (#07080a)
    float viewDist = length(vWorldPos - cameraPosition);
    float fogFactor = 1.0 - exp(-pow(viewDist * uFogDensity, 2.0));
    vec3 finalColor = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));

    fragColor = vec4(finalColor, 1.0);
  }
`;

export function createMineralMaterial(paletteId: PaletteId, contours: number): THREE.ShaderMaterial {
  const pal = PALETTES[paletteId];
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    side: THREE.FrontSide,
    uniforms: {
      uBasalt: { value: new THREE.Color(pal.basalt) },
      uSubColor: { value: new THREE.Color(pal.subColor) },
      uMidColor: { value: new THREE.Color(pal.midColor) },
      uAirColor: { value: new THREE.Color(pal.airColor) },
      uContourColor: { value: new THREE.Color(pal.contourColor) },
      uRimColor: { value: new THREE.Color(pal.rimColor) },
      uFogColor: { value: new THREE.Color('#07080a') },
      uFogDensity: { value: 0.036 },
      uContours: { value: contours },
      uTime: { value: 0 },
      uCarveProgress: { value: 1.0 },
      uLaserPos: { value: new THREE.Vector3(0, 0, 0) },
      uLaserActive: { value: 0 },
      uLaserColor: { value: new THREE.Color('#6ef0ff') },
    },
  });
}

export function applyPaletteToMaterial(mat: THREE.ShaderMaterial, paletteId: PaletteId): void {
  const pal = PALETTES[paletteId];
  mat.uniforms.uBasalt.value.set(pal.basalt);
  mat.uniforms.uSubColor.value.set(pal.subColor);
  mat.uniforms.uMidColor.value.set(pal.midColor);
  mat.uniforms.uAirColor.value.set(pal.airColor);
  mat.uniforms.uContourColor.value.set(pal.contourColor);
  mat.uniforms.uRimColor.value.set(pal.rimColor);
}
