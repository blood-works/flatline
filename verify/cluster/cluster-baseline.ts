#!/usr/bin/env bun
/** FL-35 offline comparison. Run only the file SQLite branch of the P1 worker. */
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  canonicalDigest,
  deepEqual,
  normalizeInt,
  normalizeValue,
  prettyCanonical,
  resolveFixturePath,
  ROOT,
  sha256Hex,
  TABLES,
  unpack,
} from "./cluster-harness.ts";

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

const OPS_MAINTENANCE_PER_TURN = [2, 2, 8] as const;
const OPS_FIRST_PROGRESS_S = 15n;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireCondition(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : canonical(detail));
  }
}

export function digest(value: unknown): string {
  return canonicalDigest(value);
}

function round2(value: number): number {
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

function sqliteQueries(): string[] {
  const [defs, src] = ["codec.blood", "tx/intent.blood"].map((f) => readFileSync(join(ROOT, "packages/stores/sqlite", f), "utf8"));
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

function buildOperationsWorker(folder: string): [string, string] {
  for (const item of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, item), join(folder, item));
  }
  for (const pkg of ["packages", "apps/cli", "apps/dev-cli", "apps/bench", "apps/sim"]) {
    cpSync(join(ROOT, pkg), join(folder, pkg), { recursive: true });
  }
  const demo = join(folder, "apps/demo");
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(ROOT, "apps/demo/package.blood"), join(demo, "package.blood"));

  const sql = sqliteQueries();
  const planHelperPath = resolveFixturePath(
    "verify/operations/operations_plan.blood.in",
    "scripts/operations_plan.blood.in",
  );
  const helper = readFileSync(planHelperPath, "utf8").replace("/*QUERIES*/", JSON.stringify(sql));
  writeFileSync(join(folder, "packages/stores/sqlite/operations_plan.blood"), helper);

  const writerPath = resolveFixturePath(
    "verify/faults/fault_writer.blood.in",
    "scripts/fault_writer.blood.in",
  );
  const driver = readFileSync(writerPath, "utf8");
  let main = driver.slice(driver.indexOf("pub fn main()"));
  const marker = '        if std.sys.Env.var("FLATLINE_PG_URL")';
  requireCondition(main.split(marker).length - 1 === 1, "changed driver");
  main = main.replace(
    marker,
    `        if std.sys.Env.var("OPS_PLAN").is_some() {
            let info = flatline.store.sqlite.explain_operations()?
            std.sys.Stdio.write_out(std.bytes.of_str(info))?
            return
        }
${marker}`,
  );
  const opsBloodPath = resolveFixturePath(
    "verify/operations/operations.blood.in",
    "scripts/operations.blood.in",
  );
  writeFileSync(join(demo, "main.blood"), `${readFileSync(opsBloodPath, "utf8")}\n${main}`);

  const check = Bun.spawnSync(["blood", "--frozen", "--json", "check"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
  });
  requireCondition(check.exitCode === 0, `blood check failed: ${check.stderr.toString()}`);
  const report = JSON.parse(check.stdout.toString("utf8"));
  requireCondition(report.head === report.evaluated && report.ok, "stale compiler result");
  const lint = Bun.spawnSync(["blood", "--frozen", "lint", "apps/demo/main.blood"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
  });
  requireCondition(lint.exitCode === 0, `blood lint failed: ${lint.stderr.toString()}`);
  const binary = join(folder, "ops");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: folder, stdout: "pipe", stderr: "pipe" },
  );
  requireCondition(built.exitCode === 0, `blood build failed: ${built.stderr.toString()}`);
  return [binary, report.evaluated];
}

function sqliteReaderVersion(): string {
  const db = new Database(":memory:");
  try {
    return String((db.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
  } finally {
    db.close();
  }
}

export function capture(): Record<string, any> {
  checkPlan(PLAN);
  const source = mkdtempSync(join(tmpdir(), "fl35-src-"));
  const work = mkdtempSync(join(tmpdir(), "fl35-work-"));
  try {
    const [binary, evaluated] = buildOperationsWorker(source);
    const bloodVer = Bun.spawnSync(["blood", "--version"], { stdout: "pipe" })
      .stdout.toString("utf8")
      .trim();
    const info = {
      evaluated,
      binary_sha256: sha256Hex(readFileSync(binary)),
      blood: bloodVer,
      bun: Bun.version,
      sqlite_reader: sqliteReaderVersion(),
      platform: `${platform()}-${release()}-${arch()}`,
    };
    const runs: Array<Record<string, any>> = [];
    const origin = process.hrtime.bigint();
    let before!: Record<string, Array<Record<string, any>>>;
    let after!: Record<string, Array<Record<string, any>>>;
    for (const phase of ["seed", "drain", "reopen-1", "reopen-2"] as const) {
      const owner = randomUUID();
      const seed = phase === "seed";
      // Allowlist only the local fixture control. Never inherit a URL or fault switch.
      const env: Record<string, string> = seed ? { OPS_COUNT: String(COUNT) } : { OPS_WORKER: owner };
      const start = process.hrtime.bigint();
      const timeoutMs = Number(LIMIT[seed ? "seed_timeout_s" : "worker_timeout_s"]) * 1000;
      const proc = Bun.spawnSync([binary], {
        cwd: work,
        env,
        stdin: Buffer.from(seed ? "" : "!", "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        timeout: timeoutMs,
      });
      requireCondition(
        proc.exitCode === 0,
        `${phase}: worker failed (${proc.exitCode}): ${proc.stderr.toString()}`,
      );
      const elapsed = process.hrtime.bigint() - start;
      const rawOut = proc.stdout.toString("utf8");
      const lines = rawOut.length === 0 ? [] : rawOut.split(/\r?\n/).filter((l) => l.length > 0);
      requireCondition(
        seed ? lines.length === 0 : lines[0] === "READY",
        `${phase}: worker protocol`,
      );
      let size = 0;
      for (const name of readdirSync(work)) {
        if (name.startsWith("journal.db")) {
          size += statSync(join(work, name)).size;
        }
      }
      const state = snapshot(work);
      runs.push({
        phase,
        owner,
        start_ns: normalizeInt(start - origin),
        elapsed_ns: normalizeInt(elapsed),
        bytes: size,
        journal: digest(state),
        samples: lines.slice(1).map((line) => parseJsonStrict(line)),
      });
      if (seed) before = state;
      else if (phase === "drain") after = state;
    }
    return { manifest: digest(PLAN), build: info, runs, before, after };
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

function indexTable(
  state: Record<string, Array<Record<string, any>>>,
  table: string,
  field: string,
): Map<string, Record<string, any>> {
  const rows = unpack(state[table]);
  const keyed = new Map<string, Record<string, any>>();
  for (const row of rows) {
    const key = String(row[field]);
    requireCondition(!keyed.has(key), `duplicate ${table} ${field}: ${key}`);
    keyed.set(key, row);
  }
  return keyed;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (isJsonInt(a) && isJsonInt(b)) {
    return toBigInt(a) === toBigInt(b);
  }
  return a === b;
}

function checkFields(row: Record<string, any>, expected: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(expected)) {
    requireCondition(
      valuesEqual(row[field], value),
      `${row.workflow_id} ${field}: got ${String(row[field])}, expected ${String(value)}`,
    );
  }
}

function countStrings(items: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    out[item] = (out[item] ?? 0) + 1;
  }
  return out;
}

export function verifyOperations(
  state: Record<string, Array<Record<string, any>>>,
  samples: ReadonlyArray<Record<string, any>>,
  n: number,
): Record<string, Record<string, number>> {
  const history = new Map<string, Record<string, number>>();
  for (const row of state.audit_log) {
    const wf = String(row.workflow_id);
    let counts = history.get(wf);
    if (!counts) {
      counts = {};
      history.set(wf, counts);
    }
    const kind = String(row.kind);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  const jobs = new Map<string, Record<string, any>>();
  for (const r of unpack(state.intents)) {
    jobs.set(String(r.workflow_id), r);
  }
  requireCondition(
    jobs.size === state.intents.length &&
      state.intents.length === state.workflows.length &&
      state.workflows.length === n,
    "job count",
  );
  const expectedSamples: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const wf = `work-${i}`;
    const row = jobs.get(wf);
    requireCondition(row !== undefined, `missing job ${wf}`);
    const abandoned = i % 4 === 0;
    const key = `${wf.length}:${wf}/1/0/4:work`;
    const status = abandoned ? "UnknownOutcome" : "Succeeded";
    requireCondition(
      row.idempotency_key === key &&
        row.status === status &&
        valuesEqual(row.attempt, abandoned ? 1 : 2) &&
        valuesEqual(row.retry_attempt, abandoned ? 0 : 1) &&
        row.output_json === (abandoned ? "" : String(i)) &&
        !row.lease_owner,
      `intent mismatch for ${wf}`,
    );
    const events: Record<string, number> = {
      Initialized: 1,
      TransitionAccepted: 1,
      TimerFired: 1,
    };
    if (abandoned) {
      events.LeaseRecovered = 1;
    } else {
      events.ActivityCompleted = 1;
      events.ActivityRetryScheduled = 1;
      events.ActivityHeartbeated = 1;
      const q = i % 8 === 1 ? "minor" : "busy";
      const k = `${key}\0${q}`;
      expectedSamples[k] = (expectedSamples[k] ?? 0) + 1;
    }
    requireCondition(deepEqual(history.get(wf) ?? {}, events), `audit mismatch for ${wf}`);
  }

  const observedSamples: Record<string, number> = {};
  for (const s of samples) {
    if (s.key) {
      const k = `${s.key}\0${s.queue}`;
      observedSamples[k] = (observedSamples[k] ?? 0) + 1;
    }
  }
  requireCondition(deepEqual(observedSamples, expectedSamples), "duplicated or missing work");

  requireCondition(
    deepEqual(
      countStrings(state.timers.map((r) => String(r.status))),
      { Fired: n },
    ),
    "timer loss",
  );
  requireCondition(
    deepEqual(
      countStrings(state.signals.map((r) => String(r.status))),
      { InFlight: 1, Processed: 3 * n - 1 },
    ),
    "signal loss",
  );
  const brokenList = state.signals.filter((r) => r.status === "InFlight");
  requireCondition(brokenList.length === 1, "malformed signal consumed");
  const broken = brokenList[0];
  const malformedSamples = samples.filter((s) => s.malformed).map((s) => s.malformed);
  requireCondition(
    broken.payload_json === "{broken" &&
      broken.signal_id === "input-0" &&
      deepEqual(malformedSamples, ["input-0"]),
    "malformed signal consumed",
  );

  const maintKeys = ["recovered", "fired", "delivered"] as const;
  const maintTotals = [Math.floor(n / 4), n, 3 * n - 1];
  for (let idx = 0; idx < maintKeys.length; idx++) {
    const key = maintKeys[idx];
    const total = maintTotals[idx];
    const limit = OPS_MAINTENANCE_PER_TURN[idx];
    let sum = 0;
    let max = 0;
    for (const s of samples) {
      const v = Number(s[key]);
      sum += v;
      if (v > max) max = v;
    }
    requireCondition(sum === total && max <= limit, key);
  }

  const progress: Record<string, Record<string, number>> = {};
  for (const queue of ["busy", "minor"] as const) {
    const rows = samples.filter((s) => s.key && s.queue === queue);
    requireCondition(rows.length > 0, queue);
    let first = toBigInt(rows[0].finished_ns);
    let maxAge = toBigInt(rows[0].oldest_ns);
    for (const r of rows) {
      const f = toBigInt(r.finished_ns);
      const a = toBigInt(r.oldest_ns);
      if (f < first) first = f;
      if (a > maxAge) maxAge = a;
    }
    requireCondition(first < OPS_FIRST_PROGRESS_S * NS, queue);
    progress[queue] = {
      count: rows.length,
      first_ms: round2(Number(first) / 1e6),
      max_age_ms: round2(Number(maxAge) / 1e6),
    };
  }
  return progress;
}

/** Derive identities from the offer sequence, including notifications with identical totals. */
export function checkJournal(
  state: Record<string, Array<Record<string, any>>>,
  owner: string | null = null,
): [Record<string, Record<string, number>>, string[]] {
  const drained = owner !== null;
  const workflows = indexTable(state, "workflows", "workflow_id");
  const jobs = indexTable(state, "intents", "workflow_id");
  const timers = indexTable(state, "timers", "workflow_id");
  const signals = indexTable(state, "signals", "signal_id");
  const audit = new Map<string, Array<Record<string, any>>>();
  for (const row of unpack(state.audit_log)) {
    const wf = String(row.workflow_id);
    let list = audit.get(wf);
    if (!list) {
      list = [];
      audit.set(wf, list);
    }
    list.push(row);
  }
  requireCondition(
    state.barriers.length === 0 &&
      state.barrier_children.length === 0 &&
      state.queues.length === 0,
    "extra state",
  );
  const totals: Record<string, { offered: number; committed: number; completed: number; parked: number }> = {};
  for (const q of Object.keys(PLAN.queues)) {
    totals[q] = { offered: 0, committed: 0, completed: 0, parked: 0 };
  }
  const parked: string[] = [];

  function notification(
    sid: string,
    wf: string,
    name: string,
    payload: string | Record<string, any>,
    malformed = false,
  ): void {
    requireCondition(signals.has(sid), `${wf}: missing notification ${sid}`);
    const row = signals.get(sid)!;
    signals.delete(sid);
    const claimed = drained && malformed;
    const done = drained && !malformed;
    checkFields(row, {
      workflow_id: wf,
      signal_name: name,
      claim_generation: drained ? 1 : 0,
      status: done ? "Processed" : claimed ? "InFlight" : "Pending",
      lease_owner: claimed ? owner! : "",
      processed_by: done ? owner! : "",
    });
    if (typeof payload === "object" && payload !== null) {
      requireCondition(
        digest(parseJsonStrict(row.payload_json)) === digest(payload),
        `${sid}: outbox payload`,
      );
    } else {
      checkFields(row, { payload_json: payload });
    }
    if (drained) {
      requireCondition(
        0n < toBigInt(row.created_at_ns) &&
          toBigInt(row.created_at_ns) <= toBigInt(row.claimed_at_ns),
        `${sid}: claim time`,
      );
    } else {
      checkFields(row, { claimed_at_ns: 0 });
    }
    if (done) {
      requireCondition(
        toBigInt(row.claimed_at_ns) <= toBigInt(row.processed_at_ns) &&
          toBigInt(row.processed_at_ns) < toBigInt(row.claimed_at_ns) + toBigInt(PLAN.lease_ns),
        `${sid}: acknowledgement`,
      );
    } else {
      checkFields(row, { processed_at_ns: 0 });
    }
    checkFields(row, {
      lease_expires_at_ns: claimed ? toBigInt(row.claimed_at_ns) + toBigInt(PLAN.lease_ns) : 0n,
    });
  }

  for (let i = 0; i < COUNT; i++) {
    const wf = `work-${i}`;
    const key = `${wf.length}:${wf}/1/0/4:work`;
    const minor = PLAN.minor_queue;
    const expired = PLAN.abandoned;
    const queue = i % minor.modulus === minor.remainder ? "minor" : "busy";
    const abandoned = i % expired.modulus === expired.remainder;
    const completed = drained && !abandoned;
    const attempt = 1 + (completed ? 1 : 0);
    const status = drained
      ? abandoned
        ? "UnknownOutcome"
        : "Succeeded"
      : abandoned
        ? "InFlight"
        : "Pending";
    requireCondition(
      workflows.has(wf) && jobs.has(wf) && timers.has(wf) && audit.has(wf),
      `${wf}: incomplete workflow`,
    );
    const flow = workflows.get(wf)!;
    workflows.delete(wf);
    checkFields(flow, {
      revision: 1,
      schema_version: 1,
      definition_version: PLAN.definition_version,
      closure: "Open",
      state_json: "0",
      workflow_type: "fixture",
    });
    const job = jobs.get(wf)!;
    jobs.delete(wf);
    checkFields(job, {
      idempotency_key: key,
      workflow_revision: 1,
      cmd_index: 0,
      queue,
      activity_name: "work",
      payload_json: String(i),
      status,
      attempt,
      priority: 0,
      retry_profile_json: "",
      progress_json: completed ? "1" : "",
      retry_attempt: abandoned ? 0 : 1,
      output_json: completed ? String(i) : "",
      lease_owner: abandoned && !drained ? "abandoned" : "",
    });
    checkFields(job, {
      lease_expires_at_ns: abandoned && !drained ? toBigInt(job.updated_at_ns) + 1n : 0n,
    });
    totals[job.queue].offered += 1;
    totals[job.queue].committed += 1;
    totals[job.queue].completed += job.status === "Succeeded" ? 1 : 0;
    totals[job.queue].parked += job.status === "UnknownOutcome" ? 1 : 0;

    const timer = timers.get(wf)!;
    timers.delete(wf);
    const tid = `deadline-${i}`;
    const due = flow.created_at_ns;
    checkFields(timer, {
      timer_id: tid,
      kind: "OneShot",
      event_name: "wake",
      fire_at_ns: due,
      status: drained ? "Fired" : "Scheduled",
      payload_json: "",
    });
    const malformed = i === PLAN.malformed_input;
    notification(`input-${i}`, wf, "input", malformed ? "{broken" : String(i), malformed);

    const events = [...audit.get(wf)!].sort((a, b) =>
      toBigInt(a.seq) < toBigInt(b.seq) ? -1 : toBigInt(a.seq) > toBigInt(b.seq) ? 1 : 0,
    );
    audit.delete(wf);
    const kinds = ["Initialized", "TransitionAccepted"];
    if (!abandoned) {
      kinds.push("ActivityRetryScheduled");
      requireCondition(events.length >= 3, `${wf}: missing retry audit`);
      checkFields(job, { next_attempt_at_ns: toBigInt(events[2].at_ns) + 1n });
      if (drained) {
        requireCondition(
          toBigInt(job.updated_at_ns) >= toBigInt(job.next_attempt_at_ns),
          `${wf}: early retry`,
        );
      }
    } else {
      checkFields(job, { next_attempt_at_ns: 0 });
    }
    if (drained) {
      if (abandoned) {
        parked.push(key);
        kinds.push("LeaseRecovered");
      } else {
        kinds.push("ActivityHeartbeated", "ActivityCompleted");
      }
      kinds.push("TimerFired");
      notification(`timer:${tid.length}:${tid}/${String(due)}`, wf, "wake", "");
      const tag = abandoned ? "unknown_outcome" : "succeeded";
      const payload: Record<string, any> = { ...job, retry_profile: null };
      delete payload.retry_profile_json;
      notification(
        `intent:${key.length}:${key}/${attempt}/${tag.length}:${tag}`,
        wf,
        `activity.${tag}`,
        payload,
      );
    }
    requireCondition(
      deepEqual(
        countStrings(events.map((r) => String(r.kind))),
        countStrings(kinds),
      ),
      `${wf}: audit membership`,
    );
    requireCondition(
      deepEqual(
        events.filter((r) => r.kind !== "TimerFired").map((r) => r.kind),
        kinds.filter((k) => k !== "TimerFired"),
      ),
      `${wf}: audit order`,
    );
    for (let idx = 0; idx < events.length; idx++) {
      const seq = idx + 1;
      const event = events[idx];
      const keyed =
        String(event.kind).startsWith("Activity") || event.kind === "LeaseRecovered";
      checkFields(event, {
        seq,
        revision: seq > 1 ? 1 : 0,
        idempotency_key: keyed ? key : "",
      });
      if (event.kind === "TimerFired") {
        checkFields(event, {
          event_name: "wake",
          detail: `${tid}@${String(due)}`,
          at_ns: timer.updated_at_ns,
        });
        requireCondition(toBigInt(event.at_ns) >= toBigInt(due), `${wf}: early timer`);
      }
      if (event.kind === "LeaseRecovered") {
        checkFields(event, { at_ns: job.updated_at_ns });
      }
    }
  }
  requireCondition(
    workflows.size === 0 &&
      jobs.size === 0 &&
      timers.size === 0 &&
      signals.size === 0 &&
      audit.size === 0,
    "unexpected journal rows",
  );
  return [totals, parked];
}

export function verify(evidence: Record<string, any>): Record<string, any> {
  checkPlan(PLAN);
  requireCondition(evidence.manifest === digest(PLAN), "manifest drift");
  const info = evidence.build as Record<string, any>;
  requireCondition(
    typeof info.blood === "string" &&
      info.blood.startsWith("blood 0.0.28 ") &&
      Boolean(info.python || info.bun) &&
      Boolean(info.sqlite_reader) &&
      Boolean(info.platform) &&
      typeof info.evaluated === "string" &&
      /^[0-9a-f]{64}$/.test(info.evaluated) &&
      typeof info.binary_sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(info.binary_sha256),
    "build identity",
  );
  const runs = evidence.runs as Array<Record<string, any>>;
  requireCondition(
    deepEqual(
      runs.map((r) => r.phase),
      ["seed", "drain", "reopen-1", "reopen-2"],
    ),
    "phase order",
  );
  const owners = new Set(runs.map((r) => String(r.owner).toLowerCase()));
  requireCondition(
    owners.size === runs.length && [...owners].every((o) => UUID_V4_RE.test(o)),
    "reused process identity",
  );
  const [seed, drain, ...reopens] = runs;
  const { before, after } = evidence;
  let end = 0n;
  const initial = digest(before);
  const settled = digest(after);
  for (const run of runs) {
    const timeout = toBigInt(LIMIT[run === seed ? "seed_timeout_s" : "worker_timeout_s"]);
    const startNs = toBigInt(run.start_ns);
    const elapsedNs = toBigInt(run.elapsed_ns);
    requireCondition(startNs >= end, "overlapping workers");
    requireCondition(0n < elapsedNs && elapsedNs < timeout * NS, `${run.phase}: deadline`);
    end = startNs + elapsedNs;
    requireCondition(
      0n < toBigInt(run.bytes) && toBigInt(run.bytes) <= toBigInt(LIMIT.journal_limit_bytes),
      `${run.phase}: journal size`,
    );
    requireCondition(
      run.journal === (run === seed ? initial : settled),
      `${run.phase}: journal changed`,
    );
  }
  requireCondition(
    end - toBigInt(drain.start_ns) < toBigInt(PLAN.lease_ns),
    "reopen outside malformed input lease",
  );
  requireCondition((seed.samples as unknown[]).length === 0, "seed output");
  checkJournal(before);
  const [totals, parked] = checkJournal(after, drain.owner);
  requireCondition(deepEqual(totals, PLAN.queues), "queue accounting");
  requireCondition(deepEqual(before.workflows, after.workflows), "changed workflow");
  for (const [table, key] of [
    ["intents", "idempotency_key"],
    ["signals", "signal_id"],
    ["timers", "timer_id"],
  ] as const) {
    const current = indexTable(after, table, key);
    for (const [identity, row] of indexTable(before, table, key).entries()) {
      requireCondition(
        current.has(identity) &&
          toBigInt(row.created_at_ns) === toBigInt(current.get(identity)!.created_at_ns),
        `${identity}: replaced`,
      );
      if (table === "intents" && row.status === "InFlight") {
        requireCondition(
          toBigInt(current.get(identity)!.updated_at_ns) >= toBigInt(row.lease_expires_at_ns),
          `${identity}: recovery before expiry`,
        );
      }
    }
  }
  requireCondition(
    deepEqual(after.audit_log.slice(0, before.audit_log.length), before.audit_log),
    "prior audit changed",
  );
  for (const run of [drain, ...reopens]) {
    const polls = run.samples as Array<Record<string, any>>;
    requireCondition(
      polls.length >= 2 && (run === drain || polls.length === 2),
      "idle poll count",
    );
    for (let turn = 0; turn < polls.length; turn++) {
      const s = polls[turn];
      requireCondition(s.queue === (turn % 2 ? "minor" : "busy"), "poll order");
      for (const k of ["recovered", "fired", "delivered", "finished_ns", "oldest_ns"] as const) {
        requireCondition(isJsonInt(s[k]) && toBigInt(s[k]) >= 0n, "poll values");
      }
      if (turn >= polls.length - 2) {
        requireCondition(
          !s.key && !s.recovered && !s.fired && !s.delivered && !s.malformed,
          "unexpected idle work",
        );
      }
    }
  }
  const samples = drain.samples as Array<Record<string, any>>;
  const progress = verifyOperations(after, samples, COUNT);
  for (const [queue, metrics] of Object.entries(progress)) {
    const times = samples
      .filter((s) => s.queue === queue && s.key)
      .map((s) => toBigInt(s.finished_ns));
    requireCondition(
      0n < times[0] && times[0] < toBigInt(LIMIT.first_progress_s) * NS,
      `${queue}: first progress`,
    );
    const gaps: bigint[] = [];
    for (let i = 1; i < times.length; i++) {
      gaps.push(times[i] - times[i - 1]);
    }
    const maxGapLimit = toBigInt(LIMIT.max_progress_gap_s) * NS;
    requireCondition(
      gaps.every((g) => 0n <= g && g < maxGapLimit) &&
        times[times.length - 1] <= toBigInt(drain.elapsed_ns),
      `${queue}: progress gap`,
    );
    let maxGap = 0n;
    for (const g of gaps) {
      if (g > maxGap) maxGap = g;
    }
    metrics.max_gap_ms = round2(Number(maxGap) / 1e6);
    metrics.last_ms = round2(Number(times[times.length - 1]) / 1e6);
  }
  // A single worker's monotonic clock spans both queues. Audit wall times
  // have different sampling points and cannot substitute for these readings.
  const finishes = samples.filter((s) => s.key).map((s) => toBigInt(s.finished_ns));
  for (let i = 1; i < finishes.length; i++) {
    requireCondition(finishes[i - 1] <= finishes[i], "completion clock regressed");
  }
  return {
    scope: "offline file SQLite only",
    manifest: evidence.manifest,
    build: evidence.build,
    phases: runs.map((r) => {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(r)) {
        if (k !== "samples") out[k] = v;
      }
      return out;
    }),
    queues: totals,
    progress,
    unknown_outcome: parked,
    signals: countStrings(after.signals.map((s: Record<string, any>) => String(s.status))),
    timers: after.timers.length,
    audit_rows: after.audit_log.length,
    evidence_sha256: digest(evidence),
  };
}

export function loadCaptureFile(filePath: string): Record<string, any> {
  const bytes = readFileSync(filePath);
  const text = filePath.endsWith(".gz")
    ? gunzipSync(bytes).toString("utf8")
    : bytes.toString("utf8");
  return parseJsonStrict(text) as Record<string, any>;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let schedule = false;
  let savePath: string | null = null;
  let checkPath: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--schedule") {
      schedule = true;
    } else if (arg === "--save") {
      savePath = args[++i] ?? null;
      if (!savePath) {
        console.error("error: --save requires a path");
        process.exit(2);
      }
    } else if (arg === "--check") {
      checkPath = args[++i] ?? null;
      if (!checkPath) {
        console.error("error: --check requires a path");
        process.exit(2);
      }
    } else if (arg === "-h" || arg === "--help") {
      console.log("usage: cluster-baseline.ts [--schedule | --save PATH | --check PATH]");
      process.exit(0);
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  const modes = [schedule, savePath !== null, checkPath !== null].filter(Boolean).length;
  if (modes > 1) {
    console.error("error: --schedule, --save, and --check are mutually exclusive");
    process.exit(2);
  }
  try {
    if (schedule) {
      console.log(prettyCanonical(proposedSchedule(PLAN), 2));
      process.exit(0);
    }
    const rec = checkPath ? loadCaptureFile(checkPath) : capture();
    if (savePath) {
      writeFileSync(savePath, canonical(rec), { flag: "wx" });
    }
    console.log(prettyCanonical(verify(rec), 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
