import * as THREE from "three";
import {
  ARC_POOL_CAPACITY,
  CONDUIT_STATE_ACTIVE,
  CONDUIT_STATE_DOWN,
  CONDUIT_STATE_RECOVERING,
  CONSUMERS,
  EMITTERS,
  FAMILY_COLORS,
  HOP_EMITTER_TO_HUB,
  HOP_HUB_TO_RELAY,
  HOP_RELAY_TO_CONSUMER,
  HOP_RETURN_ACK,
  PACKET_SPEED_HOP1,
  PACKET_SPEED_HOP2,
  PACKET_SPEED_HOP3,
  PACKET_SPEED_RETURN,
  PALETTE,
  TRAIL_POOL_CAPACITY,
  VAULT_META,
  advancePathwayPacket,
  allocateRingSlot,
  computeArcControlPoints,
  computeStaggeredReleaseDelay,
  createRingPool,
  evaluateCubicBezier,
  resetRingPool,
  resolveConduitState,
  type PathwayStepOut,
  type Vec3Like,
} from "./coordinates.ts";

export interface ArcSpawnOptions {
  from: Vec3Like;
  to: Vec3Like;
  familyIdx: 0 | 1 | 2 | 3;
  direction: "outbound" | "inbound";
  workflowId: string;
  hopKind?: 0 | 1 | 2 | 3;
  targetRelayIdx?: number;
  speed?: number;
  delaySec?: number;
  colorHex?: number;
  startPodIdx?: number; // -1 for static anchor
  endPodIdx?: number; // -1 for static anchor
  laneOffset?: number;
  autoContinue?: boolean;
  resuming?: boolean;
}

export interface ArcsRig {
  spawnArc(opts: ArcSpawnOptions): void;
  setRelayState(podIdx: number, down: boolean, recovering: boolean): void;
  setConsumerState(consumerIdx: number, down: boolean, recovering: boolean): void;
  setHubState(down: boolean, recovering: boolean): void;
  setHopCallbacks(
    onRelayPass: (podIdx: number, wfId: string) => void,
    onConsumerPass: (consumerIdx: number, wfId: string) => void,
    onVaultPass: (wfId: string) => void,
    shouldAutoSpawnLeg: (wfId: string, legBit: number) => boolean,
  ): void;
  releaseRelayQueue(podIdx: number): void;
  releaseConsumerQueue(consumerIdx: number): void;
  releaseAllQueues(): void;
  getHeldCount(podIdx: number): number;
  getConsumerHeldCount(consumerIdx: number): number;
  getTotalHeldCount(): number;
  update(dt: number, elapsedSec: number, podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like]): void;
  pickMission(ray: THREE.Ray, maxHitRadius: number): string | null;
  clear(): void;
  dispose(): void;
}

const CONDUIT_COUNT = 12; // 4 Hop 1 + 4 Hop 2 + 4 Hop 3
const CONDUIT_SEGS = 14;
const CONDUIT_TOTAL_INST = CONDUIT_COUNT * CONDUIT_SEGS; // 168
const CONDUIT_TICKS_PER_PATH = 2;
const CONDUIT_TICK_TOTAL = CONDUIT_COUNT * CONDUIT_TICKS_PER_PATH; // 24

const RETURN_RAIL_COUNT = 12; // 4 Consumer->Relay + 4 Relay->Hub + 4 Hub->Emitter
const RETURN_RAIL_VERT_COUNT = RETURN_RAIL_COUNT * CONDUIT_SEGS * 2;

export function createArcs(scene: THREE.Scene): ArcsRig {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Hoisted scratch objects — ZERO allocations inside update()/spawnArc()/pickMission().
  const _mat = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _posB = new THREE.Vector3();
  const _mid = new THREE.Vector3();
  const _nextPos = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const _zAxis = new THREE.Vector3(0, 0, 1);
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _color = new THREE.Color();
  const _colorB = new THREE.Color();
  const _p0: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p1: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p2: Vec3Like = { x: 0, y: 0, z: 0 };
  const _p3: Vec3Like = { x: 0, y: 0, z: 0 };
  const _segA: Vec3Like = { x: 0, y: 0, z: 0 };
  const _segB: Vec3Like = { x: 0, y: 0, z: 0 };
  const _outPos: Vec3Like = { x: 0, y: 0, z: 0 };
  const _outAhead: Vec3Like = { x: 0, y: 0, z: 0 };
  const _rayHit = new THREE.Vector3();
  const _sphere = new THREE.Sphere();
  const _vaultTop: Vec3Like = { x: 0, y: VAULT_META.deckY - 0.3, z: 0 };
  const _stepOut: PathwayStepOut = { t: 0, delaySec: 0, held: 0, completed: 0, resuming: 0 };

  // =========================================================================
  // 1. Permanent Illuminated 3D Network Conduits (3 draw calls + 1 return line)
  // =========================================================================
  const conduitCoreGeo = track(new THREE.CylinderGeometry(0.085, 0.085, 1.0, 6));
  const conduitCoreMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const conduitCoreMesh = track(new THREE.InstancedMesh(conduitCoreGeo, conduitCoreMat, CONDUIT_TOTAL_INST));
  conduitCoreMesh.frustumCulled = false;
  conduitCoreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  conduitCoreMesh.setColorAt(0, _color.setHex(PALETTE.cyan));
  if (conduitCoreMesh.instanceColor) conduitCoreMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  const conduitGlowGeo = track(new THREE.CylinderGeometry(0.24, 0.24, 1.0, 6));
  const conduitGlowMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const conduitGlowMesh = track(new THREE.InstancedMesh(conduitGlowGeo, conduitGlowMat, CONDUIT_TOTAL_INST));
  conduitGlowMesh.frustumCulled = false;
  conduitGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  conduitGlowMesh.setColorAt(0, _color.setHex(PALETTE.cyan));
  if (conduitGlowMesh.instanceColor) conduitGlowMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  // Subtle flowing guide beads along active conduits showing left-to-right routing clearly.
  const tickGeo = track(new THREE.SphereGeometry(0.145, 8, 6));
  const tickMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const conduitTickMesh = track(new THREE.InstancedMesh(tickGeo, tickMat, CONDUIT_TICK_TOTAL));
  conduitTickMesh.frustumCulled = false;
  conduitTickMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  conduitTickMesh.setColorAt(0, _color.setHex(PALETTE.cyan));
  if (conduitTickMesh.instanceColor) conduitTickMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  // Subtle lower-elevation parallel return rails (vertex-colored, 1 draw call).
  const returnPosArr = new Float32Array(RETURN_RAIL_VERT_COUNT * 3);
  const returnColArr = new Float32Array(RETURN_RAIL_VERT_COUNT * 3);
  const returnGeo = track(new THREE.BufferGeometry());
  const returnPosAttr = new THREE.BufferAttribute(returnPosArr, 3);
  returnPosAttr.setUsage(THREE.DynamicDrawUsage);
  const returnColAttr = new THREE.BufferAttribute(returnColArr, 3);
  returnColAttr.setUsage(THREE.DynamicDrawUsage);
  returnGeo.setAttribute("position", returnPosAttr);
  returnGeo.setAttribute("color", returnColAttr);
  const returnMat = track(
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const inboundReturnLines = new THREE.LineSegments(returnGeo, returnMat);
  inboundReturnLines.frustumCulled = false;

  scene.add(conduitCoreMesh, conduitGlowMesh, conduitTickMesh, inboundReturnLines);

  // =========================================================================
  // 2. Clean Luminous Rounded/Geometric Data Packets (4 draw calls)
  // =========================================================================
  const sharedPulseMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    }),
  );

  // Family 0 (Logistics / Payments) -> Rounded capsule pill
  const geoPayment = track(new THREE.CapsuleGeometry(0.22, 0.28, 6, 12));
  geoPayment.rotateX(Math.PI / 2);
  // Family 1 (Supply / Orders) -> Clean rounded-feel data tile
  const geoOrder = track(new THREE.BoxGeometry(0.46, 0.34, 0.56));
  // Family 2 (CAS / Docs) -> Smooth luminous orb (no missile dart!)
  const geoDoc = track(new THREE.SphereGeometry(0.31, 12, 10));
  // Family 3 (Sector / Batch) -> Geometric crystal node
  const geoBatch = track(new THREE.IcosahedronGeometry(0.34, 1));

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
    m.setColorAt(0, _color.setHex(0xffffff));
    if (m.instanceColor) m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
  }

  // Subtle spherical trail dots (1 draw call) — hidden on held/stopped packets.
  const trailGeo = track(new THREE.SphereGeometry(0.105, 8, 6));
  const trailMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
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
  // 3. Fixed-capacity SOA ring buffer + outage hold & recovery state
  // =========================================================================
  const pool = createRingPool(ARC_POOL_CAPACITY);
  let nextGen = 1;
  let nextArrivalSeq = 1;

  const active = new Uint8Array(ARC_POOL_CAPACITY);
  const familyArr = new Uint8Array(ARC_POOL_CAPACITY);
  const dirArr = new Uint8Array(ARC_POOL_CAPACITY); // 0 = outbound, 1 = inbound
  const hopKindArr = new Uint8Array(ARC_POOL_CAPACITY); // 0, 1, 2, 3
  const targetRelayArr = new Int8Array(ARC_POOL_CAPACITY); // 0..3
  const startPodArr = new Int8Array(ARC_POOL_CAPACITY).fill(-1);
  const endPodArr = new Int8Array(ARC_POOL_CAPACITY).fill(-1);
  const laneArr = new Float32Array(ARC_POOL_CAPACITY);
  const tArr = new Float32Array(ARC_POOL_CAPACITY);
  const speedArr = new Float32Array(ARC_POOL_CAPACITY);
  const delayArr = new Float32Array(ARC_POOL_CAPACITY);
  const colorArr = new Uint32Array(ARC_POOL_CAPACITY);
  const heldArr = new Uint8Array(ARC_POOL_CAPACITY);
  const resumingArr = new Uint8Array(ARC_POOL_CAPACITY);
  const autoContinueArr = new Uint8Array(ARC_POOL_CAPACITY);
  const queueOrderArr = new Int16Array(ARC_POOL_CAPACITY);
  const arrivalSeqArr = new Uint32Array(ARC_POOL_CAPACITY);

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
  const heldCountByRelay = new Int32Array(4);
  const heldCountByConsumer = new Int32Array(4);
  const relayDownArr = new Uint8Array(4);
  const relayRecoverArr = new Uint8Array(4);
  const consumerDownArr = new Uint8Array(4);
  const consumerRecoverArr = new Uint8Array(4);
  const conduitPhase = new Float32Array(CONDUIT_COUNT);
  const sortScratch = new Int32Array(ARC_POOL_CAPACITY);

  let hubDownFlag = false;
  let hubRecoverFlag = false;
  let totalHeldCount = 0;

  let onRelayPassCb: ((podIdx: number, wfId: string) => void) | null = null;
  let onConsumerPassCb: ((consumerIdx: number, wfId: string) => void) | null = null;
  let onVaultPassCb: ((wfId: string) => void) | null = null;
  let shouldAutoSpawnLegCb: ((wfId: string, legBit: number) => boolean) | null = null;

  function spawnArcRaw(
    fx: number,
    fy: number,
    fz: number,
    tx: number,
    ty: number,
    tz: number,
    familyIdx: number,
    dir: number,
    hopKind: number,
    targetRelay: number,
    startPodIdx: number,
    endPodIdx: number,
    laneOffset: number,
    speed: number,
    delaySec: number,
    colorHex: number,
    wfId: string,
    autoContinue: number,
    resuming: number,
  ): void {
    const slot = allocateRingSlot(pool, nextGen++);
    if (nextGen >= 0x7fffffff) nextGen = 1;

    active[slot] = 1;
    familyArr[slot] = familyIdx & 3;
    dirArr[slot] = dir;
    hopKindArr[slot] = hopKind;
    targetRelayArr[slot] = targetRelay;
    startPodArr[slot] = startPodIdx;
    endPodArr[slot] = endPodIdx;
    laneArr[slot] = laneOffset;
    tArr[slot] = 0;
    speedArr[slot] = speed;
    delayArr[slot] = delaySec;
    colorArr[slot] = colorHex;
    heldArr[slot] = 0;
    resumingArr[slot] = resuming;
    autoContinueArr[slot] = autoContinue;
    queueOrderArr[slot] = 0;
    arrivalSeqArr[slot] = nextArrivalSeq++;
    if (nextArrivalSeq >= 0xfffffff0) nextArrivalSeq = 1;

    fromX[slot] = fx;
    fromY[slot] = fy;
    fromZ[slot] = fz;
    toX[slot] = tx;
    toY[slot] = ty;
    toZ[slot] = tz;

    curX[slot] = fx;
    curY[slot] = fy;
    curZ[slot] = fz;
    workflowIds[slot] = wfId;
  }

  function assignQueueOrdersForHop(hopMatch: number): void {
    for (let r = 0; r < 4; r++) {
      let n = 0;
      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 1 && hopKindArr[i] === hopMatch && targetRelayArr[i] === r) {
          sortScratch[n++] = i;
        }
      }
      // Insertion sort by (t DESC, arrivalSeq ASC) — O(n) on small queues, zero allocations.
      for (let a = 1; a < n; a++) {
        const keySlot = sortScratch[a];
        const keyT = tArr[keySlot];
        const keySeq = arrivalSeqArr[keySlot];
        let b = a - 1;
        while (b >= 0) {
          const cmpSlot = sortScratch[b];
          const cmpT = tArr[cmpSlot];
          if (cmpT < keyT || (cmpT === keyT && arrivalSeqArr[cmpSlot] > keySeq)) {
            sortScratch[b + 1] = cmpSlot;
            b--;
          } else {
            break;
          }
        }
        sortScratch[b + 1] = keySlot;
      }
      for (let rank = 0; rank < n; rank++) {
        queueOrderArr[sortScratch[rank]] = rank;
      }
    }
  }

  function assignQueueOrders(): void {
    assignQueueOrdersForHop(HOP_HUB_TO_RELAY);
    assignQueueOrdersForHop(HOP_RELAY_TO_CONSUMER);
  }

  function updateConduitGeometry(
    dt: number,
    elapsedSec: number,
    podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
  ): void {
    let instIdx = 0;
    let tickIdx = 0;
    let retVertPtr = 0;
    const redPulse = 0.65 + 0.35 * Math.sin(elapsedSec * 9.5);
    const emeraldWavePos = (elapsedSec * 1.45) % 1;

    for (let c = 0; c < CONDUIT_COUNT; c++) {
      const fam = c & 3;
      const hop = c < 4 ? HOP_EMITTER_TO_HUB : c < 8 ? HOP_HUB_TO_RELAY : HOP_RELAY_TO_CONSUMER;
      const relayIdx = fam;
      const laneOffset = 0;

      if (hop === HOP_EMITTER_TO_HUB) {
        _p0.x = EMITTERS[fam].position.x;
        _p0.y = EMITTERS[fam].position.y + 0.45;
        _p0.z = EMITTERS[fam].position.z;
        _p3.x = _vaultTop.x;
        _p3.y = _vaultTop.y;
        _p3.z = _vaultTop.z;
      } else if (hop === HOP_HUB_TO_RELAY) {
        _p0.x = _vaultTop.x;
        _p0.y = _vaultTop.y;
        _p0.z = _vaultTop.z;
        _p3.x = podPositions[relayIdx].x;
        _p3.y = podPositions[relayIdx].y + 0.4;
        _p3.z = podPositions[relayIdx].z;
      } else {
        _p0.x = podPositions[relayIdx].x;
        _p0.y = podPositions[relayIdx].y + 0.4;
        _p0.z = podPositions[relayIdx].z;
        _p3.x = CONSUMERS[fam].position.x;
        _p3.y = CONSUMERS[fam].position.y + 0.45;
        _p3.z = CONSUMERS[fam].position.z;
      }

      // Hop 1 stays active during a single relay/endpoint outage (Hub WAL still accepts ingress!).
      const isRelayDown = hop === HOP_EMITTER_TO_HUB ? false : relayDownArr[relayIdx] === 1;
      const isRelayRec = hop === HOP_EMITTER_TO_HUB ? false : relayRecoverArr[relayIdx] === 1;
      const isConDown = hop === HOP_RELAY_TO_CONSUMER ? consumerDownArr[relayIdx] === 1 : false;
      const isConRec = hop === HOP_RELAY_TO_CONSUMER ? consumerRecoverArr[relayIdx] === 1 : false;
      const state = resolveConduitState(isRelayDown, isRelayRec, hubDownFlag, hubRecoverFlag, isConDown, isConRec);

      if (state === CONDUIT_STATE_ACTIVE) {
        conduitPhase[c] = (conduitPhase[c] + dt * 0.34) % 1;
        _color.setHex(hop === HOP_EMITTER_TO_HUB ? PALETTE.cyan : FAMILY_COLORS[fam]).lerp(_colorB.setHex(FAMILY_COLORS[fam]), 0.45);
      } else if (state === CONDUIT_STATE_DOWN) {
        // Freeze guide bead phase on outage.
        _color.setHex(PALETTE.crimson).multiplyScalar(redPulse);
      } else {
        conduitPhase[c] = (conduitPhase[c] + dt * 0.92) % 1;
        _color.setHex(PALETTE.emerald).multiplyScalar(1.18);
      }

      computeArcControlPoints(_p0, _p3, "outbound", laneOffset, _p1, _p2);

      for (let s = 0; s < CONDUIT_SEGS; s++) {
        const t0 = s / CONDUIT_SEGS;
        const t1 = (s + 1) / CONDUIT_SEGS;
        evaluateCubicBezier(_p0, _p1, _p2, _p3, t0, _segA);
        evaluateCubicBezier(_p0, _p1, _p2, _p3, t1, _segB);

        _pos.set(_segA.x, _segA.y, _segA.z);
        _posB.set(_segB.x, _segB.y, _segB.z);
        _mid.addVectors(_pos, _posB).multiplyScalar(0.5);
        _dir.subVectors(_posB, _pos);
        const segLen = _dir.length();
        if (segLen > 1e-4) {
          _dir.multiplyScalar(1 / segLen);
          _quat.setFromUnitVectors(_yAxis, _dir);
        } else {
          _quat.identity();
        }

        const isDown = state === CONDUIT_STATE_DOWN;
        const isRec = state === CONDUIT_STATE_RECOVERING;
        const coreThick = isDown ? 1.15 : isRec ? 1.35 : 0.92;
        const glowThick = isDown ? 1.3 : isRec ? 1.6 : 1.05;

        _scale.set(coreThick, segLen * 1.06, coreThick);
        _mat.compose(_mid, _quat, _scale);
        conduitCoreMesh.setMatrixAt(instIdx, _mat);

        _scale.set(glowThick, segLen * 1.06, glowThick);
        _mat.compose(_mid, _quat, _scale);
        conduitGlowMesh.setMatrixAt(instIdx, _mat);

        // Compute segment tint (sweeping bright emerald pulse during recovery).
        if (isRec) {
          const distWave = Math.abs(t0 - emeraldWavePos);
          const waveBoost = distWave < 0.22 ? 1.55 : 0.92;
          _colorB.copy(_color).multiplyScalar(waveBoost);
          conduitCoreMesh.setColorAt(instIdx, _colorB);
          conduitGlowMesh.setColorAt(instIdx, _colorB);
        } else if (isDown && (hop === HOP_HUB_TO_RELAY || (hop === HOP_RELAY_TO_CONSUMER && isConDown))) {
          // Upstream holding lane blends amber where packets wait cleanly into crimson at the downed node.
          const holdTint = t0 < 0.85 ? PALETTE.amber : PALETTE.crimson;
          _colorB.setHex(holdTint).multiplyScalar(0.75 + 0.25 * redPulse);
          conduitCoreMesh.setColorAt(instIdx, _colorB);
          conduitGlowMesh.setColorAt(instIdx, _colorB);
        } else {
          const baseBoost = isDown ? 1.0 : 0.72;
          _colorB.copy(_color).multiplyScalar(baseBoost);
          conduitCoreMesh.setColorAt(instIdx, _colorB);
          _colorB.copy(_color).multiplyScalar(isDown ? 0.95 : 0.52);
          conduitGlowMesh.setColorAt(instIdx, _colorB);
        }
        instIdx++;
      }

      // Two subtle moving guide beads on each conduit.
      for (let k = 0; k < CONDUIT_TICKS_PER_PATH; k++) {
        const bt = (conduitPhase[c] + k * 0.5) % 1;
        evaluateCubicBezier(_p0, _p1, _p2, _p3, bt, _outPos);
        _pos.set(_outPos.x, _outPos.y, _outPos.z);
        _quat.identity();
        const beadScale = state === CONDUIT_STATE_DOWN ? 0.001 : state === CONDUIT_STATE_RECOVERING ? 1.25 : 0.78;
        _scale.set(beadScale, beadScale, beadScale);
        _mat.compose(_pos, _quat, _scale);
        conduitTickMesh.setMatrixAt(tickIdx, _mat);
        _colorB.setHex(state === CONDUIT_STATE_RECOVERING ? PALETTE.whiteHot : FAMILY_COLORS[fam]);
        if (state === CONDUIT_STATE_ACTIVE) _colorB.offsetHSL(0, 0, 0.14);
        conduitTickMesh.setColorAt(tickIdx, _colorB);
        tickIdx++;
      }

      // Parallel lower-elevation return ACK rail (reversed direction: Consumer->Relay->Hub->Emitter).
      computeArcControlPoints(_p3, _p0, "inbound", 0, _p1, _p2);
      if (state === CONDUIT_STATE_DOWN) {
        _colorB.setHex(PALETTE.crimson).multiplyScalar(0.32 * redPulse);
      } else if (state === CONDUIT_STATE_RECOVERING) {
        _colorB.setHex(PALETTE.emerald).multiplyScalar(0.95);
      } else {
        _colorB.setHex(PALETTE.emerald).multiplyScalar(0.34);
      }
      for (let s = 0; s < CONDUIT_SEGS; s++) {
        evaluateCubicBezier(_p3, _p1, _p2, _p0, s / CONDUIT_SEGS, _segA);
        evaluateCubicBezier(_p3, _p1, _p2, _p0, (s + 1) / CONDUIT_SEGS, _segB);
        returnPosArr[retVertPtr] = _segA.x;
        returnPosArr[retVertPtr + 1] = _segA.y;
        returnPosArr[retVertPtr + 2] = _segA.z;
        returnPosArr[retVertPtr + 3] = _segB.x;
        returnPosArr[retVertPtr + 4] = _segB.y;
        returnPosArr[retVertPtr + 5] = _segB.z;

        returnColArr[retVertPtr] = _colorB.r;
        returnColArr[retVertPtr + 1] = _colorB.g;
        returnColArr[retVertPtr + 2] = _colorB.b;
        returnColArr[retVertPtr + 3] = _colorB.r;
        returnColArr[retVertPtr + 4] = _colorB.g;
        returnColArr[retVertPtr + 5] = _colorB.b;
        retVertPtr += 6;
      }
    }

    conduitCoreMesh.instanceMatrix.needsUpdate = true;
    conduitGlowMesh.instanceMatrix.needsUpdate = true;
    conduitTickMesh.instanceMatrix.needsUpdate = true;
    if (conduitCoreMesh.instanceColor) conduitCoreMesh.instanceColor.needsUpdate = true;
    if (conduitGlowMesh.instanceColor) conduitGlowMesh.instanceColor.needsUpdate = true;
    if (conduitTickMesh.instanceColor) conduitTickMesh.instanceColor.needsUpdate = true;
    returnPosAttr.needsUpdate = true;
    returnColAttr.needsUpdate = true;
  }

  return {
    spawnArc(opts: ArcSpawnOptions): void {
      const hopKind =
        opts.hopKind ??
        (opts.direction === "inbound"
          ? HOP_RETURN_ACK
          : opts.startPodIdx !== undefined && opts.startPodIdx >= 0
            ? HOP_RELAY_TO_CONSUMER
            : opts.endPodIdx !== undefined && opts.endPodIdx >= 0
              ? HOP_HUB_TO_RELAY
              : HOP_EMITTER_TO_HUB);

      const targetRelay =
        opts.targetRelayIdx !== undefined && opts.targetRelayIdx >= 0 && opts.targetRelayIdx < 4
          ? opts.targetRelayIdx
          : opts.endPodIdx !== undefined && opts.endPodIdx >= 0 && opts.endPodIdx < 4
            ? opts.endPodIdx
            : opts.startPodIdx !== undefined && opts.startPodIdx >= 0 && opts.startPodIdx < 4
              ? opts.startPodIdx
              : opts.familyIdx;

      const defaultSpeed =
        hopKind === HOP_EMITTER_TO_HUB
          ? PACKET_SPEED_HOP1
          : hopKind === HOP_HUB_TO_RELAY
            ? PACKET_SPEED_HOP2
            : hopKind === HOP_RELAY_TO_CONSUMER
              ? PACKET_SPEED_HOP3
              : PACKET_SPEED_RETURN;

      spawnArcRaw(
        opts.from.x,
        opts.from.y,
        opts.from.z,
        opts.to.x,
        opts.to.y,
        opts.to.z,
        opts.familyIdx,
        opts.direction === "outbound" ? 0 : 1,
        hopKind,
        targetRelay,
        opts.startPodIdx ?? -1,
        opts.endPodIdx ?? -1,
        opts.laneOffset ?? 0,
        opts.speed ?? defaultSpeed,
        opts.delaySec ?? 0,
        opts.colorHex ?? FAMILY_COLORS[opts.familyIdx],
        opts.workflowId,
        opts.autoContinue ? 1 : 0,
        opts.resuming ? 1 : 0,
      );
    },

    setRelayState(podIdx: number, down: boolean, recovering: boolean): void {
      const idx = ((podIdx | 0) % 4 + 4) % 4;
      relayDownArr[idx] = down ? 1 : 0;
      relayRecoverArr[idx] = recovering ? 1 : 0;
    },

    setConsumerState(consumerIdx: number, down: boolean, recovering: boolean): void {
      const idx = ((consumerIdx | 0) % 4 + 4) % 4;
      consumerDownArr[idx] = down ? 1 : 0;
      consumerRecoverArr[idx] = recovering ? 1 : 0;
    },

    setHubState(down: boolean, recovering: boolean): void {
      hubDownFlag = down;
      hubRecoverFlag = recovering;
    },

    setHopCallbacks(onRelayPass, onConsumerPass, onVaultPass, shouldAutoSpawnLeg): void {
      onRelayPassCb = onRelayPass;
      onConsumerPassCb = onConsumerPass;
      onVaultPassCb = onVaultPass;
      shouldAutoSpawnLegCb = shouldAutoSpawnLeg;
    },

    releaseRelayQueue(podIdx: number): void {
      const r = ((podIdx | 0) % 4 + 4) % 4;
      let n = 0;
      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (
          active[i] === 1 &&
          (hopKindArr[i] === HOP_HUB_TO_RELAY || hopKindArr[i] === HOP_RELAY_TO_CONSUMER) &&
          targetRelayArr[i] === r &&
          heldArr[i] === 1
        ) {
          sortScratch[n++] = i;
        }
      }
      // Sort downstream packets first (Hop 3 before Hop 2, higher t first, earlier arrival first).
      for (let a = 1; a < n; a++) {
        const keySlot = sortScratch[a];
        const keyHop = hopKindArr[keySlot];
        const keyT = tArr[keySlot];
        const keySeq = arrivalSeqArr[keySlot];
        let b = a - 1;
        while (b >= 0) {
          const cmpSlot = sortScratch[b];
          const cmpHop = hopKindArr[cmpSlot];
          const cmpT = tArr[cmpSlot];
          const before =
            cmpHop < keyHop ||
            (cmpHop === keyHop && (cmpT < keyT || (cmpT === keyT && arrivalSeqArr[cmpSlot] > keySeq)));
          if (before) {
            sortScratch[b + 1] = cmpSlot;
            b--;
          } else {
            break;
          }
        }
        sortScratch[b + 1] = keySlot;
      }
      for (let order = 0; order < n; order++) {
        const slot = sortScratch[order];
        delayArr[slot] = computeStaggeredReleaseDelay(order);
        resumingArr[slot] = 1;
        if (hopKindArr[slot] === HOP_HUB_TO_RELAY) {
          autoContinueArr[slot] = 1;
        }
      }
    },

    releaseConsumerQueue(consumerIdx: number): void {
      const c = ((consumerIdx | 0) % 4 + 4) % 4;
      let n = 0;
      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 1 && hopKindArr[i] === HOP_RELAY_TO_CONSUMER && targetRelayArr[i] === c && heldArr[i] === 1) {
          sortScratch[n++] = i;
        }
      }
      for (let a = 1; a < n; a++) {
        const keySlot = sortScratch[a];
        const keyT = tArr[keySlot];
        const keySeq = arrivalSeqArr[keySlot];
        let b = a - 1;
        while (b >= 0) {
          const cmpSlot = sortScratch[b];
          const cmpT = tArr[cmpSlot];
          if (cmpT < keyT || (cmpT === keyT && arrivalSeqArr[cmpSlot] > keySeq)) {
            sortScratch[b + 1] = cmpSlot;
            b--;
          } else {
            break;
          }
        }
        sortScratch[b + 1] = keySlot;
      }
      for (let order = 0; order < n; order++) {
        const slot = sortScratch[order];
        delayArr[slot] = computeStaggeredReleaseDelay(order);
        resumingArr[slot] = 1;
      }
    },

    releaseAllQueues(): void {
      let n = 0;
      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 1 && heldArr[i] === 1) {
          sortScratch[n++] = i;
        }
      }
      for (let order = 0; order < n; order++) {
        const slot = sortScratch[order];
        const d = Math.min(0.84, order * 0.045);
        delayArr[slot] = d;
        resumingArr[slot] = 1;
      }
    },

    getHeldCount(podIdx: number): number {
      const r = ((podIdx | 0) % 4 + 4) % 4;
      return heldCountByRelay[r];
    },

    getConsumerHeldCount(consumerIdx: number): number {
      const c = ((consumerIdx | 0) % 4 + 4) % 4;
      return heldCountByConsumer[c];
    },

    getTotalHeldCount(): number {
      return totalHeldCount;
    },

    update(dt: number, elapsedSec: number, podPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like]): void {
      const clampedDt = Math.min(dt, 0.05);
      updateConduitGeometry(clampedDt, elapsedSec, podPositions);
      assignQueueOrders();

      famCounts.fill(0);
      heldCountByRelay.fill(0);
      heldCountByConsumer.fill(0);
      totalHeldCount = 0;
      let trailCount = 0;
      const amberPulse = 0.5 + 0.5 * Math.sin(elapsedSec * 7.5);

      for (let i = 0; i < ARC_POOL_CAPACITY; i++) {
        if (active[i] === 0) continue;

        const hop = hopKindArr[i];
        const targetRelay = targetRelayArr[i];
        const relayDown =
          hop === HOP_EMITTER_TO_HUB || hop === HOP_RETURN_ACK
            ? false
            : relayDownArr[targetRelay] === 1;
        const consumerDown =
          hop === HOP_RELAY_TO_CONSUMER
            ? consumerDownArr[targetRelay] === 1
            : false;

        advancePathwayPacket(
          tArr[i],
          speedArr[i],
          delayArr[i],
          hop,
          heldArr[i],
          resumingArr[i],
          queueOrderArr[i],
          relayDown,
          hubDownFlag,
          clampedDt,
          _stepOut,
          consumerDown,
        );

        tArr[i] = _stepOut.t;
        delayArr[i] = _stepOut.delaySec;
        heldArr[i] = _stepOut.held;
        resumingArr[i] = _stepOut.resuming;

        if (_stepOut.completed === 1) {
          const fam = familyArr[i];
          const wasAuto = autoContinueArr[i] === 1;
          const wasResuming = resumingArr[i] === 1;
          const wfId = workflowIds[i];
          const col = wasResuming ? PALETTE.emerald : colorArr[i];
          active[i] = 0;

          if (hop === HOP_EMITTER_TO_HUB) {
            onVaultPassCb?.(wfId);
            // Mandatory 3-hop chain: Leg 1 -> Leg 2 (Hub -> Relay `fam`) unless an explicit PodClaimed already launched it!
            const allowChain = wasAuto || (shouldAutoSpawnLegCb ? shouldAutoSpawnLegCb(wfId, 2) : true);
            const allowCap = !relayDownArr[fam] || heldCountByRelay[fam] < 6;
            if (allowChain && allowCap) {
              spawnArcRaw(
                _vaultTop.x,
                _vaultTop.y,
                _vaultTop.z,
                podPositions[fam].x,
                podPositions[fam].y + 0.4,
                podPositions[fam].z,
                fam,
                0,
                HOP_HUB_TO_RELAY,
                fam,
                -1,
                fam,
                0,
                PACKET_SPEED_HOP2,
                0,
                col,
                wfId,
                1,
                wasResuming ? 1 : 0,
              );
            }
          } else if (hop === HOP_HUB_TO_RELAY) {
            // Pulse Relay halo visibly every time a message passes through it!
            onRelayPassCb?.(targetRelay, wfId);
            const allowChain = wasAuto || wasResuming;
            const wantLeg3 = shouldAutoSpawnLegCb ? shouldAutoSpawnLegCb(wfId, 4) : true;
            const allowCap = !consumerDownArr[targetRelay] || heldCountByConsumer[targetRelay] < 6;
            if (allowChain && (wasResuming || wantLeg3) && allowCap) {
              spawnArcRaw(
                podPositions[targetRelay].x,
                podPositions[targetRelay].y + 0.4,
                podPositions[targetRelay].z,
                CONSUMERS[targetRelay].position.x,
                CONSUMERS[targetRelay].position.y + 0.45,
                CONSUMERS[targetRelay].position.z,
                fam,
                0,
                HOP_RELAY_TO_CONSUMER,
                targetRelay,
                targetRelay,
                -1,
                0,
                PACKET_SPEED_HOP3,
                0,
                col,
                wfId,
                wasAuto ? 1 : 0,
                wasResuming ? 1 : 0,
              );
            }
          } else if (hop === HOP_RELAY_TO_CONSUMER) {
            onConsumerPassCb?.(targetRelay, wfId);
            // Subtle return ACK along the lower parallel rail once delivered!
            if (wasAuto) {
              spawnArcRaw(
                CONSUMERS[targetRelay].position.x,
                CONSUMERS[targetRelay].position.y + 0.25,
                CONSUMERS[targetRelay].position.z,
                _vaultTop.x,
                _vaultTop.y - 0.5,
                _vaultTop.z,
                fam,
                1,
                HOP_RETURN_ACK,
                targetRelay,
                -1,
                -1,
                0,
                PACKET_SPEED_RETURN,
                0.08,
                PALETTE.emerald,
                wfId,
                0,
                wasResuming ? 1 : 0,
              );
            }
          }
          continue;
        }

        // Wait-to-launch packets (initial stagger or post-recovery delay) stay invisible unless already held.
        if (delayArr[i] > 0 && heldArr[i] === 0) continue;

        if (heldArr[i] === 1) {
          totalHeldCount++;
          if (hop === HOP_HUB_TO_RELAY) {
            heldCountByRelay[targetRelay]++;
          } else if (hop === HOP_RELAY_TO_CONSUMER) {
            if (consumerDownArr[targetRelay] === 1) {
              heldCountByConsumer[targetRelay]++;
            } else {
              heldCountByRelay[targetRelay]++;
            }
          }
        }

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

        const t = tArr[i];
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

        const isHeld = heldArr[i] === 1;
        const isResuming = resumingArr[i] === 1;
        const envScale = isHeld ? 1.0 : t < 0.08 ? t / 0.08 : t > 0.9 ? (1 - t) / 0.1 : 1;
        const pulseScale = isHeld ? 1.06 + amberPulse * 0.14 : 1.0;
        const size = (dirArr[i] === 0 ? 1.04 : 0.82) * (0.48 + 0.52 * envScale) * pulseScale;
        _scale.set(size, size, size);
        _mat.compose(_pos, _quat, _scale);

        const fam = familyArr[i];
        const dstIdx = famCounts[fam];
        famCounts[fam] = dstIdx + 1;
        const mesh = silhouetteMeshes[fam];
        mesh.setMatrixAt(dstIdx, _mat);

        if (isHeld) {
          _color.setHex(PALETTE.amber).lerp(_colorB.setHex(0xfde68a), amberPulse * 0.55);
        } else if (isResuming) {
          _color.setHex(PALETTE.emerald).lerp(_colorB.setHex(0x6ee7b7), 0.35);
        } else {
          _color.setHex(colorArr[i]);
          if (dirArr[i] === 1) _color.offsetHSL(0, 0.04, 0.12);
        }
        mesh.setColorAt(dstIdx, _color);

        // Two subtle spherical trail dots behind moving packets only (stationary when held).
        if (!isHeld) {
          for (let seg = 1; seg <= 2 && trailCount < TRAIL_POOL_CAPACITY; seg++) {
            const tt = t - seg * 0.05;
            if (tt <= 0) continue;
            evaluateCubicBezier(_p0, _p1, _p2, _p3, tt, _outAhead);
            _pos.set(_outAhead.x, _outAhead.y, _outAhead.z);
            _quat.identity();
            const dotScale = (seg === 1 ? 0.92 : 0.56) * envScale;
            _scale.set(dotScale, dotScale, dotScale);
            _mat.compose(_pos, _quat, _scale);
            trailMesh.setMatrixAt(trailCount, _mat);
            _colorB.copy(_color).multiplyScalar(seg === 1 ? 0.82 : 0.42);
            trailMesh.setColorAt(trailCount, _colorB);
            trailCount++;
          }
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
        if (active[i] === 0 || (delayArr[i] > 0 && heldArr[i] === 0) || !workflowIds[i]) continue;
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
      heldArr.fill(0);
      resumingArr.fill(0);
      autoContinueArr.fill(0);
      heldCountByRelay.fill(0);
      heldCountByConsumer.fill(0);
      totalHeldCount = 0;
      workflowIds.fill("");
      for (let f = 0; f < 4; f++) {
        silhouetteMeshes[f].count = 0;
      }
      trailMesh.count = 0;
    },

    dispose(): void {
      scene.remove(conduitCoreMesh, conduitGlowMesh, conduitTickMesh, inboundReturnLines, ...silhouetteMeshes, trailMesh);
      for (const d of disposables) d.dispose();
    },
  };
}
