#!/usr/bin/env bun
/**
 * Real-process SIGKILL, 3-process SQLite contention, and external progress watchdog verification.
 * Exercises actual OS process termination and concurrent SQLite writers against the compiled
 * native Flatline operations worker binary on disk SQLite (WAL + FULL).
 */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical } from "../trials/trial-history.ts";
import { readFirstLineWithTimeout } from "./_trial.ts";
import { build, LIMITS, profile, require, Trial } from "./operations.ts";

const COMPETITOR_SCRIPT = `
import { Database } from "bun:sqlite";
const dbPath = process.env.COMP_DB_PATH!;
const db = new Database(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");
let stopped = false;
let lockCycles = 0;
process.stdin.resume();
process.stdin.on("data", () => { stopped = true; });
process.stdin.on("end", () => { stopped = true; });
console.log("READY");
async function loop() {
  while (!stopped) {
    try {
      db.exec("BEGIN IMMEDIATE");
      db.query("SELECT COUNT(*) FROM intents").get();
      await Bun.sleep(10);
      db.exec("ROLLBACK");
      lockCycles += 1;
    } catch {
      try { db.exec("ROLLBACK"); } catch {}
    }
    await Bun.sleep(35);
  }
  db.close();
  console.error(String(lockCycles));
}
loop();
`;

interface WatchdogResult {
  samples: number;
  finalSettled: number;
  maxStallMs: number;
}

function settledIntentCount(dbPath: string): number {
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;");
    const row = db
      .query(
        "SELECT COUNT(*) AS cnt FROM intents WHERE status IN ('Succeeded', 'Failed', 'DeadLetter', 'UnknownOutcome')",
      )
      .get() as { cnt: number };
    return row.cnt;
  } finally {
    db.close();
  }
}

function checkSqliteIntegrity(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;");
    const row = db.query("PRAGMA integrity_check").get() as Record<string, string>;
    const value = Object.values(row)[0];
    require(value === "ok", `SQLite PRAGMA integrity_check failed: ${value}`);
  } finally {
    db.close();
  }
}

async function runWithProgressWatchdog<T>(
  dbPath: string,
  targetCount: number,
  stallLimitMs: number,
  pollMs: number,
  task: Promise<T>,
): Promise<{ result: T; watchdog: WatchdogResult }> {
  let done = false;
  let lastCount = settledIntentCount(dbPath);
  let lastProgressAt = performance.now();
  let maxStallMs = 0;
  let samples = 0;

  const watchdogPromise = (async (): Promise<WatchdogResult> => {
    while (!done) {
      await Bun.sleep(pollMs);
      if (done) break;
      samples += 1;
      let current = lastCount;
      try {
        current = settledIntentCount(dbPath);
      } catch {
        // Transient lock while inspecting; keep tracking stall wall time.
      }
      const now = performance.now();
      if (current > lastCount) {
        lastCount = current;
        lastProgressAt = now;
      } else if (current < targetCount) {
        const stallMs = now - lastProgressAt;
        if (stallMs > maxStallMs) maxStallMs = stallMs;
        if (stallMs > stallLimitMs) {
          throw new Error(
            `watchdog stall detected: settled=${current}/${targetCount} unchanged for ${Math.round(stallMs)}ms (limit ${stallLimitMs}ms)`,
          );
        }
      }
    }
    return { samples, finalSettled: settledIntentCount(dbPath), maxStallMs };
  })();

  try {
    const result = await Promise.race([
      task.then((value) => {
        done = true;
        return value;
      }),
      watchdogPromise.then(() => {
        throw new Error("watchdog exited before task completed");
      }),
    ]);
    const watchdog = await watchdogPromise;
    return { result, watchdog };
  } catch (err) {
    done = true;
    await watchdogPromise.catch(() => {});
    throw err;
  }
}

function seedJournal(binary: string, work: string, count: number): Trial {
  const t = new Trial(work, binary);
  for (const k of Object.keys(t.env)) {
    if (k.startsWith("OPS_")) delete t.env[k];
  }
  const seed = Bun.spawnSync([binary], {
    cwd: work,
    env: { ...t.env, OPS_COUNT: String(count) },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  require(
    seed.exitCode === 0,
    `OPS_COUNT failed: ${new TextDecoder().decode(seed.stderr ?? new Uint8Array())}`,
  );
  return t;
}

function assertConvergedWithoutDuplicates(t: Trial, total: number): void {
  const dbPath = join(t.folder, "journal.db");
  checkSqliteIntegrity(dbPath);
  const state = t.state();
  const intents = state.intents ?? [];
  require(intents.length === total, `expected ${total} intents, found ${intents.length}`);

  let pending = 0;
  let inFlight = 0;
  let succeeded = 0;
  let unknown = 0;
  for (const row of intents) {
    if (row.status === "Pending") pending += 1;
    else if (row.status === "InFlight") inFlight += 1;
    else if (row.status === "Succeeded") succeeded += 1;
    else if (row.status === "UnknownOutcome") unknown += 1;
  }
  require(pending === 0 && inFlight === 0, `unsettled intents: pending=${pending} inFlight=${inFlight}`);
  require(
    succeeded + unknown === total,
    `unexpected intent status mix: succeeded=${succeeded} unknown=${unknown} total=${total}`,
  );
  require(unknown >= Math.floor(total / 4), `expected >= ${Math.floor(total / 4)} UnknownOutcome, got ${unknown}`);

  // Prove zero double execution: every idempotency_key has at most one ActivityCompleted audit entry.
  const completedByKey = new Map<string, number>();
  for (const row of state.audit_log ?? []) {
    if (row.kind === "ActivityCompleted") {
      const k = String(row.idempotency_key);
      completedByKey.set(k, (completedByKey.get(k) ?? 0) + 1);
    }
  }
  for (const [key, count] of completedByKey) {
    require(count === 1, `duplicate ActivityCompleted detected for ${key}: count=${count}`);
  }
  require(
    completedByKey.size === succeeded,
    `audit mismatch: ${completedByKey.size} completed audits vs ${succeeded} succeeded intents`,
  );
}

async function runSigkillWave(t: Trial, workerCount: number, waveLabel: string): Promise<void> {
  const procs = Array.from({ length: workerCount }, (_, idx) =>
    Bun.spawn([t.binary], {
      cwd: t.folder,
      env: { ...t.env, OPS_WORKER: `${waveLabel}-${idx}` },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
  try {
    for (const p of procs) {
      const line = await readFirstLineWithTimeout(p.stdout, LIMITS.startup_s * 1000, "startup timeout");
      require(line === "READY", `worker failed startup in ${waveLabel}: ${line}`);
    }
    for (const p of procs) {
      const stdin = p.stdin as import("bun").FileSink;
      stdin.write("!");
      stdin.end();
    }
    // Let workers execute real SQLite WAL commits before killing every process mid-flight.
    await Bun.sleep(140);
    for (const p of procs) {
      if (p.exitCode === null) p.kill("SIGKILL");
    }
    await Promise.all(procs.map((p) => p.exited));
  } finally {
    for (const p of procs) {
      if (p.exitCode === null) {
        p.kill("SIGKILL");
        await p.exited;
      }
    }
  }
}

export async function verifySigkillRecovery(binary: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "flatline-sigkill-"));
  try {
    const total = 64;
    const t = seedJournal(binary, work, total);
    await runSigkillWave(t, 4, "killwave1");
    await runSigkillWave(t, 2, "killwave2");

    // Clean recovery & drain supervised by watchdog; must converge with zero corruption or duplicates.
    const dbPath = join(t.folder, "journal.db");
    const { watchdog } = await runWithProgressWatchdog(
      dbPath,
      total,
      10_000,
      200,
      profile(t, 4),
    );
    require(watchdog.finalSettled === total, `expected ${total} settled, got ${watchdog.finalSettled}`);
    assertConvergedWithoutDuplicates(t, total);

    const settled = t.state();
    await profile(t, 2, false, { phase: "idle" });
    require(canonical(t.state()) === canonical(settled), "idle restart mutated state after SIGKILL recovery");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function verifyMultiProcessContentionWithWatchdog(binary: string): Promise<{
  competitorCommits: number;
  maxStallMs: number;
}> {
  const work = mkdtempSync(join(tmpdir(), "flatline-3proc-"));
  try {
    const total = 48;
    const t = seedJournal(binary, work, total);
    const dbPath = join(t.folder, "journal.db");

    // Launch 3 competing OS processes contending for SQLite BEGIN IMMEDIATE write locks on journal.db.
    const competitors = Array.from({ length: 3 }, (_, idx) =>
      Bun.spawn(["bun", "-e", COMPETITOR_SCRIPT], {
        cwd: work,
        env: { ...process.env, COMP_DB_PATH: dbPath, COMP_WORKER_ID: `comp-${idx}` },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      }),
    );

    let competitorLockCycles = 0;
    try {
      for (const proc of competitors) {
        const ready = await readFirstLineWithTimeout(proc.stdout, 10_000, "competitor startup timeout");
        require(ready === "READY", `competitor failed startup: ${ready}`);
      }

      const { watchdog } = await runWithProgressWatchdog(
        dbPath,
        total,
        10_000,
        200,
        profile(t, 4),
      );
      require(watchdog.finalSettled === total, `expected ${total} settled, got ${watchdog.finalSettled}`);

      for (const proc of competitors) {
        const stdin = proc.stdin as import("bun").FileSink;
        stdin.write("stop\n");
        stdin.end();
      }
      for (const proc of competitors) {
        const out = (await new Response(proc.stderr).text()).trim();
        await proc.exited;
        const parsed = Number.parseInt(out.split(/\r?\n/).at(-1) ?? "0", 10);
        if (Number.isFinite(parsed)) competitorLockCycles += parsed;
      }
      require(
        competitorLockCycles >= 6,
        `expected active competing OS lock contenders, got ${competitorLockCycles} lock cycles`,
      );
      assertConvergedWithoutDuplicates(t, total);
      return { competitorCommits: competitorLockCycles, maxStallMs: Math.round(watchdog.maxStallMs) };
    } finally {
      for (const proc of competitors) {
        if (proc.exitCode === null) {
          proc.kill("SIGKILL");
          await proc.exited;
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function verifyWatchdogDetectsStall(binary: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "flatline-watchdog-neg-"));
  try {
    const t = seedJournal(binary, work, 8);
    const dbPath = join(t.folder, "journal.db");
    let caught = false;
    try {
      await runWithProgressWatchdog(
        dbPath,
        8,
        350,
        80,
        Bun.sleep(2_000),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      require(msg.includes("watchdog stall detected"), `unexpected error: ${msg}`);
      caught = true;
    }
    require(caught, "watchdog failed to detect simulated stall");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const folder = mkdtempSync(join(tmpdir(), "flatline-kill-watchdog-build-"));
  try {
    const [binary, evaluated] = build(folder);
    await verifySigkillRecovery(binary);
    const contention = await verifyMultiProcessContentionWithWatchdog(binary);
    await verifyWatchdogDetectsStall(binary);
    console.log(
      `Real-process SIGKILL, 3-process SQLite contention (${contention.competitorCommits} competing lock cycles, maxStallMs=${contention.maxStallMs}), and watchdog verified on ${evaluated}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
