#!/usr/bin/env bun
/** Exercise real stores with one SQL fault per affected journal row and process loss. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

import { type FaultRow, passed, requiredFor, verify } from "../verdicts/fault-verdict.ts";
import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  deepEqual,
  normalizeInt,
  normalizeRow,
  runSyncChecked,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";
import { cases as boundaryCases } from "./fault_boundaries.ts";
import { catalogue } from "./fault_catalogue.ts";
import { legacy_collision } from "./fault_collision.ts";
import { interrupted_payment } from "./fault_commit.ts";
import { compensate } from "./fault_compensation.ts";
import { historical_expiry, install_boundary_clock } from "./fault_expiry.ts";
import {
  type HoldFn,
  rehearse,
  type StateRows,
  type TrialLike,
} from "./fault_operations.ts";
import { install_wait_cut, race_cases, wait_registration } from "./fault_race.ts";
import { retry_and_lease } from "./fault_retry.ts";
import { submission } from "./fault_submission.ts";

export const ROOT = resolve(import.meta.dir, "../..");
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

export const STEPS = [
  "create",
  "schedule",
  "send",
  "claim",
  "advance",
  "timers",
  "catchup",
  "take-charge",
  "paid",
  "partial",
  "duplicate",
  "conflict",
  "take-ship",
  "dead",
  "complete",
  "replay",
  "take-ship",
  "sent",
  "converge",
  "duplicate",
  "conflict",
] as const;

export const TICK = 60_000_000_000;
export const CHARGE = "5:batch/1/0/6:charge";
export const SHIP = "5:batch/1/1/4:ship";
export const OLD = "4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4";

const BIT63 = 1n << 63n;
const U64_KEYS = new Set([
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

export type TransformFn = (src: string, legacy: boolean) => string;

export interface BuildOptions {
  wait_cut?: boolean;
  boundary_clock?: boolean;
  transform?: TransformFn | null;
}

export function unpack(rows: AnyRow[]): AnyRow[] {
  // The adapters flip bit 63 on u64 fields. Decode directly from SQL so
  // these expectations are independent of the code that made the write.
  return rows.map((row) => {
    const out: AnyRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (
        (key.endsWith("_ns") || U64_KEYS.has(key)) &&
        (typeof value === "bigint" || typeof value === "number")
      ) {
        out[key] = normalizeInt(BigInt(value) + BIT63);
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

export class Expected {
  /** A small, independent transition table for this one batch. */
  revision = 0;
  state = "0";
  audit: string[] = [];
  signals: Record<string, [string, string]> = {};
  timers: Record<string, [string, number]> = {};
  children: Record<string, string> = {};
  barrier: [number, number, number, boolean] | null = null;
  intents: Record<string, [string, number, number]> = {};

  step(name: string): void {
    switch (name) {
      case "create":
        this.audit.push("Initialized");
        break;
      case "schedule":
        this.timers.cancel = ["Scheduled", TICK];
        break;
      case "send":
      case "resend": {
        const key = name === "send" ? "approval" : "recheck";
        this.signals[key] = ["approved", "Pending"];
        break;
      }
      case "claim": {
        const key = Object.prototype.hasOwnProperty.call(this.signals, "recheck")
          ? "recheck"
          : "approval";
        this.signals[key] = ["approved", "InFlight"];
        break;
      }
      case "ack":
        this.signals.recheck = ["approved", "Processed"];
        break;
      case "advance":
        this.revision = 1;
        this.state = "1";
        this.signals.approval = ["approved", "Processed"];
        this.intents = {
          [CHARGE]: ["Pending", 0, 0],
          [SHIP]: ["Pending", 0, 0],
        };
        this.timers = {
          cancel: ["Cancelled", TICK],
          once: ["Scheduled", TICK],
          cron: ["Scheduled", TICK],
        };
        this.barrier = [0, 0, 0, false];
        this.audit.push("TransitionAccepted");
        break;
      case "timers":
        this.timers.once = ["Fired", TICK];
        this.timers.cron = ["Scheduled", TICK * 2];
        this.signals["timer:4:once/60000000000"] = ["wake", "Pending"];
        this.signals["timer:4:cron/60000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired", "TimerFired");
        break;
      case "catchup":
        this.timers.cron = ["Scheduled", TICK * 3];
        this.signals["timer:4:cron/120000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired");
        break;
      case "take-charge":
      case "take-ship": {
        const key = name === "take-charge" ? CHARGE : SHIP;
        this.intents[key] = ["InFlight", this.intents[key][1] + 1, 0];
        break;
      }
      case "paid":
        this.intents[CHARGE] = ["Succeeded", 1, 0];
        this.signals[`intent:20:${CHARGE}/1/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "partial":
        this.children.charge = "Succeeded";
        this.barrier = [1, 0, 0, false];
        break;
      case "dead":
        this.intents[SHIP] = ["DeadLetter", 1, 2];
        this.signals[`intent:18:${SHIP}/1/11:dead_letter`] = ["activity.dead_letter", "Pending"];
        this.audit.push("ActivityDeadLettered");
        break;
      case "complete":
        this.children.ship = "DeadLettered";
        this.barrier = [1, 1, 1, true];
        this.signals["barrier:4:join/rev/1"] = ["joined", "Pending"];
        this.audit.push("BarrierCompleted");
        break;
      case "replay":
        this.intents[SHIP] = ["Pending", 1, 0];
        this.audit.push("DeadLetterReplayed");
        break;
      case "sent":
        this.intents[SHIP] = ["Succeeded", 2, 0];
        this.signals[`intent:18:${SHIP}/2/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "converge":
        this.children.ship = "Succeeded";
        this.barrier = [2, 0, 2, true];
        this.signals["barrier:4:join/rev/2"] = ["joined", "Pending"];
        this.audit.push("BarrierUpdated");
        break;
      case "migrate":
        this.revision += 1;
        this.audit.push("DefinitionMigrated");
        break;
      case "duplicate":
      case "conflict":
      case "stale":
        break;
      default:
        throw new Error(`unknown expected step: ${name}`);
    }
  }

  verify(rows: StateRows): void {
    const wfs = unpack(rows.workflows);
    assert(wfs.length === 1);
    const workflow = wfs[0];
    assert(
      deepEqual(
        [workflow.workflow_id, workflow.dedupe_key, workflow.revision, workflow.state_json],
        ["batch", "order-1", this.revision, this.state],
      ),
      canonical(workflow),
    );
    assert(rows.queues.length === 0);
    const audit = unpack(rows.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    assert(
      deepEqual(
        audit.map((x) => [x.seq, x.workflow_id, x.kind]),
        this.audit.map((kind, i) => [i + 1, "batch", kind]),
      ),
      canonical(audit),
    );
    const intents = unpack(rows.intents);
    assert(
      deepEqual(
        Object.fromEntries(
          intents.map((x) => [x.idempotency_key, [x.status, x.attempt, x.retry_attempt]]),
        ),
        this.intents,
      ),
      canonical(intents),
    );
    for (const x of intents) {
      assert(
        deepEqual(
          [x.workflow_id, x.workflow_revision, x.payload_json],
          ["batch", 1, '{"amount":12}'],
        ),
        canonical(x),
      );
      assert(
        deepEqual(
          [x.cmd_index, x.activity_name],
          x.idempotency_key === CHARGE ? [0, "charge"] : [1, "ship"],
        ),
        canonical(x),
      );
      assert(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), canonical(x));
      if (x.status === "Succeeded") {
        assert(x.output_json === "42");
      }
    }
    const signals = unpack(rows.signals);
    assert(
      signals.length === Object.keys(this.signals).length &&
        signals.every((x) => x.workflow_id === "batch"),
    );
    assert(
      deepEqual(
        Object.fromEntries(signals.map((x) => [x.signal_id, [x.signal_name, x.status]])),
        this.signals,
      ),
      canonical(signals),
    );
    for (const x of signals) {
      assert(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), canonical(x));
      if (String(x.signal_id).startsWith("intent:")) {
        const payload = parseJsonStrict(String(x.payload_json)) as AnyRow;
        assert(Object.prototype.hasOwnProperty.call(this.intents, String(payload.idempotency_key)));
        assert(payload.payload_json === '{"amount":12}');
        const parts = String(x.signal_id).split("/");
        const attempt = parts[parts.length - 2];
        const origin = parts.slice(0, -2).join("/");
        assert(Number.parseInt(attempt, 10) === payload.attempt);
        const firstColon = origin.indexOf(":");
        const secondColon = origin.indexOf(":", firstColon + 1);
        assert(origin.slice(secondColon + 1) === payload.idempotency_key);
      }
    }
    assert(deepEqual(Object.fromEntries(unpack(rows.timers).map((x) => [x.timer_id, [x.status, x.fire_at_ns]])), this.timers));
    assert(
      deepEqual(
        Object.fromEntries(rows.barrier_children.map((x) => [x.child_workflow_id, x.outcome])),
        this.children,
      ),
    );
    if (this.barrier === null) {
      assert(rows.barriers.length === 0);
    } else {
      const barriers = unpack(rows.barriers);
      assert(barriers.length === 1);
      const barrier = barriers[0];
      assert(
        deepEqual([barrier.parent_workflow_id, barrier.total, barrier.failed], ["batch", 2, 0]),
      );
      assert(deepEqual([barrier.succeeded, barrier.dead_lettered, barrier.revision, Boolean(barrier.completed)], this.barrier), canonical(barrier));
    }
  }
}

export class Trial implements TrialLike {
  folder: string;
  binary: string;
  url: string | null;
  armed = false;
  env: Record<string, string>;

  constructor(folder: string, binary: string, url: string | null = null) {
    this.folder = folder;
    this.binary = binary;
    this.url = url;
    this.env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (k.startsWith("PG") || k.startsWith("FAULT_") || k.startsWith("FLATLINE_")) continue;
      this.env[k] = v;
    }
    if (url) {
      this.env.FLATLINE_PG_URL = url;
    }
  }

  clone(): Trial {
    const copy = new Trial(this.folder, this.binary, this.url);
    copy.armed = this.armed;
    copy.env = { ...this.env };
    return copy;
  }

  psql(statement: string): string {
    assert(this.url !== null);
    const target = new URL(this.url);
    const env: Record<string, string> = {
      ...this.env,
      PGPASSWORD: process.env.PGPASSWORD ?? "",
      PGSSLMODE: "disable",
    };
    return runSyncChecked(
      [
        "psql",
        "-X",
        "-qAtw",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-p",
        String(target.port),
        "-d",
        target.pathname.slice(1),
      ],
      { env, input: statement, timeoutMs: 20_000 },
    ).trim();
  }

  setup(): void {
    this.armed = true;
    let schema = `CREATE TABLE fault_at(n INTEGER NOT NULL);
        INSERT INTO fault_at VALUES(0);
        CREATE TABLE fault_log(w TEXT NOT NULL);
        `;
    if (this.url) {
      schema += `
            CREATE FUNCTION fault_write() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO fault_log VALUES(TG_TABLE_NAME);
                IF (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at) THEN
                    RAISE EXCEPTION 'fault-probe';
                END IF;
                RETURN NEW;
            END;
            $$;
            `;
      for (const table of TABLES) {
        schema += `CREATE TRIGGER cut AFTER INSERT OR UPDATE OR DELETE ON ${table}
                              FOR EACH ROW EXECUTE FUNCTION fault_write();`;
      }
      this.psql(schema);
    } else {
      for (const table of TABLES) {
        for (const op of ["INSERT", "UPDATE", "DELETE"]) {
          schema += `
                    CREATE TRIGGER cut_${table}_${op} AFTER ${op} ON ${table} BEGIN
                        INSERT INTO fault_log VALUES('${table}');
                        SELECT CASE WHEN (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at)
                            THEN RAISE(ABORT,'fault-probe') END;
                    END;`;
        }
      }
      const db = new Database(join(this.folder, "journal.db"), { safeIntegers: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        db.exec(schema);
      } finally {
        db.close();
      }
    }
  }

  state(stop: number | null = null): StateRows {
    const arm = stop === null ? "" : `DELETE FROM fault_log; UPDATE fault_at SET n=${stop};`;
    const tables: readonly string[] = this.armed ? [...TABLES, "fault_log"] : TABLES;
    let rows: StateRows;
    if (this.url) {
      const query = tables
        .map((name) => `'${name}',(SELECT coalesce(json_agg(t), '[]') FROM ${name} t)`)
        .join(",");
      rows = parseJsonStrict(this.psql(`${arm}SELECT json_build_object(${query});`)) as StateRows;
    } else {
      const db = new Database(join(this.folder, "journal.db"), { safeIntegers: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        if (arm) db.exec(arm);
        rows = {};
        for (const name of tables) {
          rows[name] = db
            .query(`SELECT * FROM ${name}`)
            .all()
            .map((r) => normalizeRow(r as Record<string, unknown>));
        }
      } finally {
        db.close();
      }
    }
    for (const table of Object.values(rows)) {
      table.sort((a, b) => {
        const sa = canonical(a);
        const sb = canonical(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
    }
    return rows;
  }

  read(): string {
    const out = runSyncChecked([this.binary], {
      env: { ...this.env, FAULT_STEP: "read" },
      cwd: this.folder,
      timeoutMs: 30_000,
    });
    assert(out.startsWith("READ "), out);
    return out;
  }

  async hold<T>(step: string, fn: HoldFn<T>): Promise<T> {
    // stdout carries a private supervisor marker. The caller never gets a reply.
    const child = new BufferedProcess([this.binary], {
      env: { ...this.env, FAULT_STEP: step },
      cwd: this.folder,
      stdin: "pipe",
    });
    let result: T;
    try {
      const marker = (await child.readLine(30_000)).trim();
      assert(Boolean(marker) && child.isAlive(), `${step}: ${marker}`);
      result = await fn(marker);
    } finally {
      await child.killAndWait(10_000);
    }
    assert(child.signalCode === "SIGKILL", `${step}: ${child.signalCode}`);
    return result;
  }

  async kill(step: string): Promise<string> {
    return await this.hold(step, (marker) => marker);
  }

  remember_approval(rows: StateRows, key: string): void {
    // Simulate a caller that lost its reply. Read only persisted evidence.
    const claims = unpack(rows.signals).filter((r) => r.signal_id === key);
    assert(claims.length === 1);
    const claim = claims[0];
    assert(claim.status === "InFlight");
    this.env.FAULT_APPROVAL = canonical(claim);
  }

  async reopen_twice(step: string): Promise<StateRows> {
    const first = this.read();
    const after = this.state();
    assert(first === this.read() && deepEqual(after, this.state()), `${step}: second reopen`);
    return after;
  }

  async run(legacy: string | null = null): Promise<Record<string, unknown>> {
    const expected = new Expected();
    let steps: readonly string[] = STEPS;
    if (legacy) {
      // Resume a partially completed 0.1.0 batch, including a stale
      // approval, two overdue timers and a failed child awaiting replay.
      await this.historical(legacy, expected);
      steps = [
        "migrate",
        "stale",
        "claim",
        "ack",
        "timers",
        "catchup",
        "duplicate",
        "conflict",
        "complete",
        "replay",
        "take-ship",
        "sent",
        "converge",
        "conflict",
      ];
    } else {
      this.read();
    }
    this.setup();
    let previous = this.state();
    const cuts: Record<string, number> = {};
    let kills = 0;
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      let reached = false;
      for (let stop = 1; stop < 40; stop++) {
        const before = this.state(stop);
        assert(deepEqual(before, previous), step);
        const marker = await this.kill(step);
        kills += 1;
        const after = await this.reopen_twice(step);
        if (marker.startsWith("BACKEND")) {
          // bsqlite 0.0.28 reports RAISE(ABORT) as a generic constraint.
          // The successful run must observe exactly this many writes.
          assert(
            this.url ? marker.includes("fault-probe") : marker === "BACKEND Error.Constraint",
            marker,
          );
          assert(deepEqual(before, after), `${step} stop=${stop} partial write: ${canonical(after)}`);
          continue;
        }
        if (step === "conflict" || step === "stale") {
          assert(marker.startsWith("INVALID ") && deepEqual(before, after), `${step}: ${marker}`);
        } else {
          assert(marker === "COMMIT", `${step}: ${marker}`);
        }
        if (step === "claim") {
          this.remember_approval(after, legacy ? "recheck" : "approval");
        }
        if (step === "duplicate") {
          assert(deepEqual(before, after), `${step} stop=${stop}`);
        }
        assert(after.fault_log.length === stop - 1, `${step} stop=${stop} log=${after.fault_log.length}`);
        assert((stop === 1) === (step === "conflict" || step === "stale" || step === "duplicate"));
        expected.step(step);
        expected.verify(after);
        cuts[`${index}-${step}`] = stop - 1;
        after.fault_log = [];
        previous = after;
        reached = true;
        break;
      }
      if (!reached) {
        throw new Error(`${step} never reached commit`);
      }
    }
    const injected = Object.values(cuts).reduce((acc, n) => acc + n, 0);
    return { injected, kills, reopens: 2 * kills, cuts };
  }

  async historical(legacy: string, expected: Expected): Promise<void> {
    const current = this.binary;
    this.binary = legacy;
    let before: StateRows = {};
    for (const step of [
      "create",
      "schedule",
      "send",
      "claim",
      "advance",
      "resend",
      "claim",
      "take-charge",
      "paid",
      "partial",
      "take-ship",
      "dead",
    ]) {
      assert((await this.kill(step)) === "COMMIT", step);
      expected.step(step);
      before = await this.reopen_twice(step);
      expected.verify(before);
      if (step === "claim" && !Object.prototype.hasOwnProperty.call(expected.signals, "recheck")) {
        this.remember_approval(before, "approval");
      }
    }
    const after = await this.import_journal(current, before);
    expected.verify(after);
    this.remember_approval(after, "recheck");
    const stale = parseJsonStrict(this.env.FAULT_APPROVAL) as AnyRow;
    assert(stale.claim_generation === 0 && stale.claimed_at_ns === 0);
  }

  async import_journal(current: string, before: StateRows): Promise<StateRows> {
    this.binary = current;
    // The legacy process is gone and these databases have no other clients.
    this.env.FAULT_UPGRADE = "isolated";
    this.read();
    delete this.env.FAULT_UPGRADE;
    const after = await this.reopen_twice("upgrade");
    assert(after.workflows[0].definition_version === 0);
    for (const table of TABLES) {
      // Preserve all pre-existing fields. A schema upgrade may add columns.
      const oldRows = before[table];
      const fields = oldRows.length > 0 ? Object.keys(oldRows[0]) : [];
      const newRows = after[table]
        .map((r) => {
          const subset: AnyRow = {};
          for (const k of fields) subset[k] = r[k];
          return subset;
        })
        .sort((a, b) => {
          const sa = canonical(a);
          const sb = canonical(b);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        });
      assert(deepEqual(oldRows, newRows), table);
    }
    return after;
  }
}

export function build(folder: string, legacy = false, opts: BuildOptions = {}): string {
  const wait_cut = opts.wait_cut ?? false;
  const boundary_clock = opts.boundary_clock ?? false;
  const transform = opts.transform ?? null;
  const name = legacy
    ? "old"
    : wait_cut
      ? "wait-cut"
      : boundary_clock
        ? "boundary-clock"
        : "candidate";
  const dest = join(folder, name);
  mkdirSync(dest, { recursive: true });
  let demo: string;
  if (legacy) {
    const archive = Bun.spawnSync(
      [
        "git",
        "archive",
        OLD,
        "workspace.blood",
        "package.lock",
        "state",
        "workflow",
        "patterns",
        "stores",
        "runner",
        "ops",
        "examples",
        "bench",
        "sim-core",
        "sim-wasm",
        "sim",
      ],
      { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
    );
    if (archive.exitCode !== 0) {
      throw new Error(`git archive failed: ${archive.stderr.toString()}`);
    }
    runSyncChecked(["tar", "-xf", "-"], { cwd: dest, input: archive.stdout });
    demo = join(dest, "examples/demo");
  } else {
    for (const file of ["workspace.blood", "package.lock", "blood-lint.json"]) {
      copyFileSync(join(ROOT, file), join(dest, file));
    }
    for (const dir of [
      "packages",
      "apps/demo",
      "apps/cli",
      "apps/bench",
      "apps/dev-cli",
      "apps/sim",
    ]) {
      cpSync(join(ROOT, dir), join(dest, dir), { recursive: true });
    }
    demo = join(dest, "apps/demo");
  }
  // Only the special cut writer has an extra pause in its scratch adapters.
  // Use the unmodified adapters for takeover, controls and every other test.
  if (wait_cut) {
    for (const backend of ["pg", "sqlite"]) {
      install_wait_cut(join(dest, "packages/stores", backend, "store.blood"));
    }
  }
  renameSync(demo, join(dest, "unused-demo"));
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(dest, "unused-demo/package.blood"), join(demo, "package.blood"));
  const fixture = resolve(import.meta.dir, "fault_writer.blood.in");
  let src = readFileSync(fixture, "utf8");
  if (transform !== null) {
    src = transform(src, legacy);
  }
  if (legacy) {
    src = src.replaceAll(', std.sys.Env.var("FAULT_UPGRADE").is_some()', "");
    src = src.replaceAll("ack_signal: .Some(approval)", "ack_signal_id: .Some(approval.signal_id)");
    const start = src.indexOf("        // Candidate operations");
    const end = src.indexOf(
      '        _ => fail flatline.workflow.StoreError.InvalidState { detail: "unknown fault step" }',
      start,
    );
    assert(start !== -1 && end !== -1);
    src = src.slice(0, start) + src.slice(end);
  }
  writeFileSync(join(demo, "main.blood"), src);
  if (boundary_clock) {
    install_boundary_clock(dest, demo);
  }
  if (!legacy) {
    copyFileSync(resolve(import.meta.dir, "fault_race.blood.in"), join(demo, "race.blood"));
  }
  copyFileSync(resolve(import.meta.dir, "fault_saga.blood.in"), join(demo, "recovery.blood"));
  const machine = readFileSync(join(ROOT, "packages/stores/conformance/suites/faults/fault_order.blood"), "utf8");
  writeFileSync(
    join(demo, "order.blood"),
    machine.replace("namespace flatline.store.conformance", "namespace flatline.example.demo"),
  );
  const checkRes = Bun.spawnSync(
    ["blood", "--frozen", "--json", "check", relative(dest, join(demo, "main.blood"))],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  const report = parseJsonStrict(checkRes.stdout.toString()) as AnyRow;
  if (checkRes.exitCode !== 0) {
    throw new Error(canonical(report.diagnostics ?? report));
  }
  assert(
    report.ok && Array.isArray(report.diagnostics) && report.diagnostics.length === 0,
    canonical(report.diagnostics),
  );
  const binary = join(dest, "writer");
  runSyncChecked(["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary], {
    cwd: dest,
  });
  const sha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
  console.log(
    JSON.stringify({
      legacy,
      wait_cut,
      boundary_clock,
      evaluated: report.evaluated,
      sha256,
    }),
  );
  return binary;
}

interface CliArgs {
  pg_port: number | null;
  boundaries: boolean;
  release: boolean;
  restore: boolean;
  historical: boolean;
}

function parseFaultArgs(argv: string[]): CliArgs {
  let pgPort: number | null = null;
  let boundaries = false;
  let release = false;
  let restoreFlag = false;
  let historical = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/faults/fault_transactions.ts [--pg-port PORT] [--boundaries] [--release] [--restore] [--historical]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) {
        console.error("error: --pg-port must be an integer");
        process.exit(2);
      }
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--boundaries") {
      boundaries = true;
    } else if (arg === "--release") {
      release = true;
    } else if (arg === "--restore") {
      restoreFlag = true;
    } else if (arg === "--historical") {
      historical = true;
    } else {
      console.error(`error: unknown argument ${arg}`);
      process.exit(2);
    }
  }
  if (pgPort !== null && !(pgPort >= 1 && pgPort <= 65535)) {
    console.error("error: --pg-port must be in 1..65535");
    process.exit(2);
  }
  if (release && !(pgPort !== null && historical && restoreFlag && boundaries)) {
    console.error("error: --release requires --pg-port, --historical, --restore and --boundaries");
    process.exit(2);
  }
  return { pg_port: pgPort, boundaries, release, restore: restoreFlag, historical };
}

type OptPgFn<T> = (url: string | null) => Promise<T>;

async function withOptionalPostgres<T>(
  port: number | null,
  fn: OptPgFn<T>,
): Promise<T> {
  if (port !== null) {
    return await withPostgres(port, (url) => fn(url));
  }
  return await fn(null);
}

export async function main(): Promise<void> {
  const args = parseFaultArgs(process.argv.slice(2));
  const requested = requiredFor(
    args.pg_port !== null,
    args.historical,
    args.boundaries,
    args.restore,
  );
  const observed: FaultRow[] = [];
  const ports: Array<number | null> = args.pg_port !== null ? [null, args.pg_port] : [null];

  await withTempDir(async (folder) => {
    const candidate = build(folder);
    const baselines: Array<string | null> = [null];
    if (args.historical) {
      baselines.push(build(folder, true));
    }
    for (const legacy of baselines) {
      for (const port of ports) {
        await withTempDir(async (work) => {
          await withOptionalPostgres(port, async (url) => {
            const trial = new Trial(work, candidate, url);
            if (url && Math.floor(Number.parseInt(trial.psql("SHOW server_version_num"), 10) / 10000) !== 16) {
              throw new Error("The live fault matrix requires PostgreSQL 16");
            }
            const metrics = await trial.run(legacy);
            passed(observed, url, "journal", legacy ? "historical" : "candidate", metrics);
          });
        }, folder);
      }
    }

    if (args.historical) {
      const legacyBin = baselines[1]!;
      const clock = build(folder, false, { boundary_clock: true });
      for (const port of ports) {
        await withTempDir(async (work) => {
          await withOptionalPostgres(port, async (url) => {
            const metrics = await retry_and_lease(new Trial(work, candidate, url), unpack, legacyBin);
            passed(observed, url, "retry-and-lease", "historical", metrics);
          });
        }, folder);
        await withTempDir(async (work) => {
          await withOptionalPostgres(port, async (url) => {
            const metrics = await historical_expiry(
              new Trial(work, candidate, url),
              unpack,
              legacyBin,
              clock,
              CHARGE,
            );
            passed(observed, url, "lease_boundary", "historical", metrics);
          });
        }, folder);
        for (const status of ["Pending", "Processed"] as const) {
          await withTempDir(async (original) => {
            await withTempDir(async (copy) => {
              await withOptionalPostgres(port, async (oldUrl) => {
                await withOptionalPostgres(port, async (newUrl) => {
                  const metrics = await legacy_collision(
                    new Trial(original, legacyBin, oldUrl),
                    new Trial(copy, candidate, newUrl),
                    unpack,
                    status,
                    CHARGE,
                  );
                  passed(observed, newUrl, "legacy_collision", status, metrics);
                });
              });
            }, folder);
          }, folder);
        }
        for (const cancel of [false, true]) {
          await withTempDir(async (original) => {
            await withTempDir(async (copy) => {
              await withOptionalPostgres(port, async (oldUrl) => {
                await withOptionalPostgres(port, async (newUrl) => {
                  const metrics = await submission(
                    new Trial(original, candidate, oldUrl),
                    new Trial(copy, candidate, newUrl),
                    unpack,
                    legacyBin,
                    CHARGE,
                    cancel,
                  );
                  passed(observed, newUrl, "submission", cancel ? "cancelled" : "partial", metrics);
                });
              });
            }, folder);
          }, folder);
        }
      }
    }

    if (args.boundaries) {
      const cut_writer = build(folder, false, { wait_cut: true });
      for (const port of ports) {
        for (const caseName of ["aborted", "race", "lost"] as const) {
          await withTempDir(async (work) => {
            await withOptionalPostgres(port, async (url) => {
              await interrupted_payment(
                new Trial(work, candidate, url),
                unpack,
                caseName,
                cut_writer,
              );
              passed(observed, url, "payment_commit", caseName);
            });
          }, folder);
        }
        for (const caseName of [
          "before",
          "during",
          "after",
          "cut-pending",
          "cut-arrival",
        ] as const) {
          await withTempDir(async (work) => {
            await withOptionalPostgres(port, async (url) => {
              await wait_registration(
                new Trial(work, candidate, url),
                unpack,
                caseName,
                cut_writer,
              );
              passed(observed, url, "wait_registration", caseName);
            });
          }, folder);
        }
        for (const [checkFn, caseValue] of [...boundaryCases(), ...race_cases()]) {
          await withTempDir(async (work) => {
            await withOptionalPostgres(port, async (url) => {
              await checkFn(new Trial(work, candidate, url), unpack, caseValue);
              passed(observed, url, checkFn.name, caseValue);
            });
          }, folder);
        }
        for (const legacy of baselines) {
          await withTempDir(async (work) => {
            await withOptionalPostgres(port, async (url) => {
              await catalogue(new Trial(work, candidate, url), unpack, legacy);
              passed(observed, url, "catalogue", legacy ? "historical" : "candidate");
            });
          }, folder);
        }
        const orders: Array<readonly [string, string | null]> = [
          ["success", null],
          ["failed", null],
          ["uncertain", null],
          ["one-step", null],
        ];
        if (args.historical) {
          orders.push(["legacy", baselines[1]!]);
        }
        for (const [caseName, legacy] of orders) {
          await withTempDir(async (work) => {
            await withOptionalPostgres(port, async (url) => {
              await compensate(new Trial(work, candidate, url), unpack, caseName, legacy);
              passed(observed, url, "compensation", caseName);
            });
          }, folder);
        }
      }
    }

    if (args.restore) {
      for (const port of ports) {
        for (const tick of [1, 11]) {
          await withTempDir(async (original) => {
            await withTempDir(async (restored) => {
              await withOptionalPostgres(port, async (oldUrl) => {
                await withOptionalPostgres(port, async (newUrl) => {
                  const counts = await rehearse(
                    new Trial(original, candidate, oldUrl),
                    new Trial(restored, candidate, newUrl),
                    unpack,
                    tick,
                  );
                  passed(observed, newUrl, "restore", tick, counts);
                });
              });
            }, folder);
          }, folder);
        }
      }
    }

    verify(observed, requested, args.release);
    console.log(JSON.stringify({ release: args.release, passed: observed.length }));
  });
}

if (import.meta.main) {
  await main();
}
