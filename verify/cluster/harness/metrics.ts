/** Shared deterministic values, hashing, path resolution, and SQLite/PG integer unpacking. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { canonical, toBigInt } from "../../verdicts/history-verdict.ts";

export const ROOT = resolve(import.meta.dir, "../../..");
export const BIAS = 1n << 63n;
export const TICK = 60_000_000_000;
export const CHARGE = "5:batch/1/0/6:charge";
export const SHIP = "5:batch/1/1/4:ship";

export const TABLES = [
  "workflows",
  "intents",
  "signals",
  "audit_log",
  "timers",
  "barriers",
  "barrier_children",
  "queues",
] as const;

export const PROTOCOL_TABLES = [
  "schema_meta",
  "workflows",
  "intents",
  "timers",
  "signals",
  "barriers",
  "barrier_children",
  "queues",
  "audit_log",
] as const;

const UNPACK_FIELDS = new Set([
  "attempt",
  "retry_attempt",
  "seq",
  "revision",
  "workflow_revision",
  "cmd_index",
  "total",
  "succeeded",
  "failed",
  "dead_lettered",
  "claim_generation",
]);

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);

export function normalizeInt(value: bigint): number | bigint {
  if (value >= MIN_SAFE_BIG && value <= MAX_SAFE_BIG) {
    return Number(value);
  }
  return value;
}

export function normalizeValue(value: unknown): any {
  if (typeof value === "bigint") return normalizeInt(value);
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeValue(v);
    }
    return out;
  }
  return value;
}

export function unpack(rows: ReadonlyArray<Record<string, any>>): Array<Record<string, any>> {
  // The adapters flip bit 63 on u64 fields. Decode directly from SQL so
  // expectations are independent of the code that made the write.
  return rows.map((row) => {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key.endsWith("_ns") || UNPACK_FIELDS.has(key)) {
        out[key] = normalizeInt(toBigInt(value) + BIAS);
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

export function sha256Hex(data: string | Uint8Array | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function canonicalDigest(value: unknown): string {
  return sha256Hex(canonical(value));
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** Deterministic sorted-key pretty JSON printer supporting bigint without precision loss. */
export function prettyCanonical(value: unknown, indent = 2, depth = 0): string {
  if (value === null || typeof value !== "object") {
    return canonical(value);
  }
  const pad = " ".repeat(indent * (depth + 1));
  const closePad = " ".repeat(indent * depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => `${pad}${prettyCanonical(item, indent, depth + 1)}`);
    return `[\n${items.join(",\n")}\n${closePad}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length === 0) return "{}";
  const entries = keys.map(
    (k) => `${pad}${canonical(k)}: ${prettyCanonical(obj[k], indent, depth + 1)}`,
  );
  return `{\n${entries.join(",\n")}\n${closePad}}`;
}

export function resolveFixturePath(...candidates: string[]): string {
  for (const rel of candidates) {
    const full = resolve(ROOT, rel);
    if (existsSync(full)) return full;
  }
  throw new Error(`Missing fixture file; checked: ${candidates.join(", ")}`);
}

export function sameFile(a: string, b: string): boolean {
  const sa = statSync(a);
  const sb = statSync(b);
  return sa.dev === sb.dev && sa.ino === sb.ino;
}

/** Ensure parent directory exists before writing a file. */
export function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}
