#!/usr/bin/env bun
/** Report queue ages and recovery counts from a v2 journal without changing it. */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "../trials/trial-history.ts";
import { BIAS, normalizeInt } from "./_trial.ts";

export { BIAS };
export const QUEUE_LIMIT = 1024;
const U64_LIMIT = 2n * BIAS;

export function query(atNs: bigint | number, cutoffNs: bigint | number): string {
  if (!isJsonInt(atNs) || !isJsonInt(cutoffNs)) {
    throw new Error("Expected UTC nanosecond timestamps with cutoff <= observation");
  }
  const at = toBigInt(atNs);
  const cutoff = toBigInt(cutoffNs);
  if (!(0n <= cutoff && cutoff <= at && at < U64_LIMIT)) {
    throw new Error("Expected UTC nanosecond timestamps with cutoff <= observation");
  }
  const now = at - BIAS;
  const boundary = cutoff - BIAS;
  // Flatline orders unsigned timestamps by flipping the sign bit at the SQL boundary.
  // Avoid age arithmetic inside SQL so epoch differences cannot overflow signed storage.
  return `
WITH recovered AS (
  SELECT i.queue, COUNT(*) AS recoveries FROM audit_log a
  JOIN intents i ON i.idempotency_key=a.idempotency_key AND i.workflow_id=a.workflow_id
  WHERE a.kind='LeaseRecovered' GROUP BY i.queue
)
SELECT i.queue,
       COUNT(*) AS total,
       COUNT(CASE WHEN status='Pending' THEN 1 END) AS pending,
       COUNT(CASE WHEN status='Pending' AND next_attempt_at_ns <= ${now} THEN 1 END) AS due,
       MIN(CASE WHEN status='Pending' THEN created_at_ns END) AS oldest_pending,
       COUNT(CASE WHEN status='InFlight' THEN 1 END) AS active,
       COUNT(CASE WHEN status='InFlight' AND lease_expires_at_ns <= ${now} THEN 1 END) AS expired,
       COUNT(CASE WHEN status='UnknownOutcome' THEN 1 END) AS unresolved,
       MIN(CASE WHEN status='UnknownOutcome' THEN updated_at_ns END) AS oldest_unknown,
       COUNT(CASE WHEN status='DeadLetter' THEN 1 END) AS dead,
       COUNT(CASE WHEN status IN ('Failed','Succeeded') AND updated_at_ns < ${boundary} THEN 1 END) AS older,
       COUNT(CASE WHEN status IN ('Failed','Succeeded') AND updated_at_ns >= ${boundary} THEN 1 END) AS recent,
       COALESCE(MAX(r.recoveries),0) AS lease_recoveries
FROM intents i LEFT JOIN recovered r ON r.queue=i.queue
GROUP BY i.queue ORDER BY i.queue LIMIT ${QUEUE_LIMIT + 1}`;
}

export function finish(
  rows: Array<Record<string, any>>,
  atNs: bigint | number,
  cutoffNs: bigint | number,
): Record<string, any> {
  if (rows.length > QUEUE_LIMIT) {
    throw new Error("Queue limit exceeded. No partial snapshot returned.");
  }
  const at = toBigInt(atNs);
  const cutoff = toBigInt(cutoffNs);
  const normalizedRows = rows.map((rawRow) => {
    const row: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawRow)) {
      row[k] = normalizeInt(v);
    }
    const sum = (["pending", "active", "unresolved", "dead", "older", "recent"] as const).reduce(
      (acc, k) => acc + toBigInt(row[k]),
      0n,
    );
    if (toBigInt(row.total) !== sum) {
      throw new Error("Unclassified work in journal");
    }
    for (const field of ["oldest_pending", "oldest_unknown"] as const) {
      const raw = row[field];
      delete row[field];
      const stamp = raw === null || raw === undefined ? null : toBigInt(raw) + BIAS;
      row[`${field}_at_ns`] = stamp === null ? null : normalizeInt(stamp);
      row[`${field}_age_ns`] =
        stamp === null ? null : normalizeInt(at > stamp ? at - stamp : 0n);
    }
    return row;
  });
  return {
    at_ns: normalizeInt(at),
    cutoff_ns: normalizeInt(cutoff),
    queues: normalizedRows,
  };
}

export function sqliteReport(
  path: string,
  atNs: bigint | number,
  cutoffNs: bigint | number,
): Record<string, any> {
  const db = new Database(resolve(path), { readonly: true, safeIntegers: true });
  try {
    db.exec("PRAGMA query_only=ON");
    db.exec("BEGIN");
    const versions = (
      db.query("SELECT value FROM schema_meta WHERE key='schema_version'").all() as Array<{
        value: string;
      }>
    ).map((r) => r.value);
    if (versions.length !== 1 || versions[0] !== "2") {
      throw new Error("Requires a schema 2 journal");
    }
    const rows = db.query(query(atNs, cutoffNs)).all() as Array<Record<string, any>>;
    db.exec("COMMIT");
    return finish(rows, atNs, cutoffNs);
  } finally {
    db.close();
  }
}

export function postgresSql(atNs: bigint | number, cutoffNs: bigint | number): string {
  return `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT json_build_object('schema',(SELECT value FROM schema_meta WHERE key='schema_version'),
                         'queues',COALESCE(json_agg(report),'[]')) FROM (${query(atNs, cutoffNs)}) report;
COMMIT;`;
}

export function postgresReport(
  psql: (sql: string) => string,
  atNs: bigint | number,
  cutoffNs: bigint | number,
): Record<string, any> {
  const result = parseJsonStrict(psql(postgresSql(atNs, cutoffNs))) as Record<string, any>;
  if (result.schema !== "2") {
    throw new Error("Requires a schema 2 journal");
  }
  return finish(result.queues as Array<Record<string, any>>, atNs, cutoffNs);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log(
      "usage: bun journal-health.ts (--sqlite <path> | --postgres-sql) --cutoff-ns <int> [--at-ns <int>]",
    );
    process.exit(0);
  }
  let sqlitePath: string | null = null;
  let pgSqlFlag = false;
  let atNs: bigint = BigInt(Date.now()) * 1_000_000n;
  let cutoffNs: bigint | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--sqlite") {
      sqlitePath = argv[++i] ?? null;
    } else if (arg === "--postgres-sql") {
      pgSqlFlag = true;
    } else if (arg === "--at-ns") {
      atNs = BigInt(argv[++i] ?? "");
    } else if (arg === "--cutoff-ns") {
      cutoffNs = BigInt(argv[++i] ?? "");
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if ((sqlitePath === null && !pgSqlFlag) || (sqlitePath !== null && pgSqlFlag)) {
    console.error("error: specify exactly one of --sqlite or --postgres-sql");
    process.exit(2);
  }
  if (cutoffNs === null) {
    console.error("error: --cutoff-ns is required");
    process.exit(2);
  }
  try {
    if (sqlitePath !== null) {
      console.log(canonical(sqliteReport(sqlitePath, atNs, cutoffNs)));
    } else {
      console.log(postgresSql(atNs, cutoffNs));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
