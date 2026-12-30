export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export type FamilyKey = "payment" | "order" | "doc" | "batch";

export interface EmitterMeta {
  readonly id: string;
  readonly index: 0 | 1 | 2 | 3;
  readonly label: string;
  readonly shortLabel: string;
  readonly family: FamilyKey;
  readonly familyIdx: 0 | 1 | 2 | 3;
  readonly colorHex: number;
  readonly position: Vec3Like;
}

export interface VaultMeta {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly colorHex: number;
  readonly position: Vec3Like;
  readonly deckY: number;
}

export interface RelayPodMeta {
  readonly id: string;
  readonly index: 0 | 1 | 2 | 3;
  readonly name: string;
  readonly shortName: string;
  readonly queue: string;
  readonly workerAlias: string;
  readonly colorHex: number;
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly baseAngle: number;
  readonly orbitRadius: number;
  readonly baseY: number;
}

export interface ConsumerMeta {
  readonly id: string;
  readonly index: 0 | 1 | 2 | 3;
  readonly label: string;
  readonly shortLabel: string;
  readonly kind: "logistics" | "depots" | "airfield" | "bus";
  readonly colorHex: number;
  readonly position: Vec3Like;
}

export type HighlightTarget =
  | { kind: "vault" }
  | { kind: "pod"; index: 0 | 1 | 2 | 3 }
  | { kind: "emitter"; index: 0 | 1 | 2 | 3 }
  | { kind: "all_emitters" }
  | { kind: "consumer"; index: 0 | 1 | 2 | 3 }
  | { kind: "all_consumers" };

export interface RingPoolState {
  readonly capacity: number;
  head: number;
  overwrites: number;
  readonly generations: Int32Array;
}

export const ARC_POOL_CAPACITY = 256;
export const TRAIL_POOL_CAPACITY = 512;
export const SPARK_POOL_CAPACITY = 256;
export const SHIELD_POOL_CAPACITY = 16;
export const PROBE_POOL_CAPACITY = 32;

export const FAMILY_KEYS: readonly FamilyKey[] = ["payment", "order", "doc", "batch"];
export const FAMILY_COLORS: readonly [number, number, number, number] = [
  0x10b981, // payment / Armour — emerald
  0x22d3ee, // order / Supply — cyan
  0xa78bfa, // doc / CAS — violet
  0xf59e0b, // batch / Sector — gold
];

export const ARENA_WIDTH = 116;
export const ARENA_DEPTH = 86;

export const PALETTE = {
  fog: 0x060913,
  terrainBase: 0x070b14,
  contourMinor: 0x16324f,
  contourMajor: 0x1e4976,
  grid: 0x12263d,
  emerald: 0x10b981,
  cyan: 0x22d3ee,
  violet: 0xa78bfa,
  amber: 0xf59e0b,
  crimson: 0xf43f5e,
  whiteHot: 0xf8fafc,
  obsidian: 0x0d1524,
  steel: 0x1c2c42,
} as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic topographic heightmap shared by terrain mesh generation and
 * landmark anchoring so every pad, monolith, rack, and spire sits flush.
 */
export function sampleTerrainHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const zBand = 1 - smoothstep(18.5, 31, Math.abs(z));

  // Western forward ridge and eastern rear plateau rise symmetrically to ~2.1m.
  const ridgeBand = smoothstep(17.5, 23.0, absX) * (1 - smoothstep(32.5, 42.0, absX));
  const plateau = 2.05 * ridgeBand * zBand;

  // Flat central plateau for the Hardened Command Vault.
  const distVault = Math.hypot(x, z);
  const vaultPlateau = 1.65 * (1 - smoothstep(4.8, 10.5, distVault));

  // Subtle natural contour undulations in the surrounding terrain.
  const undulation =
    Math.sin(x * 0.14 + z * 0.09) * 0.36 +
    Math.cos(x * 0.08 - z * 0.16) * 0.28 +
    Math.sin(x * 0.27 + z * 0.22) * 0.11;

  // Flatten undulations directly underneath the tactical pads so buildings sit level.
  const flatMask = Math.max(
    1 - smoothstep(4.5, 9.2, distVault),
    smoothstep(20.5, 23.5, absX) * (1 - smoothstep(30.5, 34.0, absX)) * (1 - smoothstep(17.5, 22.5, Math.abs(z))),
  );

  // Subtle elevated ridge rim at far north/south/east/west perimeter for dramatic topo contours.
  const rimDist = Math.hypot(x / 46, z / 34);
  const outerRim = smoothstep(0.76, 1.15, rimDist) * (1.8 + 0.65 * Math.sin(Math.atan2(z, x) * 5.0));

  const valleyFloor = 0.25;
  return Math.max(
    -0.4,
    valleyFloor + Math.max(plateau, vaultPlateau) + undulation * (1 - flatMask * 0.96) + outerRim * 0.55,
  );
}

const EMITTER_X = -26.5;
const CONSUMER_X = 26.5;
const LANE_Z: readonly [number, number, number, number] = [-14.5, -4.8, 4.8, 14.5];

export const EMITTERS: readonly EmitterMeta[] = [
  {
    id: "emitter-0",
    index: 0,
    label: "Team Alpha Comms",
    shortLabel: "TEAM ALPHA COMMS",
    family: "payment",
    familyIdx: 0,
    colorHex: FAMILY_COLORS[0],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[0]) + 0.45, z: LANE_Z[0] },
  },
  {
    id: "emitter-1",
    index: 1,
    label: "1st Armour Comms",
    shortLabel: "1ST ARMOUR COMMS",
    family: "order",
    familyIdx: 1,
    colorHex: FAMILY_COLORS[1],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[1]) + 0.45, z: LANE_Z[1] },
  },
  {
    id: "emitter-2",
    index: 2,
    label: "Team Bravo Comms",
    shortLabel: "TEAM BRAVO COMMS",
    family: "doc",
    familyIdx: 2,
    colorHex: FAMILY_COLORS[2],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[2]) + 0.45, z: LANE_Z[2] },
  },
  {
    id: "emitter-3",
    index: 3,
    label: "Sector HQ Comms",
    shortLabel: "SECTOR HQ COMMS",
    family: "batch",
    familyIdx: 3,
    colorHex: FAMILY_COLORS[3],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[3]) + 0.45, z: LANE_Z[3] },
  },
];

const VAULT_GROUND_Y = sampleTerrainHeight(0, 0);

export const VAULT_META: VaultMeta = {
  id: "vault",
  label: "Comms Hub · WAL Data Centre",
  shortLabel: "COMMS HUB · WAL DATA CENTRE",
  colorHex: PALETTE.cyan,
  position: { x: 0, y: VAULT_GROUND_Y + 0.85, z: 0 },
  deckY: VAULT_GROUND_Y + 4.2,
};

const RELAY_X = 12.2;
const RELAY_Z: readonly [number, number, number, number] = [-12.0, -4.0, 4.0, 12.0];

/** Fixed ground anchor positions for all 4 Relay pads (zero drifting/orbiting). */
export const POD_ANCHORS: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like] = [
  { x: RELAY_X, y: sampleTerrainHeight(RELAY_X, RELAY_Z[0]), z: RELAY_Z[0] },
  { x: RELAY_X, y: sampleTerrainHeight(RELAY_X, RELAY_Z[1]), z: RELAY_Z[1] },
  { x: RELAY_X, y: sampleTerrainHeight(RELAY_X, RELAY_Z[2]), z: RELAY_Z[2] },
  { x: RELAY_X, y: sampleTerrainHeight(RELAY_X, RELAY_Z[3]), z: RELAY_Z[3] },
];

export const RELAY_PODS: readonly RelayPodMeta[] = [
  {
    id: "pod-0",
    index: 0,
    name: "RELAY 1 · LOGISTICS",
    shortName: "RELAY 1",
    queue: "sim.payments",
    workerAlias: "worker-alpha",
    colorHex: FAMILY_COLORS[0],
    anchorX: RELAY_X,
    anchorZ: RELAY_Z[0],
    baseAngle: Math.atan2(RELAY_Z[0], RELAY_X),
    orbitRadius: Math.hypot(RELAY_X, RELAY_Z[0]),
    baseY: POD_ANCHORS[0].y + 0.36,
  },
  {
    id: "pod-1",
    index: 1,
    name: "RELAY 2 · DEPOTS",
    shortName: "RELAY 2",
    queue: "sim.orders",
    workerAlias: "worker-beta",
    colorHex: FAMILY_COLORS[1],
    anchorX: RELAY_X,
    anchorZ: RELAY_Z[1],
    baseAngle: Math.atan2(RELAY_Z[1], RELAY_X),
    orbitRadius: Math.hypot(RELAY_X, RELAY_Z[1]),
    baseY: POD_ANCHORS[1].y + 0.36,
  },
  {
    id: "pod-2",
    index: 2,
    name: "RELAY 3 · CAS",
    shortName: "RELAY 3",
    queue: "sim.docs",
    workerAlias: "worker-charlie",
    colorHex: FAMILY_COLORS[2],
    anchorX: RELAY_X,
    anchorZ: RELAY_Z[2],
    baseAngle: Math.atan2(RELAY_Z[2], RELAY_X),
    orbitRadius: Math.hypot(RELAY_X, RELAY_Z[2]),
    baseY: POD_ANCHORS[2].y + 0.36,
  },
  {
    id: "pod-3",
    index: 3,
    name: "RELAY 4 · SECTOR",
    shortName: "RELAY 4",
    queue: "sim.batch.parent",
    workerAlias: "worker-delta",
    colorHex: FAMILY_COLORS[3],
    anchorX: RELAY_X,
    anchorZ: RELAY_Z[3],
    baseAngle: Math.atan2(RELAY_Z[3], RELAY_X),
    orbitRadius: Math.hypot(RELAY_X, RELAY_Z[3]),
    baseY: POD_ANCHORS[3].y + 0.36,
  },
];

export const CONSUMERS: readonly ConsumerMeta[] = [
  {
    id: "consumer-0",
    index: 0,
    label: "Logistics Data Centre",
    shortLabel: "LOGISTICS DATA CENTRE",
    kind: "logistics",
    colorHex: FAMILY_COLORS[0],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[0]) + 0.45, z: LANE_Z[0] },
  },
  {
    id: "consumer-1",
    index: 1,
    label: "Supply Data Centre",
    shortLabel: "SUPPLY DATA CENTRE",
    kind: "depots",
    colorHex: FAMILY_COLORS[1],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[1]) + 0.45, z: LANE_Z[1] },
  },
  {
    id: "consumer-2",
    index: 2,
    label: "CAS Command Centre",
    shortLabel: "CAS COMMAND CENTRE",
    kind: "airfield",
    colorHex: FAMILY_COLORS[2],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[2]) + 0.45, z: LANE_Z[2] },
  },
  {
    id: "consumer-3",
    index: 3,
    label: "Sector Data Centre",
    shortLabel: "SECTOR DATA CENTRE",
    kind: "bus",
    colorHex: FAMILY_COLORS[3],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[3]) + 0.45, z: LANE_Z[3] },
  },
];

// 8 Logistics Base columns (live-scaling from snapshot.bank_accounts[0..7]).
export const LOGISTICS_BASE_POSITIONS: readonly Vec3Like[] = Array.from({ length: 8 }, (_, i) => {
  const x = CONSUMER_X + 0.6;
  const z = LANE_Z[0] - 4.025 + i * 1.15;
  return { x, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[0]) + 0.42, z };
});

// 6 Ammo & Supply Depot racks (3×2 grid, live-stacked from sku_available/reserved/shipped).
export const DEPOT_RACK_POSITIONS: readonly Vec3Like[] = Array.from({ length: 6 }, (_, i) => {
  const col = i % 3;
  const row = Math.floor(i / 3);
  const x = CONSUMER_X - 1.6 + row * 3.4;
  const z = LANE_Z[1] - 2.6 + col * 2.6;
  return { x, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[1]) + 0.42, z };
});

/**
 * Returns the fixed ground-anchored world position of Relay Node `podIdx`.
 * Anchored firmly to `POD_ANCHORS[podIdx]` (zero drifting/orbiting) so Hop-2 and
 * Hop-3 ground fiber conduits always meet cleanly under the exact center of the pad.
 * Writes directly into `out` to avoid per-frame allocations.
 */
export function getPodWorldPosition(podIdx: number, _elapsedSec: number, out: Vec3Like): Vec3Like {
  const safeIdx = ((podIdx | 0) % 4 + 4) % 4;
  const anchor = POD_ANCHORS[safeIdx];
  const meta = RELAY_PODS[safeIdx];
  out.x = anchor.x;
  out.z = anchor.z;
  out.y = meta.baseY;
  return out;
}

export function normalizeFamilyIndex(raw: string): 0 | 1 | 2 | 3 {
  const lower = raw.toLowerCase();
  if (lower.includes("order") || lower.includes("supply") || lower.includes("armour")) return 1;
  if (lower.includes("doc") || lower.includes("cas") || lower.includes("ocr")) return 2;
  if (lower.includes("batch") || lower.includes("etl") || lower.includes("sector")) return 3;
  return 0;
}

export function resolvePodIndexForQueue(queue: string): 0 | 1 | 2 | 3 {
  const lower = queue.toLowerCase();
  if (lower.includes("order")) return 1;
  if (lower.includes("doc")) return 2;
  if (lower.includes("batch")) return 3;
  return 0;
}

export function resolveConsumerForTarget(targetLabel: string, fallbackFamilyIdx: number): 0 | 1 | 2 | 3 {
  const upper = targetLabel.toUpperCase();
  if (upper.startsWith("HQ-BASE") || upper.includes("CLEARING")) return 0;
  if (upper.startsWith("DEPOT") || upper.includes("CARD")) return 1;
  if (upper.includes("OCR") || upper.includes("INDEX")) return 2;
  if (upper.includes("ETL") || upper.includes("SECTOR") || upper.includes("BATCH")) return 3;
  return (((fallbackFamilyIdx | 0) % 4) + 4) % 4 as 0 | 1 | 2 | 3;
}

export function resolveLandmarkTarget(serviceId: string | null): HighlightTarget | null {
  if (!serviceId) return null;
  const key = serviceId.trim().toLowerCase();
  if (!key) return null;

  if (
    key === "hub" ||
    key === "vault" ||
    key === "command-vault" ||
    key === "store" ||
    key === "sqlite" ||
    key === "postgres" ||
    key === "wal"
  ) {
    return { kind: "vault" };
  }
  if (key === "producer" || key === "emitters" || key === "frontline") {
    return { kind: "all_emitters" };
  }
  if (key === "consumers" || key === "rear") {
    return { kind: "all_consumers" };
  }
  if (key === "worker-alpha" || key === "relay-alpha" || key === "relay-1" || key === "pod-0" || key === "sim.payments") {
    return { kind: "pod", index: 0 };
  }
  if (key === "worker-beta" || key === "relay-bravo" || key === "relay-2" || key === "pod-1" || key === "sim.orders") {
    return { kind: "pod", index: 1 };
  }
  if (
    key === "worker-charlie" ||
    key === "worker-gamma" ||
    key === "relay-charlie" ||
    key === "relay-3" ||
    key === "pod-2" ||
    key === "sim.docs"
  ) {
    return { kind: "pod", index: 2 };
  }
  if (
    key === "worker-delta" ||
    key === "relay-delta" ||
    key === "relay-4" ||
    key === "pod-3" ||
    key === "sim.batch.parent" ||
    key === "sim.batch.child"
  ) {
    return { kind: "pod", index: 3 };
  }
  if (key === "emitter-0" || key === "recon-alpha") return { kind: "emitter", index: 0 };
  if (key === "emitter-1" || key === "1st-armour") return { kind: "emitter", index: 1 };
  if (key === "emitter-2" || key === "embedded-bravo") return { kind: "emitter", index: 2 };
  if (key === "emitter-3" || key === "sector-hq") return { kind: "emitter", index: 3 };
  if (key === "consumer-0" || key === "logistics" || key === "hq-base" || key === "clearing-net") {
    return { kind: "consumer", index: 0 };
  }
  if (key === "consumer-1" || key === "depots" || key === "depot" || key === "card-net") {
    return { kind: "consumer", index: 1 };
  }
  if (key === "consumer-2" || key === "cas-airfield" || key === "ocr-grid" || key === "index-vault") {
    return { kind: "consumer", index: 2 };
  }
  if (key === "consumer-3" || key === "sector-bus" || key === "etl-cluster") {
    return { kind: "consumer", index: 3 };
  }
  return null;
}

/**
 * Guard used by ResizeObserver and render sizing so collapsed tabs or hidden panels
 * never trigger zero-sized WebGL buffers or NaN aspect ratios.
 */
export function isValidViewportSize(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

export const GROUND_FIBER_OUTBOUND_CLEARANCE = 0.16;
export const GROUND_FIBER_INBOUND_CLEARANCE = 0.11;
export const GROUND_FIBER_LATERAL_OFFSET = 0.42;

/**
 * Computes flat, ground-hugging cubic Bezier control points like Datadog 3D Cloud
 * Map circuit traces. Outbound and inbound lanes both offset to the right of their
 * travel direction (`+0.42 * perp`), guaranteeing clean horizontal separation with
 * zero high-altitude sky arcs.
 */
export function computeArcControlPoints(
  from: Vec3Like,
  to: Vec3Like,
  direction: "outbound" | "inbound",
  laneOffset: number,
  outP1: Vec3Like,
  outP2: Vec3Like,
): void {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const horizDist = Math.hypot(dx, dz);
  const invLen = horizDist > 1e-4 ? 1 / horizDist : 0;
  const perpX = -dz * invLen;
  const perpZ = dx * invLen;

  const isOutbound = direction === "outbound";
  const clearance = isOutbound ? GROUND_FIBER_OUTBOUND_CLEARANCE : GROUND_FIBER_INBOUND_CLEARANCE;
  const lateralBow = GROUND_FIBER_LATERAL_OFFSET + laneOffset;

  outP1.x = from.x + dx * 0.28 + perpX * lateralBow;
  outP1.z = from.z + dz * 0.28 + perpZ * lateralBow;
  outP1.y = sampleTerrainHeight(outP1.x, outP1.z) + clearance;

  outP2.x = from.x + dx * 0.72 + perpX * lateralBow;
  outP2.z = from.z + dz * 0.72 + perpZ * lateralBow;
  outP2.y = sampleTerrainHeight(outP2.x, outP2.z) + clearance;
}

/**
 * Evaluates a sleek flat ground-hugging fiber-optic track draped directly over
 * `sampleTerrainHeight(x, z)` at parameter `t` in `[0, 1]`. Zero allocations.
 */
export function evaluateGroundFiberPoint(
  from: Vec3Like,
  to: Vec3Like,
  direction: "outbound" | "inbound",
  laneOffset: number,
  t: number,
  outP1: Vec3Like,
  outP2: Vec3Like,
  out: Vec3Like,
): Vec3Like {
  computeArcControlPoints(from, to, direction, laneOffset, outP1, outP2);
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const w0 = uu * u;
  const w1 = 3 * uu * t;
  const w2 = 3 * u * tt;
  const w3 = tt * t;
  out.x = w0 * from.x + w1 * outP1.x + w2 * outP2.x + w3 * to.x;
  out.z = w0 * from.z + w1 * outP1.z + w2 * outP2.z + w3 * to.z;
  const clearance =
    direction === "outbound" ? GROUND_FIBER_OUTBOUND_CLEARANCE : GROUND_FIBER_INBOUND_CLEARANCE;
  out.y = sampleTerrainHeight(out.x, out.z) + clearance;
  return out;
}

// ============================================================================
// Pathway kinematics: outage stop-and-queue & staggered lossless recovery
// ============================================================================

export const HOP_EMITTER_TO_HUB = 0;
export const HOP_HUB_TO_RELAY = 1;
export const HOP_RELAY_TO_CONSUMER = 2;
export const HOP_RETURN_ACK = 3;

export const CONDUIT_STATE_ACTIVE = 0;
export const CONDUIT_STATE_DOWN = 1;
export const CONDUIT_STATE_RECOVERING = 2;

export const RELAY_HOLD_STOP_BASE_T = 0.88;
export const RELAY_HOLD_STOP_STEP_T = 0.14;
export const RELAY_HOLD_STOP_MIN_T = 0.16;
export const RELAY_RELEASE_STAGGER_SEC = 0.12;

/**
 * Calm, readable packet speeds (~1.28–1.61 s per leg) so human eyes follow
 * every message traveling Emitter -> Hub -> Relay -> Data Centre effortlessly.
 */
export const PACKET_SPEED_HOP1 = 0.62;
export const PACKET_SPEED_HOP2 = 0.72;
export const PACKET_SPEED_HOP3 = 0.68;
export const PACKET_SPEED_RETURN = 0.78;

export interface PathwayStepOut {
  t: number;
  delaySec: number;
  held: number;
  completed: number;
  resuming: number;
}

export function computeHeldStopT(queueOrder: number): number {
  const safeOrder = queueOrder > 0 ? queueOrder : 0;
  return Math.max(RELAY_HOLD_STOP_MIN_T, RELAY_HOLD_STOP_BASE_T - safeOrder * RELAY_HOLD_STOP_STEP_T);
}

export function computeStaggeredReleaseDelay(queueOrder: number): number {
  const safeOrder = queueOrder > 0 ? queueOrder : 0;
  return safeOrder * RELAY_RELEASE_STAGGER_SEC;
}

export function resolveConduitState(
  relayDown: boolean,
  relayRecovering: boolean,
  hubDown: boolean,
  hubRecovering: boolean,
  consumerDown = false,
  consumerRecovering = false,
): 0 | 1 | 2 {
  if (hubDown || relayDown || consumerDown) return CONDUIT_STATE_DOWN;
  if (hubRecovering || relayRecovering || consumerRecovering) return CONDUIT_STATE_RECOVERING;
  return CONDUIT_STATE_ACTIVE;
}

/**
 * Pure, zero-allocation state stepper shared by `arcs.ts` and `test-scene-math.mjs`.
 * - Hub power cut freezes EVERY packet across all hops without dropping it.
 * - Relay outage stops Hop 2 packets neatly along the upstream pathway in queue order
 *   and freezes Hop 3 packets on the broken conduit.
 * - Endpoint/Data Centre outage stops Hop 3 packets neatly in queue order on Leg 3
 *   right between the Relay and the downed Endpoint (backoff held at Relay).
 * - Hop 1 ingress continues safely to the durable WAL Hub during relay/endpoint outages.
 * - After link restoration, staggered `delaySec` counts down before packets drain in order.
 */
export function advancePathwayPacket(
  t: number,
  speed: number,
  delaySec: number,
  hopKind: number,
  heldFlag: number,
  resumingFlag: number,
  queueOrder: number,
  relayDown: boolean,
  hubDown: boolean,
  dt: number,
  out: PathwayStepOut,
  consumerDown = false,
): void {
  if (hubDown) {
    out.t = t;
    out.delaySec = delaySec;
    out.held = 1;
    out.completed = 0;
    out.resuming = resumingFlag;
    return;
  }

  const hop2Blocked = relayDown && hopKind === HOP_HUB_TO_RELAY;
  const hop3BlockedByRelay = relayDown && hopKind === HOP_RELAY_TO_CONSUMER;
  const hop3BlockedByConsumer = consumerDown && hopKind === HOP_RELAY_TO_CONSUMER;

  if (hop3BlockedByRelay && !hop3BlockedByConsumer) {
    out.t = t;
    out.delaySec = delaySec;
    out.held = 1;
    out.completed = 0;
    out.resuming = resumingFlag;
    return;
  }

  if (hop2Blocked || hop3BlockedByConsumer) {
    if (delaySec > 0) {
      out.t = t;
      out.delaySec = delaySec;
      out.held = 1;
      out.completed = 0;
      out.resuming = resumingFlag;
      return;
    }

    const stopT = computeHeldStopT(queueOrder);
    if (t >= stopT) {
      out.t = t;
      out.delaySec = 0;
      out.held = 1;
      out.completed = 0;
      out.resuming = resumingFlag;
      return;
    }

    const nextT = t + dt * speed;
    if (nextT >= stopT) {
      out.t = stopT;
      out.delaySec = 0;
      out.held = 1;
      out.completed = 0;
      out.resuming = resumingFlag;
      return;
    }

    out.t = nextT;
    out.delaySec = 0;
    out.held = 0;
    out.completed = 0;
    out.resuming = resumingFlag;
    return;
  }

  if (delaySec > 0) {
    const nextDelay = Math.max(0, delaySec - dt);
    out.t = t;
    out.delaySec = nextDelay;
    out.held = heldFlag;
    out.completed = 0;
    out.resuming = resumingFlag;
    return;
  }

  const nextT = t + dt * speed;
  if (nextT >= 1.0) {
    out.t = 1.0;
    out.delaySec = 0;
    out.held = 0;
    out.completed = 1;
    out.resuming = resumingFlag;
    return;
  }

  out.t = nextT;
  out.delaySec = 0;
  out.held = 0;
  out.completed = 0;
  out.resuming = resumingFlag;
}

/**
 * Zero-allocation cubic Bezier evaluation into `out`.
 */
export function evaluateCubicBezier(
  p0: Vec3Like,
  p1: Vec3Like,
  p2: Vec3Like,
  p3: Vec3Like,
  t: number,
  out: Vec3Like,
): Vec3Like {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const w0 = uu * u;
  const w1 = 3 * uu * t;
  const w2 = 3 * u * tt;
  const w3 = tt * t;
  out.x = w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x;
  out.y = w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y;
  out.z = w0 * p0.z + w1 * p1.z + w2 * p2.z + w3 * p3.z;
  return out;
}

export function createRingPool(capacity: number): RingPoolState {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new Error(`Invalid RingPool capacity: ${capacity}`);
  }
  return {
    capacity,
    head: 0,
    overwrites: 0,
    generations: new Int32Array(capacity),
  };
}

/**
 * Allocates the next slot in O(1) without growing memory. When the pool wraps
 * around an occupied slot, the oldest entry is overwritten cleanly.
 */
export function allocateRingSlot(pool: RingPoolState, generation: number): number {
  const slot = pool.head;
  if (pool.generations[slot] !== 0) {
    pool.overwrites += 1;
  }
  pool.generations[slot] = generation;
  pool.head = (slot + 1) % pool.capacity;
  return slot;
}

export function isRingSlotActive(pool: RingPoolState, slot: number, generation: number): boolean {
  if (slot < 0 || slot >= pool.capacity || generation === 0) return false;
  return pool.generations[slot] === generation;
}

export function resetRingPool(pool: RingPoolState): void {
  pool.head = 0;
  pool.overwrites = 0;
  pool.generations.fill(0);
}

/**
 * Generates perimeter azimuth ring and degree-tick line segments draped over
 * the topographic heightmap so no segment or tick is buried underground.
 */
export function buildAzimuthRingPoints(
  outerR = 38.5,
  zScale = 0.72,
  ringSegs = 96,
  clearance = 0.08,
): number[] {
  const segments: number[] = [];
  for (let i = 0; i < ringSegs; i++) {
    const a0 = (i / ringSegs) * Math.PI * 2;
    const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
    const x0 = Math.cos(a0) * outerR;
    const z0 = Math.sin(a0) * outerR * zScale;
    const x1 = Math.cos(a1) * outerR;
    const z1 = Math.sin(a1) * outerR * zScale;
    const y0 = sampleTerrainHeight(x0, z0) + clearance;
    const y1 = sampleTerrainHeight(x1, z1) + clearance;
    segments.push(x0, y0, z0, x1, y1, z1);

    if (i % 4 === 0) {
      const tickLen = i % 12 === 0 ? 1.85 : 0.9;
      const innerR = outerR - tickLen;
      const ix = Math.cos(a0) * innerR;
      const iz = Math.sin(a0) * innerR * zScale;
      const iy = sampleTerrainHeight(ix, iz) + clearance;
      segments.push(x0, y0, z0, ix, iy, iz);
    }
  }
  return segments;
}
