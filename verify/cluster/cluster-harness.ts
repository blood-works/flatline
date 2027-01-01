/** Shared zero-dependency Bun harness utilities for P3 cluster verification. */
import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";

export const ROOT = resolve(import.meta.dir, "../..");
export const BIAS = 1n << 63n;
export const TICK = 60_000_000_000;
export const CHARGE = "5:batch/1/0/6:charge";
export const SHIP = "5:batch/1/1/4:ship";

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

export const PROTOCOL_TABLES = [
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

const UNPACK_FIELDS = new Set([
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

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);

export function normalizeInt(value: bigint): number | bigint {
  if (value >= MIN_SAFE_BIG && value <= MAX_SAFE_BIG) {
    return Number(value);
  }
  return value;
}

export function normalizeValue(value: unknown): any {
  if (typeof value === "bigint") return normalizeInt(value);
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeValue(v);
    }
    return out;
  }
  return value;
}

export function unpack(rows: ReadonlyArray<Record<string, any>>): Array<Record<string, any>> {
  // The adapters flip bit 63 on u64 fields. Decode directly from SQL so
  // expectations are independent of the code that made the write.
  return rows.map((row) => {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key.endsWith("_ns") || UNPACK_FIELDS.has(key)) {
        out[key] = normalizeInt(toBigInt(value) + BIAS);
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

export function sha256Hex(data: string | Uint8Array | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function canonicalDigest(value: unknown): string {
  return sha256Hex(canonical(value));
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** Deterministic sorted-key pretty JSON printer supporting bigint without precision loss. */
export function prettyCanonical(value: unknown, indent = 2, depth = 0): string {
  if (value === null || typeof value !== "object") {
    return canonical(value);
  }
  const pad = " ".repeat(indent * (depth + 1));
  const closePad = " ".repeat(indent * depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => `${pad}${prettyCanonical(item, indent, depth + 1)}`);
    return `[\n${items.join(",\n")}\n${closePad}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length === 0) return "{}";
  const entries = keys.map(
    (k) => `${pad}${canonical(k)}: ${prettyCanonical(obj[k], indent, depth + 1)}`,
  );
  return `{\n${entries.join(",\n")}\n${closePad}}`;
}

export function resolveFixturePath(...candidates: string[]): string {
  for (const rel of candidates) {
    const full = resolve(ROOT, rel);
    if (existsSync(full)) return full;
  }
  throw new Error(`Missing fixture file; checked: ${candidates.join(", ")}`);
}

export function sameFile(a: string, b: string): boolean {
  const sa = statSync(a);
  const sb = statSync(b);
  return sa.dev === sb.dev && sa.ino === sb.ino;
}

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

/** Line-buffered interactive child process wrapper matching Python Popen + select semantics. */
export class LineChild {
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly pid: number;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private eof = false;

  constructor(cmd: string[], opts: { cwd?: string; env?: Record<string, string> }) {
    this.proc = Bun.spawn(cmd, {
      cwd: opts.cwd,
      env: opts.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    this.pid = this.proc.pid;
    this.reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
  }

  write(data: string | Uint8Array): void {
    const stdin = this.proc.stdin as { write(chunk: string | Uint8Array): number; flush?(): void };
    stdin.write(data);
    stdin.flush?.();
  }

  closeStdin(): void {
    const stdin = this.proc.stdin as { end(): void };
    stdin.end();
  }

  /** Wait for the next newline-delimited marker while verifying process stays alive. */
  async readMarker(timeoutMs = 30_000): Promise<string> {
    const line = await this.readLine(timeoutMs);
    const trimmed = line.trim();
    if (!trimmed) {
      throw new Error(`empty writer checkpoint: ${JSON.stringify(line)}`);
    }
    if (this.proc.exitCode !== null) {
      throw new Error(`writer exited before checkpoint: ${trimmed} (code=${this.proc.exitCode})`);
    }
    return trimmed;
  }

  async readLine(timeoutMs = 30_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl !== -1) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        return line;
      }
      if (this.eof) {
        throw new Error("unexpected EOF waiting for writer checkpoint");
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error("missing writer checkpoint (timeout)");
      }
      const readPromise = this.reader.read();
      const timeoutPromise = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), remaining));
      const chunk = await Promise.race([readPromise, timeoutPromise]);
      if (chunk === "timeout") {
        throw new Error("missing writer checkpoint (timeout)");
      }
      if (chunk.done) {
        this.eof = true;
        if (this.buffer.length > 0) {
          const rest = this.buffer;
          this.buffer = "";
          return rest;
        }
        throw new Error("unexpected EOF waiting for writer checkpoint");
      }
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  kill(sig: NodeJS.Signals | number = "SIGKILL"): void {
    try {
      this.proc.kill(sig);
    } catch {
      // ignore if already exited
    }
  }

  /** Wait for exit and return Python-compatible returncode (-9 for SIGKILL, -15 for SIGTERM, etc.). */
  async waitExit(timeoutMs = 10_000): Promise<number> {
    const done = await Promise.race([
      this.proc.exited.then(() => "exited" as const),
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), timeoutMs)),
    ]);
    if (done === "timeout") {
      throw new Error("timed out waiting for child process exit");
    }
    try {
      await this.reader.cancel();
    } catch {
      // ignore
    }
    if (this.proc.signalCode === "SIGKILL") return -9;
    if (this.proc.signalCode === "SIGTERM") return -15;
    if (this.proc.signalCode === "SIGINT") return -2;
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return -1;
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

/** Real-store subprocess trial controller mirroring scripts/fault_transactions.py Trial. */
export class Trial {
  readonly folder: string;
  binary: string;
  readonly url: string | null;
  armed = false;
  env: Record<string, string>;

  constructor(folder: string, binary: string, url: string | null = null) {
    this.folder = folder;
    this.binary = binary;
    this.url = url;
    this.env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (
        v !== undefined &&
        !k.startsWith("PG") &&
        !k.startsWith("FAULT_") &&
        !k.startsWith("FLATLINE_")
      ) {
        this.env[k] = v;
      }
    }
    if (url) {
      this.env.FLATLINE_PG_URL = url;
    }
  }

  psql(statement: string): string {
    if (!this.url) throw new Error("psql called on sqlite Trial");
    const target = new URL(this.url);
    const password = process.env.PGPASSWORD ?? decodeURIComponent(target.password);
    const env = { ...this.env, PGPASSWORD: password, PGSSLMODE: "disable" };
    const proc = Bun.spawnSync(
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
        target.port || "5432",
        "-d",
        target.pathname.slice(1),
      ],
      {
        stdin: Buffer.from(statement, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        env,
      },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`psql failed (${proc.exitCode}): ${proc.stderr.toString()}`);
    }
    return proc.stdout.toString("utf8").trim();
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
      const db = new Database(join(this.folder, "journal.db"));
      try {
        db.run(schema);
      } finally {
        db.close();
      }
    }
  }

  state(stop?: number): Record<string, Array<Record<string, any>>> {
    const arm = stop === undefined ? "" : `DELETE FROM fault_log; UPDATE fault_at SET n=${stop};`;
    const tables: readonly string[] = this.armed ? [...TABLES, "fault_log"] : TABLES;
    let rows: Record<string, Array<Record<string, any>>>;
    if (this.url) {
      const query = tables
        .map((name) => `'${name}',(SELECT coalesce(json_agg(t), '[]') FROM ${name} t)`)
        .join(",");
      rows = parseJsonStrict(
        this.psql(`${arm}SELECT json_build_object(${query});`),
      ) as Record<string, Array<Record<string, any>>>;
    } else {
      const db = new Database(join(this.folder, "journal.db"), { safeIntegers: true });
      try {
        if (arm) db.run(arm);
        rows = {};
        for (const name of tables) {
          rows[name] = (db.query(`SELECT * FROM ${name}`).all() as Array<Record<string, any>>).map(
            normalizeValue,
          );
        }
      } finally {
        db.close();
      }
    }
    for (const table of Object.values(rows)) {
      table.sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0));
    }
    return rows;
  }

  read(): string {
    const proc = Bun.spawnSync([this.binary], {
      cwd: this.folder,
      env: { ...this.env, FAULT_STEP: "read" },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      throw new Error(`read failed (${proc.exitCode}): ${proc.stderr.toString()}`);
    }
    const out = proc.stdout.toString("utf8");
    if (!out.startsWith("READ ")) {
      throw new Error(`unexpected read output: ${out}`);
    }
    return out;
  }

  async kill(step: string): Promise<string> {
    const child = new LineChild([this.binary], {
      cwd: this.folder,
      env: { ...this.env, FAULT_STEP: step },
    });
    try {
      const m = await child.readMarker(30_000);
      return m;
    } finally {
      child.kill("SIGKILL");
      const code = await child.waitExit(10_000);
      if (code !== -9) {
        throw new Error(`expected SIGKILL (-9) for ${step}, got ${code}`);
      }
    }
  }

  rememberApproval(rows: Record<string, Array<Record<string, any>>>, key: string): void {
    const matches = unpack(rows.signals).filter((r) => r.signal_id === key);
    if (matches.length !== 1) throw new Error(`expected 1 signal ${key}, found ${matches.length}`);
    const claim = matches[0];
    if (claim.status !== "InFlight") throw new Error(`signal ${key} not InFlight`);
    this.env.FAULT_APPROVAL = canonical(claim);
  }

  reopenTwice(step: string): Record<string, Array<Record<string, any>>> {
    const first = this.read();
    const after = this.state();
    if (first !== this.read() || !deepEqual(after, this.state())) {
      throw new Error(`${step}: second reopen diverged`);
    }
    return after;
  }
}

export async function withPrepared<T>(
  trial: Trial,
  step: string,
  fn: (child: LineChild) => Promise<T>,
  extraEnv: Record<string, string> = {},
): Promise<T> {
  const child = new LineChild([trial.binary], {
    cwd: trial.folder,
    env: { ...trial.env, FAULT_STEP: step, ...extraEnv },
  });
  try {
    const ready = await child.readMarker(30_000);
    if (ready !== "READY") {
      throw new Error(`expected READY for ${step}, got ${ready}`);
    }
    return await fn(child);
  } finally {
    child.kill("SIGKILL");
    const code = await child.waitExit(10_000);
    if (code !== -9) {
      throw new Error(`expected SIGKILL (-9) for prepared ${step}, got ${code}`);
    }
  }
}

/** Build the isolated disposable fault writer (candidate mode), mirroring fault_transactions.build. */
export function buildFaultWriter(folder: string): string {
  const dest = join(folder, "candidate");
  mkdirSync(dest, { recursive: true });
  for (const name of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, name), join(dest, name));
  }
  for (const name of ["packages", "apps/demo", "apps/cli", "apps/bench", "apps/dev-cli", "apps/sim"]) {
    cpSync(join(ROOT, name), join(dest, name), { recursive: true });
  }
  const demo = join(dest, "apps/demo");
  const unused = join(dest, "unused-demo");
  renameSync(demo, unused);
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(unused, "package.blood"), join(demo, "package.blood"));

  const writerSrc = resolveFixturePath("verify/faults/fault_writer.blood.in", "scripts/fault_writer.blood.in");
  const raceSrc = resolveFixturePath("verify/faults/fault_race.blood.in", "scripts/fault_race.blood.in");
  const sagaSrc = resolveFixturePath("verify/faults/fault_saga.blood.in", "scripts/fault_saga.blood.in");
  copyFileSync(writerSrc, join(demo, "main.blood"));
  copyFileSync(raceSrc, join(demo, "race.blood"));
  copyFileSync(sagaSrc, join(demo, "recovery.blood"));

  const machine = readFileSync(join(ROOT, "packages/stores/conformance/suites/faults/fault_order.blood"), "utf8");
  writeFileSync(
    join(demo, "order.blood"),
    machine.replace("namespace flatline.store.conformance", "namespace flatline.example.demo"),
  );

  const check = Bun.spawnSync(
    ["blood", "--frozen", "--json", "check", relative(dest, join(demo, "main.blood"))],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  const report = JSON.parse(check.stdout.toString("utf8"));
  if (check.exitCode !== 0 || !report.ok || (report.diagnostics && report.diagnostics.length > 0)) {
    throw new Error(`blood check failed: ${JSON.stringify(report.diagnostics ?? report)}`);
  }
  const binary = join(dest, "writer");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  if (built.exitCode !== 0) {
    throw new Error(`blood build failed: ${built.stderr.toString()}`);
  }
  console.log(
    JSON.stringify({
      legacy: false,
      wait_cut: false,
      boundary_clock: false,
      evaluated: report.evaluated,
      sha256: sha256Hex(readFileSync(binary)),
    }),
  );
  return binary;
}

export const ADMIN = "/admin/v1";
export const PARKED = "/workflows/order%3Ademo-crash-1";
export const COMPLETE = "/workflows/order%3Ademo-ok-1";
export const RESOLVE = "/intents/reconcile";

export function cleanDemoEnv(extra: Record<string, string> = {}): Record<string, string> {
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
  return { ...env, ...extra };
}

export async function httpRequest(
  port: number,
  path: string,
  body: unknown = null,
  expected = 200,
  prefix = ADMIN,
): Promise<any> {
  const url = `http://127.0.0.1:${port}${prefix}${path}`;
  const resp = await fetch(url, {
    method: body === null ? "GET" : "POST",
    headers: body === null ? undefined : { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body),
  });
  const raw = await resp.text();
  if (resp.status !== expected) {
    throw new Error(`HTTP ${path} expected ${expected}, got ${resp.status}: ${raw}`);
  }
  return expected === 200 ? parseJsonStrict(raw) : null;
}

export async function submitOrder(port: number, orderId: string, crash: boolean): Promise<void> {
  await httpRequest(
    port,
    "/orders",
    {
      order_id: orderId,
      customer_id: "upgrade-test",
      amount_cents: 12900,
      simulate_crash_on_charge: crash,
    },
    201,
    "",
  );
}

export async function waitFor(
  port: number,
  path: string,
  predicate: (detail: any) => unknown,
  timeoutMs = 30_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const detail = await httpRequest(port, path);
    if (predicate(detail)) return detail;
    if (Date.now() >= deadline) {
      throw new Error(`waitFor timeout on ${path}: ${canonical(detail)}`);
    }
    await Bun.sleep(100);
  }
}

export function completed(detail: any): boolean {
  return detail.envelope.status_tag === "Completed";
}

export function verifyBinding(original: any, reopened: any): any {
  const oldEnv = original.envelope;
  if ("definition_version" in oldEnv) {
    if (!deepEqual(reopened, original)) {
      throw new Error("reopened workflow diverged from bound original");
    }
    return reopened;
  }
  const wf = oldEnv.workflow_id;
  const newEnv = reopened.envelope;
  const expectedEnv = {
    ...oldEnv,
    definition_version: 1,
    closure: "Open",
    revision: Number(oldEnv.revision) + 1,
    updated_at_ns: newEnv.updated_at_ns,
  };
  if (!deepEqual(newEnv, expectedEnv)) {
    throw new Error("unexpected migrated envelope");
  }
  const log = original.audit_log;
  const migration = reopened.audit_log[reopened.audit_log.length - 1];
  const intents = original.intents.map((command: any) => ({ ...command, retry_profile: null }));
  const expectedReopened = {
    ...original,
    envelope: newEnv,
    intents,
    audit_log: [...log, migration],
  };
  if (!deepEqual(reopened, expectedReopened)) {
    throw new Error("unexpected migrated workflow record");
  }
  const expectedMigration = {
    workflow_id: wf,
    seq: log.length + 1,
    revision: newEnv.revision,
    at_ns: newEnv.updated_at_ns,
    kind: "DefinitionMigrated",
    event_name: "definition_migration",
    idempotency_key: "",
    detail: migration.detail,
  };
  if (!deepEqual(migration, expectedMigration)) {
    throw new Error("unexpected DefinitionMigrated audit entry");
  }
  const expectedDetail = {
    workflow_id: wf,
    workflow_type: oldEnv.workflow_type,
    expected_revision: oldEnv.revision,
    expected_definition: 0,
    target_definition: 1,
    operator: "flatline-demo",
    quarantine: false,
    accepted_events: [
      "activity.succeeded",
      "activity.failed",
      "activity.dead_letter",
      "activity.unknown_outcome",
    ],
    accepted_activities: [
      "reserve_inventory",
      "charge_payment",
      "ship_order",
      "refund_payment",
      "release_inventory",
    ],
    evidence_ref: "cli-v0.1.0/order.fulfillment/v1",
  };
  if (!deepEqual(parseJsonStrict(migration.detail), expectedDetail)) {
    throw new Error("unexpected DefinitionMigrated detail");
  }
  return reopened;
}

export function refuseOpen(
  candidate: string,
  db: string,
  diagnostic: string,
  offline = false,
): void {
  const before = dbSnapshot(db);
  const command = [candidate, "--port", "0"];
  const env = cleanDemoEnv();
  if (offline) command.push("--upgrade-v1-offline");
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const result = Bun.spawnSync(command, { env, stdout: "pipe", stderr: "pipe" });
  const stderr = result.stderr.toString("utf8");
  if (result.exitCode !== 1 || !stderr.includes(diagnostic)) {
    throw new Error(`expected refusal (${diagnostic}), got code=${result.exitCode}: ${stderr}`);
  }
  if (!deepEqual(before, dbSnapshot(db))) {
    throw new Error("refused open modified the journal");
  }
}

export async function withDemo<T>(
  binary: string,
  db: string,
  opts: { seed?: boolean; upgrade?: boolean },
  fn: (port: number) => Promise<T>,
): Promise<T> {
  const command = [binary, "--port", "0"];
  const env = cleanDemoEnv();
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  if (opts.upgrade) command.push("--upgrade-v1-offline");
  if (opts.seed) command.push("--seed-demo");
  const proc = Bun.spawn(command, {
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  try {
    let banner = "";
    const deadline = Date.now() + 30_000;
    let port: number | null = null;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const res = await Promise.race([
        reader.read(),
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), Math.min(remaining, 1000))),
      ]);
      if (res === "timeout") continue;
      if (res.done) {
        throw new Error(`demo exited before listening: ${JSON.stringify(banner)}`);
      }
      banner += decoder.decode(res.value, { stream: true });
      const match = /127\.0\.0\.1:(\d+)\s/.exec(banner);
      if (match) {
        port = Number.parseInt(match[1], 10);
        break;
      }
    }
    if (port === null) {
      throw new Error("demo startup timeout");
    }
    return await fn(port);
  } finally {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
    await proc.exited;
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
}

/** Ensure parent directory exists before writing a file. */
export function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}
