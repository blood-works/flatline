/** Manifest constants, schedule projection, SQLite snapshots, and adapter SQL queries for FL-35. */
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "../../verdicts/history-verdict.ts";
import {
  canonicalDigest,
  deepEqual,
  normalizeValue,
  resolveFixturePath,
  ROOT,
  sha256Hex,
  TABLES,
} from "../cluster-harness.ts";

export const MANIFEST = resolve(ROOT, "verify/evidence/work/FL-35-workload.json");
export const PLAN = parseJsonStrict(readFileSync(MANIFEST, "utf8")) as Record<string, any>;
export const LIMIT = PLAN.sqlite as Record<string, any>;
export const COUNT = Number(PLAN.count);
export const NS = 1_000_000_000n;
export const PROTOCOL: Readonly<Record<string, string>> = {
  schema_version: "2",
  reader_version: "2",
  writer_version: "2",
  active_protocol: "2",
  migration_state: "active",
};

export const OPS_MAINTENANCE_PER_TURN = [2, 2, 8] as const;
export const OPS_FIRST_PROGRESS_S = 15n;
export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireCondition(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : canonical(detail));
  }
}

export function digest(value: unknown): string {
  return canonicalDigest(value);
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function checkPlan(plan: Record<string, any>): void {
  requireCondition(
    plan.recipe === "FL-35/operations-v1" &&
      plan.seed === 0 &&
      plan.count === 64 &&
      plan.definition_version === 1 &&
      toBigInt(plan.lease_ns) === 60n * NS &&
      plan.sqlite.workers === 1 &&
      plan.sqlite.reopens_after_drain === 2,
    "workload mismatch",
  );
  const workerPath = resolveFixturePath(
    "verify/operations/operations.blood.in",
    "scripts/operations.blood.in",
  );
  requireCondition(sha256Hex(readFileSync(workerPath)) === plan.worker_sha256, "worker template drift");
  const trial = plan.trial_proposal as Record<string, any>;
  requireCondition(
    deepEqual(trial.replicas, [1, 3, 6, 1]) && trial.acknowledged_writes_lost === 0,
    "trial safety",
  );
  for (const [field, value] of Object.entries(trial)) {
    if (field !== "replicas" && field !== "acknowledged_writes_lost") {
      requireCondition(
        isJsonInt(value) && toBigInt(value) > 0n,
        `invalid trial limit: ${field}`,
      );
    }
  }
  requireCondition(
    toBigInt(trial.worker_recovery_s) * NS > toBigInt(plan.lease_ns) &&
      toBigInt(trial.max_database_nodes) >= 3n,
    "recovery requires a full lease window and three database nodes",
  );
  const maxReplicas = Math.max(...(trial.replicas as number[]));
  requireCondition(
    maxReplicas <= Number(trial.max_worker_processes_including_overlap) &&
      toBigInt(trial.max_worker_processes_including_overlap) *
        toBigInt(trial.max_connections_per_process) <=
        toBigInt(trial.max_worker_connections),
    "trial connection budget",
  );
}

/** Offline offer specification only. No clocks, workers or network calls. */
export function proposedSchedule(plan: Record<string, any>): Record<string, any> {
  checkPlan(plan);
  const stageS = 30;
  const cadenceS = 5;
  const size = Number(plan.count);
  // Initial backlog is separate from the six arrivals in each stage.
  const stages: Array<Record<string, any>> = [];
  let first = size;
  const replicas = plan.trial_proposal.replicas as number[];
  for (let n = 0; n < replicas.length; n++) {
    const start = n * stageS;
    const arrivals: number[] = [];
    for (let t = start; t < start + stageS; t += cadenceS) {
      arrivals.push(t);
    }
    const stop = first + size * arrivals.length;
    stages.push({
      start_s: start,
      requested_replicas: replicas[n],
      offer_times_s: arrivals,
      first_index: first,
      last_index: stop - 1,
    });
    first = stop;
  }
  const expected: Record<string, { offered: number; parked: number; eligible: number }> = {};
  for (const q of Object.keys(plan.queues)) {
    expected[q] = { offered: 0, parked: 0, eligible: 0 };
  }
  const minor = plan.minor_queue;
  const abandoned = plan.abandoned;
  for (let i = 0; i < first; i++) {
    const q = i % minor.modulus === minor.remainder ? "minor" : "busy";
    const park = i % abandoned.modulus === abandoned.remainder;
    expected[q].offered += 1;
    expected[q].parked += park ? 1 : 0;
    expected[q].eligible += park ? 0 : 1;
  }
  return {
    scope: "proposal only",
    manifest: digest(plan),
    initial_backlog: { first_index: 0, last_index: size - 1 },
    block_size: size,
    stages,
    end_s: stages.length * stageS,
    expected,
  };
}

export function snapshot(folder: string): Record<string, Array<Record<string, any>>> {
  // Only inspect a closed disposable database. Keep the raw biased SQL values.
  const db = new Database(join(folder, "journal.db"), { readonly: true, safeIntegers: true });
  try {
    const integrity = db.query("PRAGMA integrity_check").values();
    requireCondition(integrity.length === 1 && integrity[0][0] === "ok", "integrity");
    const mode = db.query("PRAGMA journal_mode").values();
    requireCondition(mode.length === 1 && mode[0][0] === "wal", "WAL");
    const metaRows = db.query("SELECT key, value FROM schema_meta").values();
    const meta: Record<string, string> = {};
    for (const [k, v] of metaRows) {
      meta[String(k)] = String(v);
    }
    requireCondition(deepEqual(meta, PROTOCOL), "journal protocol");
    const out: Record<string, Array<Record<string, any>>> = {};
    for (const name of TABLES) {
      const rows = db.query(`SELECT * FROM ${name} ORDER BY rowid`).all() as Array<
        Record<string, any>
      >;
      out[name] = rows.map(normalizeValue);
    }
    return out;
  } finally {
    db.close();
  }
}

export function sqliteQueries(): string[] {
  const [defs, src] = ["codec.blood", "tx/intent.blood"].map((f) =>
    readFileSync(join(ROOT, "packages/stores/sqlite", f), "utf8"),
  );
  const colsMatch = /const INTENT_COLS: str =\s*"([^"]+)"/.exec(defs);
  requireCondition(colsMatch, "missing INTENT_COLS");
  const cols = colsMatch[1];
  const markers: Array<[string, string]> = [
    ["claim", "ORDER BY priority DESC, next_attempt_at_ns ASC"],
    ["heartbeat", "UPDATE intents SET lease_expires_at_ns = "],
    ["review", "ORDER BY updated_at_ns ASC, idempotency_key ASC LIMIT"],
    ["lookup", "SELECT $INTENT_COLS FROM intents WHERE idempotency_key = ?"],
  ];
  const floor = -(1n << 63n);
  const stamp = floor + 1_800_000_000_000_000_000n;
  const values: Record<string, Array<string | bigint | number>> = {
    lookup: ["'6:work-2/1/0/4:work'"],
    claim: ["'busy'", stamp, 1],
    review: ["'UnknownOutcome'", "''", "''", "''", "''", floor, floor, "''", 8],
    heartbeat: [stamp, "'1'", stamp, "'6:work-2/1/0/4:work'"],
  };
  const out: string[] = [];
  for (const [op, marker] of markers) {
    const lines = src
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.includes(marker));
    requireCondition(lines.length === 1, `missing marker ${op}`);
    let statement: string = JSON.parse(lines[0].replace(/,$/, "")).replace("$INTENT_COLS", cols);
    const qCount = statement.split("?").length - 1;
    requireCondition(qCount === values[op].length, "SQLite bind drift");
    for (const val of values[op]) {
      statement = statement.replace("?", String(val));
    }
    requireCondition(!statement.includes(";") && !statement.includes("$"), "unexpected adapter statement");
    out.push(statement);
  }
  return out;
}
