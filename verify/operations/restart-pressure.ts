#!/usr/bin/env bun
/** Bounded restart comparisons on synthetic journals and a disposable PG16 server. */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";

import { canonical } from "../trials/trial-history.ts";
import {
  build,
  CLIENTS,
  LIMITS,
  type PressureProbe,
  require,
  type Trial,
  trial,
} from "./operations.ts";

// One variable changes per trial. Keep one baseline on either side of the run.
export const MODES = ["before", "lock", "cpu", "writes", "after"] as const;
export const SCHEDULES: ReadonlyArray<readonly ["sqlite" | "pg", number, number]> = [
  ["sqlite", 8, 128],
  ["pg", 1, 256],
  ["sqlite", 32, 256],
];
export const HOLD_S = 1;
export const CPU_TASKS = 2;

const CPU_SCRIPT = `
const start = process.cpuUsage();
let stopped = false;
process.stdin.resume();
process.stdin.on("data", () => { stopped = true; });
process.stdin.on("end", () => { stopped = true; });
console.log("ready");
const until = performance.now() + 50_000;
async function burn() {
  while (!stopped && performance.now() < until) {
    let total = 0;
    for (let i = 0; i < 500_000; i++) total += i;
    if (total < 0) console.log(total);
    await new Promise((r) => setTimeout(r, 0));
  }
  const diff = process.cpuUsage(start);
  console.log(((diff.user + diff.system) / 1e6).toFixed(6));
}
burn();
`;

class LineReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";
  private done = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  async readLine(timeoutMs: number, label: string): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl).replace(/\r$/, "");
        this.buffer = this.buffer.slice(nl + 1);
        return line;
      }
      if (this.done) {
        const rest = this.buffer.replace(/\r?\n$/, "");
        this.buffer = "";
        return rest;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(label);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const res = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(label)), remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (res.done) {
        this.done = true;
      } else {
        this.buffer += this.decoder.decode(res.value, { stream: true });
      }
    }
  }

  async close(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      // Ignore cancel errors.
    }
  }
}

interface PgSession {
  query: (sql: string) => Promise<string>;
  pid: number;
  close: () => Promise<void>;
}

async function openWriter(t: Trial): Promise<PgSession> {
  /** Return a private connection, never a store connection or an inherited PG URL. */
  require(t.url, "writer requires PostgreSQL URL");
  const target = new URL(t.url);
  const env: Record<string, string> = {
    ...t.env,
    PGPASSWORD: process.env.PGPASSWORD ?? "",
    PGSSLMODE: "disable",
  };
  const proc = Bun.spawn(
    [
      "psql",
      "-XqAtw",
      "-v",
      "ON_ERROR_STOP=1",
      "-h",
      "127.0.0.1",
      "-p",
      target.port || "5432",
      "-U",
      "postgres",
      target.pathname.slice(1),
    ],
    { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  );
  const reader = new LineReader(proc.stdout);
  const stdin = proc.stdin as import("bun").FileSink;

  const query = async (sql: string): Promise<string> => {
    stdin.write(`${sql};\n`);
    await stdin.flush();
    const result = (await reader.readLine(5_000, "pressure SQL timeout")).trim();
    require(result.length > 0, "pressure SQL failed");
    return result;
  };

  const close = async (): Promise<void> => {
    await reader.close();
    try {
      stdin.end();
    } catch {
      // Ignore already closed stdin.
    }
    try {
      proc.kill("SIGKILL");
    } catch {
      // Ignore already dead process.
    }
    await Promise.race([proc.exited, Bun.sleep(5_000)]);
  };

  try {
    const pid = Number.parseInt(await query("SELECT pg_backend_pid()"), 10);
    return { query, pid, close };
  } catch (err) {
    await close();
    throw err;
  }
}

export class Probe implements PressureProbe {
  mode: string;
  pid = 0;
  otherPid = 0;
  stats: Record<string, any> = {
    lock_samples: 0,
    wal_samples: 0,
    samples: 0,
  };

  constructor(mode: string) {
    this.mode = mode;
  }

  clients(t: Trial): number {
    // Count every worker, including idle clients. Exclude only the
    // fixture connections identified before the starting signal.
    const counts = t.psql(
      "SELECT count(*), count(*) FILTER (WHERE wait_event_type='Lock'), " +
        "count(*) FILTER (WHERE wait_event IN ('WALSync','WALWrite')) " +
        `${CLIENTS} AND pid NOT IN (${this.pid},${this.otherPid})`,
    );
    const [total, locks, wal] = counts.split("|").map((x) => Number.parseInt(x, 10)) as [
      number,
      number,
      number,
    ];
    this.stats.lock_samples += locks;
    this.stats.wal_samples += wal;
    this.stats.samples += total;
    return total;
  }

  async withCompete<T>(t: Trial, fn: () => Promise<T>): Promise<T> {
    if (this.mode === "combined") {
      const cpu = new Probe("cpu");
      const writes = new Probe("writes");
      try {
        // Take the timed lock last, immediately before the gate opens.
        return await cpu.withCompete(t, () =>
          writes.withCompete(t, () => {
            this.otherPid = writes.pid;
            return this.background(t, fn);
          }),
        );
      } finally {
        for (const [source, key] of [
          [cpu, "cpu_s"],
          [writes, "commits"],
        ] as const) {
          if (Object.prototype.hasOwnProperty.call(source.stats, key)) {
            this.stats[key] = source.stats[key];
          }
        }
      }
    }
    return this.background(t, fn);
  }

  private async background<T>(t: Trial, fn: () => Promise<T>): Promise<T> {
    if (this.mode === "cpu") {
      const children: Array<{ proc: ReturnType<typeof Bun.spawn>; reader: LineReader }> = [];
      try {
        for (let i = 0; i < CPU_TASKS; i++) {
          const proc = Bun.spawn([process.execPath, "-e", CPU_SCRIPT], {
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          });
          const reader = new LineReader(proc.stdout);
          children.push({ proc, reader });
          const ready = await reader.readLine(5_000, "CPU task startup");
          require(ready === "ready", "CPU task startup");
        }
        const result = await fn();
        const times: number[] = [];
        for (const { proc, reader } of children) {
          const stdin = proc.stdin as import("bun").FileSink;
          stdin.write("!");
          stdin.end();
          const line = await reader.readLine(5_000, "CPU task lost");
          const code = await Promise.race([
            proc.exited,
            Bun.sleep(5_000).then(() => -1),
          ]);
          require(code === 0, "CPU task lost");
          times.push(Math.round(Number.parseFloat(line) * 1000) / 1000);
        }
        this.stats.cpu_s = times;
        require(Math.min(...times) > 0, "CPU task lost");
        return result;
      } finally {
        for (const { proc, reader } of children) {
          await reader.close();
          try {
            if (proc.exitCode === null) proc.kill("SIGKILL");
          } catch {
            // Ignore.
          }
          await Promise.race([proc.exited, Bun.sleep(5_000)]);
        }
      }
    }

    if (this.mode === "lock" || this.mode === "writes" || this.mode === "combined") {
      let stopped = false;
      let wakeStop: (() => void) | null = null;
      const stopPromise = new Promise<void>((r) => {
        wakeStop = r;
      });
      let resolveArmed!: () => void;
      const armedPromise = new Promise<void>((r) => {
        resolveArmed = r;
      });

      const waitStopOrMs = (ms: number) =>
        stopped ? Promise.resolve() : Promise.race([stopPromise, Bun.sleep(ms)]);

      const competeTask = (async () => {
        let pgSession: PgSession | null = null;
        let loadDb: Database | null = null;
        let lockDb: Database | null = null;
        try {
          if (!t.url && this.mode === "writes") {
            loadDb = new Database(join(t.folder, "load.db"), { create: true });
            loadDb.exec("PRAGMA journal_mode=WAL");
            loadDb.exec("PRAGMA synchronous=FULL");
            loadDb.exec("CREATE TABLE pressure (n INTEGER)");
            loadDb.exec("INSERT INTO pressure VALUES(0)");
          } else if (t.url) {
            pgSession = await openWriter(t);
            this.pid = pgSession.pid;
            if (this.mode === "writes") {
              await pgSession.query(
                "CREATE TABLE pressure(n int); INSERT INTO pressure VALUES(0) RETURNING n",
              );
            }
          }

          if (this.mode === "lock" || this.mode === "combined") {
            if (t.url) {
              await pgSession!.query("BEGIN; LOCK TABLE intents IN ACCESS EXCLUSIVE MODE; SELECT 1");
            } else {
              lockDb = new Database(join(t.folder, "journal.db"));
              lockDb.exec("BEGIN IMMEDIATE");
            }
            const start = performance.now();
            resolveArmed();
            await waitStopOrMs(HOLD_S * 1000);
            if (t.url) {
              await pgSession!.query("ROLLBACK; SELECT 1");
            } else {
              lockDb!.exec("ROLLBACK");
            }
            this.stats.held_ms = Math.round((performance.now() - start) * 100) / 100;
          } else {
            const start = performance.now();
            let count = 0;
            while (!stopped && (performance.now() - start) / 1000 < LIMITS.drain_s + 5) {
              if (t.url) {
                count = Number.parseInt(
                  await pgSession!.query("UPDATE pressure SET n=n+1 RETURNING n"),
                  10,
                );
              } else {
                loadDb!.exec("UPDATE pressure SET n=n+1");
                count += 1;
              }
              resolveArmed();
              await waitStopOrMs(10);
            }
            this.stats.commits = count;
          }
        } finally {
          if (lockDb) {
            try {
              lockDb.close();
            } catch {
              // Ignore.
            }
          }
          if (loadDb) {
            try {
              loadDb.close();
            } catch {
              // Ignore.
            }
          }
          if (pgSession) {
            await pgSession.close();
          }
        }
      })();

      let result: T;
      try {
        await Promise.race([
          armedPromise,
          competeTask.then(() => {
            throw new Error("pressure task exited before arming");
          }),
          Bun.sleep(8_000).then(() => {
            throw new Error("pressure task startup");
          }),
        ]);
        result = await fn();
      } finally {
        stopped = true;
        wakeStop?.();
        await Promise.race([
          competeTask,
          Bun.sleep(10_000).then(() => {
            throw new Error("pressure task teardown timeout");
          }),
        ]);
      }

      if (this.mode === "lock" || this.mode === "combined") {
        require(this.stats.held_ms >= HOLD_S * 1000, "lock released early");
        require(!t.url || this.stats.lock_samples > 0, "no worker observed waiting on PG lock");
      } else {
        require(this.stats.commits > 1, "no competing writer");
      }
      return result;
    }

    return fn();
  }
}

export async function measure(
  binary: string,
  evaluated: string,
  port: number,
  modes: readonly string[] = MODES,
): Promise<void> {
  console.log(
    canonical({
      evaluated,
      sha256: createHash("sha256").update(readFileSync(binary)).digest("hex"),
      limits: LIMITS,
      host_cpus: cpus().length,
      hold_s: HOLD_S,
      cpu_tasks: CPU_TASKS,
    }),
  );
  let failures = 0;
  for (const [store, workers, size] of SCHEDULES) {
    for (const mode of modes) {
      const probe = new Probe(mode);
      const item: Record<string, any> = {
        store,
        workers,
        size,
        mode,
        observed: probe.stats,
      };
      try {
        const result = await trial(binary, store, port, workers, size, false, { probe });
        for (const k of ["active", "idle", "progress", "items_per_s"] as const) {
          item[k] = result[k];
        }
        item.version = result.plans.backlog.version;
        const p99Ns: Record<string, any> = {};
        for (const [k, v] of Object.entries<any>(result.latency_ns)) {
          if (k.startsWith("active_")) p99Ns[k] = v.p99;
        }
        item.p99_ns = p99Ns;
      } catch (error) {
        failures += 1;
        item.failure = error instanceof Error ? error.message : String(error);
      }
      console.log(canonical(item));
    }
  }
  require(failures === 0, `${failures} failed pressure schedules`);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun restart-pressure.ts --pg-port <port> [--combined]");
    process.exit(0);
  }
  let pgPort: number | null = null;
  let combined = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else if (arg === "--combined") {
      combined = true;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if (pgPort === null || !Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
    console.error("error: --pg-port is required");
    process.exit(2);
  }
  const work = mkdtempSync(join(tmpdir(), "flatline-pressure-build-"));
  try {
    const [binary, evaluated] = build(work);
    await measure(binary, evaluated, pgPort, combined ? ["combined"] : MODES);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
