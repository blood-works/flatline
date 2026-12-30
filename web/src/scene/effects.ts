import * as THREE from "three";
import {
  PALETTE,
  PROBE_POOL_CAPACITY,
  SHIELD_POOL_CAPACITY,
  SPARK_POOL_CAPACITY,
  VAULT_META,
  allocateRingSlot,
  createRingPool,
  resetRingPool,
  type Vec3Like,
} from "./coordinates.ts";

export interface ShieldPickInfo {
  workflowId: string;
  podIdx: number;
  position: Vec3Like;
}

export interface EffectsRig {
  readonly dipFactor: number;
  readonly recoveryRadius: number;
  readonly shakeIntensity: number;
  spawnCrashSparks(pos: Vec3Like, colorHex?: number, count?: number): void;
  raiseUnknownShield(idempotencyKey: string, workflowId: string, podIdx: number): void;
  resolveReconcilerProbe(
    idempotencyKey: string,
    consumerPos: Vec3Like,
    podIdx: number,
    podPos: Vec3Like,
    resolution: string,
  ): void;
  triggerPowerCut(): void;
  hasActiveShieldOnPod(podIdx: number): boolean;
  getShieldWorkflowOnPod(podIdx: number): string | null;
  update(
    dt: number,
    elapsedSec: number,
    podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
  ): void;
  clear(): void;
  dispose(): void;
}

const POWER_CUT_DIP_SEC = 0.45;
const RECOVERY_WAVE_SEC = 1.65;
const LIGHTNING_BOLTS = 8;
const LIGHTNING_SEGS = 8;

export function createEffects(scene: THREE.Scene): EffectsRig {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Hoisted scratch math objects — zero allocations per frame.
  const _mat = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _posB = new THREE.Vector3();
  const _mid = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const _zAxis = new THREE.Vector3(0, 0, 1);
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _euler = new THREE.Euler();
  const _color = new THREE.Color();

  // =========================================================================
  // 1. Pre-allocated InstancedMesh crash sparks (1 draw call)
  // =========================================================================
  const sparkGeo = track(new THREE.BoxGeometry(0.11, 0.11, 0.48));
  const sparkMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const sparkMesh = track(new THREE.InstancedMesh(sparkGeo, sparkMat, SPARK_POOL_CAPACITY));
  sparkMesh.count = 0;
  sparkMesh.frustumCulled = false;
  sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sparkMesh.setColorAt(0, _color.setHex(0xffffff));
  if (sparkMesh.instanceColor) sparkMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(sparkMesh);

  const sparkPool = createRingPool(SPARK_POOL_CAPACITY);
  let sparkGen = 1;
  const sActive = new Uint8Array(SPARK_POOL_CAPACITY);
  const sx = new Float32Array(SPARK_POOL_CAPACITY);
  const sy = new Float32Array(SPARK_POOL_CAPACITY);
  const sz = new Float32Array(SPARK_POOL_CAPACITY);
  const svx = new Float32Array(SPARK_POOL_CAPACITY);
  const svy = new Float32Array(SPARK_POOL_CAPACITY);
  const svz = new Float32Array(SPARK_POOL_CAPACITY);
  const sLife = new Float32Array(SPARK_POOL_CAPACITY);
  const sMaxLife = new Float32Array(SPARK_POOL_CAPACITY);
  const sColor = new Uint32Array(SPARK_POOL_CAPACITY);

  // =========================================================================
  // 2. Pulsing Amber Hexagonal UnknownOutcome Lockout Shields (2 draw calls)
  // =========================================================================
  const shieldWireGeo = track(new THREE.CylinderGeometry(1.72, 1.72, 2.15, 6, 1, true));
  const shieldWireMat = track(
    new THREE.MeshBasicMaterial({
      // White base so per-instance amber/cyan colors render without multiplicative muddying.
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
  const shDissolve = new Float32Array(SHIELD_POOL_CAPACITY); // 0 = locked, >0 = dissolving

  // =========================================================================
  // 3. Reconciler Truth Probe beams (1 draw call)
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

  // =========================================================================
  // 4. Vault EMP Lightning Arcs (1 draw call)
  // =========================================================================
  const lightningVertCount = LIGHTNING_BOLTS * LIGHTNING_SEGS * 2;
  const lightningPosArr = new Float32Array(lightningVertCount * 3);
  const lightningColArr = new Float32Array(lightningVertCount * 3);
  const lightningGeo = track(new THREE.BufferGeometry());
  const lightningPosAttr = new THREE.BufferAttribute(lightningPosArr, 3);
  lightningPosAttr.setUsage(THREE.DynamicDrawUsage);
  const lightningColAttr = new THREE.BufferAttribute(lightningColArr, 3);
  lightningColAttr.setUsage(THREE.DynamicDrawUsage);
  lightningGeo.setAttribute("position", lightningPosAttr);
  lightningGeo.setAttribute("color", lightningColAttr);
  lightningGeo.setDrawRange(0, 0);

  const lightningMat = track(
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const lightningLines = new THREE.LineSegments(lightningGeo, lightningMat);
  lightningLines.frustumCulled = false;
  scene.add(lightningLines);

  // Deterministic fast PRNG for spark bursts & lightning flicker (no crypto/Math allocations)
  let rngState = 0x9e3779b9;
  const nextRand = (): number => {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return ((rngState >>> 0) / 0xffffffff);
  };

  let powerCutElapsed = -1;
  let recoveryElapsed = -1;
  let dipFactor = 0;
  let recoveryRadius = -1;
  let shakeIntensity = 0;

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

  function spawnSparksInternal(pos: Vec3Like, colorHex: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const slot = allocateRingSlot(sparkPool, sparkGen++);
      if (sparkGen >= 0x7fffffff) sparkGen = 1;
      const theta = nextRand() * Math.PI * 2;
      const elev = (nextRand() * 0.85 + 0.15) * Math.PI * 0.5;
      const speed = 3.2 + nextRand() * 6.8;
      sActive[slot] = 1;
      sx[slot] = pos.x + (nextRand() - 0.5) * 0.6;
      sy[slot] = pos.y + 0.35 + (nextRand() - 0.5) * 0.4;
      sz[slot] = pos.z + (nextRand() - 0.5) * 0.6;
      svx[slot] = Math.cos(theta) * Math.cos(elev) * speed;
      svy[slot] = Math.sin(elev) * speed + 1.2;
      svz[slot] = Math.sin(theta) * Math.cos(elev) * speed;
      const life = 0.42 + nextRand() * 0.55;
      sLife[slot] = life;
      sMaxLife[slot] = life;
      sColor[slot] = i % 4 === 0 ? PALETTE.whiteHot : colorHex;
    }
  }

  return {
    get dipFactor(): number {
      return dipFactor;
    },
    get recoveryRadius(): number {
      return recoveryRadius;
    },
    get shakeIntensity(): number {
      return shakeIntensity;
    },

    spawnCrashSparks(pos: Vec3Like, colorHex = PALETTE.crimson, count = 28): void {
      spawnSparksInternal(pos, colorHex, count);
      shakeIntensity = Math.min(1, shakeIntensity + 0.45);
    },

    raiseUnknownShield(idempotencyKey: string, workflowId: string, podIdx: number): void {
      // Reuse existing shield if same key already locked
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

      // Rapid cyan two-way truth probe sweep: Vault -> Consumer -> Pod -> Vault
      spawnProbeBeam(vaultTop, consumerPos, 0, 0.32, PALETTE.cyan);
      spawnProbeBeam(consumerPos, podPos, 0.14, 0.32, PALETTE.whiteHot);
      spawnProbeBeam(podPos, vaultTop, 0.28, 0.34, resolvedColor);

      // Dissolve matching shield (or oldest shield on matching pod)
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
      spawnSparksInternal(podPos, PALETTE.cyan, 16);
    },

    triggerPowerCut(): void {
      powerCutElapsed = 0;
      recoveryElapsed = 0;
      dipFactor = 1.0;
      recoveryRadius = 0;
      shakeIntensity = 0.95;
      spawnSparksInternal({ x: 0, y: VAULT_META.deckY, z: 0 }, PALETTE.crimson, 44);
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
    ): void {
      const clampedDt = Math.min(dt, 0.05);
      shakeIntensity = Math.max(0, shakeIntensity - clampedDt * 2.2);

      // Update 450 ms VaultPowerCut dip & EMP lightning arcs
      if (powerCutElapsed >= 0) {
        powerCutElapsed += clampedDt;
        if (powerCutElapsed >= POWER_CUT_DIP_SEC) {
          powerCutElapsed = -1;
          dipFactor = 0;
          lightningGeo.setDrawRange(0, 0);
        } else {
          const p = powerCutElapsed / POWER_CUT_DIP_SEC;
          dipFactor = Math.sin((1 - p) * Math.PI * 0.5);

          // Rebuild 8 jagged electric red/white arcs spanning Vault -> Pods & Vault crown
          let ptr = 0;
          for (let b = 0; b < LIGHTNING_BOLTS; b++) {
            const targetPod = b < 4 ? podPositions[b] : null;
            const ax = 0;
            const ay = VAULT_META.deckY + (b % 2) * 0.6;
            const az = 0;
            const bx = targetPod ? targetPod.x : Math.cos((b / 4) * Math.PI * 2 + elapsedSec * 5) * 6.4;
            const by = targetPod ? targetPod.y + 0.5 : 1.9 + nextRand() * 2.4;
            const bz = targetPod ? targetPod.z : Math.sin((b / 4) * Math.PI * 2 + elapsedSec * 5) * 6.4;
            const whiteHot = b % 2 === 0;

            let prevX = ax;
            let prevY = ay;
            let prevZ = az;
            for (let s = 1; s <= LIGHTNING_SEGS; s++) {
              const frac = s / LIGHTNING_SEGS;
              const jitter = s === LIGHTNING_SEGS ? 0 : (1 - Math.abs(frac - 0.5) * 1.4) * 1.45;
              const nx = ax + (bx - ax) * frac + (nextRand() - 0.5) * jitter;
              const ny = ay + (by - ay) * frac + (nextRand() - 0.5) * jitter * 0.85 + Math.sin(frac * Math.PI) * 1.2;
              const nz = az + (bz - az) * frac + (nextRand() - 0.5) * jitter;

              lightningPosArr[ptr] = prevX;
              lightningPosArr[ptr + 1] = prevY;
              lightningPosArr[ptr + 2] = prevZ;
              lightningPosArr[ptr + 3] = nx;
              lightningPosArr[ptr + 4] = ny;
              lightningPosArr[ptr + 5] = nz;

              const r = whiteHot ? 1.0 : 1.0;
              const g = whiteHot ? 0.96 : 0.22;
              const bl = whiteHot ? 0.98 : 0.34;
              lightningColArr[ptr] = r;
              lightningColArr[ptr + 1] = g;
              lightningColArr[ptr + 2] = bl;
              lightningColArr[ptr + 3] = r;
              lightningColArr[ptr + 4] = g;
              lightningColArr[ptr + 5] = bl;
              ptr += 6;

              prevX = nx;
              prevY = ny;
              prevZ = nz;
            }
          }
          lightningPosAttr.needsUpdate = true;
          lightningColAttr.needsUpdate = true;
          lightningGeo.setDrawRange(0, lightningVertCount);
        }
      }

      // Outward emerald WAL recovery wave sweeping across topographic terrain contours
      if (recoveryElapsed >= 0) {
        recoveryElapsed += clampedDt;
        if (recoveryElapsed >= RECOVERY_WAVE_SEC) {
          recoveryElapsed = -1;
          recoveryRadius = -1;
        } else {
          recoveryRadius = (recoveryElapsed / RECOVERY_WAVE_SEC) * 48.0;
        }
      }

      // Update crash sparks
      let sparkCount = 0;
      for (let i = 0; i < SPARK_POOL_CAPACITY; i++) {
        if (sActive[i] === 0) continue;
        sLife[i] -= clampedDt;
        if (sLife[i] <= 0) {
          sActive[i] = 0;
          continue;
        }
        svy[i] -= 12.5 * clampedDt;
        svx[i] *= 1 - clampedDt * 1.4;
        svz[i] *= 1 - clampedDt * 1.4;
        sx[i] += svx[i] * clampedDt;
        sy[i] += svy[i] * clampedDt;
        sz[i] += svz[i] * clampedDt;

        const lifePct = sLife[i] / sMaxLife[i];
        _pos.set(sx[i], sy[i], sz[i]);
        _dir.set(svx[i], svy[i], svz[i]);
        if (_dir.lengthSq() > 1e-5) {
          _dir.normalize();
          _quat.setFromUnitVectors(_zAxis, _dir);
        } else {
          _quat.identity();
        }
        _scale.set(lifePct, lifePct, lifePct * 1.4);
        _mat.compose(_pos, _quat, _scale);
        sparkMesh.setMatrixAt(sparkCount, _mat);
        _color.setHex(sColor[i]).multiplyScalar(0.45 + lifePct * 1.15);
        sparkMesh.setColorAt(sparkCount, _color);
        sparkCount += 1;
      }
      sparkMesh.count = sparkCount;
      sparkMesh.instanceMatrix.needsUpdate = true;
      if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;

      // Update Amber Hexagonal UnknownOutcome Lockout Shields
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

      // Update Reconciler Truth Probe beams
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
      resetRingPool(sparkPool);
      resetRingPool(shieldPool);
      resetRingPool(probePool);
      sActive.fill(0);
      shActive.fill(0);
      shKey.fill("");
      shWf.fill("");
      prActive.fill(0);
      powerCutElapsed = -1;
      recoveryElapsed = -1;
      dipFactor = 0;
      recoveryRadius = -1;
      shakeIntensity = 0;
      sparkMesh.count = 0;
      shieldWireMesh.count = 0;
      shieldShellMesh.count = 0;
      probeMesh.count = 0;
      lightningGeo.setDrawRange(0, 0);
    },

    dispose(): void {
      scene.remove(sparkMesh, shieldWireMesh, shieldShellMesh, probeMesh, lightningLines);
      for (const d of disposables) d.dispose();
    },
  };
}
