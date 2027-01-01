#!/usr/bin/env bun
/** FL-08. Verify operator listing over the actual HTTP response and display limits. */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { canonical } from "../trials/trial-history.ts";
import { BIAS, require, withPostgres } from "./_trial.ts";

const ADMIN = "/admin/v1";
const ZERO = -BIAS;
const TABLES = [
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

type DbTarget = { kind: "sqlite"; path: string } | { kind: "pg"; url: string };

function pgArgs(dbUrl: string): string[] {
  const url = new URL(dbUrl);
  require(
    url.hostname === "127.0.0.1" && url.pathname.startsWith("/flatline_upgrade_"),
    `refusing non-disposable PostgreSQL URL: ${dbUrl}`,
  );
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

function runSql(db: DbTarget, query: string): string {
  if (db.kind === "sqlite") {
    const conn = new Database(db.path);
    try {
      conn.exec(query);
      return "";
    } finally {
      conn.close();
    }
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("PG")) env[k] = v;
  }
  env.PGPASSWORD = process.env.PGPASSWORD ?? "";
  env.PGSSLMODE = "disable";
  const proc = Bun.spawnSync(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...pgArgs(db.url), "-c", query], {
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  require(
    proc.exitCode === 0,
    `psql failed: ${new TextDecoder().decode(proc.stderr ?? new Uint8Array())}`,
  );
  return new TextDecoder().decode(proc.stdout ?? new Uint8Array());
}

function snapshot(db: DbTarget): string {
  if (db.kind === "sqlite") {
    const conn = new Database(db.path, { readonly: true, safeIntegers: true });
    try {
      const schema = conn
        .query("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY 1, 2, 3")
        .all();
      const tables: Record<string, unknown[]> = {};
      for (const table of TABLES) {
        const rows = conn.query(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
        tables[table] = rows
          .map((r) => canonical(r))
          .sort();
      }
      return canonical({ schema, tables });
    } finally {
      conn.close();
    }
  }
  const queries = [
    "SELECT table_name,column_name,data_type,column_default,is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
    "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1",
    ...TABLES.map((table) => `SELECT row_to_json(t)::text FROM ${table} t ORDER BY 1`),
  ];
  return runSql(db, queries.join(";"));
}

async function withDemo<T>(
  candidate: string,
  db: DbTarget,
  fn: (port: number) => Promise<T>,
): Promise<T> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      k !== "DATABASE_URL" &&
      k !== "FLATLINE_PG_URL" &&
      k !== "FLATLINE_SQLITE_PATH"
    ) {
      env[k] = v;
    }
  }
  const command = [candidate, "--port", "0"];
  if (db.kind === "sqlite") {
    command.push("--sqlite", db.path);
  } else {
    env.FLATLINE_PG_URL = db.url;
  }

  const proc = Bun.spawn(command, {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env,
  });

  try {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let banner = "";
    const deadline = Date.now() + 30_000;
    let port: number | null = null;
    try {
      while (Date.now() < deadline) {
        const remaining = deadline - Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("demo startup timeout")), remaining);
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (chunk.done) {
          throw new Error(`demo exited before listening: ${banner}`);
        }
        banner += decoder.decode(chunk.value, { stream: true });
        const m = /127\.0\.0\.1:(\d+)\s/.exec(banner);
        if (m) {
          port = Number.parseInt(m[1]!, 10);
          break;
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Ignore.
      }
    }
    require(port !== null, "demo startup");
    return await fn(port);
  } finally {
    // Simulate client process loss without a graceful shutdown.
    proc.kill("SIGKILL");
    await Promise.race([proc.exited, Bun.sleep(10_000)]);
  }
}

async function apiRequest(
  port: number,
  path: string,
  expected = 200,
  prefix = ADMIN,
): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${port}${prefix}${path}`, {
    signal: AbortSignal.timeout(5_000),
  });
  const raw = await res.text();
  require(res.status === expected, [path, res.status, raw]);
  return expected === 200 ? JSON.parse(raw) : null;
}

export function seed(db: DbTarget): void {
  // Read-only fixture. Use synthetic rows with tied update times and two
  // earlier distractions so filtering after LIMIT loses real payment rows.
  const number = db.kind === "sqlite" ? "printf('%04d', i)" : "lpad(i::text,4,'0')";
  const rows = `WITH RECURSIVE positions(i) AS (
        SELECT 0 UNION ALL SELECT i+1 FROM positions WHERE i<1002
    ), review AS (SELECT i, 'review-' || ${number} AS id FROM positions)`;
  runSql(
    db,
    `${rows} INSERT INTO workflows
        (workflow_id,workflow_type,schema_version,revision,state_json,created_at_ns,updated_at_ns,definition_version)
        SELECT id,'inspection',1,${ZERO + 1n},'{}',${ZERO + 1n},${ZERO + 2n},1 FROM review`,
  );
  runSql(
    db,
    `${rows} INSERT INTO intents
        (workflow_id,idempotency_key,workflow_revision,cmd_index,queue,activity_name,payload_json,
         status,attempt,retry_attempt,lease_expires_at_ns,next_attempt_at_ns,created_at_ns,updated_at_ns)
        SELECT id,'11:' || id || '/1/0/6:charge',${ZERO + 1n},${ZERO},
               CASE WHEN i=0 THEN 'other' ELSE 'payments' END,'charge','{}',
               CASE WHEN i=1 THEN 'DeadLetter' ELSE 'UnknownOutcome' END,
               ${ZERO + 1n},${ZERO},${ZERO},${ZERO},${ZERO + 1n},${ZERO + 2n} FROM review`,
  );
}

export async function exercise(candidate: string, db: DbTarget): Promise<void> {
  await withDemo(candidate, db, async () => {});
  seed(db);
  const before = snapshot(db);
  const expected = Array.from({ length: 1001 }, (_, idx) => `review-${String(idx + 2).padStart(4, "0")}`);
  const endpoint = "/intents/unknown-outcomes?";
  let cursor: string | null = null;

  for (let opening = 0; opening < 3; opening++) {
    await withDemo(candidate, db, async (port) => {
      const first = await apiRequest(port, `${endpoint}queue=payments&limit=1000`);
      require(first.truncated && first.next_cursor, "first page should be truncated with cursor");
      if (cursor === null) {
        cursor = first.next_cursor;
      }
      require(first.next_cursor === cursor, "cursor changed across reopens");

      const lastParams = new URLSearchParams({
        queue: "payments",
        limit: "1000",
        cursor: cursor!,
      });
      const last = await apiRequest(port, `${endpoint}${lastParams.toString()}`);
      require(!last.truncated && last.next_cursor === null, "last page should terminate cleanly");
      require(first.items.length === 1000 && last.items.length === 1, "unexpected page counts");

      const found = [...first.items, ...last.items];
      require(
        canonical(found.map((i: any) => i.workflow_id)) === canonical(expected),
        "unexpected workflow ordering",
      );
      require(
        found.every(
          (i: any) =>
            i.attempt === 1 &&
            i.status === "UnknownOutcome" &&
            i.queue === "payments" &&
            i.idempotency_key === `11:${i.workflow_id}/1/0/6:charge`,
        ),
        "unexpected intent metadata",
      );

      for (const index of [0, 100, 999, 1000] as const) {
        const wfId = expected[index]!;
        const direct = await apiRequest(port, `/workflows/${wfId}`);
        require(canonical(direct.intents) === canonical([found[index]]), `direct lookup ${wfId}`);
        const scopedParams = new URLSearchParams({ workflow_id: wfId, limit: "1" });
        const scoped = await apiRequest(port, `${endpoint}${scopedParams.toString()}`);
        require(
          canonical(scoped.items) === canonical(direct.intents) && !scoped.truncated,
          `scoped lookup ${wfId}`,
        );
      }

      for (const params of [
        { queue: "other", cursor: cursor! },
        { queue: "payments", limit: "1001" },
      ]) {
        await apiRequest(port, `${endpoint}${new URLSearchParams(params).toString()}`, 400);
      }
    });
    require(snapshot(db) === before, `opening ${opening} modified journal`);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun review-pages.ts <candidate> --pg-port <port>");
    process.exit(0);
  }
  let candidateArg: string | null = null;
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else if (!arg.startsWith("-") && candidateArg === null) {
      candidateArg = arg;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!candidateArg || pgPort === null || !Number.isInteger(pgPort)) {
    console.error("error: usage: bun review-pages.ts <candidate> --pg-port <port>");
    process.exit(2);
  }

  const candidate = resolve(candidateArg);
  const folder = mkdtempSync(join(tmpdir(), "flatline-review-pages-"));
  try {
    await exercise(candidate, { kind: "sqlite", path: join(folder, "review.db") });
    console.log("PASS SQLite 1001 parked payments and two reopens");
    await withPostgres(pgPort, async (url) => {
      await exercise(candidate, { kind: "pg", url });
      console.log("PASS PostgreSQL 1001 parked payments and two reopens");
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
