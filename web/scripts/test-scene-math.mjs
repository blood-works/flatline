import assert from "node:assert/strict";
import {
  EMITTERS,
  VAULT_META,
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
  evaluateCubicBezier,
  createRingPool,
  allocateRingSlot,
  isRingSlotActive,
  resetRingPool,
  ARC_POOL_CAPACITY,
  SPARK_POOL_CAPACITY,
  SHIELD_POOL_CAPACITY,
  PROBE_POOL_CAPACITY,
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

// 4. Outbound vs inbound cubic Bezier arcs stay strictly separated in altitude at t = 0.5
//    across every leg (Emitter->Vault, Vault->Pod, Pod->Consumer, Consumer->Vault, Vault->Emitter).
const outP1 = { x: 0, y: 0, z: 0 };
const outP2 = { x: 0, y: 0, z: 0 };
const inP1 = { x: 0, y: 0, z: 0 };
const inP2 = { x: 0, y: 0, z: 0 };
const outMid = { x: 0, y: 0, z: 0 };
const inMid = { x: 0, y: 0, z: 0 };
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
  evaluateCubicBezier(a, outP1, outP2, b, 0.5, outMid);
  evaluateCubicBezier(b, inP1, inP2, a, 0.5, inMid);
  assertFiniteVec3(outMid, `${label} outbound midpoint`);
  assertFiniteVec3(inMid, `${label} inbound midpoint`);
  assert.ok(
    outMid.y > inMid.y + 1.5,
    `altitude separation violated for ${label}: outbound.y=${outMid.y} <= inbound.y=${inMid.y} + 1.5`,
  );
  // Endpoints must match exactly at t=0 and t=1
  const start = { x: 0, y: 0, z: 0 };
  const end = { x: 0, y: 0, z: 0 };
  evaluateCubicBezier(a, outP1, outP2, b, 0, start);
  evaluateCubicBezier(a, outP1, outP2, b, 1, end);
  assert.ok(Math.abs(start.x - a.x) < 1e-9 && Math.abs(start.y - a.y) < 1e-9 && Math.abs(start.z - a.z) < 1e-9);
  assert.ok(Math.abs(end.x - b.x) < 1e-9 && Math.abs(end.y - b.y) < 1e-9 && Math.abs(end.z - b.z) < 1e-9);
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

console.log(
  `PASS: test-scene-math (4 emitters, 4 pods, 4 consumers, 8 bases, 6 depots, ${pairs.length} two-way Bezier pairs, zero-size guard, ${totalBursts}-event ring-pool wrap, azimuth ring clearance=${minClearance.toFixed(3)})`,
);
