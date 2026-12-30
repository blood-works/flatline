import * as THREE from "three";
import {
  PALETTE,
  PROBE_POOL_CAPACITY,
  SHIELD_POOL_CAPACITY,
  VAULT_META,
  allocateRingSlot,
  createRingPool,
  resetRingPool,
  type Vec3Like,
} from "./coordinates.ts";

export interface EffectsRig {
  readonly dipFactor: number;
  readonly recoveryRadius: number;
  readonly shakeIntensity: number;
  triggerRelayStrike(podIdx: number, pos: Vec3Like): void;
  triggerConsumerStrike(consumerIdx: number, pos: Vec3Like): void;
  triggerBreakerPulse(pos: Vec3Like, colorHex?: number, maxRadius?: number): void;
  triggerRepairPulse(pos: Vec3Like): void;
  triggerEwJam(): void;
  spawnCrashSparks(pos: Vec3Like, colorHex?: number, count?: number): void;
  raiseUnknownShield(idempotencyKey: string, workflowId: string, podIdx: number): void;
  resolveReconcilerProbe(
    idempotencyKey: string,
    consumerPos: Vec3Like,
    podIdx: number,
    podPos: Vec3Like,
    resolution: string,
  ): void;
  triggerPowerCut(holdSec?: number): void;
  setRelayOfflineMarker(podIdx: number, offline: boolean): void;
  setConsumerOfflineMarker(consumerIdx: number, offline: boolean): void;
  reconcileShields(
    unknownPendingCount: number,
    missions: readonly { workflow_id: string; unknown_intents: number }[],
  ): void;
  hasActiveShieldOnPod(podIdx: number): boolean;
  getShieldWorkflowOnPod(podIdx: number): string | null;
  update(
    dt: number,
    elapsedSec: number,
    podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
    consumerPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
  ): void;
  clear(): void;
  dispose(): void;
}

const PULSE_RING_CAPACITY = 16;
const STRIKE_BEAM_CAPACITY = 8; // 0..3 Relays, 4..7 Endpoints / Data Centres
const STRIKE_DURATION_SEC = 0.68;
const EMP_DOME_DURATION_SEC = 1.15;
const EW_JAM_DURATION_SEC = 2.15;
const RECOVERY_WAVE_SEC = 1.65;
const DEFAULT_POWER_CUT_HOLD_SEC = 2.0;

export function createEffects(scene: THREE.Scene): EffectsRig {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Hoisted scratch math objects — ZERO allocations per frame.
  const _mat = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _posB = new THREE.Vector3();
  const _mid = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _euler = new THREE.Euler();
  const _color = new THREE.Color();

  // =========================================================================
  // 1. Attack 1: Descending Crimson Kinetic Strike Beams onto Relays (1 dc)
  // =========================================================================
  const beamGeo = track(new THREE.CylinderGeometry(0.18, 0.52, 1.0, 8, 1, true));
  const beamMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const strikeBeamMesh = track(new THREE.InstancedMesh(beamGeo, beamMat, STRIKE_BEAM_CAPACITY));
  strikeBeamMesh.count = 0;
  strikeBeamMesh.frustumCulled = false;
  strikeBeamMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  strikeBeamMesh.setColorAt(0, _color.setHex(PALETTE.crimson));
  if (strikeBeamMesh.instanceColor) strikeBeamMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(strikeBeamMesh);

  const strikeActive = new Uint8Array(STRIKE_BEAM_CAPACITY);
  const strikeAge = new Float32Array(STRIKE_BEAM_CAPACITY);
  const strikeX = new Float32Array(STRIKE_BEAM_CAPACITY);
  const strikeY = new Float32Array(STRIKE_BEAM_CAPACITY);
  const strikeZ = new Float32Array(STRIKE_BEAM_CAPACITY);
  const strikeImpacted = new Uint8Array(STRIKE_BEAM_CAPACITY);

  // =========================================================================
  // 2. Clean Circuit-Breaker Outage / Impact / Repair Pulse Rings (1 dc)
  // =========================================================================
  const ringGeo = track(new THREE.RingGeometry(0.82, 1.0, 36));
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const pulseRingMesh = track(new THREE.InstancedMesh(ringGeo, ringMat, PULSE_RING_CAPACITY));
  pulseRingMesh.count = 0;
  pulseRingMesh.frustumCulled = false;
  pulseRingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pulseRingMesh.setColorAt(0, _color.setHex(PALETTE.crimson));
  if (pulseRingMesh.instanceColor) pulseRingMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(pulseRingMesh);

  const ringPool = createRingPool(PULSE_RING_CAPACITY);
  let ringGen = 1;
  const rActive = new Uint8Array(PULSE_RING_CAPACITY);
  const rx = new Float32Array(PULSE_RING_CAPACITY);
  const ry = new Float32Array(PULSE_RING_CAPACITY);
  const rz = new Float32Array(PULSE_RING_CAPACITY);
  const rAge = new Float32Array(PULSE_RING_CAPACITY);
  const rMaxAge = new Float32Array(PULSE_RING_CAPACITY);
  const rMaxRad = new Float32Array(PULSE_RING_CAPACITY);
  const rColor = new Uint32Array(PULSE_RING_CAPACITY);

  // =========================================================================
  // 3. Persistent Rotating Crimson Break-Rings on Offline Relays (1 dc)
  // =========================================================================
  const downRingGeo = track(new THREE.TorusGeometry(1.95, 0.095, 6, 12));
  downRingGeo.rotateX(Math.PI / 2);
  const downRingMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const relayDownMarkerMesh = track(new THREE.InstancedMesh(downRingGeo, downRingMat, 8));
  relayDownMarkerMesh.count = 0;
  relayDownMarkerMesh.frustumCulled = false;
  relayDownMarkerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  relayDownMarkerMesh.setColorAt(0, _color.setHex(PALETTE.crimson));
  if (relayDownMarkerMesh.instanceColor) relayDownMarkerMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(relayDownMarkerMesh);
  const relayOfflineArr = new Uint8Array(4);
  const consumerOfflineArr = new Uint8Array(4);

  // =========================================================================
  // 4. Attack 2: Translucent Violet/Crimson EMP Shockwave Dome (2 dc when active)
  // =========================================================================
  const empDomeGeo = track(new THREE.SphereGeometry(1.0, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.52));
  const empDomeShellMat = track(
    new THREE.MeshBasicMaterial({
      color: 0x9333ea,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const empDomeWireMat = track(
    new THREE.MeshBasicMaterial({
      color: PALETTE.crimson,
      wireframe: true,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const empDomeShell = new THREE.Mesh(empDomeGeo, empDomeShellMat);
  const empDomeWire = new THREE.Mesh(empDomeGeo, empDomeWireMat);
  empDomeShell.position.set(0, 1.4, 0);
  empDomeWire.position.set(0, 1.4, 0);
  empDomeShell.visible = false;
  empDomeWire.visible = false;
  scene.add(empDomeShell, empDomeWire);

  // =========================================================================
  // 5. Attack 3: Pulsing Magenta/Violet EW Jamming Interference Ring (1 dc when active)
  // =========================================================================
  const ewRingGeo = track(new THREE.TorusGeometry(1.0, 0.032, 8, 64));
  ewRingGeo.rotateX(Math.PI / 2);
  const ewRingMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xe879f9,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const ewRingMesh = new THREE.Mesh(ewRingGeo, ewRingMat);
  ewRingMesh.position.set(0, 3.6, 0);
  ewRingMesh.visible = false;
  scene.add(ewRingMesh);

  // =========================================================================
  // 6. Pulsing Amber Hexagonal UnknownOutcome Lockout Shields (2 draw calls)
  // =========================================================================
  const shieldWireGeo = track(new THREE.CylinderGeometry(1.72, 1.72, 2.15, 6, 1, true));
  const shieldWireMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const shieldWireMesh = track(new THREE.InstancedMesh(shieldWireGeo, shieldWireMat, SHIELD_POOL_CAPACITY));
  shieldWireMesh.count = 0;
  shieldWireMesh.frustumCulled = false;
  shieldWireMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shieldWireMesh.setColorAt(0, _color.setHex(PALETTE.amber));
  if (shieldWireMesh.instanceColor) shieldWireMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  const shieldShellGeo = track(new THREE.CylinderGeometry(1.66, 1.66, 2.08, 6, 1, false));
  const shieldShellMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const shieldShellMesh = track(new THREE.InstancedMesh(shieldShellGeo, shieldShellMat, SHIELD_POOL_CAPACITY));
  shieldShellMesh.count = 0;
  shieldShellMesh.frustumCulled = false;
  shieldShellMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shieldShellMesh.setColorAt(0, _color.setHex(PALETTE.amber));
  if (shieldShellMesh.instanceColor) shieldShellMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(shieldWireMesh, shieldShellMesh);

  const shieldPool = createRingPool(SHIELD_POOL_CAPACITY);
  let shieldGen = 1;
  const shActive = new Uint8Array(SHIELD_POOL_CAPACITY);
  const shPodIdx = new Int8Array(SHIELD_POOL_CAPACITY);
  const shKey: string[] = new Array<string>(SHIELD_POOL_CAPACITY).fill("");
  const shWf: string[] = new Array<string>(SHIELD_POOL_CAPACITY).fill("");
  const shAge = new Float32Array(SHIELD_POOL_CAPACITY);
  const shDissolve = new Float32Array(SHIELD_POOL_CAPACITY);

  // =========================================================================
  // 7. Reconciler Truth Probe beams (1 draw call)
  // =========================================================================
  const probeGeo = track(new THREE.CylinderGeometry(0.085, 0.085, 1.0, 6));
  const probeMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const probeMesh = track(new THREE.InstancedMesh(probeGeo, probeMat, PROBE_POOL_CAPACITY));
  probeMesh.count = 0;
  probeMesh.frustumCulled = false;
  probeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  probeMesh.setColorAt(0, _color.setHex(PALETTE.cyan));
  if (probeMesh.instanceColor) probeMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(probeMesh);

  const probePool = createRingPool(PROBE_POOL_CAPACITY);
  let probeGen = 1;
  const prActive = new Uint8Array(PROBE_POOL_CAPACITY);
  const prDelay = new Float32Array(PROBE_POOL_CAPACITY);
  const prLife = new Float32Array(PROBE_POOL_CAPACITY);
  const prMaxLife = new Float32Array(PROBE_POOL_CAPACITY);
  const prColor = new Uint32Array(PROBE_POOL_CAPACITY);
  const prAx = new Float32Array(PROBE_POOL_CAPACITY);
  const prAy = new Float32Array(PROBE_POOL_CAPACITY);
  const prAz = new Float32Array(PROBE_POOL_CAPACITY);
  const prBx = new Float32Array(PROBE_POOL_CAPACITY);
  const prBy = new Float32Array(PROBE_POOL_CAPACITY);
  const prBz = new Float32Array(PROBE_POOL_CAPACITY);

  let powerCutElapsed = -1;
  let powerCutHoldSec = DEFAULT_POWER_CUT_HOLD_SEC;
  let empDomeElapsed = -1;
  let ewJamElapsed = -1;
  let recoveryElapsed = -1;
  let dipFactor = 0;
  let recoveryRadius = -1;

  function spawnRing(pos: Vec3Like, colorHex: number, maxRadius: number, durationSec: number): void {
    const slot = allocateRingSlot(ringPool, ringGen++);
    if (ringGen >= 0x7fffffff) ringGen = 1;
    rActive[slot] = 1;
    rx[slot] = pos.x;
    ry[slot] = pos.y + 0.35;
    rz[slot] = pos.z;
    rAge[slot] = 0;
    rMaxAge[slot] = durationSec;
    rMaxRad[slot] = maxRadius;
    rColor[slot] = colorHex;
  }

  function spawnProbeBeam(a: Vec3Like, b: Vec3Like, delaySec: number, durationSec: number, colorHex: number): void {
    const slot = allocateRingSlot(probePool, probeGen++);
    if (probeGen >= 0x7fffffff) probeGen = 1;
    prActive[slot] = 1;
    prDelay[slot] = delaySec;
    prLife[slot] = durationSec;
    prMaxLife[slot] = durationSec;
    prColor[slot] = colorHex;
    prAx[slot] = a.x;
    prAy[slot] = a.y;
    prAz[slot] = a.z;
    prBx[slot] = b.x;
    prBy[slot] = b.y;
    prBz[slot] = b.z;
  }

  const _vaultCenter: Vec3Like = { x: 0, y: VAULT_META.deckY - 1.2, z: 0 };

  return {
    get dipFactor(): number {
      return dipFactor;
    },
    get recoveryRadius(): number {
      return recoveryRadius;
    },
    // Calm control-room experience — zero violent camera shake.
    get shakeIntensity(): number {
      return 0;
    },

    triggerRelayStrike(podIdx: number, pos: Vec3Like): void {
      const i = ((podIdx | 0) % 4 + 4) % 4;
      strikeActive[i] = 1;
      strikeAge[i] = 0;
      strikeImpacted[i] = 0;
      strikeX[i] = pos.x;
      strikeY[i] = pos.y;
      strikeZ[i] = pos.z;
      spawnRing(pos, PALETTE.crimson, 4.6, 0.72);
    },

    triggerConsumerStrike(consumerIdx: number, pos: Vec3Like): void {
      const c = ((consumerIdx | 0) % 4 + 4) % 4;
      const i = 4 + c;
      strikeActive[i] = 1;
      strikeAge[i] = 0;
      strikeImpacted[i] = 0;
      strikeX[i] = pos.x;
      strikeY[i] = pos.y + 1.1;
      strikeZ[i] = pos.z;
      spawnRing(pos, PALETTE.crimson, 6.4, 0.8);
    },

    triggerBreakerPulse(pos: Vec3Like, colorHex = PALETTE.amber, maxRadius = 4.2): void {
      spawnRing(pos, colorHex, maxRadius, 0.78);
    },

    triggerRepairPulse(pos: Vec3Like): void {
      spawnRing(pos, PALETTE.emerald, 5.4, 0.85);
      spawnRing(pos, 0x6ee7b7, 3.6, 0.58);
    },

    triggerEwJam(): void {
      ewJamElapsed = 0;
      ewRingMesh.visible = true;
      // Distinct violet/amber dedupe-gate deflection ring on Comms Hub.
      spawnRing(_vaultCenter, 0xe879f9, 8.8, 0.95);
      spawnRing(_vaultCenter, PALETTE.amber, 6.2, 0.72);
    },

    spawnCrashSparks(pos: Vec3Like, colorHex = PALETTE.crimson): void {
      spawnRing(pos, colorHex, 4.4, 0.72);
    },

    raiseUnknownShield(idempotencyKey: string, workflowId: string, podIdx: number): void {
      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (shActive[i] && shKey[i] === idempotencyKey) {
          shDissolve[i] = 0;
          shAge[i] = 0;
          return;
        }
      }
      const slot = allocateRingSlot(shieldPool, shieldGen++);
      if (shieldGen >= 0x7fffffff) shieldGen = 1;
      shActive[slot] = 1;
      shPodIdx[slot] = ((podIdx | 0) % 4 + 4) % 4;
      shKey[slot] = idempotencyKey;
      shWf[slot] = workflowId;
      shAge[slot] = 0;
      shDissolve[slot] = 0;
    },

    resolveReconcilerProbe(
      idempotencyKey: string,
      consumerPos: Vec3Like,
      podIdx: number,
      podPos: Vec3Like,
      resolution: string,
    ): void {
      const vaultTop: Vec3Like = { x: 0, y: VAULT_META.deckY + 0.5, z: 0 };
      const resolvedColor = resolution.toLowerCase().includes("fail") ? PALETTE.crimson : PALETTE.emerald;

      spawnProbeBeam(vaultTop, consumerPos, 0, 0.34, PALETTE.cyan);
      spawnProbeBeam(consumerPos, podPos, 0.14, 0.34, PALETTE.whiteHot);
      spawnProbeBeam(podPos, vaultTop, 0.28, 0.36, resolvedColor);

      let found = false;
      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (shActive[i] && shDissolve[i] === 0 && shKey[i] === idempotencyKey) {
          shDissolve[i] = 0.01;
          found = true;
        }
      }
      if (!found) {
        for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
          if (shActive[i] && shDissolve[i] === 0 && shPodIdx[i] === podIdx) {
            shDissolve[i] = 0.01;
            break;
          }
        }
      }
      spawnRing(podPos, PALETTE.cyan, 4.2, 0.72);
    },

    triggerPowerCut(holdSec = DEFAULT_POWER_CUT_HOLD_SEC): void {
      powerCutHoldSec = Math.max(0.8, holdSec);
      powerCutElapsed = 0;
      empDomeElapsed = 0;
      recoveryElapsed = -1;
      recoveryRadius = -1;
      dipFactor = 0.85;
      empDomeShell.visible = true;
      empDomeWire.visible = true;
      spawnRing(_vaultCenter, PALETTE.crimson, 9.5, 0.9);
    },

    setRelayOfflineMarker(podIdx: number, offline: boolean): void {
      const idx = ((podIdx | 0) % 4 + 4) % 4;
      relayOfflineArr[idx] = offline ? 1 : 0;
    },

    setConsumerOfflineMarker(consumerIdx: number, offline: boolean): void {
      const idx = ((consumerIdx | 0) % 4 + 4) % 4;
      consumerOfflineArr[idx] = offline ? 1 : 0;
    },

    reconcileShields(
      unknownPendingCount: number,
      missions: readonly { workflow_id: string; unknown_intents: number }[],
    ): void {
      if (unknownPendingCount === 0) {
        for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
          if (shActive[i] && shDissolve[i] === 0) {
            shDissolve[i] = 0.01;
          }
        }
        return;
      }

      let totalUnknownInMissions = 0;
      for (let m = 0; m < missions.length; m++) {
        if (missions[m].unknown_intents > 0) {
          totalUnknownInMissions += missions[m].unknown_intents;
        }
      }
      const listCoversAllUnknowns = totalUnknownInMissions >= unknownPendingCount;

      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (!shActive[i] || shDissolve[i] !== 0) continue;
        const wf = shWf[i];
        if (!wf) continue;
        let foundInMissions = false;
        let stillUnknown = false;
        for (let m = 0; m < missions.length; m++) {
          if (missions[m].workflow_id === wf) {
            foundInMissions = true;
            stillUnknown = missions[m].unknown_intents > 0;
            break;
          }
        }
        if ((foundInMissions && !stillUnknown) || (!foundInMissions && listCoversAllUnknowns)) {
          shDissolve[i] = 0.01;
        }
      }
    },

    hasActiveShieldOnPod(podIdx: number): boolean {
      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (shActive[i] && shDissolve[i] === 0 && shPodIdx[i] === podIdx) return true;
      }
      return false;
    },

    getShieldWorkflowOnPod(podIdx: number): string | null {
      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (shActive[i] && shDissolve[i] === 0 && shPodIdx[i] === podIdx) {
          return shWf[i] || null;
        }
      }
      return null;
    },

    update(
      dt: number,
      elapsedSec: number,
      podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
      consumerPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
    ): void {
      const clampedDt = Math.min(dt, 0.05);

      // Update EMP outage hold -> triggers emerald WAL recovery wave cleanly upon restoration.
      if (powerCutElapsed >= 0) {
        powerCutElapsed += clampedDt;
        if (powerCutElapsed >= powerCutHoldSec) {
          powerCutElapsed = -1;
          dipFactor = 0;
          recoveryElapsed = 0;
          recoveryRadius = 0;
          spawnRing(_vaultCenter, PALETTE.emerald, 14.0, 1.05);
        } else {
          const p = powerCutElapsed / powerCutHoldSec;
          dipFactor = p < 0.12 ? 0.55 + (p / 0.12) * 0.35 : p > 0.82 ? ((1 - p) / 0.18) * 0.9 : 0.72 + Math.sin(elapsedSec * 6.0) * 0.08;
        }
      }

      // Expanding violet/crimson EMP shockwave dome centered on Comms Hub.
      if (empDomeElapsed >= 0) {
        empDomeElapsed += clampedDt;
        if (empDomeElapsed >= EMP_DOME_DURATION_SEC) {
          empDomeElapsed = -1;
          empDomeShell.visible = false;
          empDomeWire.visible = false;
        } else {
          const p = empDomeElapsed / EMP_DOME_DURATION_SEC;
          const rad = 2.0 + Math.pow(p, 0.65) * 32.0;
          empDomeShell.scale.set(rad, rad * 0.52, rad);
          empDomeWire.scale.set(rad, rad * 0.52, rad);
          const fade = 1 - p;
          empDomeShellMat.opacity = fade * 0.28;
          empDomeWireMat.opacity = fade * 0.68;
          empDomeWire.rotation.y = elapsedSec * 0.6;
        }
      }

      // Expanding magenta/violet EW jamming interference ring.
      if (ewJamElapsed >= 0) {
        ewJamElapsed += clampedDt;
        if (ewJamElapsed >= EW_JAM_DURATION_SEC) {
          ewJamElapsed = -1;
          ewRingMesh.visible = false;
        } else {
          const p = ewJamElapsed / EW_JAM_DURATION_SEC;
          const wave = (p * 1.8) % 1;
          const rad = 3.5 + wave * 30.0;
          ewRingMesh.scale.set(rad, rad, rad);
          ewRingMat.opacity = (1 - wave) * (1 - p * 0.35) * 0.88;
        }
      }

      // Outward emerald WAL recovery wave sweeping across topographic terrain contours.
      if (recoveryElapsed >= 0) {
        recoveryElapsed += clampedDt;
        if (recoveryElapsed >= RECOVERY_WAVE_SEC) {
          recoveryElapsed = -1;
          recoveryRadius = -1;
        } else {
          recoveryRadius = (recoveryElapsed / RECOVERY_WAVE_SEC) * 48.0;
        }
      }

      // Update descending crimson kinetic strike beams on Relays (0..3) and Endpoints (4..7).
      let strikeCount = 0;
      for (let i = 0; i < STRIKE_BEAM_CAPACITY; i++) {
        if (strikeActive[i] === 0) continue;
        strikeAge[i] += clampedDt;
        if (strikeAge[i] >= STRIKE_DURATION_SEC) {
          strikeActive[i] = 0;
          continue;
        }
        const p = strikeAge[i] / STRIKE_DURATION_SEC;
        const targetPos = i < 4 ? podPositions[i] : consumerPositions[i - 4];
        const targetY = targetPos.y + 0.3;
        if (p >= 0.32 && strikeImpacted[i] === 0) {
          strikeImpacted[i] = 1;
          spawnRing(targetPos, PALETTE.crimson, i < 4 ? 6.2 : 8.2, 0.82);
        }
        const headFrac = Math.min(1, p / 0.32);
        const topY = 30.0;
        const bottomY = topY + (targetY - topY) * headFrac;
        const height = Math.max(0.5, topY - bottomY);
        const fade = p < 0.32 ? 1.0 : 1 - (p - 0.32) / 0.68;
        const width = (i < 4 ? 0.65 : 0.95) + fade * 0.95;

        _pos.set(targetPos.x, bottomY + height * 0.5, targetPos.z);
        _quat.identity();
        _scale.set(width, height, width);
        _mat.compose(_pos, _quat, _scale);
        strikeBeamMesh.setMatrixAt(strikeCount, _mat);
        _color.setHex(p < 0.4 ? 0xfda4af : PALETTE.crimson).multiplyScalar(0.5 + fade * 1.1);
        strikeBeamMesh.setColorAt(strikeCount, _color);
        strikeCount++;
      }
      strikeBeamMesh.count = strikeCount;
      strikeBeamMesh.instanceMatrix.needsUpdate = true;
      if (strikeBeamMesh.instanceColor) strikeBeamMesh.instanceColor.needsUpdate = true;

      // Update expanding circuit-breaker pulse rings.
      let rCount = 0;
      for (let i = 0; i < PULSE_RING_CAPACITY; i++) {
        if (rActive[i] === 0) continue;
        rAge[i] += clampedDt;
        if (rAge[i] >= rMaxAge[i]) {
          rActive[i] = 0;
          continue;
        }
        const p = rAge[i] / rMaxAge[i];
        const rad = 0.9 + Math.pow(p, 0.68) * rMaxRad[i];
        _pos.set(rx[i], ry[i], rz[i]);
        _quat.identity();
        _scale.set(rad, 1, rad);
        _mat.compose(_pos, _quat, _scale);
        pulseRingMesh.setMatrixAt(rCount, _mat);
        _color.setHex(rColor[i]).multiplyScalar((1 - p) * 1.25);
        pulseRingMesh.setColorAt(rCount, _color);
        rCount++;
      }
      pulseRingMesh.count = rCount;
      pulseRingMesh.instanceMatrix.needsUpdate = true;
      if (pulseRingMesh.instanceColor) pulseRingMesh.instanceColor.needsUpdate = true;

      // Update persistent rotating crimson break rings on offline Relays and Endpoints.
      let downCount = 0;
      const downPulse = 0.65 + 0.35 * Math.sin(elapsedSec * 7.5);
      for (let i = 0; i < 4; i++) {
        if (relayOfflineArr[i] === 1) {
          const p = podPositions[i];
          _pos.set(p.x, p.y + 0.35, p.z);
          _euler.set(0, -elapsedSec * 1.1 + i, 0);
          _quat.setFromEuler(_euler);
          const s = 1.0 + Math.sin(elapsedSec * 5.2 + i) * 0.06;
          _scale.set(s, 1, s);
          _mat.compose(_pos, _quat, _scale);
          relayDownMarkerMesh.setMatrixAt(downCount, _mat);
          _color.setHex(PALETTE.crimson).multiplyScalar(0.85 + downPulse * 0.45);
          relayDownMarkerMesh.setColorAt(downCount, _color);
          downCount++;
        }
        if (consumerOfflineArr[i] === 1) {
          const cp = consumerPositions[i];
          _pos.set(cp.x, cp.y + 1.1, cp.z);
          _euler.set(0, elapsedSec * 0.95 + i, 0);
          _quat.setFromEuler(_euler);
          const s = 2.15 + Math.sin(elapsedSec * 5.6 + i) * 0.1;
          _scale.set(s, 1, s);
          _mat.compose(_pos, _quat, _scale);
          relayDownMarkerMesh.setMatrixAt(downCount, _mat);
          _color.setHex(PALETTE.crimson).multiplyScalar(0.88 + downPulse * 0.48);
          relayDownMarkerMesh.setColorAt(downCount, _color);
          downCount++;
        }
      }
      relayDownMarkerMesh.count = downCount;
      relayDownMarkerMesh.instanceMatrix.needsUpdate = true;
      if (relayDownMarkerMesh.instanceColor) relayDownMarkerMesh.instanceColor.needsUpdate = true;

      // Update Amber Hexagonal UnknownOutcome Lockout Shields.
      let shCount = 0;
      for (let i = 0; i < SHIELD_POOL_CAPACITY; i++) {
        if (shActive[i] === 0) continue;
        shAge[i] += clampedDt;
        let dissolvePct = 0;
        if (shDissolve[i] > 0) {
          shDissolve[i] += clampedDt * 2.4;
          if (shDissolve[i] >= 1.0) {
            shActive[i] = 0;
            shKey[i] = "";
            shWf[i] = "";
            continue;
          }
          dissolvePct = shDissolve[i];
        }
        const pod = podPositions[shPodIdx[i]];
        const pulse = 1 + Math.sin(elapsedSec * 6.5 + i) * 0.045;
        const sc = pulse * (1 + dissolvePct * 0.55);
        _pos.set(pod.x, pod.y + 0.55 + Math.sin(elapsedSec * 2.5 + i) * 0.08, pod.z);
        _euler.set(0, elapsedSec * 0.85 + i * 0.7, 0);
        _quat.setFromEuler(_euler);
        _scale.set(sc, sc * (1 - dissolvePct * 0.35), sc);
        _mat.compose(_pos, _quat, _scale);
        shieldWireMesh.setMatrixAt(shCount, _mat);
        shieldShellMesh.setMatrixAt(shCount, _mat);

        _color.setHex(dissolvePct > 0 ? PALETTE.cyan : PALETTE.amber);
        _color.multiplyScalar((1 - dissolvePct) * (0.85 + Math.sin(elapsedSec * 8 + i) * 0.25));
        shieldWireMesh.setColorAt(shCount, _color);
        shieldShellMesh.setColorAt(shCount, _color);
        shCount += 1;
      }
      shieldWireMesh.count = shCount;
      shieldShellMesh.count = shCount;
      shieldWireMesh.instanceMatrix.needsUpdate = true;
      shieldShellMesh.instanceMatrix.needsUpdate = true;
      if (shieldWireMesh.instanceColor) shieldWireMesh.instanceColor.needsUpdate = true;
      if (shieldShellMesh.instanceColor) shieldShellMesh.instanceColor.needsUpdate = true;

      // Update Reconciler Truth Probe beams.
      let prCount = 0;
      for (let i = 0; i < PROBE_POOL_CAPACITY; i++) {
        if (prActive[i] === 0) continue;
        if (prDelay[i] > 0) {
          prDelay[i] -= clampedDt;
          continue;
        }
        prLife[i] -= clampedDt;
        if (prLife[i] <= 0) {
          prActive[i] = 0;
          continue;
        }
        const pct = prLife[i] / prMaxLife[i];
        _pos.set(prAx[i], prAy[i], prAz[i]);
        _posB.set(prBx[i], prBy[i], prBz[i]);
        _mid.addVectors(_pos, _posB).multiplyScalar(0.5);
        _dir.subVectors(_posB, _pos);
        const len = _dir.length();
        if (len > 1e-4) {
          _dir.multiplyScalar(1 / len);
          _quat.setFromUnitVectors(_yAxis, _dir);
        } else {
          _quat.identity();
        }
        const thick = 0.55 + pct * 1.1;
        _scale.set(thick, Math.max(0.1, len), thick);
        _mat.compose(_mid, _quat, _scale);
        probeMesh.setMatrixAt(prCount, _mat);
        _color.setHex(prColor[i]).multiplyScalar(0.5 + pct * 1.3);
        probeMesh.setColorAt(prCount, _color);
        prCount += 1;
      }
      probeMesh.count = prCount;
      probeMesh.instanceMatrix.needsUpdate = true;
      if (probeMesh.instanceColor) probeMesh.instanceColor.needsUpdate = true;
    },

    clear(): void {
      resetRingPool(ringPool);
      resetRingPool(shieldPool);
      resetRingPool(probePool);
      strikeActive.fill(0);
      strikeImpacted.fill(0);
      rActive.fill(0);
      relayOfflineArr.fill(0);
      consumerOfflineArr.fill(0);
      shActive.fill(0);
      shKey.fill("");
      shWf.fill("");
      prActive.fill(0);
      powerCutElapsed = -1;
      empDomeElapsed = -1;
      ewJamElapsed = -1;
      recoveryElapsed = -1;
      dipFactor = 0;
      recoveryRadius = -1;
      empDomeShell.visible = false;
      empDomeWire.visible = false;
      ewRingMesh.visible = false;
      strikeBeamMesh.count = 0;
      pulseRingMesh.count = 0;
      relayDownMarkerMesh.count = 0;
      shieldWireMesh.count = 0;
      shieldShellMesh.count = 0;
      probeMesh.count = 0;
    },

    dispose(): void {
      scene.remove(
        strikeBeamMesh,
        pulseRingMesh,
        relayDownMarkerMesh,
        empDomeShell,
        empDomeWire,
        ewRingMesh,
        shieldWireMesh,
        shieldShellMesh,
        probeMesh,
      );
      for (const d of disposables) d.dispose();
    },
  };
}
