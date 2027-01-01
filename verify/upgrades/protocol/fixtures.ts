/** Shared SQL/snapshot/refusal helpers and constants for definition-protocol drills. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { createConnection } from "node:net";

import { canonical } from "../../verdicts/history-verdict.ts";
import {
  cleanDemoEnv,
  COMPLETE,
  isPgUrl,
  PARKED,
  sqliteBackup,
} from "../journal/postgres.ts";
import {
  deepEqual,
  normalizeRow,
  normalizeTuple,
  runSyncChecked,
} from "../journal/process.ts";

export const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["workflows", "definition_version"],
  ["workflows", "request_identity"],
  ["barriers", "required_children_json"],
  ["intents", "retry_profile_json"],
  ["workflows", "closure"],
  ["signals", "claim_generation"],
  ["signals", "claimed_at_ns"],
  ["signals", "processed_by"],
];

export const TABLES = [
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

export const complete = COMPLETE;
export const parked = PARKED;

export interface ProtocolArgs {
  old: string;
  candidate: string;
  pg_port: number;
}

export class AsyncBarrier {
  private arrived = 0;
  private waiters: Array<() => void> = [];

  constructor(private readonly parties: number) {}

  async wait(timeoutMs = 20_000): Promise<void> {
    this.arrived += 1;
    if (this.arrived >= this.parties) {
      const list = this.waiters;
      this.waiters = [];
      for (const fn of list) fn();
      return;
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        rejectPromise(new Error("barrier timeout"));
      }, timeoutMs);
      this.waiters.push(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolvePromise();
      });
    });
  }
}

export function pg_args(db: string): string[] {
  const url = new URL(db);
  assert(
    url.hostname === "127.0.0.1" && url.pathname.startsWith("/flatline_upgrade_"),
    `unexpected pg url: ${db}`,
  );
  return ["-w", "-h", "127.0.0.1", "-p", String(url.port), "-U", "postgres", "-d", url.pathname.slice(1)];
}

export function pgEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.PGSSLMODE = "disable";
  return env;
}

export function sql(db: string, query: string): string | unknown[][] {
  if (!isPgUrl(db)) {
    const conn = new Database(db, { safeIntegers: true });
    try {
      conn.exec("PRAGMA busy_timeout = 5000;");
      return conn.query(query).values().map(normalizeTuple);
    } finally {
      conn.close();
    }
  }
  return runSyncChecked(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...pg_args(db), "-c", query], {
    env: pgEnv(),
  });
}

export function snapshot(db: string): string[] | string {
  if (!isPgUrl(db)) {
    const conn = new Database(db, { safeIntegers: true });
    try {
      conn.exec("PRAGMA busy_timeout = 5000;");
      const dump: string[] = [];
      const schemaRows = conn
        .query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name")
        .values()
        .map(normalizeTuple);
      for (const row of schemaRows) {
        dump.push(`SCHEMA:${canonical(row)}`);
      }
      const tableRows = conn
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .values();
      for (const [name] of tableRows) {
        const t = String(name);
        const rows = conn
          .query(`SELECT * FROM "${t.replaceAll('"', '""')}"`)
          .all()
          .map((r) => canonical(normalizeRow(r as Record<string, unknown>)))
          .sort();
        for (const r of rows) {
          dump.push(`ROW:${t}:${r}`);
        }
      }
      return dump.sort();
    } finally {
      conn.close();
    }
  }
  // Include columns, types, defaults, indexes and all logical rows, without
  // pg_dump timestamps, object identifiers or a per-dump random restrict key.
  const queries = [
    "SELECT table_name,column_name,data_type,column_default,is_nullable " +
      "FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
    "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1",
    ...TABLES.map((table) => `SELECT row_to_json(t)::text FROM ${table} t ORDER BY 1`),
  ];
  return sql(db, queries.join(";")) as string;
}

export async function refuse(
  candidate: string,
  db: string,
  diagnostic: string,
  offline = false,
): Promise<void> {
  const before = snapshot(db);
  const command = [candidate, "--port", "0"];
  const env = cleanDemoEnv();
  if (offline) command.push("--upgrade-v1-offline");
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const proc = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 15_000);
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  clearTimeout(timer);
  assert(exitCode === 1 && stderr.includes(diagnostic), stderr);
  assert(deepEqual(before, snapshot(db)), "refused open modified the journal");
}

export function copyDb(src: string, dst: string): void {
  if (!isPgUrl(src)) {
    sqliteBackup(src, dst);
  } else {
    // PostgreSQL 17+ dump clients emit this session setting even when
    // targeting PostgreSQL 16, which does not recognise it.
    let dump = runSyncChecked(["pg_dump", ...pg_args(src)], { env: pgEnv() });
    dump = dump.replace("\nSET transaction_timeout = 0;\n", "\n");
    runSyncChecked(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", ...pg_args(dst)], {
      env: pgEnv(),
      input: dump,
    });
  }
}

export function sendRawHttpPost(
  port: number,
  path: string,
  body: string,
): Promise<ReturnType<typeof createConnection>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      const payload =
        `POST ${path} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n` +
        body;
      socket.write(payload, () => resolvePromise(socket));
    });
    socket.on("error", rejectPromise);
  });
}

export function sqlScalarCount(db: string, query: string): number {
  const res = sql(db, query);
  if (typeof res === "string") return Number.parseInt(res.trim(), 10);
  return Number((res[0] as unknown[])[0]);
}
