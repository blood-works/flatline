/** Subprocess worker controller, fault-injection Trial, and disposable fault writer builder. */
import { Database } from "bun:sqlite";
import { copyFileSync, cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import {
  deepEqual,
  normalizeValue,
  resolveFixturePath,
  ROOT,
  sha256Hex,
  TABLES,
  unpack,
} from "./metrics.ts";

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
