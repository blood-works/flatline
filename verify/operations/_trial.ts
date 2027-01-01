/** Shared isolated journal trial runtime for operations & history verification harnesses. */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "../trials/trial-history.ts";

export const ROOT = resolve(import.meta.dir, "../..");
export const BIAS = 1n << 63n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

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

const UNPACK_KEYS = new Set([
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

export function require(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  }
}

export function normalizeInt(v: unknown): unknown {
  if (typeof v === "bigint") {
    return v >= MIN_SAFE && v <= MAX_SAFE ? Number(v) : v;
  }
  return v;
}

export function normalizeRow(row: Record<string, unknown>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeInt(v);
  }
  return out;
}

/** Locate a fault fixture in verify/faults/ (post-Wave-2) or scripts/ (pre-Wave-2). */
export function findFixture(name: string): string {
  for (const dir of ["verify/faults", "scripts"]) {
    const candidate = join(ROOT, dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Missing fixture ${name} in verify/faults or scripts`);
}

/**
 * Decode XOR-biased u64 SQL columns back into unsigned integers.
 * Values exceeding Number.MAX_SAFE_INTEGER (such as UTC ns timestamps) are kept as bigint.
 */
export function unpack(rows: Array<Record<string, any>>): Array<Record<string, any>> {
  return rows.map((row) => {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(row)) {
      if ((key.endsWith("_ns") || UNPACK_KEYS.has(key)) && isJsonInt(value)) {
        const decoded = toBigInt(value) + BIAS;
        out[key] = normalizeInt(decoded);
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

export function sqliteBackup(srcPath: string, destPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(destPath + suffix, { force: true });
  }
  const db = new Database(srcPath, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

export async function withPostgres<T>(port: number, fn: (url: string) => Promise<T> | T): Promise<T> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid port");
  }
  const name = `flatline_upgrade_${randomBytes(12).toString("hex")}`;
  const password = process.env.PGPASSWORD;
  if (password === undefined) {
    throw new Error("PGPASSWORD environment variable is required");
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("PG")) env[k] = v;
  }
  env.PGPASSWORD = password;
  env.PGSSLMODE = "disable";
  const args = ["-w", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", name];
  const create = Bun.spawnSync(["createdb", ...args], { env, stdout: "pipe", stderr: "pipe" });
  require(
    create.exitCode === 0,
    `createdb failed: ${new TextDecoder().decode(create.stderr ?? new Uint8Array())}`,
  );
  const url = `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${name}?sslmode=disable`;
  try {
    return await fn(url);
  } finally {
    const drop = Bun.spawnSync(["dropdb", "--force", ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (drop.exitCode !== 0) {
      throw new Error(
        `dropdb failed: ${new TextDecoder().decode(drop.stderr ?? new Uint8Array())}`,
      );
    }
  }
}

export async function readFirstLineWithTimeout(
  stream: ReadableStream<Uint8Array>,
  timeoutMs: number,
  label: string,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        return buf.slice(0, nl).replace(/\r$/, "");
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timeout waiting for ${label}`);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timeout waiting for ${label}`)), remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (chunk.done) {
        return buf.replace(/\r?\n$/, "");
      }
      buf += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore stream cancel errors on exit.
    }
  }
}

export class Trial {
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
    require(this.url, "psql requires a PostgreSQL URL");
    const target = new URL(this.url);
    const env: Record<string, string> = {
      ...this.env,
      PGPASSWORD: process.env.PGPASSWORD ?? "",
      PGSSLMODE: "disable",
    };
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
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      },
    );
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    if (proc.exitCode !== 0) {
      throw new Error(`psql failed (${proc.exitCode}): ${stderr || stdout}`);
    }
    return stdout.trim();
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
        schema += `CREATE TRIGGER cut AFTER INSERT OR UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION fault_write();\n`;
      }
      this.psql(schema);
    } else {
      for (const table of TABLES) {
        for (const op of ["INSERT", "UPDATE", "DELETE"] as const) {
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
        db.exec(schema);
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
        db.exec("PRAGMA busy_timeout = 10000");
        if (arm) db.exec(arm);
        rows = {};
        for (const name of tables) {
          const raw = db.query(`SELECT * FROM ${name}`).all() as Array<Record<string, unknown>>;
          rows[name] = raw.map(normalizeRow);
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
    const proc = Bun.spawnSync([this.binary], {
      cwd: this.folder,
      env: { ...this.env, FAULT_STEP: "read" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    const out = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    const err = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    require(proc.exitCode === 0, `read failed (${proc.exitCode}): ${err || out}`);
    require(out.startsWith("READ "), out);
    return out;
  }

  async kill(step: string): Promise<string> {
    const child = Bun.spawn([this.binary], {
      cwd: this.folder,
      env: { ...this.env, FAULT_STEP: step },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    let marker = "";
    try {
      marker = (await readFirstLineWithTimeout(child.stdout, 30_000, step)).trim();
      require(marker.length > 0 && child.exitCode === null, [step, marker]);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      try {
        child.stdin.end();
      } catch {
        // Ignore pipe close after kill.
      }
    }
    require(
      child.signalCode === "SIGKILL" || child.exitCode === 137,
      [step, child.signalCode, child.exitCode],
    );
    return marker;
  }

  rememberApproval(rows: Record<string, Array<Record<string, any>>>, key: string): void {
    const matches = unpack(rows.signals!).filter((r) => r.signal_id === key);
    require(matches.length === 1, `expected single signal ${key}`);
    const claim = matches[0]!;
    require(claim.status === "InFlight", claim);
    this.env.FAULT_APPROVAL = canonical(claim);
  }

  reopenTwice(step: string): Record<string, Array<Record<string, any>>> {
    const first = this.read();
    const after = this.state();
    require(first === this.read() && canonical(after) === canonical(this.state()), [
      step,
      "second reopen",
    ]);
    return after;
  }

  importJournal(
    current: string,
    before: Record<string, Array<Record<string, any>>>,
  ): Record<string, Array<Record<string, any>>> {
    this.binary = current;
    // The legacy process is gone and these databases have no other clients.
    this.env.FAULT_UPGRADE = "isolated";
    this.read();
    delete this.env.FAULT_UPGRADE;
    const after = this.reopenTwice("upgrade");
    require(toBigInt(after.workflows![0]!.definition_version) === 0n, after.workflows![0]);
    for (const table of TABLES) {
      const oldRows = before[table]!;
      const fields = oldRows.length > 0 ? Object.keys(oldRows[0]!) : [];
      const newRows = after[table]!.map((r) => {
        const projected: Record<string, any> = {};
        for (const k of fields) projected[k] = r[k];
        return projected;
      });
      newRows.sort((a, b) => {
        const sa = canonical(a);
        const sb = canonical(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
      require(canonical(oldRows) === canonical(newRows), table);
    }
    return after;
  }
}

export function snapshotJournal(original: Trial): string {
  if (!original.url) {
    const backup = join(original.folder, "backup.db");
    sqliteBackup(join(original.folder, "journal.db"), backup);
    return backup;
  }
  const url = new URL(original.url);
  const env: Record<string, string> = {
    ...original.env,
    PGPASSWORD: process.env.PGPASSWORD ?? "",
    PGSSLMODE: "disable",
  };
  const proc = Bun.spawnSync(
    [
      "pg_dump",
      "-w",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-p",
      url.port || "5432",
      "--no-owner",
      "--no-acl",
      url.pathname.slice(1),
    ],
    { env, stdout: "pipe", stderr: "pipe", timeout: 30_000 },
  );
  require(
    proc.exitCode === 0,
    `pg_dump failed: ${new TextDecoder().decode(proc.stderr ?? new Uint8Array())}`,
  );
  return new TextDecoder().decode(proc.stdout ?? new Uint8Array());
}

export function restoreJournal(backup: string, trial: Trial): void {
  if (trial.url) {
    // pg_dump >=17 emits a session setting absent from PostgreSQL 16.
    const marker = "CREATE TABLE ";
    const idx = backup.indexOf(marker);
    if (idx >= 0) {
      const preamble = backup.slice(0, idx).replace("SET transaction_timeout = 0;\n", "");
      trial.psql(preamble + backup.slice(idx));
    } else {
      trial.psql(backup.replace("SET transaction_timeout = 0;\n", ""));
    }
  } else {
    const dest = join(trial.folder, "journal.db");
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(dest + suffix, { force: true });
    }
    copyFileSync(backup, dest);
  }
}

export async function commitStep(
  trial: Trial,
  step: string,
): Promise<Record<string, Array<Record<string, any>>>> {
  const result = await trial.kill(step);
  require(result === "COMMIT", [step, result]);
  return trial.reopenTwice(step);
}
