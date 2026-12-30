import * as THREE from "three";
import { INITIAL_BANK_TOTAL, INITIAL_TOTAL_STOCK } from "../engine/contracts.ts";
import type { LiveSnapshot, PodSlotView } from "../engine/contracts.ts";
import {
  CONSUMERS,
  DEPOT_RACK_POSITIONS,
  EMITTERS,
  LOGISTICS_BASE_POSITIONS,
  PALETTE,
  RELAY_PODS,
  VAULT_META,
  getPodWorldPosition,
  sampleTerrainHeight,
  type HighlightTarget,
  type Vec3Like,
} from "./coordinates.ts";

const LEASE_HALO_VERT = /* glsl */ `
  varying vec2 vLocal;
  void main() {
    // leaseHaloGeo is rotated -PI/2 around X into the XZ ground plane.
    vLocal = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LEASE_HALO_FRAG = /* glsl */ `
  uniform float uPct;
  uniform float uActive;
  uniform float uCrash;
  uniform float uHover;
  uniform float uTime;
  uniform vec3 uBaseColor;

  varying vec2 vLocal;

  void main() {
    float r = length(vLocal);
    float angle = atan(vLocal.y, vLocal.x);
    float normAngle = fract((angle + 3.14159265) / 6.2831853 + uTime * 0.16);
    float activeMask = step(normAngle, clamp(uPct, 0.0, 1.0));
    float tick = smoothstep(0.92, 0.99, cos(normAngle * 6.2831853 * 12.0));

    float band = smoothstep(1.32, 1.38, r) * (1.0 - smoothstep(1.62, 1.70, r));
    // Linear working-space colors matching uBaseColor (new THREE.Color(hex)).
    vec3 color = mix(vec3(0.047, 0.095, 0.195), uBaseColor, max(uActive, uHover * 0.8));
    if (uCrash > 0.01) {
      float flash = 0.5 + 0.5 * sin(uTime * 26.0);
      color = mix(vec3(0.905, 0.050, 0.112), vec3(1.0, 0.694, 0.694), flash * uCrash);
    } else if (uHover > 0.1) {
      color = mix(color, vec3(0.016, 0.651, 0.855), uHover * 0.72);
    }

    float baseAlpha = band * (0.20 + activeMask * 0.76 * (0.65 + 0.35 * uActive) + tick * 0.18);
    float crashAlpha = band * uCrash * 0.95;
    float alpha = max(baseAlpha, crashAlpha) + band * uHover * 0.35;
    gl_FragColor = vec4(color * (1.15 + uHover * 0.6 + uCrash * 0.9), clamp(alpha, 0.0, 1.0));
    #include <colorspace_fragment>
  }
`;

export interface LandmarksRig {
  readonly podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like];
  pulseVaultCommit(): void;
  pulseEmitter(emitterIdx: number): void;
  pulseRelay(podIdx: number): void;
  pulseConsumer(consumerIdx: number): void;
  triggerPodCrash(podIdx: number): void;
  setPodState(podIdx: number, offline: boolean, recovering: boolean): void;
  setConsumerState(consumerIdx: number, offline: boolean, recovering: boolean): void;
  setHighlight(target: HighlightTarget | null): void;
  setHoverPod(podIdx: number): void;
  setHoverVault(hovered: boolean): void;
  syncSnapshot(snapshot: LiveSnapshot, pods: readonly PodSlotView[], pausedQueues: readonly string[]): void;
  update(dt: number, elapsedSec: number, dipFactor: number): void;
  clearPulses(): void;
  dispose(): void;
}

const MAX_SUPPLY_CUBES = INITIAL_TOTAL_STOCK; // 240 total units (6 SKUs × 40)

export function createLandmarks(scene: THREE.Scene): LandmarksRig {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Hoisted scratch math objects (zero allocations inside update/sync).
  const _mat = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _euler = new THREE.Euler();
  const _color = new THREE.Color();

  // Dynamic state arrays
  const podPositions: [Vec3Like, Vec3Like, Vec3Like, Vec3Like] = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
  ];
  const emitterPulse = new Float32Array(4);
  const relayPulse = new Float32Array(4);
  const consumerPulse = new Float32Array(4);
  const consumerOffline = new Uint8Array(4);
  const consumerRecovering = new Uint8Array(4);
  const podCrashFlash = new Float32Array(4);
  const podOffline = new Uint8Array(4);
  const podRecovering = new Uint8Array(4);
  const podActive = new Float32Array(4);
  const podLeasePct = new Float32Array(4).fill(1);
  const podPaused = new Uint8Array(4);

  const bankCurrent = new Float32Array(8).fill(100_000);
  const bankTarget = new Float32Array(8).fill(100_000);
  let bankConserved = true;

  const skuAvail = new Int32Array(6).fill(40);
  const skuRes = new Int32Array(6);
  const skuShip = new Int32Array(6);
  let supplyDirty = true;

  let vaultCommitWave = 0; // 0..1 expanding WAL commit ring progress
  let vaultRingPulse = 0;
  let hoverPodIdx = -1;
  let hoverVault = false;
  let highlight: HighlightTarget | null = null;

  // Shared materials
  const matObsidian = track(
    new THREE.MeshStandardMaterial({
      color: PALETTE.obsidian,
      metalness: 0.72,
      roughness: 0.34,
      emissive: 0x050b14,
      emissiveIntensity: 0.4,
    }),
  );
  const matSteel = track(
    new THREE.MeshStandardMaterial({
      color: PALETTE.steel,
      metalness: 0.82,
      roughness: 0.25,
    }),
  );
  const matEmissiveInst = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    }),
  );
  const matRingAdditive = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );

  // =========================================================================
  // 1. 4 Frontline Emitters (Western forward ridge) — 4 draw calls
  // =========================================================================
  const emPadGeo = track(new THREE.CylinderGeometry(2.0, 2.35, 0.55, 6));
  const emPads = track(new THREE.InstancedMesh(emPadGeo, matObsidian, 4));
  const emCoreGeo = track(new THREE.CylinderGeometry(0.16, 0.34, 2.2, 6));
  const emCores = track(new THREE.InstancedMesh(emCoreGeo, matEmissiveInst, 4));
  const emBeaconGeo = track(new THREE.RingGeometry(1.12, 1.48, 6));
  emBeaconGeo.rotateX(-Math.PI / 2);
  const emBeacons = track(new THREE.InstancedMesh(emBeaconGeo, matRingAdditive, 4));
  const emHlGeo = track(new THREE.RingGeometry(2.28, 2.58, 6));
  emHlGeo.rotateX(-Math.PI / 2);
  const emHighlights = track(new THREE.InstancedMesh(emHlGeo, matRingAdditive, 4));

  for (let i = 0; i < 4; i++) {
    const em = EMITTERS[i];
    const groundY = sampleTerrainHeight(em.position.x, em.position.z);
    _pos.set(em.position.x, groundY + 0.24, em.position.z);
    _quat.identity();
    _scale.set(1, 1, 1);
    _mat.compose(_pos, _quat, _scale);
    emPads.setMatrixAt(i, _mat);

    _pos.set(em.position.x, groundY + 1.55, em.position.z);
    _mat.compose(_pos, _quat, _scale);
    emCores.setMatrixAt(i, _mat);
    _color.setHex(em.colorHex);
    emCores.setColorAt(i, _color);

    _pos.set(em.position.x, groundY + 0.56, em.position.z);
    _mat.compose(_pos, _quat, _scale);
    emBeacons.setMatrixAt(i, _mat);
    emBeacons.setColorAt(i, _color);

    _pos.set(em.position.x, groundY + 0.54, em.position.z);
    _mat.compose(_pos, _quat, _scale);
    emHighlights.setMatrixAt(i, _mat);
    emHighlights.setColorAt(i, _color);
  }
  emPads.instanceMatrix.needsUpdate = true;
  emCores.instanceMatrix.needsUpdate = true;
  emBeacons.instanceMatrix.needsUpdate = true;
  emHighlights.instanceMatrix.needsUpdate = true;
  scene.add(emPads, emCores, emBeacons, emHighlights);

  // =========================================================================
  // 2. Central Hardened Command Vault + WAL Commit Ring — 5 draw calls
  // =========================================================================
  const vaultGroundY = sampleTerrainHeight(0, 0);
  const vaultBaseGeo = track(new THREE.CylinderGeometry(5.5, 6.25, 0.85, 8));
  const vaultBase = new THREE.Mesh(vaultBaseGeo, matObsidian);
  vaultBase.position.set(0, vaultGroundY + 0.35, 0);

  const vaultBodyGeo = track(new THREE.CylinderGeometry(1.95, 2.75, 3.6, 8));
  const vaultBody = new THREE.Mesh(vaultBodyGeo, matSteel);
  vaultBody.position.set(0, vaultGroundY + 2.45, 0);

  const vaultCrownGeo = track(new THREE.TorusGeometry(2.22, 0.12, 8, 8));
  vaultCrownGeo.rotateX(Math.PI / 2);
  const vaultCrownMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.cyan,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const vaultCrown = new THREE.Mesh(vaultCrownGeo, vaultCrownMat);
  vaultCrown.position.set(0, vaultGroundY + 4.15, 0);

  const walRingGeo = track(new THREE.RingGeometry(2.6, 3.05, 48));
  walRingGeo.rotateX(-Math.PI / 2);
  const walRingMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.emerald,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const walRing = new THREE.Mesh(walRingGeo, walRingMat);
  walRing.position.set(0, vaultGroundY + 0.84, 0);

  const vaultHlGeo = track(new THREE.RingGeometry(5.75, 6.18, 8));
  vaultHlGeo.rotateX(-Math.PI / 2);
  const vaultHlMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.cyan,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const vaultHl = new THREE.Mesh(vaultHlGeo, vaultHlMat);
  vaultHl.position.set(0, vaultGroundY + 0.82, 0);

  scene.add(vaultBase, vaultBody, vaultCrown, walRing, vaultHl);

  // =========================================================================
  // 3. 4 Orbiting Field Relay Pods + Lease Halos — 7 draw calls
  // =========================================================================
  const podHullGeo = track(new THREE.CylinderGeometry(0.95, 1.15, 0.72, 6));
  const podHulls = track(new THREE.InstancedMesh(podHullGeo, matSteel, 4));
  podHulls.frustumCulled = false;
  podHulls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const podCapGeo = track(new THREE.OctahedronGeometry(0.45, 0));
  const podCaps = track(new THREE.InstancedMesh(podCapGeo, matEmissiveInst, 4));
  podCaps.frustumCulled = false;
  podCaps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const podHlGeo = track(new THREE.RingGeometry(1.78, 2.02, 24));
  podHlGeo.rotateX(-Math.PI / 2);
  const podHls = track(new THREE.InstancedMesh(podHlGeo, matRingAdditive, 4));
  podHls.frustumCulled = false;
  podHls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const leaseHaloGeo = track(new THREE.RingGeometry(1.28, 1.72, 48));
  leaseHaloGeo.rotateX(-Math.PI / 2);
  const leaseHaloMats: THREE.ShaderMaterial[] = [];
  const leaseHalos: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const mat = track(
      new THREE.ShaderMaterial({
        vertexShader: LEASE_HALO_VERT,
        fragmentShader: LEASE_HALO_FRAG,
        transparent: true,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        uniforms: {
          uPct: { value: 1 },
          uActive: { value: 0 },
          uCrash: { value: 0 },
          uHover: { value: 0 },
          uTime: { value: 0 },
          uBaseColor: { value: new THREE.Color(RELAY_PODS[i].colorHex) },
        },
      }),
    );
    const mesh = new THREE.Mesh(leaseHaloGeo, mat);
    leaseHaloMats.push(mat);
    leaseHalos.push(mesh);
    scene.add(mesh);
  }
  scene.add(podHulls, podCaps, podHls);

  // =========================================================================
  // 4. Rear Consumer Centres — 13 draw calls total
  // =========================================================================
  const conPadGeo = track(new THREE.BoxGeometry(7.2, 0.55, 8.2));
  const conPads = track(new THREE.InstancedMesh(conPadGeo, matObsidian, 4));
  const conHlGeo = track(new THREE.RingGeometry(4.1, 4.45, 4));
  conHlGeo.rotateX(-Math.PI / 2);
  conHlGeo.rotateY(Math.PI / 4);
  const conHighlights = track(new THREE.InstancedMesh(conHlGeo, matRingAdditive, 4));

  for (let i = 0; i < 4; i++) {
    const c = CONSUMERS[i];
    const gY = sampleTerrainHeight(c.position.x, c.position.z);
    _pos.set(c.position.x, gY + 0.18, c.position.z);
    _quat.identity();
    _scale.set(1, 1, 1);
    _mat.compose(_pos, _quat, _scale);
    conPads.setMatrixAt(i, _mat);

    _pos.set(c.position.x, gY + 0.50, c.position.z);
    _scale.set(1.22, 1, 1.38);
    _mat.compose(_pos, _quat, _scale);
    conHighlights.setMatrixAt(i, _mat);
    _color.setHex(c.colorHex);
    conHighlights.setColorAt(i, _color);
  }
  conPads.instanceMatrix.needsUpdate = true;
  conHighlights.instanceMatrix.needsUpdate = true;
  scene.add(conPads, conHighlights);

  // 4a. 8 Logistics Base Columns + Conservation Beam (3 draw calls)
  const baseColGeo = track(new THREE.BoxGeometry(0.82, 1.0, 0.82));
  const baseCols = track(new THREE.InstancedMesh(baseColGeo, matSteel, 8));
  baseCols.frustumCulled = false;
  baseCols.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const baseCapGeo = track(new THREE.BoxGeometry(0.86, 0.16, 0.86));
  const baseCaps = track(new THREE.InstancedMesh(baseCapGeo, matEmissiveInst, 8));
  baseCaps.frustumCulled = false;
  baseCaps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const beamGeo = track(new THREE.BoxGeometry(0.18, 0.14, 9.2));
  const beamMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.emerald,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const conservationBeam = new THREE.Mesh(beamGeo, beamMat);
  const logGroundY = sampleTerrainHeight(CONSUMERS[0].position.x, CONSUMERS[0].position.z);
  conservationBeam.position.set(CONSUMERS[0].position.x + 0.6, logGroundY + 3.15, CONSUMERS[0].position.z);
  scene.add(baseCols, baseCaps, conservationBeam);

  // 4b. 6 Ammo & Supply Depot Racks + 240 stacked colored cubes (2 draw calls)
  const rackGeo = track(new THREE.BoxGeometry(1.45, 0.18, 1.45));
  const rackMesh = track(new THREE.InstancedMesh(rackGeo, matSteel, 6));
  for (let i = 0; i < 6; i++) {
    const r = DEPOT_RACK_POSITIONS[i];
    _pos.set(r.x, r.y + 0.09, r.z);
    _quat.identity();
    _scale.set(1, 1, 1);
    _mat.compose(_pos, _quat, _scale);
    rackMesh.setMatrixAt(i, _mat);
  }
  rackMesh.instanceMatrix.needsUpdate = true;

  const cubeGeo = track(new THREE.BoxGeometry(0.46, 0.23, 0.46));
  const supplyCubes = track(new THREE.InstancedMesh(cubeGeo, matEmissiveInst, MAX_SUPPLY_CUBES));
  supplyCubes.frustumCulled = false;
  supplyCubes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(rackMesh, supplyCubes);

  // 4c. CAS Airfield & Tactical HQ with rotating radar dish (3 draw calls)
  const airGroundY = sampleTerrainHeight(CONSUMERS[2].position.x, CONSUMERS[2].position.z);
  const runwayGeo = track(new THREE.BoxGeometry(5.6, 0.14, 2.2));
  const runwayMat = track(
    new THREE.MeshBasicMaterial({
      color: 0x3b2d6b,
      transparent: true,
      opacity: 0.72,
    }),
  );
  const runway = new THREE.Mesh(runwayGeo, runwayMat);
  runway.position.set(CONSUMERS[2].position.x - 0.1, airGroundY + 0.54, CONSUMERS[2].position.z + 1.5);

  const radarMastGeo = track(new THREE.CylinderGeometry(0.28, 0.48, 2.8, 6));
  const radarMast = new THREE.Mesh(radarMastGeo, matSteel);
  radarMast.position.set(CONSUMERS[2].position.x + 1.1, airGroundY + 1.85, CONSUMERS[2].position.z - 1.5);

  const radarDishGeo = track(new THREE.BoxGeometry(2.6, 0.55, 0.18));
  const radarDishMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.violet,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    }),
  );
  const radarDish = new THREE.Mesh(radarDishGeo, radarDishMat);
  radarDish.position.set(CONSUMERS[2].position.x + 1.1, airGroundY + 3.45, CONSUMERS[2].position.z - 1.5);
  scene.add(runway, radarMast, radarDish);

  // 4d. Joint Sector Command Bus glowing spire + 2 pulsing convergence rings (3 draw calls)
  const busGroundY = sampleTerrainHeight(CONSUMERS[3].position.x, CONSUMERS[3].position.z);
  const spireGeo = track(new THREE.CylinderGeometry(0.18, 0.78, 5.2, 6));
  const spireMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2a2417,
      emissive: PALETTE.amber,
      emissiveIntensity: 0.55,
      metalness: 0.78,
      roughness: 0.25,
    }),
  );
  const busSpire = new THREE.Mesh(spireGeo, spireMat);
  busSpire.position.set(CONSUMERS[3].position.x, busGroundY + 3.0, CONSUMERS[3].position.z);

  const convGeo = track(new THREE.TorusGeometry(1.9, 0.08, 8, 24));
  convGeo.rotateX(Math.PI / 2);
  const convMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.amber,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const convRingA = new THREE.Mesh(convGeo, convMat);
  const convRingB = new THREE.Mesh(convGeo, convMat);
  convRingA.position.set(CONSUMERS[3].position.x, busGroundY + 2.2, CONSUMERS[3].position.z);
  convRingB.position.set(CONSUMERS[3].position.x, busGroundY + 3.6, CONSUMERS[3].position.z);
  scene.add(busSpire, convRingA, convRingB);

  // Helper to update 240 stacked supply depot cubes only when counts change
  function rebuildSupplyCubes(): void {
    let idx = 0;
    for (let sku = 0; sku < 6; sku++) {
      const rack = DEPOT_RACK_POSITIONS[sku];
      const avail = Math.max(0, skuAvail[sku]);
      const res = Math.max(0, skuRes[sku]);
      const ship = Math.max(0, skuShip[sku]);
      const total = Math.min(40, avail + res + ship);

      for (let u = 0; u < total && idx < MAX_SUPPLY_CUBES; u++) {
        const layer = Math.floor(u / 4);
        const cell = u % 4;
        const ox = (cell % 2 === 0 ? -1 : 1) * 0.29;
        const oz = (cell < 2 ? -1 : 1) * 0.29;
        _pos.set(rack.x + ox, rack.y + 0.31 + layer * 0.26, rack.z + oz);
        _quat.identity();
        _scale.set(1, 1, 1);
        _mat.compose(_pos, _quat, _scale);
        supplyCubes.setMatrixAt(idx, _mat);

        if (u < avail) {
          _color.setHex(PALETTE.emerald);
        } else if (u < avail + res) {
          _color.setHex(PALETTE.amber);
        } else {
          _color.setHex(PALETTE.cyan);
        }
        supplyCubes.setColorAt(idx, _color);
        idx += 1;
      }
    }
    supplyCubes.count = idx;
    supplyCubes.instanceMatrix.needsUpdate = true;
    if (supplyCubes.instanceColor) supplyCubes.instanceColor.needsUpdate = true;
    supplyDirty = false;
  }

  // Initialize pod positions at t=0
  for (let i = 0; i < 4; i++) {
    getPodWorldPosition(i, 0, podPositions[i]);
  }
  rebuildSupplyCubes();

  function isEmitterHighlighted(idx: number): boolean {
    if (!highlight) return false;
    return highlight.kind === "all_emitters" || (highlight.kind === "emitter" && highlight.index === idx);
  }

  function isConsumerHighlighted(idx: number): boolean {
    if (!highlight) return false;
    return highlight.kind === "all_consumers" || (highlight.kind === "consumer" && highlight.index === idx);
  }

  return {
    podPositions,

    pulseVaultCommit(): void {
      vaultCommitWave = 0.01;
      vaultRingPulse = 1.0;
    },

    pulseEmitter(emitterIdx: number): void {
      const i = ((emitterIdx | 0) % 4 + 4) % 4;
      emitterPulse[i] = 1.0;
    },

    pulseRelay(podIdx: number): void {
      const i = ((podIdx | 0) % 4 + 4) % 4;
      relayPulse[i] = 1.0;
    },

    pulseConsumer(consumerIdx: number): void {
      const i = ((consumerIdx | 0) % 4 + 4) % 4;
      consumerPulse[i] = 1.0;
    },

    triggerPodCrash(podIdx: number): void {
      const i = ((podIdx | 0) % 4 + 4) % 4;
      podCrashFlash[i] = 1.0;
    },

    setPodState(podIdx: number, offline: boolean, recovering: boolean): void {
      const i = ((podIdx | 0) % 4 + 4) % 4;
      podOffline[i] = offline ? 1 : 0;
      podRecovering[i] = recovering ? 1 : 0;
    },

    setConsumerState(consumerIdx: number, offline: boolean, recovering: boolean): void {
      const i = ((consumerIdx | 0) % 4 + 4) % 4;
      consumerOffline[i] = offline ? 1 : 0;
      consumerRecovering[i] = recovering ? 1 : 0;
    },

    setHighlight(target: HighlightTarget | null): void {
      highlight = target;
    },

    setHoverPod(podIdx: number): void {
      hoverPodIdx = podIdx;
    },

    setHoverVault(hovered: boolean): void {
      hoverVault = hovered;
    },

    syncSnapshot(snapshot: LiveSnapshot, pods: readonly PodSlotView[], pausedQueues: readonly string[]): void {
      bankConserved = snapshot.bank_total === INITIAL_BANK_TOTAL && snapshot.violations.length === 0;
      for (let i = 0; i < 8; i++) {
        bankTarget[i] = i < snapshot.bank_accounts.length ? snapshot.bank_accounts[i] : 0;
      }

      let changed = false;
      for (let s = 0; s < 6; s++) {
        const a = s < snapshot.sku_available.length ? snapshot.sku_available[s] : 0;
        const r = s < snapshot.sku_reserved.length ? snapshot.sku_reserved[s] : 0;
        const p = s < snapshot.sku_shipped.length ? snapshot.sku_shipped[s] : 0;
        if (a !== skuAvail[s] || r !== skuRes[s] || p !== skuShip[s]) {
          skuAvail[s] = a;
          skuRes[s] = r;
          skuShip[s] = p;
          changed = true;
        }
      }
      if (changed) supplyDirty = true;

      for (let i = 0; i < 4; i++) {
        podPaused[i] = pausedQueues.includes(RELAY_PODS[i].queue) ? 1 : 0;
        const pv = pods.find((p) => p.pod_idx === i);
        if (pv) {
          podActive[i] = pv.active ? 1 : 0;
          podLeasePct[i] = pv.active ? Math.max(0.08, Math.min(1, pv.lease_remaining_pct / 100)) : 1;
          if (pv.crashed_cooldown > 0 && podCrashFlash[i] < 0.35) {
            podCrashFlash[i] = 0.7;
          }
        } else {
          podActive[i] = 0;
          podLeasePct[i] = 1;
        }
      }
    },

    update(dt: number, elapsedSec: number, dipFactor: number): void {
      const clampedDt = Math.min(dt, 0.05);
      const powerScale = 1 - dipFactor * 0.72;

      // Update Frontline Emitters highlights/pulses
      for (let i = 0; i < 4; i++) {
        emitterPulse[i] = Math.max(0, emitterPulse[i] - clampedDt * 1.6);
        const hl = isEmitterHighlighted(i) ? 1 : 0;
        const gY = sampleTerrainHeight(EMITTERS[i].position.x, EMITTERS[i].position.z);
        _pos.set(EMITTERS[i].position.x, gY + 0.54, EMITTERS[i].position.z);
        _quat.identity();
        const s = 1 + emitterPulse[i] * 0.28 + hl * 0.14;
        _scale.set(s, 1, s);
        _mat.compose(_pos, _quat, _scale);
        emHighlights.setMatrixAt(i, _mat);
        _color.setHex(hl ? PALETTE.cyan : EMITTERS[i].colorHex);
        _color.multiplyScalar((0.35 + emitterPulse[i] * 0.95 + hl * 0.85) * powerScale);
        emHighlights.setColorAt(i, _color);
      }
      emHighlights.instanceMatrix.needsUpdate = true;
      if (emHighlights.instanceColor) emHighlights.instanceColor.needsUpdate = true;

      // Update Command Vault WAL Commit Ring
      if (vaultCommitWave > 0) {
        vaultCommitWave += clampedDt * 1.45;
        if (vaultCommitWave >= 1.0) {
          vaultCommitWave = 0;
          walRingMat.opacity = 0;
        } else {
          const s = 1 + vaultCommitWave * 3.1;
          walRing.scale.set(s, 1, s);
          walRingMat.opacity = (1 - vaultCommitWave) * 0.86 * powerScale;
        }
      }
      vaultRingPulse = Math.max(0, vaultRingPulse - clampedDt * 2.1);
      const vaultHighlighted = highlight?.kind === "vault" || hoverVault;
      vaultCrownMat.color.setHex(dipFactor > 0.25 ? PALETTE.crimson : vaultHighlighted ? PALETTE.whiteHot : PALETTE.cyan);
      vaultCrownMat.opacity = (0.72 + Math.sin(elapsedSec * 2.8) * 0.16 + vaultRingPulse * 0.25) * powerScale;
      vaultHlMat.color.setHex(vaultHighlighted ? PALETTE.cyan : dipFactor > 0.25 ? PALETTE.crimson : PALETTE.contourMajor);
      vaultHlMat.opacity = vaultHighlighted ? 0.92 : 0.36 * powerScale;

      // Update 4 Ground-Anchored Relay Nodes & holographic lease halos
      for (let i = 0; i < 4; i++) {
        podCrashFlash[i] = Math.max(0, podCrashFlash[i] - clampedDt * 1.25);
        relayPulse[i] = Math.max(0, relayPulse[i] - clampedDt * 2.2);
        const p = getPodWorldPosition(i, elapsedSec, podPositions[i]);
        const groundY = sampleTerrainHeight(p.x, p.z);
        const hl = (highlight?.kind === "pod" && highlight.index === i) || hoverPodIdx === i ? 1 : 0;

        // Grounded hexagonal relay station pad sitting squarely over the fiber junction.
        _pos.set(p.x, groundY + 0.36, p.z);
        _euler.set(0, 0, 0);
        _quat.setFromEuler(_euler);
        _scale.set(1.08, 1.0, 1.08);
        _mat.compose(_pos, _quat, _scale);
        podHulls.setMatrixAt(i, _mat);

        _pos.set(p.x, groundY + 1.18 + Math.sin(elapsedSec * 2.4 + i) * 0.06, p.z);
        _euler.set(elapsedSec * 1.2, elapsedSec * 1.8 + i, 0);
        _quat.setFromEuler(_euler);
        const capScale =
          (podActive[i] > 0.5 ? 1.12 + Math.sin(elapsedSec * 8 + i) * 0.1 : 0.9) + relayPulse[i] * 0.34;
        _scale.set(capScale, capScale, capScale);
        _mat.compose(_pos, _quat, _scale);
        podCaps.setMatrixAt(i, _mat);

        if (podOffline[i] || podCrashFlash[i] > 0.05) {
          _color.setHex(PALETTE.crimson);
        } else if (podRecovering[i]) {
          _color.setHex(PALETTE.emerald);
        } else if (hl > 0) {
          _color.setHex(PALETTE.cyan);
        } else if (podPaused[i]) {
          _color.setHex(PALETTE.amber);
        } else if (relayPulse[i] > 0.12) {
          _color.setHex(PALETTE.whiteHot);
        } else if (podActive[i] > 0.5) {
          _color.setHex(PALETTE.emerald);
        } else {
          _color.setHex(RELAY_PODS[i].colorHex);
          _color.multiplyScalar(0.8);
        }
        podCaps.setColorAt(i, _color);

        _pos.set(p.x, groundY + 0.19, p.z);
        _quat.identity();
        const rScale = 1 + hl * 0.16 + relayPulse[i] * 0.24;
        _scale.set(rScale, 1, rScale);
        _mat.compose(_pos, _quat, _scale);
        podHls.setMatrixAt(i, _mat);
        _color.setHex(
          podOffline[i] || podCrashFlash[i] > 0.05
            ? PALETTE.crimson
            : podRecovering[i]
              ? PALETTE.emerald
              : hl > 0
                ? PALETTE.cyan
                : RELAY_PODS[i].colorHex,
        );
        _color.multiplyScalar(
          (0.32 + hl * 0.8 + relayPulse[i] * 1.15 + podCrashFlash[i] * 0.8 + (podRecovering[i] ? 0.65 : 0)) * powerScale,
        );
        podHls.setColorAt(i, _color);

        const halo = leaseHalos[i];
        halo.position.set(p.x, groundY + 0.22, p.z);
        const u = leaseHaloMats[i].uniforms;
        u.uPct.value = podLeasePct[i];
        u.uActive.value = Math.min(1, (podRecovering[i] ? 1.0 : Math.max(podActive[i], relayPulse[i])) * powerScale);
        u.uCrash.value = podOffline[i] ? 1.0 : podCrashFlash[i];
        u.uHover.value = hl;
        u.uTime.value = elapsedSec;
      }
      podHulls.instanceMatrix.needsUpdate = true;
      podCaps.instanceMatrix.needsUpdate = true;
      if (podCaps.instanceColor) podCaps.instanceColor.needsUpdate = true;
      podHls.instanceMatrix.needsUpdate = true;
      if (podHls.instanceColor) podHls.instanceColor.needsUpdate = true;

      // Update Consumer / Endpoint highlight rings
      for (let i = 0; i < 4; i++) {
        consumerPulse[i] = Math.max(0, consumerPulse[i] - clampedDt * 1.8);
        const hl = isConsumerHighlighted(i) ? 1 : 0;
        const c = CONSUMERS[i];
        const gY = sampleTerrainHeight(c.position.x, c.position.z);
        _pos.set(c.position.x, gY + 0.50, c.position.z);
        _quat.identity();
        const sc = 1 + consumerPulse[i] * 0.09 + hl * 0.06;
        _scale.set(1.22 * sc, 1, 1.38 * sc);
        _mat.compose(_pos, _quat, _scale);
        conHighlights.setMatrixAt(i, _mat);
        _color.setHex(
          consumerOffline[i]
            ? PALETTE.crimson
            : consumerRecovering[i]
              ? PALETTE.emerald
              : hl
                ? PALETTE.cyan
                : c.colorHex,
        );
        _color.multiplyScalar(
          (0.32 + consumerPulse[i] * 0.95 + hl * 0.85 + (consumerOffline[i] ? 0.9 : 0) + (consumerRecovering[i] ? 0.7 : 0)) * powerScale,
        );
        conHighlights.setColorAt(i, _color);
      }
      conHighlights.instanceMatrix.needsUpdate = true;
      if (conHighlights.instanceColor) conHighlights.instanceColor.needsUpdate = true;

      // Smoothly interpolate 8 Logistics Base columns from live bank_accounts
      const lerpAlpha = Math.min(1, clampedDt * 5.2);
      for (let i = 0; i < 8; i++) {
        bankCurrent[i] += (bankTarget[i] - bankCurrent[i]) * lerpAlpha;
        const height = Math.max(0.22, Math.min(5.6, (bankCurrent[i] / 100_000) * 2.65));
        const bp = LOGISTICS_BASE_POSITIONS[i];

        _pos.set(bp.x, bp.y + height * 0.5, bp.z);
        _quat.identity();
        _scale.set(1, height, 1);
        _mat.compose(_pos, _quat, _scale);
        baseCols.setMatrixAt(i, _mat);

        _pos.set(bp.x, bp.y + height + 0.08, bp.z);
        _scale.set(1, 1, 1);
        _mat.compose(_pos, _quat, _scale);
        baseCaps.setMatrixAt(i, _mat);
        _color.setHex(bankConserved ? PALETTE.emerald : PALETTE.crimson);
        _color.multiplyScalar(powerScale);
        baseCaps.setColorAt(i, _color);
      }
      baseCols.instanceMatrix.needsUpdate = true;
      baseCaps.instanceMatrix.needsUpdate = true;
      if (baseCaps.instanceColor) baseCaps.instanceColor.needsUpdate = true;
      beamMat.color.setHex(bankConserved ? PALETTE.emerald : PALETTE.crimson);
      beamMat.opacity = (0.72 + Math.sin(elapsedSec * 3.1) * 0.14) * powerScale;

      if (supplyDirty) rebuildSupplyCubes();

      // Rotate CAS Airfield radar dish continuously
      radarDish.rotation.y = elapsedSec * 1.4;

      // Pulse Joint Sector Command Bus convergence rings
      const phaseA = (elapsedSec * 0.65) % 1;
      const phaseB = (elapsedSec * 0.65 + 0.5) % 1;
      convRingA.position.y = busGroundY + 1.0 + phaseA * 4.4;
      convRingA.scale.setScalar(1.18 - phaseA * 0.55);
      convRingB.position.y = busGroundY + 1.0 + phaseB * 4.4;
      convRingB.scale.setScalar(1.18 - phaseB * 0.55);
      convMat.opacity = 0.78 * powerScale;
    },

    clearPulses(): void {
      vaultCommitWave = 0;
      walRingMat.opacity = 0;
      vaultRingPulse = 0;
      emitterPulse.fill(0);
      relayPulse.fill(0);
      consumerPulse.fill(0);
      consumerOffline.fill(0);
      consumerRecovering.fill(0);
      podCrashFlash.fill(0);
      podOffline.fill(0);
      podRecovering.fill(0);
    },

    dispose(): void {
      scene.remove(
        emPads,
        emCores,
        emBeacons,
        emHighlights,
        vaultBase,
        vaultBody,
        vaultCrown,
        walRing,
        vaultHl,
        podHulls,
        podCaps,
        podHls,
        ...leaseHalos,
        conPads,
        conHighlights,
        baseCols,
        baseCaps,
        conservationBeam,
        rackMesh,
        supplyCubes,
        runway,
        radarMast,
        radarDish,
        busSpire,
        convRingA,
        convRingB,
      );
      for (const d of disposables) d.dispose();
    },
  };
}
