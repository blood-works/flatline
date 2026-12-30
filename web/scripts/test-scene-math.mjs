import assert from "node:assert/strict";
import {
  EMITTERS,
  VAULT_META,
  POD_ANCHORS,
  RELAY_PODS,
  CONSUMERS,
  LOGISTICS_BASE_POSITIONS,
  DEPOT_RACK_POSITIONS,
  sampleTerrainHeight,
  buildAzimuthRingPoints,
  getPodWorldPosition,
  normalizeFamilyIndex,
  resolvePodIndexForQueue,
  resolveConsumerForTarget,
  resolveLandmarkTarget,
  isValidViewportSize,
  computeArcControlPoints,
  evaluateGroundFiberPoint,
  createRingPool,
  allocateRingSlot,
  isRingSlotActive,
  resetRingPool,
  ARC_POOL_CAPACITY,
  SPARK_POOL_CAPACITY,
  SHIELD_POOL_CAPACITY,
  PROBE_POOL_CAPACITY,
  HOP_EMITTER_TO_HUB,
  HOP_HUB_TO_RELAY,
  HOP_RELAY_TO_CONSUMER,
  HOP_RETURN_ACK,
  CONDUIT_STATE_ACTIVE,
  CONDUIT_STATE_DOWN,
  CONDUIT_STATE_RECOVERING,
  PACKET_SPEED_HOP1,
  PACKET_SPEED_HOP2,
  PACKET_SPEED_HOP3,
  PACKET_SPEED_RETURN,
  computeHeldStopT,
  computeStaggeredReleaseDelay,
  resolveConduitState,
  advancePathwayPacket,
} from "../src/scene/coordinates.ts";

function assertFiniteVec3(v, label) {
  assert.equal(typeof v.x, "number", `${label}.x must be number`);
  assert.equal(typeof v.y, "number", `${label}.y must be number`);
  assert.equal(typeof v.z, "number", `${label}.z must be number`);
  assert.ok(Number.isFinite(v.x), `${label}.x must be finite (got ${v.x})`);
  assert.ok(Number.isFinite(v.y), `${label}.y must be finite (got ${v.y})`);
  assert.ok(Number.isFinite(v.z), `${label}.z must be finite (got ${v.z})`);
}

// 1. All 4 frontline emitters, central vault, 4 relay pods, 4 consumer centres,
//    8 logistics bases, and 6 supply depots resolve deterministically without NaN.
assert.equal(EMITTERS.length, 4, "must define exactly 4 frontline emitters");
assert.equal(RELAY_PODS.length, 4, "must define exactly 4 orbiting relay pods");
assert.equal(CONSUMERS.length, 4, "must define exactly 4 rear consumer centres");
assert.equal(LOGISTICS_BASE_POSITIONS.length, 8, "must define exactly 8 logistics base columns");
assert.equal(DEPOT_RACK_POSITIONS.length, 6, "must define exactly 6 supply/ammo depot racks");

assertFiniteVec3(VAULT_META.position, "vault.position");
const emitterIds = new Set();
for (const em of EMITTERS) {
  assert.ok(!emitterIds.has(em.id), `duplicate emitter id: ${em.id}`);
  emitterIds.add(em.id);
  assertFiniteVec3(em.position, em.id);
  const h = sampleTerrainHeight(em.position.x, em.position.z);
  assert.ok(Number.isFinite(h), `terrain height finite at ${em.id}`);
}

const podIds = new Set();
for (let i = 0; i < RELAY_PODS.length; i++) {
  const pod = RELAY_PODS[i];
  assert.ok(!podIds.has(pod.id), `duplicate pod id: ${pod.id}`);
  podIds.add(pod.id);
  const p0 = { x: 0, y: 0, z: 0 };
  const p1 = { x: 0, y: 0, z: 0 };
  getPodWorldPosition(i, 0, p0);
  getPodWorldPosition(i, 0, p1);
  assertFiniteVec3(p0, pod.id);
  assert.deepEqual(p0, p1, "getPodWorldPosition must be deterministic");
  const moved = { x: 0, y: 0, z: 0 };
  getPodWorldPosition(i, 2.5, moved);
  assertFiniteVec3(moved, `${pod.id}@t=2.5`);
}

const consumerIds = new Set();
for (const c of CONSUMERS) {
  assert.ok(!consumerIds.has(c.id), `duplicate consumer id: ${c.id}`);
  consumerIds.add(c.id);
  assertFiniteVec3(c.position, c.id);
}

for (let i = 0; i < LOGISTICS_BASE_POSITIONS.length; i++) {
  assertFiniteVec3(LOGISTICS_BASE_POSITIONS[i], `logistics-base-${i}`);
}
for (let i = 0; i < DEPOT_RACK_POSITIONS.length; i++) {
  assertFiniteVec3(DEPOT_RACK_POSITIONS[i], `depot-rack-${i}`);
}

// Verify Western ridge emitters < vault < Eastern plateau consumers along X
for (const em of EMITTERS) {
  assert.ok(em.position.x < VAULT_META.position.x, `${em.id} must be west of vault`);
}
for (const c of CONSUMERS) {
  assert.ok(c.position.x > VAULT_META.position.x, `${c.id} must be east of vault`);
}

// 2. Terrain heightmap stays finite across the entire tactical arena grid.
for (let x = -50; x <= 50; x += 5) {
  for (let z = -40; z <= 40; z += 5) {
    const h = sampleTerrainHeight(x, z);
    assert.ok(Number.isFinite(h), `terrain height must be finite at (${x},${z})`);
  }
}

// 3. Family, queue, consumer target, and highlight landmark mappings.
assert.equal(normalizeFamilyIndex("payment"), 0);
assert.equal(normalizeFamilyIndex("sim.payment.saga"), 0);
assert.equal(normalizeFamilyIndex("order"), 1);
assert.equal(normalizeFamilyIndex("sim.order.fulfillment"), 1);
assert.equal(normalizeFamilyIndex("doc"), 2);
assert.equal(normalizeFamilyIndex("sim.doc.pipeline"), 2);
assert.equal(normalizeFamilyIndex("batch"), 3);
assert.equal(normalizeFamilyIndex("sim.batch.etl"), 3);
assert.equal(normalizeFamilyIndex("sim.batch.parent"), 3);
assert.equal(normalizeFamilyIndex("sim.batch.child"), 3);

assert.equal(resolvePodIndexForQueue("sim.payments"), 0);
assert.equal(resolvePodIndexForQueue("sim.orders"), 1);
assert.equal(resolvePodIndexForQueue("sim.docs"), 2);
assert.equal(resolvePodIndexForQueue("sim.batch.parent"), 3);
assert.equal(resolvePodIndexForQueue("sim.batch.child"), 3);

assert.equal(resolveConsumerForTarget("HQ-BASE-3", 1), 0);
assert.equal(resolveConsumerForTarget("CLEARING-NET", 2), 0);
assert.equal(resolveConsumerForTarget("DEPOT-2", 0), 1);
assert.equal(resolveConsumerForTarget("CARD-NET", 0), 1);
assert.equal(resolveConsumerForTarget("DEPOT-DISPATCH", 0), 1);
assert.equal(resolveConsumerForTarget("OCR-GRID", 0), 2);
assert.equal(resolveConsumerForTarget("INDEX-VAULT", 0), 2);
assert.equal(resolveConsumerForTarget("ETL-CLUSTER", 0), 3);

assert.deepEqual(resolveLandmarkTarget("hub"), { kind: "vault" });
assert.deepEqual(resolveLandmarkTarget("worker-alpha"), { kind: "pod", index: 0 });
assert.deepEqual(resolveLandmarkTarget("worker-beta"), { kind: "pod", index: 1 });
assert.deepEqual(resolveLandmarkTarget("RELAY-CHARLIE"), { kind: "pod", index: 2 });
assert.deepEqual(resolveLandmarkTarget("sim.batch.parent"), { kind: "pod", index: 3 });
assert.deepEqual(resolveLandmarkTarget("producer"), { kind: "all_emitters" });
assert.deepEqual(resolveLandmarkTarget("consumer-2"), { kind: "consumer", index: 2 });
assert.equal(resolveLandmarkTarget(null), null);
assert.equal(resolveLandmarkTarget("nonexistent-node"), null);

// 4. Datadog-style flat ground-hugging fiber paths stay 0.08..0.35 above terrain
//    and maintain >= 0.25 horizontal lateral separation between outbound and inbound lanes.
const outP1 = { x: 0, y: 0, z: 0 };
const outP2 = { x: 0, y: 0, z: 0 };
const inP1 = { x: 0, y: 0, z: 0 };
const inP2 = { x: 0, y: 0, z: 0 };
const outMid = { x: 0, y: 0, z: 0 };
const inMid = { x: 0, y: 0, z: 0 };
const samplePt = { x: 0, y: 0, z: 0 };
const podPos = { x: 0, y: 0, z: 0 };

const pairs = [];
for (const em of EMITTERS) {
  pairs.push([em.position, VAULT_META.position, em.id + "->vault"]);
}
for (let i = 0; i < RELAY_PODS.length; i++) {
  getPodWorldPosition(i, 0, podPos);
  const p = { ...podPos };
  pairs.push([VAULT_META.position, p, `vault->pod-${i}`]);
  pairs.push([p, CONSUMERS[i].position, `pod-${i}->consumer-${i}`]);
  pairs.push([EMITTERS[i].position, CONSUMERS[i].position, `em-${i}->consumer-${i}`]);
}

for (const [a, b, label] of pairs) {
  computeArcControlPoints(a, b, "outbound", 0, outP1, outP2);
  computeArcControlPoints(b, a, "inbound", 0, inP1, inP2);
  evaluateGroundFiberPoint(a, b, "outbound", 0, 0.5, outP1, outP2, outMid);
  evaluateGroundFiberPoint(b, a, "inbound", 0, 0.5, inP1, inP2, inMid);
  assertFiniteVec3(outMid, `${label} outbound midpoint`);
  assertFiniteVec3(inMid, `${label} inbound midpoint`);

  // Strict horizontal lateral separation >= 0.25 between outbound and inbound ground tracks.
  const lateralSep = Math.hypot(outMid.x - inMid.x, outMid.z - inMid.z);
  assert.ok(
    lateralSep >= 0.25,
    `lateral ground fiber separation violated for ${label}: ${lateralSep.toFixed(3)} < 0.25`,
  );

  // Ground clearance strictly within [0.08, 0.35] above terrain along the entire fiber path.
  for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    evaluateGroundFiberPoint(a, b, "outbound", 0, t, outP1, outP2, samplePt);
    const outClear = samplePt.y - sampleTerrainHeight(samplePt.x, samplePt.z);
    assert.ok(
      outClear >= 0.08 && outClear <= 0.35,
      `outbound ground clearance out of range for ${label}@t=${t}: ${outClear.toFixed(3)}`,
    );
    evaluateGroundFiberPoint(b, a, "inbound", 0, t, inP1, inP2, samplePt);
    const inClear = samplePt.y - sampleTerrainHeight(samplePt.x, samplePt.z);
    assert.ok(
      inClear >= 0.08 && inClear <= 0.35,
      `inbound ground clearance out of range for ${label}@t=${t}: ${inClear.toFixed(3)}`,
    );
  }

  // Endpoints must match exactly in (x, z) at t=0 and t=1
  const start = { x: 0, y: 0, z: 0 };
  const end = { x: 0, y: 0, z: 0 };
  evaluateGroundFiberPoint(a, b, "outbound", 0, 0, outP1, outP2, start);
  evaluateGroundFiberPoint(a, b, "outbound", 0, 1, outP1, outP2, end);
  assert.ok(Math.abs(start.x - a.x) < 1e-9 && Math.abs(start.z - a.z) < 1e-9);
  assert.ok(Math.abs(end.x - b.x) < 1e-9 && Math.abs(end.z - b.z) < 1e-9);
}

// 5. ResizeObserver zero-size guard.
assert.equal(isValidViewportSize(0, 0), false);
assert.equal(isValidViewportSize(0, 720), false);
assert.equal(isValidViewportSize(1280, 0), false);
assert.equal(isValidViewportSize(-10, 400), false);
assert.equal(isValidViewportSize(Number.NaN, 400), false);
assert.equal(isValidViewportSize(1280, Number.POSITIVE_INFINITY), false);
assert.equal(isValidViewportSize(1280, 720), true);
assert.equal(isValidViewportSize(1, 1), true);

// 6. Fixed-capacity instanced ring pools overwrite oldest entries cleanly under > 200 concurrent events.
assert.ok(ARC_POOL_CAPACITY >= 200, "arc pool capacity must hold >= 200");
assert.ok(SPARK_POOL_CAPACITY >= 200, "spark pool capacity must hold >= 200");
assert.ok(SHIELD_POOL_CAPACITY >= 8, "shield pool capacity must hold >= 8");
assert.ok(PROBE_POOL_CAPACITY >= 16, "probe pool capacity must hold >= 16");

const poolCap = 64;
const pool = createRingPool(poolCap);
const seenSlots = new Set();
const totalBursts = 320; // > 200 concurrent events, wraps 5x
for (let i = 0; i < totalBursts; i++) {
  const slot = allocateRingSlot(pool, i + 1);
  assert.ok(slot >= 0 && slot < poolCap, `slot out of bounds: ${slot}`);
  seenSlots.add(slot);
}
assert.equal(seenSlots.size, poolCap, "ring pool must reuse every slot cleanly");
assert.equal(pool.capacity, poolCap, "ring pool capacity must remain bounded");
assert.equal(pool.generations.length, poolCap, "ring pool backing array must never grow");
assert.equal(pool.overwrites, totalBursts - poolCap, "must count exact wrap-around overwrites");
assert.equal(isRingSlotActive(pool, 0, totalBursts - poolCap + 1), true, "overwritten slot holds newest generation");
assert.equal(isRingSlotActive(pool, 0, 1), false, "stale generation must no longer match");

resetRingPool(pool);
assert.equal(pool.head, 0);
assert.equal(pool.overwrites, 0);
assert.equal(isRingSlotActive(pool, 0, totalBursts - poolCap + 1), false);

// Also test real ARC_POOL_CAPACITY under 450 concurrent events
const arcPool = createRingPool(ARC_POOL_CAPACITY);
for (let i = 0; i < 450; i++) {
  const slot = allocateRingSlot(arcPool, i + 1);
  assert.ok(slot >= 0 && slot < ARC_POOL_CAPACITY);
}
assert.equal(arcPool.overwrites, 450 - ARC_POOL_CAPACITY);
assert.equal(arcPool.generations.length, ARC_POOL_CAPACITY);

// 7. Perimeter azimuth ring and degree ticks stay strictly above terrain contours.
const ringPts = buildAzimuthRingPoints(38.5, 0.72, 96, 0.08);
assert.ok(ringPts.length > 0 && ringPts.length % 6 === 0, "azimuth ring emits valid line segment pairs");
let minClearance = Number.POSITIVE_INFINITY;
for (let i = 0; i < ringPts.length; i += 3) {
  const x = ringPts[i];
  const y = ringPts[i + 1];
  const z = ringPts[i + 2];
  const ground = sampleTerrainHeight(x, z);
  const clearance = y - ground;
  if (clearance < minClearance) minClearance = clearance;
  assert.ok(
    clearance >= 0.05,
    `azimuth ring vertex buried at (${x.toFixed(2)}, ${z.toFixed(2)}): y=${y.toFixed(3)}, ground=${ground.toFixed(3)}`,
  );
}
assert.ok(minClearance >= 0.079, `expected clearance >= 0.08, got ${minClearance}`);

// 8. Fixed ground-anchored non-crossing relays: conduits terminate & start at exact POD_ANCHORS[i] (x, z).
for (const tSec of [0, 15, 60, 180]) {
  let prevZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < RELAY_PODS.length; i++) {
    const p = { x: 0, y: 0, z: 0 };
    getPodWorldPosition(i, tSec, p);
    assert.ok(
      Math.hypot(p.x - POD_ANCHORS[i].x, p.z - POD_ANCHORS[i].z) < 0.001,
      `relay-${i} drifted off POD_ANCHORS[${i}] at t=${tSec}`,
    );
    assert.ok(
      p.x > VAULT_META.position.x + 8 && p.x < CONSUMERS[i].position.x - 8,
      `relay-${i} must stay between Hub and Endpoint at t=${tSec} (got x=${p.x})`,
    );
    assert.ok(
      p.z > prevZ + 4,
      `relay-${i} must remain strictly ordered along Z at t=${tSec} (prev=${prevZ}, cur=${p.z})`,
    );
    prevZ = p.z;
  }
}

for (let i = 0; i < RELAY_PODS.length; i++) {
  const hop2End = { x: 0, y: 0, z: 0 };
  const hop3Start = { x: 0, y: 0, z: 0 };
  evaluateGroundFiberPoint(VAULT_META.position, POD_ANCHORS[i], "outbound", 0, 1, outP1, outP2, hop2End);
  evaluateGroundFiberPoint(POD_ANCHORS[i], CONSUMERS[i].position, "outbound", 0, 0, outP1, outP2, hop3Start);
  assert.ok(
    Math.hypot(hop2End.x - POD_ANCHORS[i].x, hop2End.z - POD_ANCHORS[i].z) < 0.001,
    `Hop-2 must terminate at exact center of Relay ${i}`,
  );
  assert.ok(
    Math.hypot(hop3Start.x - POD_ANCHORS[i].x, hop3Start.z - POD_ANCHORS[i].z) < 0.001,
    `Hop-3 must start at exact center of Relay ${i}`,
  );
  assert.ok(
    Math.abs(hop2End.y - (sampleTerrainHeight(POD_ANCHORS[i].x, POD_ANCHORS[i].z) + 0.16)) < 1e-6,
    `Hop-2 end y must sit flush at terrain + 0.16 at Relay ${i}`,
  );
  assert.ok(
    Math.abs(hop3Start.y - (sampleTerrainHeight(POD_ANCHORS[i].x, POD_ANCHORS[i].z) + 0.16)) < 1e-6,
    `Hop-3 start y must sit flush at terrain + 0.16 at Relay ${i}`,
  );
}

// 9. Calm readable leg speeds (~1.2–1.8s per leg).
for (const [label, sp] of [
  ["hop1", PACKET_SPEED_HOP1],
  ["hop2", PACKET_SPEED_HOP2],
  ["hop3", PACKET_SPEED_HOP3],
  ["return", PACKET_SPEED_RETURN],
]) {
  const sec = 1 / sp;
  assert.ok(sec >= 1.2 && sec <= 1.8, `${label} duration ${sec.toFixed(2)}s must stay within 1.2–1.8s`);
}

// 10. Relay outage packet holding, queue spacing, endpoint backoff, hub power-cut freeze,
//     and staggered lossless FIFO recovery.
assert.equal(computeHeldStopT(0), 0.88);
assert.ok(computeHeldStopT(1) < computeHeldStopT(0));
assert.ok(computeHeldStopT(2) < computeHeldStopT(1));
assert.ok(computeHeldStopT(10) >= 0.16);
assert.equal(computeStaggeredReleaseDelay(0), 0);
assert.ok(Math.abs(computeStaggeredReleaseDelay(1) - 0.12) < 1e-9);
assert.ok(Math.abs(computeStaggeredReleaseDelay(3) - 0.36) < 1e-9);

// Conduit color-state precedence
assert.equal(resolveConduitState(false, false, false, false), CONDUIT_STATE_ACTIVE);
assert.equal(resolveConduitState(false, true, false, false), CONDUIT_STATE_RECOVERING);
assert.equal(resolveConduitState(false, false, false, true), CONDUIT_STATE_RECOVERING);
assert.equal(resolveConduitState(false, false, false, false, false, true), CONDUIT_STATE_RECOVERING);
assert.equal(resolveConduitState(true, true, false, false), CONDUIT_STATE_DOWN);
assert.equal(resolveConduitState(false, true, true, false), CONDUIT_STATE_DOWN);
assert.equal(resolveConduitState(false, false, false, true, true, false), CONDUIT_STATE_DOWN);

const step = { t: 0, delaySec: 0, held: 0, completed: 0, resuming: 0 };

// 10a. Hop 2 packet stops neatly at its queue slot when Relay is down (never dropped!).
let pktT = 0.2;
let pktHeld = 0;
for (let f = 0; f < 40; f++) {
  advancePathwayPacket(pktT, PACKET_SPEED_HOP2, 0, HOP_HUB_TO_RELAY, pktHeld, 0, 0, true, false, 0.05, step);
  pktT = step.t;
  pktHeld = step.held;
  assert.equal(step.completed, 0, "Hop 2 packet must never drop/complete while relay is down");
}
assert.equal(pktHeld, 1, "Hop 2 packet must hold once reaching queue slot 0");
assert.ok(Math.abs(pktT - computeHeldStopT(0)) < 1e-9, `expected stop at 0.88, got ${pktT}`);

// Second packet behind it queues at slot 1 without overlapping slot 0.
advancePathwayPacket(0.8, PACKET_SPEED_HOP2, 0, HOP_HUB_TO_RELAY, 0, 0, 1, true, false, 0.05, step);
assert.equal(step.held, 1, "packet already past slot 1 stops cleanly instead of advancing through broken link");
assert.equal(step.completed, 0);
advancePathwayPacket(0.4, PACKET_SPEED_HOP2, 0, HOP_HUB_TO_RELAY, 0, 0, 1, true, false, 1.0, step);
assert.ok(Math.abs(step.t - computeHeldStopT(1)) < 1e-9, `expected slot 1 stop at 0.74, got ${step.t}`);
assert.equal(step.held, 1);

// 10b. Hop 3 freezes in place during a Relay outage, and queues on Leg 3 during an Endpoint outage.
advancePathwayPacket(0.42, PACKET_SPEED_HOP3, 0, HOP_RELAY_TO_CONSUMER, 0, 0, 0, true, false, 0.5, step, false);
assert.equal(step.t, 0.42, "Hop 3 must freeze at current t when its Relay is down");
assert.equal(step.held, 1);
assert.equal(step.completed, 0);

advancePathwayPacket(0.3, PACKET_SPEED_HOP3, 0, HOP_RELAY_TO_CONSUMER, 0, 0, 1, false, false, 2.0, step, true);
assert.ok(Math.abs(step.t - computeHeldStopT(1)) < 1e-9, "Hop 3 must park at queue slot 1 when Endpoint is down");
assert.equal(step.held, 1);
assert.equal(step.completed, 0);

// 10c. Hop 1 ingress still delivers into the WAL Hub during a Relay outage.
advancePathwayPacket(0.9, PACKET_SPEED_HOP1, 0, HOP_EMITTER_TO_HUB, 0, 0, 0, true, false, 0.3, step);
assert.equal(step.completed, 1, "Hop 1 ingress must continue into Hub WAL during single relay outage");

// 10d. Hub power cut freezes ALL hop kinds in place with zero loss.
for (const hop of [HOP_EMITTER_TO_HUB, HOP_HUB_TO_RELAY, HOP_RELAY_TO_CONSUMER, HOP_RETURN_ACK]) {
  advancePathwayPacket(0.51, 0.7, 0, hop, 0, 0, 0, false, true, 0.5, step);
  assert.equal(step.t, 0.51, `hop ${hop} must freeze on Hub power cut`);
  assert.equal(step.held, 1);
  assert.equal(step.completed, 0);
}

// 10e. Staggered recovery holds during delaySec, then drains to completed=1 with resuming=1.
const stagger = computeStaggeredReleaseDelay(2); // 0.24s
advancePathwayPacket(0.6, PACKET_SPEED_HOP2, stagger, HOP_HUB_TO_RELAY, 1, 1, 2, false, false, 0.1, step);
assert.equal(step.t, 0.6, "staggered packet must wait until its release delay elapses");
assert.equal(step.held, 1);
assert.equal(step.resuming, 1);
assert.ok(Math.abs(step.delaySec - 0.14) < 1e-9);

advancePathwayPacket(step.t, PACKET_SPEED_HOP2, step.delaySec, HOP_HUB_TO_RELAY, step.held, step.resuming, 2, false, false, 0.2, step);
assert.equal(step.delaySec, 0);
assert.equal(step.held, 1, "packet begins moving on the frame after delay clears");

advancePathwayPacket(step.t, PACKET_SPEED_HOP2, 0, HOP_HUB_TO_RELAY, 0, 1, 2, false, false, 1.0, step);
assert.equal(step.completed, 1, "recovered packet drains cleanly to completion with zero loss");
assert.equal(step.resuming, 1);

console.log(
  `PASS: test-scene-math (4 emitters, 4 non-crossing relays, 4 endpoints, 8 bases, 6 depots, ${pairs.length} two-way Bezier pairs, zero-size guard, ${totalBursts}-event ring-pool wrap, outage hold & stagger recovery, azimuth ring clearance=${minClearance.toFixed(3)})`,
);
