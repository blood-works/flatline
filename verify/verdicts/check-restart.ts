#!/usr/bin/env bun
/** Check a full local operations trial before adding it to the evidence log. */
import { readFileSync } from "node:fs";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "./history-verdict.ts";

export const LIMITS = {
  startup_s: 30,
  drain_s: 45,
  first_progress_s: 15,
  worker_rss_kib: 131072,
  connections_per_worker: 1,
  maintenance_per_turn: [2, 2, 8],
} as const;

const SLOTS = new Set(
  (["sqlite", "pg"] as const).flatMap((s) =>
    (
      [
        [1, false],
        [8, false],
        [32, false],
        [8, true],
      ] as const
    ).map(([w, interrupted]) => JSON.stringify([s, w, interrupted])),
  ),
);

function requireCondition(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(detail);
}

function truthyPython(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

function toNum(v: unknown): number {
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "number") return v;
  throw new Error(`Expected numeric value, got ${typeof v}`);
}

export function verify(report: Array<Record<string, any>>): void {
  requireCondition(report.length >= 2, "selection");
  const [metadata, ...runs] = report;
  requireCondition(
    canonical(metadata.limits) === canonical(LIMITS) &&
      typeof metadata.compiler === "string" &&
      metadata.compiler.startsWith("blood 0.0.28 "),
    "environment",
  );
  for (const field of ["evaluated", "sha256"] as const) {
    requireCondition(
      typeof metadata[field] === "string" && /^[a-f0-9]{64}$/.test(metadata[field]),
      field,
    );
  }
  const observedSlots = new Set(
    runs.map((r) => JSON.stringify([r.store, r.workers, r.interrupted])),
  );
  requireCondition(
    runs.length === SLOTS.size &&
      observedSlots.size === SLOTS.size &&
      [...observedSlots].every((s) => SLOTS.has(s)),
    "selection",
  );
  const size: number = runs[0].size;
  requireCondition(size === 64 || size === 128 || size === 256, "backlog");

  for (const r of runs) {
    const n: number = r.workers;
    requireCondition(r.size === size && toNum(r.items_per_s) > 0, "inconsistent backlog");
    for (const phase of ["active", "idle"] as const) {
      const sample = r[phase];
      requireCondition(
        sample.sampled_worker_rss_kib > 0 &&
          sample.sampled_worker_rss_kib <= LIMITS.worker_rss_kib * n,
        "memory",
      );
      if (size === 256) {
        requireCondition(
          sample.ready_worker_rss_kib > 0 &&
            sample.ready_worker_rss_kib <= sample.sampled_worker_rss_kib,
          "ready memory",
        );
      }
      requireCondition(
        sample.startup_ms >= 0 && sample.startup_ms < 1000 * LIMITS.startup_s,
        "startup",
      );
      requireCondition(sample.drain_ms > 0 && sample.drain_ms < 1000 * LIMITS.drain_s, "drain");
      requireCondition(
        sample.peak_pg_connections === (r.store === "pg" ? n : 0),
        "connections",
      );
      const plan = r.plans[phase === "active" ? "backlog" : "idle"];
      requireCondition(
        typeof plan.version === "string" &&
          plan.version.startsWith(r.store === "pg" ? "16." : "bsqlite 0.1.0 "),
        "version",
      );
      requireCondition(
        (["claim", "heartbeat", "lookup", "review"] as const).every((k) => truthyPython(plan[k])),
        "plan",
      );
    }

    for (const [queue, expected] of [
      ["busy", Math.floor((5 * size) / 8)],
      ["minor", Math.floor(size / 8)],
    ] as const) {
      const q = r.progress[queue];
      requireCondition(
        q.count === expected && q.first_ms > 0 && q.first_ms < 1000 * LIMITS.first_progress_s,
        queue,
      );
    }

    const latency: Record<string, any> = {
      ...r.latency_ns,
      idle_heartbeat: r.idle_heartbeat_ns,
    };
    for (const phase of ["active", "idle"] as const) {
      // drain() samples both operations every turn and stops after two
      // empty turns per worker. Only one retry can complete per turn.
      const turns = latency[`${phase}_claim`].n;
      const reviews = latency[`${phase}_review`].n;
      requireCondition(
        isJsonInt(turns) && isJsonInt(reviews) && toBigInt(turns) === toBigInt(reviews),
        `${phase} sample pair`,
      );
      const turnsNum = Number(turns);
      if (phase === "active") {
        const completed = r.progress.busy.count + r.progress.minor.count;
        // Each worker begins on busy, alternates queues and ends with
        // one empty poll on each. At most n busy polls are unpaired.
        const minimum = Math.max(completed + 2 * n, 2 * r.progress.busy.count + n);
        requireCondition(minimum <= turnsNum && turnsNum <= 1024 * n, "active turns");
      } else {
        requireCondition(turnsNum === 2 * n, "idle turns");
      }
      for (const op of ["claim", "review", "heartbeat"] as const) {
        const sample = latency[`${phase}_${op}`];
        const p50 = toBigInt(sample.p50);
        const p95 = toBigInt(sample.p95);
        const p99 = toBigInt(sample.p99);
        requireCondition(
          sample.n > 0 && 0n < p50 && p50 <= p95 && p95 <= p99,
          op,
        );
        if (size === 256) {
          requireCondition(toBigInt(sample["p99.9"]) >= p99, "tail latency");
        }
        if (op === "heartbeat") {
          const expectedN = phase === "active" ? Math.floor((3 * size) / 4) : 64;
          requireCondition(sample.n === expectedN, "heartbeat sample");
        }
      }
    }
  }
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

export function main(path: string): void {
  const report = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((line) => parseJsonStrict(line) as Record<string, any>);
  verify(report);

  const stalled = deepClone(report);
  stalled[stalled.length - 1].progress.minor.first_ms = LIMITS.first_progress_s * 1000;
  const controls: Array<[Array<Record<string, any>>, string]> = [
    [report.slice(0, -1), "selection"],
    [stalled, "minor"],
  ];
  for (const phase of ["active", "idle"] as const) {
    const truncated = deepClone(report);
    const samples = truncated[1].latency_ns;
    samples[`${phase}_review`].n = 1;
    controls.push([deepClone(truncated), `${phase} sample pair`]);
    samples[`${phase}_claim`].n = 1;
    controls.push([truncated, `${phase} turns`]);
  }
  for (const [broken, target] of controls) {
    let caught: Error | null = null;
    try {
      verify(broken);
    } catch (error) {
      caught = error instanceof Error ? error : new Error(String(error));
    }
    if (!caught) {
      throw new Error(`Accepted ${target}`);
    }
    if (caught.message !== target) {
      throw caught;
    }
  }
  console.log("Verified eight restart schedules. Missing, stalled and truncated samples rejected.");
}

if (import.meta.main) {
  try {
    const path = process.argv[2];
    if (!path || process.argv.length !== 3) {
      throw new Error("Usage: bun verify/verdicts/check-restart.ts <restart-jsonl>");
    }
    main(path);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
