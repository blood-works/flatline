/** Protocol boundary helpers, database probes, timestamp parsing, and verifier for FL-39 / R07. */
import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { canonical, isJsonInt, toBigInt } from "../../verdicts/history-verdict.ts";
import {
  canonicalDigest,
  dbSnapshot,
  deepEqual,
  LineChild,
  sqlExec,
  Trial,
  unpack,
} from "../cluster-harness.ts";

export const FIRST = "5:batch/1/0/6:charge";
export const SECOND = "5:batch/1/1/6:charge";
export const VERSION = "Flatline 0.1.1 / protocol 2";
export const SCOPE = "synthetic-local-only";

export function assertCond(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : canonical(detail));
  }
}

export function replaceOnce(path: string, oldText: string, newText: string): void {
  const source = readFileSync(path, "utf8");
  assertCond(source.split(oldText).length - 1 === 1, `replaceOnce failed for ${path}: ${oldText}`);
  writeFileSync(path, source.replace(oldText, newText));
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

export async function release(child: LineChild): Promise<string> {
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

export async function restart(old: Trial, step: string): Promise<[number, string]> {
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

export function intentRow(rows: Record<string, Array<Record<string, any>>>, key: string): Record<string, any> {
  const matches = unpack(rows.intents).filter((r) => r.idempotency_key === key);
  assertCond(matches.length === 1, `expected 1 intent ${key}, got ${matches.length}`);
  return matches[0];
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
