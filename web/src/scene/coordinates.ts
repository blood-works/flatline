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
  readonly queue: string;
  readonly workerAlias: string;
  readonly colorHex: number;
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
    label: "Recon Team Alpha",
    shortLabel: "RECON ALPHA",
    family: "payment",
    familyIdx: 0,
    colorHex: FAMILY_COLORS[0],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[0]) + 0.45, z: LANE_Z[0] },
  },
  {
    id: "emitter-1",
    index: 1,
    label: "1st Armour Div",
    shortLabel: "1ST ARMOUR",
    family: "order",
    familyIdx: 1,
    colorHex: FAMILY_COLORS[1],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[1]) + 0.45, z: LANE_Z[1] },
  },
  {
    id: "emitter-2",
    index: 2,
    label: "Embedded Team Bravo",
    shortLabel: "BRAVO TEAM",
    family: "doc",
    familyIdx: 2,
    colorHex: FAMILY_COLORS[2],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[2]) + 0.45, z: LANE_Z[2] },
  },
  {
    id: "emitter-3",
    index: 3,
    label: "Sector HQ",
    shortLabel: "SECTOR HQ",
    family: "batch",
    familyIdx: 3,
    colorHex: FAMILY_COLORS[3],
    position: { x: EMITTER_X, y: sampleTerrainHeight(EMITTER_X, LANE_Z[3]) + 0.45, z: LANE_Z[3] },
  },
];

const VAULT_GROUND_Y = sampleTerrainHeight(0, 0);

export const VAULT_META: VaultMeta = {
  id: "vault",
  label: "Command Vault · WAL",
  shortLabel: "COMMAND VAULT",
  colorHex: PALETTE.cyan,
  position: { x: 0, y: VAULT_GROUND_Y + 0.85, z: 0 },
  deckY: VAULT_GROUND_Y + 4.2,
};

export const RELAY_PODS: readonly RelayPodMeta[] = [
  {
    id: "pod-0",
    index: 0,
    name: "RELAY-ALPHA",
    queue: "sim.payments",
    workerAlias: "worker-alpha",
    colorHex: FAMILY_COLORS[0],
    baseAngle: -Math.PI * 0.72,
    orbitRadius: 9.4,
    baseY: 2.85,
  },
  {
    id: "pod-1",
    index: 1,
    name: "RELAY-BRAVO",
    queue: "sim.orders",
    workerAlias: "worker-beta",
    colorHex: FAMILY_COLORS[1],
    baseAngle: -Math.PI * 0.28,
    orbitRadius: 9.4,
    baseY: 2.85,
  },
  {
    id: "pod-2",
    index: 2,
    name: "RELAY-CHARLIE",
    queue: "sim.docs",
    workerAlias: "worker-charlie",
    colorHex: FAMILY_COLORS[2],
    baseAngle: Math.PI * 0.28,
    orbitRadius: 9.4,
    baseY: 2.85,
  },
  {
    id: "pod-3",
    index: 3,
    name: "RELAY-DELTA",
    queue: "sim.batch.parent",
    workerAlias: "worker-delta",
    colorHex: FAMILY_COLORS[3],
    baseAngle: Math.PI * 0.72,
    orbitRadius: 9.4,
    baseY: 2.85,
  },
];

export const CONSUMERS: readonly ConsumerMeta[] = [
  {
    id: "consumer-0",
    index: 0,
    label: "Logistics Bases",
    shortLabel: "LOGISTICS · 800K",
    kind: "logistics",
    colorHex: FAMILY_COLORS[0],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[0]) + 0.45, z: LANE_Z[0] },
  },
  {
    id: "consumer-1",
    index: 1,
    label: "Supply & Ammo Depots",
    shortLabel: "DEPOTS · 240",
    kind: "depots",
    colorHex: FAMILY_COLORS[1],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[1]) + 0.45, z: LANE_Z[1] },
  },
  {
    id: "consumer-2",
    index: 2,
    label: "CAS Airfield & HQ",
    shortLabel: "CAS AIRFIELD",
    kind: "airfield",
    colorHex: FAMILY_COLORS[2],
    position: { x: CONSUMER_X, y: sampleTerrainHeight(CONSUMER_X, LANE_Z[2]) + 0.45, z: LANE_Z[2] },
  },
  {
    id: "consumer-3",
    index: 3,
    label: "Joint Sector Cmd Bus",
    shortLabel: "SECTOR BUS",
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
 * Computes the deterministic world position of an orbiting Field Relay Pod at elapsed time `tSec`.
 * Writes directly into `out` to avoid per-frame allocations.
 */
export function getPodWorldPosition(podIdx: number, elapsedSec: number, out: Vec3Like): Vec3Like {
  const safeIdx = ((podIdx | 0) % 4 + 4) % 4;
  const meta = RELAY_PODS[safeIdx];
  const angle = meta.baseAngle + elapsedSec * 0.045;
  out.x = Math.cos(angle) * meta.orbitRadius;
  out.z = Math.sin(angle) * meta.orbitRadius;
  out.y = meta.baseY + Math.sin(elapsedSec * 1.35 + safeIdx * 1.57) * 0.14;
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
  if (key === "worker-alpha" || key === "relay-alpha" || key === "pod-0" || key === "sim.payments") {
    return { kind: "pod", index: 0 };
  }
  if (key === "worker-beta" || key === "relay-bravo" || key === "pod-1" || key === "sim.orders") {
    return { kind: "pod", index: 1 };
  }
  if (
    key === "worker-charlie" ||
    key === "worker-gamma" ||
    key === "relay-charlie" ||
    key === "pod-2" ||
    key === "sim.docs"
  ) {
    return { kind: "pod", index: 2 };
  }
  if (
    key === "worker-delta" ||
    key === "relay-delta" ||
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

/**
 * Computes cubic Bezier control points enforcing strict vertical separation
 * between outbound high-altitude request corridors and lower inbound return rails.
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

  const baseMaxY = Math.max(from.y, to.y);
  const isOutbound = direction === "outbound";
  const lift1 = isOutbound ? 6.4 + horizDist * 0.14 : 1.7 + horizDist * 0.045;
  const lift2 = isOutbound ? 5.9 + horizDist * 0.14 : 1.7 + horizDist * 0.045;
  const lateralBow = (isOutbound ? 1.1 : -1.1) + laneOffset;

  outP1.x = from.x + dx * 0.32 + perpX * lateralBow;
  outP1.y = baseMaxY + lift1;
  outP1.z = from.z + dz * 0.32 + perpZ * lateralBow;

  outP2.x = from.x + dx * 0.68 + perpX * lateralBow * 0.7;
  outP2.y = baseMaxY + lift2;
  outP2.z = from.z + dz * 0.68 + perpZ * lateralBow * 0.7;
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
