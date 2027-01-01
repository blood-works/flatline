/** Disposable SQLite/PostgreSQL helpers and synthetic provider Gateway for P3 cluster harnesses. */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical } from "../../verdicts/history-verdict.ts";
import { normalizeValue, PROTOCOL_TABLES } from "./metrics.ts";

export function copyDb(src: string, dst: string, overwrite = true): string {
  if (overwrite && existsSync(dst)) {
    rmSync(dst, { force: true });
  }
  const db = new Database(resolve(src), { readonly: true, safeIntegers: true });
  try {
    db.run("VACUUM INTO ?", [resolve(dst)]);
  } finally {
    db.close();
  }
  return dst;
}

export function isPgUrl(db: string): boolean {
  return db.startsWith("postgres://") || db.startsWith("postgresql://");
}

export function pgArgs(dbUrl: string): string[] {
  const url = new URL(dbUrl);
  if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/flatline_upgrade_")) {
    throw new Error(`Refusing non-disposable PostgreSQL target: ${dbUrl}`);
  }
  return [
    "-w",
    "-h",
    "127.0.0.1",
    "-p",
    url.port || "5432",
    "-U",
    "postgres",
    "-d",
    url.pathname.slice(1),
  ];
}

export function sqlExec(db: string, query: string): any {
  if (!isPgUrl(db)) {
    const conn = new Database(resolve(db), { safeIntegers: true });
    try {
      const trimmed = query.trim();
      const upper = trimmed.toUpperCase();
      if (upper.startsWith("SELECT") || upper.startsWith("PRAGMA") || upper.startsWith("WITH")) {
        return conn.query(query).values().map((row) => row.map(normalizeValue));
      }
      conn.run(query);
      return [];
    } finally {
      conn.close();
    }
  }
  const proc = Bun.spawnSync(
    ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...pgArgs(db), "-c", query],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`psql failed (${proc.exitCode}): ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString("utf8");
}

/** Deterministic logical snapshot of a SQLite file or disposable PG16 database. */
export function dbSnapshot(db: string): string[] | string {
  if (!isPgUrl(db)) {
    const conn = new Database(resolve(db), { readonly: true, safeIntegers: true });
    try {
      const lines: string[] = [];
      const schemaRows = conn
        .query(
          "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all() as Array<Record<string, any>>;
      for (const row of schemaRows) {
        lines.push(`SCHEMA ${canonical(normalizeValue(row))}`);
      }
      const tables = schemaRows.filter((r) => r.type === "table").map((r) => String(r.name));
      for (const table of tables) {
        const quoted = `"${table.replace(/"/g, '""')}"`;
        const rows = (conn.query(`SELECT * FROM ${quoted}`).all() as Array<Record<string, any>>)
          .map((r) => canonical(normalizeValue(r)))
          .sort();
        for (const r of rows) {
          lines.push(`ROW ${table} ${r}`);
        }
      }
      return lines.sort();
    } finally {
      conn.close();
    }
  }
  const queries = [
    "SELECT table_name,column_name,data_type,column_default,is_nullable " +
      "FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
    "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1",
    ...PROTOCOL_TABLES.map((t) => `SELECT row_to_json(t)::text FROM ${t} t ORDER BY 1`),
  ];
  return sqlExec(db, queries.join(";"));
}

export async function withPostgres<T>(
  port: number,
  fn: (url: string) => Promise<T> | T,
): Promise<T> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid port");
  }
  const name = `flatline_upgrade_${randomBytes(12).toString("hex")}`;
  const password = process.env.PGPASSWORD;
  if (password === undefined) {
    throw new Error("PGPASSWORD must be set for disposable PostgreSQL tests");
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("PG")) env[k] = v;
  }
  env.PGPASSWORD = password;
  env.PGSSLMODE = "disable";
  const args = ["-w", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", name];
  const created = Bun.spawnSync(["createdb", ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (created.exitCode !== 0) {
    throw new Error(`createdb failed: ${created.stderr.toString()}`);
  }
  const url = `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${name}?sslmode=disable`;
  try {
    return await fn(url);
  } finally {
    const dropped = Bun.spawnSync(["dropdb", "--force", ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (dropped.exitCode !== 0) {
      throw new Error(`dropdb failed: ${dropped.stderr.toString()}`);
    }
  }
}

/** Synthetic provider contract mirroring scripts/fault_operations.py Gateway. */
export class Gateway {
  readonly path: string;
  readonly provider: string;

  constructor(folder: string) {
    this.path = join(folder, "authority.db");
    this.provider = join(folder, "provider.db");
    const auth = new Database(this.path);
    try {
      auth.run(`
        CREATE TABLE authority(scope TEXT, op TEXT, payload TEXT,
          PRIMARY KEY(scope, op)) WITHOUT ROWID;
        CREATE TABLE reviews(scope TEXT, op TEXT, run TEXT, command TEXT,
          attempt INTEGER, decision TEXT);
      `);
    } finally {
      auth.close();
    }
    const prov = new Database(this.provider);
    try {
      prov.run(`
        CREATE TABLE requests(scope TEXT, op TEXT, tick INTEGER);
        CREATE TABLE captures(scope TEXT, op TEXT, tick INTEGER,
          amount INTEGER, receipt INTEGER PRIMARY KEY);
        CREATE TABLE replies(receipt INTEGER);
      `);
    } finally {
      prov.close();
    }
  }

  reserve(run: string, intent: Record<string, any>): "send" | "park" | "conflict" {
    const raw: string = intent.payload_json;
    const data = JSON.parse(raw);
    const scope: string = data.scope;
    const op: string = data.operation;
    const db = new Database(this.path);
    try {
      let decision: "send" | "park" | "conflict" = "conflict";
      db.transaction(() => {
        const res = db
          .query("INSERT INTO authority VALUES (?,?,?) ON CONFLICT(scope,op) DO NOTHING")
          .run(scope, op, raw);
        const inserted = res.changes > 0;
        const priorRow = db
          .query("SELECT payload FROM authority WHERE scope=? AND op=?")
          .get(scope, op) as { payload: string };
        decision = inserted ? "send" : priorRow.payload === raw ? "park" : "conflict";
        db.query("INSERT INTO reviews VALUES (?,?,?,?,?,?)").run(
          scope,
          op,
          run,
          intent.idempotency_key,
          Number(intent.attempt),
          decision,
        );
      })();
      return decision;
    } finally {
      db.close();
    }
  }

  capture(intent: Record<string, any>, tick: number, loseReply = false): number | null {
    const data = JSON.parse(intent.payload_json);
    const scope: string = data.scope;
    const op: string = data.operation;
    const db = new Database(this.provider);
    try {
      let returned: number | null = null;
      db.transaction(() => {
        db.query("INSERT INTO requests VALUES (?,?,?)").run(scope, op, tick);
        const prev = db
          .query("SELECT receipt FROM captures WHERE scope=? AND op=? AND tick>?")
          .get(scope, op, tick - 10) as { receipt: number } | null;
        let receipt: number;
        if (prev) {
          receipt = prev.receipt;
        } else {
          const nextRow = db
            .query("SELECT coalesce(max(receipt),41)+1 AS r FROM captures")
            .get() as { r: number };
          receipt = nextRow.r;
          db.query("INSERT INTO captures VALUES (?,?,?,?,?)").run(
            scope,
            op,
            tick,
            data.amount,
            receipt,
          );
        }
        if (!loseReply) {
          db.query("INSERT INTO replies VALUES (?)").run(receipt);
          returned = receipt;
        }
      })();
      return returned;
    } finally {
      db.close();
    }
  }

  inspect(table: string): unknown[][] {
    const target = table === "authority" || table === "reviews" ? this.path : this.provider;
    const db = new Database(target, { safeIntegers: true });
    try {
      return db
        .query(`SELECT * FROM ${table}`)
        .values()
        .map((row) => row.map(normalizeValue));
    } finally {
      db.close();
    }
  }
}
