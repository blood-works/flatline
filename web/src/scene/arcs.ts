import * as THREE from "three";
import {
  ARC_POOL_CAPACITY,
  CONSUMERS,
  EMITTERS,
  FAMILY_COLORS,
  PALETTE,
  TRAIL_POOL_CAPACITY,
  VAULT_META,
  allocateRingSlot,
  computeArcControlPoints,
  createRingPool,
  evaluateCubicBezier,
  resetRingPool,
  type Vec3Like,
} from "./coordinates.ts";

export interface ArcSpawnOptions {
  from: Vec3Like;
  to: Vec3Like;
  familyIdx: 0 | 1 | 2 | 3;
  direction: "outbound" | "inbound";
  workflowId: string;
  speed?: number;
  delaySec?: number;
  colorHex?: number;
  startPodIdx?: number; // -1 for static anchor
  endPodIdx?: number; // -1 for static anchor
  laneOffset?: number;
}

export interface ArcsRig {
  spawnArc(opts: ArcSpawnOptions): void;
  update(dt: number, podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like]): void;
  pickMission(ray: THREE.Ray, maxHitRadius: number): string | null;
  clear(): void;
  dispose(): void;
}

export function createArcs(scene: THREE.Scene): ArcsRig {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Hoisted scratch objects — zero allocations in update()/spawnArc()/pickMission().
  const _mat = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _nextPos = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _zAxis = new THREE.Vector3(0, 0, 1);
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _color = new THREE.Color();
  const _p0: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p1: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p2: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p3: Vec3Like = { x: 0, y: 0, z: 0 };
  const _outPos: Vec3Like = { x: 0, y: 0, z: 0 };
  const _outAhead: Vec3Like = { x: 0, y: 0, z: 0 };
  const _rayHit = new THREE.Vector3();
  const _sphere = new THREE.Sphere();

  // =========================================================================
  // 1. Static glowing Bezier guide rails (2 draw calls: outbound & inbound)
  // =========================================================================
  const railSamples = 20;
  const outRailPts: number[] = [];
  const inRailPts: number[] = [];
  const sampleA: Vec3Like = { x: 0, y: 0, z: 0 };
  const sampleB: Vec3Like = { x: 0, y: 0, z: 0 };

  const pushRail = (arr: number[], a: Vec3Like, b: Vec3Like, dir: "outbound" | "inbound", lane: number): void => {
    computeArcControlPoints(a, b, dir, lane, _p1, _p2);
    for (let s = 0; s < railSamples; s++) {
      evaluateCubicBezier(a, _p1, _p2, b, s / railSamples, sampleA);
      evaluateCubicBezier(a, _p1, _p2, b, (s + 1) / railSamples, sampleB);
      arr.push(sampleA.x, sampleA.y, sampleA.z, sampleB.x, sampleB.y, sampleB.z);
    }
  };

  for (let i = 0; i < 4; i++) {
    // High outbound request corridors: Emitter -> Vault -> Consumer
    pushRail(outRailPts, EMITTERS[i].position, VAULT_META.position, "outbound", (i - 1.5) * 0.28);
    pushRail(outRailPts, VAULT_META.position, CONSUMERS[i].position, "outbound", (i - 1.5) * 0.28);
    // Low inbound return corridors: Consumer -> Vault -> Emitter
    pushRail(inRailPts, CONSUMERS[i].position, VAULT_META.position, "inbound", (i - 1.5) * 0.28);
    pushRail(inRailPts, VAULT_META.position, EMITTERS[i].position, "inbound", (i - 1.5) * 0.28);
  }

  const outRailGeo = track(new THREE.BufferGeometry());
  outRailGeo.setAttribute("position", new THREE.Float32BufferAttribute(outRailPts, 3));
  const outRailMat = track(
    new THREE.LineBasicMaterial({
      color: PALETTE.contourMajor,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const outboundRails = new THREE.LineSegments(outRailGeo, outRailMat);

  const inRailGeo = track(new THREE.BufferGeometry());
  inRailGeo.setAttribute("position", new THREE.Float32BufferAttribute(inRailPts, 3));
  const inRailMat = track(
    new THREE.LineBasicMaterial({
      color: PALETTE.emerald,
      transparent: true,
      opacity: 0.18,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const inboundRails = new THREE.LineSegments(inRailGeo, inRailMat);
  scene.add(outboundRails, inboundRails);

  // =========================================================================
  // 2. Pre-allocated InstancedMesh pools for 4 distinct mission silhouettes (4 draw calls)
  // =========================================================================
  const sharedPulseMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    }),
  );

  // Armour / Payments -> Octahedron (emerald)
  const geoPayment = track(new THREE.OctahedronGeometry(0.38, 0));
  // Supply / Orders -> Box (cyan)
  const geoOrder = track(new THREE.BoxGeometry(0.54, 0.34, 0.54));
  // CAS / Docs -> Cone/triangular prism dart (violet)
  const geoDoc = track(new THREE.ConeGeometry(0.33, 0.72, 3));
  geoDoc.rotateX(Math.PI / 2);
  // Sector / Batch -> Icosahedron (gold)
  const geoBatch = track(new THREE.IcosahedronGeometry(0.38, 0));

  const silhouetteMeshes: [THREE.InstancedMesh, THREE.InstancedMesh, THREE.InstancedMesh, THREE.InstancedMesh] = [
    track(new THREE.InstancedMesh(geoPayment, sharedPulseMat, ARC_POOL_CAPACITY)),
    track(new THREE.InstancedMesh(geoOrder, sharedPulseMat, ARC_POOL_CAPACITY)),
    track(new THREE.InstancedMesh(geoDoc, sharedPulseMat, ARC_POOL_CAPACITY)),
    track(new THREE.InstancedMesh(geoBatch, sharedPulseMat, ARC_POOL_CAPACITY)),
  ];
  for (const m of silhouetteMeshes) {
    m.count = 0;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Pre-allocate instanceColor buffer once during setup so animate() stays 0-alloc.
    m.setColorAt(0, _color.setHex(0xffffff));
    if (m.instanceColor) m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
  }

  // Comms comet trail ribbon pool (1 draw call)
  const trailGeo = track(new THREE.BoxGeometry(0.11, 0.11, 1.3));
  const trailMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.74,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const trailMesh = track(new THREE.InstancedMesh(trailGeo, trailMat, TRAIL_POOL_CAPACITY));
  trailMesh.count = 0;
  trailMesh.frustumCulled = false;
  trailMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trailMesh.setColorAt(0, _color.setHex(0xffffff));
  if (trailMesh.instanceColor) trailMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(trailMesh);

  // =========================================================================
  // 3. Fixed-capacity ring-buffer SOA state (zero per-event heap growth)
  // =========================================================================
  const pool = createRingPool(ARC_POOL_CAPACITY);
  let nextGen = 1;

  const active = new Uint8Array(ARC_POOL_CAPACITY);
  const familyArr = new Uint8Array(ARC_POOL_CAPACITY);
  const dirArr = new Uint8Array(ARC_POOL_CAPACITY); // 0 = outbound, 1 = inbound
  const startPodArr = new Int8Array(ARC_POOL_CAPACITY).fill(-1);
  const endPodArr = new Int8Array(ARC_POOL_CAPACITY).fill(-1);
  const laneArr = new Float32Array(ARC_POOL_CAPACITY);
  const tArr = new Float32Array(ARC_POOL_CAPACITY);
  const speedArr = new Float32Array(ARC_POOL_CAPACITY);
  const delayArr = new Float32Array(ARC_POOL_CAPACITY);
  const colorArr = new Uint32Array(ARC_POOL_CAPACITY);

  const fromX = new Float32Array(ARC_POOL_CAPACITY);
  const fromY = new Float32Array(ARC_POOL_CAPACITY);
  const fromZ = new Float32Array(ARC_POOL_CAPACITY);
  const toX = new Float32Array(ARC_POOL_CAPACITY);
  const toY = new Float32Array(ARC_POOL_CAPACITY);
  const toZ = new Float32Array(ARC_POOL_CAPACITY);

  const curX = new Float32Array(ARC_POOL_CAPACITY);
  const curY = new Float32Array(ARC_POOL_CAPACITY);
  const curZ = new Float32Array(ARC_POOL_CAPACITY);
  const workflowIds: string[] = new Array<string>(ARC_POOL_CAPACITY).fill("");

  const famCounts = new Int32Array(4);

  return {
    spawnArc(opts: ArcSpawnOptions): void {
      const slot = allocateRingSlot(pool, nextGen++);
      if (nextGen >= 0x7fffffff) nextGen = 1;

      active[slot] = 1;
      familyArr[slot] = opts.familyIdx;
      dirArr[slot] = opts.direction === "outbound" ? 0 : 1;
      startPodArr[slot] = opts.startPodIdx ?? -1;
      endPodArr[slot] = opts.endPodIdx ?? -1;
      laneArr[slot] = opts.laneOffset ?? (((slot % 5) - 2) * 0.24);
      tArr[slot] = 0;
      speedArr[slot] = opts.speed ?? (opts.direction === "outbound" ? 0.88 : 1.05);
      delayArr[slot] = opts.delaySec ?? 0;
      colorArr[slot] = opts.colorHex ?? FAMILY_COLORS[opts.familyIdx];

      fromX[slot] = opts.from.x;
      fromY[slot] = opts.from.y;
      fromZ[slot] = opts.from.z;
      toX[slot] = opts.to.x;
      toY[slot] = opts.to.y;
      toZ[slot] = opts.to.z;

      curX[slot] = opts.from.x;
      curY[slot] = opts.from.y;
      curZ[slot] = opts.from.z;
      workflowIds[slot] = opts.workflowId;
    },

    update(dt: number, podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like]): void {
      const clampedDt = Math.min(dt, 0.05);
      famCounts.fill(0);
      let trailCount = 0;

      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 0) continue;

        if (delayArr[i] > 0) {
          delayArr[i] -= clampedDt;
          continue;
        }

        const t = tArr[i] + clampedDt * speedArr[i];
        if (t >= 1.0) {
          active[i] = 0;
          continue;
        }
        tArr[i] = t;

        const sp = startPodArr[i];
        const ep = endPodArr[i];
        if (sp >= 0 && sp < 4) {
          _p0.x = podPositions[sp].x;
          _p0.y = podPositions[sp].y + 0.4;
          _p0.z = podPositions[sp].z;
        } else {
          _p0.x = fromX[i];
          _p0.y = fromY[i];
          _p0.z = fromZ[i];
        }
        if (ep >= 0 && ep < 4) {
          _p3.x = podPositions[ep].x;
          _p3.y = podPositions[ep].y + 0.4;
          _p3.z = podPositions[ep].z;
        } else {
          _p3.x = toX[i];
          _p3.y = toY[i];
          _p3.z = toZ[i];
        }

        const direction = dirArr[i] === 0 ? "outbound" : "inbound";
        computeArcControlPoints(_p0, _p3, direction, laneArr[i], _p1, _p2);
        evaluateCubicBezier(_p0, _p1, _p2, _p3, t, _outPos);
        const tAhead = Math.min(1, t + 0.035);
        evaluateCubicBezier(_p0, _p1, _p2, _p3, tAhead, _outAhead);

        curX[i] = _outPos.x;
        curY[i] = _outPos.y;
        curZ[i] = _outPos.z;

        _pos.set(_outPos.x, _outPos.y, _outPos.z);
        _nextPos.set(_outAhead.x, _outAhead.y, _outAhead.z);
        _dir.subVectors(_nextPos, _pos);
        if (_dir.lengthSq() > 1e-6) {
          _dir.normalize();
          _quat.setFromUnitVectors(_zAxis, _dir);
        } else {
          _quat.identity();
        }

        // Gentle fade/pop at endpoints
        const envScale = t < 0.08 ? t / 0.08 : t > 0.9 ? (1 - t) / 0.1 : 1;
        const size = (dirArr[i] === 0 ? 1.05 : 0.86) * (0.45 + 0.55 * envScale);
        _scale.set(size, size, size);
        _mat.compose(_pos, _quat, _scale);

        const fam = familyArr[i];
        const dstIdx = famCounts[fam];
        famCounts[fam] = dstIdx + 1;
        const mesh = silhouetteMeshes[fam];
        mesh.setMatrixAt(dstIdx, _mat);
        _color.setHex(colorArr[i]);
        if (dirArr[i] === 1) {
          // Slightly brighter crisp tint on inbound return ACKs/webhooks
          _color.offsetHSL(0, 0.05, 0.12);
        }
        mesh.setColorAt(dstIdx, _color);

        // Two trailing comet segments along the same Bezier curve
        for (let seg = 1; seg <= 2 && trailCount < TRAIL_POOL_CAPACITY; seg++) {
          const tt = t - seg * 0.045;
          if (tt <= 0) continue;
          evaluateCubicBezier(_p0, _p1, _p2, _p3, tt, _outAhead);
          _nextPos.set(_outAhead.x, _outAhead.y, _outAhead.z);
          _dir.subVectors(_pos, _nextPos);
          if (_dir.lengthSq() > 1e-6) {
            _dir.normalize();
            _quat.setFromUnitVectors(_zAxis, _dir);
          }
          _pos.copy(_nextPos);
          const fade = (seg === 1 ? 0.85 : 0.48) * envScale;
          _scale.set(fade, fade, seg === 1 ? 1.0 : 0.85);
          _mat.compose(_pos, _quat, _scale);
          trailMesh.setMatrixAt(trailCount, _mat);
          _color.setHex(colorArr[i]).multiplyScalar(seg === 1 ? 0.9 : 0.45);
          trailMesh.setColorAt(trailCount, _color);
          trailCount += 1;
        }
      }

      for (let f = 0; f < 4; f++) {
        const m = silhouetteMeshes[f];
        m.count = famCounts[f];
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }

      trailMesh.count = trailCount;
      trailMesh.instanceMatrix.needsUpdate = true;
      if (trailMesh.instanceColor) trailMesh.instanceColor.needsUpdate = true;
    },

    pickMission(ray: THREE.Ray, maxHitRadius: number): string | null {
      let bestDistSq = Number.POSITIVE_INFINITY;
      let bestWf: string | null = null;
      _sphere.radius = maxHitRadius;
      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 0 || delayArr[i] > 0 || !workflowIds[i]) continue;
        _sphere.center.set(curX[i], curY[i], curZ[i]);
        if (ray.intersectSphere(_sphere, _rayHit)) {
          const dSq = _rayHit.distanceToSquared(ray.origin);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestWf = workflowIds[i];
          }
        }
      }
      return bestWf;
    },

    clear(): void {
      resetRingPool(pool);
      active.fill(0);
      workflowIds.fill("");
      for (let f = 0; f < 4; f++) {
        silhouetteMeshes[f].count = 0;
      }
      trailMesh.count = 0;
    },

    dispose(): void {
      scene.remove(outboundRails, inboundRails, ...silhouetteMeshes, trailMesh);
      for (const d of disposables) d.dispose();
    },
  };
}
