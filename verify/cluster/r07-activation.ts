#!/usr/bin/env bun
/** FL-39 / R07. Local negative controls and synthetic activation only. */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  buildFaultWriter,
  canonicalDigest,
  dbSnapshot,
  deepEqual,
  Gateway,
  LineChild,
  ROOT,
  sha256Hex,
  sqlExec,
  Trial,
  unpack,
  withPostgres,
  withPrepared,
} from "./cluster-harness.ts";

export { ROOT };
export const FIRST = "5:batch/1/0/6:charge";
export const SECOND = "5:batch/1/1/6:charge";
export const VERSION = "Flatline 0.1.1 / protocol 2";
export const SCOPE = "synthetic-local-only";

function assertCond(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : canonical(detail));
  }
}

function replaceOnce(path: string, oldText: string, newText: string): void {
  const source = readFileSync(path, "utf8");
  assertCond(source.split(oldText).length - 1 === 1, `replaceOnce failed for ${path}: ${oldText}`);
  writeFileSync(path, source.replace(oldText, newText));
}

/** Use the existing isolated fault writer. Never patch the checkout. */
export function writers(folder: string): [string, string, string] {
  const base = buildFaultWriter(folder);
  const source = dirname(base);
  const demo = join(source, "apps/demo");
  assertCond(
    readFileSync(join(demo, "package.blood"), "utf8").includes('version: "0.1.1"'),
    "demo package version mismatch",
  );
  copyFileSync(resolve(import.meta.dir, "r07_worker.blood.in"), join(demo, "activation.blood"));
  const main = join(demo, "main.blood");
  replaceOnce(
    main,
    "        // Candidate operations",
    '        _ if step.starts_with("r07-") => return activation_step(step)?',
  );
  // Diagnostics are fixture instrumentation. Keep the underlying store error.
  replaceOnce(main, '=> "INVALID $detail"', `=> "INVALID ${VERSION} $detail"`);
  for (const backend of ["pg", "sqlite"] as const) {
    const end = `)?\n            defer flatline.store.${backend}.Store.close`;
    const handler = `) catch {
                flatline.workflow.StoreError.InvalidState { detail } => {
                    std.sys.Stdio.eprintln("INVALID ${VERSION} $detail")
                    fail flatline.workflow.StoreError.InvalidState { detail }
                }
                err => fail err
            }`;
    replaceOnce(main, end, handler + end.slice(2));
  }

  function compileWorker(name: string): string {
    const check = Bun.spawnSync(
      [
        "blood",
        "--frozen",
        "--json",
        "check",
        "apps/demo/main.blood",
        "apps/demo/activation.blood",
        "packages/workflow/protocol.blood",
        "packages/stores/pg/protocol.blood",
        "packages/stores/sqlite/protocol.blood",
      ],
      { cwd: source, stdout: "pipe", stderr: "pipe" },
    );
    const report = JSON.parse(check.stdout.toString("utf8"));
    assertCond(
      check.exitCode === 0 && report.ok && (!report.diagnostics || report.diagnostics.length === 0),
      `blood check failed for ${name}: ${JSON.stringify(report)}`,
    );
    const path = join(source, name);
    const built = Bun.spawnSync(
      ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", path],
      { cwd: source, stdout: "pipe", stderr: "pipe" },
    );
    assertCond(built.exitCode === 0, `blood build failed for ${name}: ${built.stderr.toString()}`);
    console.log(
      JSON.stringify({
        scope: SCOPE,
        build: name,
        evaluated: report.evaluated,
        sha256: sha256Hex(readFileSync(path)),
      }),
    );
    return path;
  }

  const old = compileWorker("r07-v2");
  // Deliberately broken control. Startup still checks the marker, later
  // operations wrongly accept 3. Restore each file before building the reader.
  const originals = new Map<string, string>();
  for (const [backend, handle] of [
    ["pg", "conn"],
    ["sqlite", "db"],
  ] as const) {
    const path = join(source, "packages/stores", backend, "protocol.blood");
    originals.set(path, readFileSync(path, "utf8"));
    const line = `    let _ = flatline.workflow.needs_journal_install(read_protocol(mut ${handle})?, false)?`;
    replaceOnce(
      path,
      line,
      `    if read_protocol(mut ${handle})?.active_protocol == "3" { return }\n${line}`,
    );
  }
  const broken = compileWorker("r07-startup-only");
  for (const [path, original] of originals.entries()) {
    writeFileSync(path, original);
  }

  // Experimental reader only. Underlying storage layout remains exactly v2.
  replaceOnce(
    join(source, "packages/workflow/protocol.blood"),
    "    if isolated_v1 &&",
    `    if info == (JournalProtocol {
        schema_version: "2", reader_version: "2", writer_version: "2",
        active_protocol: "3", migration_state: "active"
    }) {
        return false
    }
    if isolated_v1 &&`,
  );
  writeFileSync(main, readFileSync(main, "utf8").replaceAll(VERSION, "R07 synthetic 2+3"));
  return [old, broken, compileWorker("r07-synthetic")];
}

export function activation(trial: Trial, commit: boolean): number {
  // One compare-and-swap plus the first new-format notification. A competing
  // activation must not enqueue a second notification. Never flip back to 2.
  const sql = `
    UPDATE schema_meta SET value='3' WHERE key='active_protocol' AND value='2'
        AND (SELECT count(*) FROM schema_meta WHERE
            (key IN ('schema_version','reader_version','writer_version') AND value='2')
            OR (key='migration_state' AND value='active'))=4
  `;
  const insert = `INSERT INTO signals
        (signal_id,workflow_id,signal_name,payload_json,status,lease_expires_at_ns,created_at_ns,processed_at_ns)
        SELECT 'r07','batch','activate','{"protocol":3}','Pending',
               -9223372036854775808,-9223372036854775807,-9223372036854775808`;
  const end = commit ? "COMMIT" : "ROLLBACK";
  if (trial.url) {
    const out = trial.psql(`BEGIN;
      WITH switched AS (${sql} RETURNING key), sent AS (${insert} FROM switched RETURNING signal_id)
      SELECT count(*) FROM sent; ${end};`);
    return Number.parseInt(out, 10);
  }
  const db = new Database(join(trial.folder, "journal.db"));
  try {
    db.run("BEGIN IMMEDIATE");
    const count = db.query(sql).run().changes;
    if (count > 0) {
      db.run(insert);
    }
    db.run(end);
    return count;
  } finally {
    db.close();
  }
}

export function sessions(trial: Trial): Record<string, string> {
  if (!trial.url) return {};
  return JSON.parse(
    trial.psql(`
      SELECT coalesce(json_object_agg(pid,query_start),'{}') FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend';
    `),
  );
}

export function armUpdateProbe(trial: Trial): void {
  // Detect reaching the first modifying statement, even if it would roll
  // back. The compatible worker must actually trip this before the ack.
  const pending = "EXISTS(SELECT 1 FROM signals WHERE signal_id='r07' AND status='Pending')";
  if (trial.url) {
    trial.psql(`
      CREATE FUNCTION detect_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
          IF ${pending} THEN RAISE EXCEPTION 'r07-write'; END IF;
          RETURN NEW;
      END; $$;
      CREATE TRIGGER detect BEFORE UPDATE ON intents FOR EACH ROW EXECUTE FUNCTION detect_attempt();
    `);
  } else {
    sqlExec(
      join(trial.folder, "journal.db"),
      `CREATE TRIGGER detect BEFORE UPDATE ON intents
       WHEN ${pending} BEGIN SELECT RAISE(ABORT,'r07-write'); END`,
    );
  }
}

async function release(child: LineChild): Promise<string> {
  child.write("1");
  return await child.readMarker();
}

export function digest(snapshot: unknown): string {
  return canonicalDigest(snapshot);
}

export function checkpoint(trial: Trial): Record<string, any> {
  // Compare raw metadata with the independently observed event, even when
  // the dual reader would accept a stale copy of the pre-activation database.
  let meta: Record<string, string>;
  const db = trial.url ?? join(trial.folder, "journal.db");
  if (trial.url) {
    meta = JSON.parse(trial.psql("SELECT json_object_agg(key,value) FROM schema_meta"));
  } else {
    meta = {};
    for (const [k, v] of sqlExec(db, "SELECT key,value FROM schema_meta") as Array<[string, string]>) {
      meta[String(k)] = String(v);
    }
  }
  return {
    meta,
    events: trial.state().signals.map((row) => [row.signal_id, row.payload_json, row.status]),
    journal: digest(dbSnapshot(db)),
  };
}

/** Compare a quiescent copy with the two reference cuts, never authorise writes. */
export function checkBoundary(
  before: Record<string, any>,
  active: Record<string, any>,
  observed: Record<string, any>,
  options: { outcome?: string } = {},
): "v2 intact" | "hold for reconciliation" | "activation retained" {
  const outcome = options.outcome ?? "acknowledged";
  const expected = {
    schema_version: "2",
    reader_version: "2",
    writer_version: "2",
    active_protocol: "2",
    migration_state: "active",
  };
  assertCond(
    deepEqual(before.meta, expected) && deepEqual(before.events, []),
    "invalid rollback point",
  );
  assertCond(
    deepEqual(active.meta, { ...expected, active_protocol: "3" }),
    "incomplete activation",
  );
  assertCond(
    deepEqual(active.events, [["r07", '{"protocol":3}', "Pending"]]),
    "torn activation record",
  );
  for (const row of [before, active]) {
    assertCond(typeof row.journal === "string" && /^[a-f0-9]{64}$/.test(row.journal), "invalid journal digest");
  }
  assertCond(active.journal !== before.journal, "no durable change");
  if (outcome === "aborted") {
    assertCond(deepEqual(observed, before), "aborted activation left a change");
    return "v2 intact";
  }
  if (outcome === "reply lost") {
    // A stale copy can look exactly like a clean abort. Neither copy
    // establishes primary authority or the outcome of external sends.
    assertCond(
      deepEqual(observed, before) || deepEqual(observed, active),
      "unrecognised activation state",
    );
    return "hold for reconciliation";
  }
  assertCond(outcome === "acknowledged", "missing activation outcome");
  assertCond(deepEqual(observed, active), "stale or divergent journal after activation");
  return "activation retained";
}

export function refusal(detail: string): void {
  const expectedPrefix =
    `INVALID ${VERSION} blocked journal JournalProtocol { schema_version: 2, reader_version: 2, ` +
    "writer_version: 2, active_protocol: 3, migration_state: active }. " +
    "Requires schema 2, reader 2, writer 2 and active protocol 2. ";
  assertCond(typeof detail === "string" && detail.startsWith(expectedPrefix), detail);
}

/** Parse ISO-8601 PostgreSQL timestamp with explicit timezone into exact UTC nanoseconds. */
export function queryTime(raw: unknown): bigint {
  if (typeof raw !== "string") {
    throw new Error("invalid PostgreSQL query time");
  }
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2}(?::\d{2})?)?$/.exec(
      raw,
    );
  if (!match) {
    throw new Error("invalid PostgreSQL query time");
  }
  const [, yStr, moStr, dStr, hStr, miStr, sStr, fracStr, tzStr] = match;
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(moStr, 10);
  const day = Number.parseInt(dStr, 10);
  const hour = Number.parseInt(hStr, 10);
  const minute = Number.parseInt(miStr, 10);
  const second = Number.parseInt(sStr, 10);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new Error("invalid PostgreSQL query time");
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error("invalid PostgreSQL query time");
  }
  if (!tzStr) {
    throw new Error("missing PostgreSQL time zone");
  }
  let offsetNs = 0n;
  if (tzStr !== "Z") {
    const sign = tzStr[0] === "-" ? -1n : 1n;
    const parts = tzStr.slice(1).split(":").map((p) => Number.parseInt(p, 10));
    const [tzH, tzM, tzS = 0] = parts;
    if (tzH > 23 || tzM > 59 || tzS > 59) {
      throw new Error("invalid PostgreSQL query time");
    }
    offsetNs = sign * (BigInt(tzH) * 3600n + BigInt(tzM) * 60n + BigInt(tzS)) * 1_000_000_000n;
  }
  const baseNs = BigInt(checkDate.getTime()) * 1_000_000n;
  const fracNs = fracStr ? BigInt(fracStr.padEnd(9, "0")) : 0n;
  return baseNs + fracNs - offsetNs;
}

async function restart(old: Trial, step: string): Promise<[number, string]> {
  const proc = Bun.spawn([old.binary], {
    cwd: old.folder,
    env: { ...old.env, FAULT_STEP: step },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 15_000);
  try {
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    assertCond(code === 1 && out === "", `unexpected restart result: code=${code} out=${out} err=${err}`);
    return [proc.pid, err.split(/\r?\n/)[0]];
  } finally {
    clearTimeout(timer);
  }
}

function intentRow(rows: Record<string, Array<Record<string, any>>>, key: string): Record<string, any> {
  const matches = unpack(rows.intents).filter((r) => r.idempotency_key === key);
  assertCond(matches.length === 1, `expected 1 intent ${key}, got ${matches.length}`);
  return matches[0];
}

export async function exercise(
  folder: string,
  url: string | null,
  oldBinary: string,
  readerBinary: string,
  mutation = false,
): Promise<Record<string, any>> {
  const old = new Trial(folder, oldBinary, url);
  const current = new Trial(folder, readerBinary, url);
  const db = url ?? join(folder, "journal.db");
  let store: string;
  if (url) {
    store = old.psql("SHOW server_version");
    assertCond(store.startsWith("16."), store);
  } else {
    const mem = new Database(":memory:");
    try {
      store = String((mem.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
    } finally {
      mem.close();
    }
  }
  const report: Record<string, any> = {
    scope: SCOPE,
    engine: url ? "pg" : "sqlite",
    version: store,
    database: url ? new URL(url).pathname.slice(1) : basename(folder),
    refusals: [],
  };
  const gateway = new Gateway(folder);
  for (const step of ["create", "original"] as const) {
    assertCond((await old.kill(step)) === "COMMIT", `${step} did not commit`);
  }
  const previous = checkpoint(old);
  assertCond(current.read() === old.read(), "reader diverged from v2");
  assertCond(activation(old, false) === 1, "aborted activation count");
  old.reopenTwice("aborted activation");
  assertCond(deepEqual(checkpoint(old), previous), "aborted activation mutated journal");

  old.env.FAULT_KEY = FIRST;
  assertCond((await old.kill("reserve")) === "COMMIT", "reserve did not commit");
  const initial = old.state();
  const first = intentRow(initial, FIRST);
  assertCond(first.status === "InFlight" && Number(first.attempt) === 1, "first intent state");
  assertCond(intentRow(initial, SECOND).status === "Pending", "second intent state");
  assertCond(gateway.reserve("batch/1", first) === "send", "gateway reserve 1");
  assertCond(gateway.capture(first, 1, true) === null, "gateway capture 1");
  assertCond(current.read() === old.read(), "reader mismatch before activation");
  if (!mutation) {
    armUpdateProbe(old);
  }
  report.last_v2 = checkpoint(old);

  let mutationResult: Record<string, any> | null = null;
  let boundary: unknown;
  await withPrepared(current, "r07-reader", async (reader) => {
    report.reader = reader.pid;
    const prior = sessions(old);
    await withPrepared(old, "r07-claim", async (claim) => {
      const claiming = sessions(old);
      await withPrepared(old, "r07-settle", async (settle) => {
        const settling = sessions(old);
        assertCond(activation(old, true) === 1, "activation CAS failed");
        boundary = dbSnapshot(db);
        report.active = checkpoint(old);
        assertCond(activation(old, true) === 0, "second activation should be no-op");
        assertCond(deepEqual(dbSnapshot(db), boundary), "second activation changed db");
        const switched = current.reopenTwice("activated");
        report.reopened = checkpoint(current);
        checkBoundary(report.last_v2, report.active, report.reopened);
        assertCond(switched.signals.length === 1, "expected 1 activation signal");
        const [notice] = switched.signals;
        assertCond(notice.status === "Pending" && notice.signal_id === "r07", "activation notice");
        assertCond(deepEqual({ ...switched, signals: [] }, initial), "activation altered non-signal tables");

        for (const [step, child, beforeSess, openedSess] of [
          ["claim", claim, prior, claiming],
          ["settle", settle, claiming, settling],
        ] as const) {
          const detail = await release(child);
          const after = dbSnapshot(db);
          if (mutation) {
            assertCond(
              step === "claim" && detail === "COMMIT" && !deepEqual(after, boundary),
              "mutation failed to reproduce obsolete claim",
            );
            assertCond(intentRow(old.state(), SECOND).lease_owner === "obsolete", "obsolete owner");
            const [, reason] = await restart(old, "reserve");
            refusal(reason);
            mutationResult = {
              scope: SCOPE,
              engine: report.engine,
              mutation: "obsolete claim committed",
            };
            return;
          }
          refusal(detail);
          assertCond(deepEqual(after, boundary), `${step}: obsolete writer changed the journal`);
          let backend: Record<string, string> | null = null;
          if (url) {
            const added = Object.keys(openedSess).filter((k) => !(k in beforeSess));
            assertCond(added.length === 1, `expected 1 backend pid, got ${added.length}`);
            const bpid = added[0];
            const resumed = sessions(old);
            assertCond(
              deepEqual(Object.keys(resumed).sort(), Object.keys(settling).sort()) &&
                resumed[bpid] !== openedSess[bpid],
              "backend session did not resume",
            );
            backend = { pid: bpid, opened: openedSess[bpid], resumed: resumed[bpid] };
          }
          report.refusals.push({
            step,
            pid: child.pid,
            backend,
            detail,
            journal: digest(after),
          });
        }
      });
    });
    if (mutationResult) return;

    old.env.FAULT_KEY = SECOND;
    for (const step of ["reserve", "r07-settle"] as const) {
      const [pid, detail] = await restart(old, step);
      refusal(detail);
      const after = dbSnapshot(db);
      assertCond(deepEqual(after, boundary), `restart-${step} changed journal`);
      report.refusals.push({
        step: `restart-${step}`,
        pid,
        detail,
        journal: digest(after),
      });
    }
    current.env.FAULT_KEY = SECOND;
    const control = await current.kill("reserve");
    assertCond(
      url ? control.includes("r07-write") : control === "BACKEND Error.Constraint",
      control,
    );
    assertCond(deepEqual(dbSnapshot(db), boundary), "update probe altered journal");
    report.update_probe = control;
    assertCond((await release(reader)) === "COMMIT", "reader did not commit");
  });

  if (mutationResult) return mutationResult;

  current.env.FAULT_KEY = FIRST;
  assertCond((await current.kill("park")) === "COMMIT", "park did not commit");
  const parked = current.reopenTwice("unknown");
  assertCond(intentRow(parked, FIRST).status === "UnknownOutcome", "first not UnknownOutcome");
  assertCond((await current.kill("reserve")) === "NOT-CLAIMABLE", "first should not be claimable");
  assertCond(deepEqual(current.state(), parked), "not-claimable mutated state");

  current.env.FAULT_KEY = SECOND;
  assertCond((await current.kill("reserve")) === "COMMIT", "second reserve failed");
  const second = intentRow(current.state(), SECOND);
  assertCond(gateway.reserve("batch/2", second) === "send", "gateway reserve 2");
  assertCond(gateway.capture(second, 12) === 43, "gateway capture 2");
  assertCond((await current.kill("receipt")) === "COMMIT", "receipt failed");
  const final = current.reopenTwice("continued work");
  assertCond(deepEqual(intentRow(final, FIRST), intentRow(parked, FIRST)), "first intent changed");
  assertCond(deepEqual(final.workflows, initial.workflows), "workflows changed");

  report.decisions = unpack(final.intents)
    .sort((a, b) => Number(a.cmd_index) - Number(b.cmd_index))
    .map((r) => [r.idempotency_key, r.attempt, r.status, r.output_json]);
  report.audit = unpack(final.audit_log)
    .sort((a, b) => Number(a.seq) - Number(b.seq))
    .map((r) => r.kind);
  report.signals = final.signals
    .map((s) => [s.signal_name, s.status, s.processed_by])
    .sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0));
  report.ledger = {
    requests: gateway.inspect("requests"),
    captures: gateway.inspect("captures"),
    replies: gateway.inspect("replies"),
  };
  return report;
}

/** Check the fixed local trace. This cannot issue a cluster verdict. */
export function verify(report: Record<string, any>): void {
  assertCond(
    report.scope === SCOPE && (report.engine === "pg" || report.engine === "sqlite"),
    "invalid scope or engine",
  );
  assertCond(Boolean(report.database) && Boolean(report.version), "missing database or version");
  checkBoundary(report.last_v2, report.active, report.reopened);
  const rows = report.refusals as Array<Record<string, any>>;
  assertCond(
    deepEqual(
      rows.map((r) => r.step),
      ["claim", "settle", "restart-reserve", "restart-r07-settle"],
    ),
    "unexpected refusal steps",
  );
  const pids = [report.reader, ...rows.map((r) => r.pid)];
  assertCond(
    pids.every((pid) => isJsonInt(pid) && toBigInt(pid) > 0n) &&
      new Set(pids.map((p) => String(p))).size === 5,
    "invalid or duplicate PIDs",
  );
  for (const row of rows) {
    refusal(row.detail);
    assertCond(row.journal === report.active.journal, `${row.step}: journal mismatch`);
  }
  const backends = rows.slice(0, 2).map((r) => r.backend);
  if (report.engine === "pg") {
    assertCond(
      typeof report.version === "string" &&
        report.version.startsWith("16.") &&
        typeof report.database === "string" &&
        report.database.startsWith("flatline_upgrade_"),
      "invalid pg version or database",
    );
    assertCond(
      report.update_probe === "BACKEND pg server error [P0001] r07-write",
      "unexpected pg update_probe",
    );
    assertCond(
      backends.every((b) => b !== null && typeof b === "object") &&
        new Set(backends.map((b) => b.pid)).size === 2,
      "missing distinct pg backend pids",
    );
    for (const item of backends) {
      assertCond(typeof item.pid === "string" && /^[1-9][0-9]*$/.test(item.pid), "invalid backend pid");
    }
    // Both old workers are held before either is released. These are
    // query timestamps from the same server, not clocks across promotion.
    const [claim, settle] = backends;
    const t1 = queryTime(claim.opened);
    const t2 = queryTime(settle.opened);
    const t3 = queryTime(claim.resumed);
    const t4 = queryTime(settle.resumed);
    assertCond(t1 < t2 && t2 < t3 && t3 < t4, "inconsistent gate order");
  } else {
    assertCond(
      deepEqual(backends, [null, null]) && report.update_probe === "BACKEND Error.Constraint",
      "unexpected sqlite backends or update_probe",
    );
  }
  const expected: Record<string, unknown> = {
    decisions: [
      [FIRST, 1, "UnknownOutcome", ""],
      [SECOND, 1, "Succeeded", "43"],
    ],
    audit: ["Initialized", "TransitionAccepted", "ActivityUnknownOutcome", "ActivityCompleted"],
    signals: [
      ["activate", "Processed", "reader"],
      ["activity.succeeded", "Pending", ""],
      ["activity.unknown_outcome", "Pending", ""],
    ],
    ledger: {
      requests: [
        ["shop", "order-1-part-1", 1],
        ["shop", "order-1-part-2", 12],
      ],
      captures: [
        ["shop", "order-1-part-1", 1, 12, 42],
        ["shop", "order-1-part-2", 12, 12, 43],
      ],
      replies: [[43]],
    },
  };
  for (const [key, value] of Object.entries(expected)) {
    assertCond(canonical(report[key]) === canonical(value), `${key}: ${canonical(report[key])}`);
  }
}

export async function run(binaries: [string, string, string], pgPort: number | null): Promise<void> {
  const [old, broken, reader] = binaries;
  const ports: Array<number | null> = pgPort !== null ? [null, pgPort] : [null];
  for (const port of ports) {
    for (const mutation of [true, false]) {
      const tmp = mkdtempSync(join(tmpdir(), "r07-run-"));
      try {
        const execWith = async (url: string | null) => {
          const result = await exercise(tmp, url, mutation ? broken : old, reader, mutation);
          if (!mutation) verify(result);
          console.log(JSON.stringify(result));
        };
        if (port !== null) {
          await withPostgres(port, execWith);
        } else {
          await execWith(null);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let pgPort: number | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pg-port") {
      const raw = args[++i];
      pgPort = raw ? Number.parseInt(raw, 10) : Number.NaN;
      if (!Number.isInteger(pgPort)) {
        console.error("error: --pg-port requires an integer");
        process.exit(2);
      }
    } else if (args[i] === "-h" || args[i] === "--help") {
      console.log("usage: r07-activation.ts [--pg-port PORT]");
      process.exit(0);
    } else {
      console.error(`error: unrecognized argument: ${args[i]}`);
      process.exit(2);
    }
  }
  const tmp = mkdtempSync(join(tmpdir(), "r07-build-"));
  try {
    await run(writers(tmp), pgPort);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
