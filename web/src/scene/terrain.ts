import * as THREE from "three";
import { ARENA_DEPTH, ARENA_WIDTH, PALETTE, sampleTerrainHeight } from "./coordinates.ts";

export interface TerrainRig {
  update(elapsedSec: number, dipFactor: number, recoveryRadius: number): void;
  dispose(): void;
}

const TERRAIN_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  varying float vHeight;

  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vHeight = world.y;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uDimFactor;
  uniform float uRecoveryRadius;
  uniform vec3 uBaseColor;
  uniform vec3 uContourMinor;
  uniform vec3 uContourMajor;
  uniform vec3 uGridColor;
  uniform vec3 uFogColor;
  uniform vec3 uCyanAccent;
  uniform vec3 uEmeraldAccent;

  varying vec3 vWorldPos;
  varying float vHeight;

  float antiAliasedLine(float coord, float spacing, float thickness) {
    float scaled = coord / spacing;
    float deriv = max(fwidth(scaled), 1e-4);
    float distToLine = abs(fract(scaled - 0.5) - 0.5) / deriv;
    return 1.0 - smoothstep(thickness - 0.5, thickness + 0.75, distToLine);
  }

  void main() {
    // Elevation slate gradient
    float hNorm = clamp((vHeight + 0.3) / 3.8, 0.0, 1.0);
    vec3 color = mix(uBaseColor, vec3(0.068, 0.118, 0.195), hNorm);

    // Crisp anti-aliased topographic contour lines
    float minorC = antiAliasedLine(vHeight, 0.36, 0.75);
    float majorC = antiAliasedLine(vHeight, 1.44, 1.15);
    color = mix(color, uContourMinor, minorC * 0.68);
    color = mix(color, uContourMajor, majorC * 0.92);

    // Subtle tactical coordinate grid (2m minor, 10m major)
    float gridMinorX = antiAliasedLine(vWorldPos.x, 2.5, 0.45);
    float gridMinorZ = antiAliasedLine(vWorldPos.z, 2.5, 0.45);
    float gridMinor = max(gridMinorX, gridMinorZ);
    float gridMajorX = antiAliasedLine(vWorldPos.x, 10.0, 0.85);
    float gridMajorZ = antiAliasedLine(vWorldPos.z, 10.0, 0.85);
    float gridMajor = max(gridMajorX, gridMajorZ);
    color += uGridColor * (gridMinor * 0.22 + gridMajor * 0.42);

    // Subtle central Command Vault ground ring glow
    float rCenter = length(vWorldPos.xz);
    float vaultHalo = exp(-pow((rCenter - 9.4) * 0.75, 2.0)) * 0.14;
    float vaultInner = exp(-pow((rCenter - 5.9) * 1.4, 2.0)) * 0.24;
    color += uCyanAccent * (vaultHalo + vaultInner);

    // Subtle slow west->east radar scan sweep
    float sweepX = mod(uTime * 6.5, 96.0) - 48.0;
    float sweep = exp(-pow((vWorldPos.x - sweepX) * 0.32, 2.0)) * 0.06;
    color += uCyanAccent * sweep;

    // Dramatic outward emerald WAL recovery shockwave after VaultPowerCut
    if (uRecoveryRadius > 0.0) {
      float waveDist = abs(rCenter - uRecoveryRadius);
      float wave = exp(-waveDist * waveDist * 0.45);
      float fade = clamp(1.0 - uRecoveryRadius / 48.0, 0.0, 1.0);
      color += uEmeraldAccent * wave * fade * 1.35;
    }

    // Apply VaultPowerCut arena light dip
    float powerScale = mix(1.0, 0.18, clamp(uDimFactor, 0.0, 1.0));
    color *= powerScale;

    // Radial edge blend into atmospheric fog (#060913)
    float edgeDist = length(vWorldPos.xz / vec2(52.0, 39.0));
    float edgeFade = smoothstep(0.62, 1.02, edgeDist);
    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(camDist * 0.0112, 2.0));
    float totalFog = clamp(max(edgeFade, fogFactor * 0.85), 0.0, 1.0);

    gl_FragColor = vec4(mix(color, uFogColor, totalFog), 1.0);
  }
`;

export function createTerrain(scene: THREE.Scene): TerrainRig {
  scene.background = new THREE.Color(PALETTE.fog);
  scene.fog = new THREE.FogExp2(PALETTE.fog, 0.0115);

  const hemiLight = new THREE.HemisphereLight(0x4f80bd, 0x050911, 0.92);
  const keyLight = new THREE.DirectionalLight(0xddeeff, 1.35);
  keyLight.position.set(-22, 34, 24);
  const rimLight = new THREE.DirectionalLight(PALETTE.cyan, 0.95);
  rimLight.position.set(28, 16, -26);
  const vaultLight = new THREE.PointLight(PALETTE.cyan, 2.4, 24, 1.6);
  vaultLight.position.set(0, 5.2, 0);

  scene.add(hemiLight, keyLight, rimLight, vaultLight);

  // Build displaced dark-slate topographic mesh (1 draw call).
  const terrainGeo = new THREE.PlaneGeometry(ARENA_WIDTH, ARENA_DEPTH, 128, 96);
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    posAttr.setY(i, sampleTerrainHeight(x, z));
  }
  posAttr.needsUpdate = true;
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERTEX_SHADER,
    fragmentShader: TERRAIN_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uDimFactor: { value: 0 },
      uRecoveryRadius: { value: -1 },
      uBaseColor: { value: new THREE.Color(PALETTE.terrainBase) },
      uContourMinor: { value: new THREE.Color(PALETTE.contourMinor) },
      uContourMajor: { value: new THREE.Color(PALETTE.contourMajor) },
      uGridColor: { value: new THREE.Color(PALETTE.grid) },
      uFogColor: { value: new THREE.Color(PALETTE.fog) },
      uCyanAccent: { value: new THREE.Color(PALETTE.cyan) },
      uEmeraldAccent: { value: new THREE.Color(PALETTE.emerald) },
    },
  });

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = false;
  scene.add(terrainMesh);

  // Subtle tactical perimeter azimuth ring with degree tick marks (1 draw call).
  const tickSegments: number[] = [];
  const outerR = 38.5;
  const ringSegs = 96;
  for (let i = 0; i < ringSegs; i++) {
    const a0 = (i / ringSegs) * Math.PI * 2;
    const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
    const x0 = Math.cos(a0) * outerR;
    const z0 = Math.sin(a0) * outerR * 0.72;
    const x1 = Math.cos(a1) * outerR;
    const z1 = Math.sin(a1) * outerR * 0.72;
    tickSegments.push(x0, 0.25, z0, x1, 0.25, z1);
    if (i % 4 === 0) {
      const tickLen = i % 12 === 0 ? 1.85 : 0.9;
      const innerR = outerR - tickLen;
      tickSegments.push(
        x0,
        0.25,
        z0,
        Math.cos(a0) * innerR,
        0.25,
        Math.sin(a0) * innerR * 0.72,
      );
    }
  }
  const ringGeo = new THREE.BufferGeometry();
  ringGeo.setAttribute("position", new THREE.Float32BufferAttribute(tickSegments, 3));
  const ringMat = new THREE.LineBasicMaterial({
    color: PALETTE.contourMajor,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const azimuthRing = new THREE.LineSegments(ringGeo, ringMat);
  scene.add(azimuthRing);

  return {
    update(elapsedSec: number, dipFactor: number, recoveryRadius: number): void {
      terrainMat.uniforms.uTime.value = elapsedSec;
      terrainMat.uniforms.uDimFactor.value = dipFactor;
      terrainMat.uniforms.uRecoveryRadius.value = recoveryRadius;

      const lightScale = 1 - dipFactor * 0.82;
      hemiLight.intensity = 0.92 * lightScale;
      keyLight.intensity = 1.35 * lightScale;
      rimLight.intensity = 0.95 * lightScale;
      vaultLight.intensity = 2.4 * lightScale;
      vaultLight.color.setHex(dipFactor > 0.25 ? PALETTE.crimson : PALETTE.cyan);
      ringMat.opacity = 0.42 * lightScale;
    },

    dispose(): void {
      scene.remove(hemiLight, keyLight, rimLight, vaultLight, terrainMesh, azimuthRing);
      terrainGeo.dispose();
      terrainMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
    },
  };
}
