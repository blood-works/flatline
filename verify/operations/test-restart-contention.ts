#!/usr/bin/env bun
/** Exercise a refused restart against a separate SQLite writer, then recover. */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical } from "../trials/trial-history.ts";
import { readFirstLineWithTimeout } from "./_trial.ts";
import { build, LIMITS, profile, require, Trial, verify } from "./operations.ts";

export async function check(binary: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "flatline-contention-"));
  try {
    const t = new Trial(work, binary);
    for (const k of Object.keys(t.env)) {
      if (k.startsWith("OPS_")) delete t.env[k];
    }
    const seed = Bun.spawnSync([binary], {
      cwd: work,
      env: { ...t.env, OPS_COUNT: "8" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    require(
      seed.exitCode === 0,
      `OPS_COUNT failed: ${new TextDecoder().decode(seed.stderr ?? new Uint8Array())}`,
    );
    const before = t.state();

    // Hold a writer only after open, to exercise recovery rather than startup.
    const worker = Bun.spawn([binary], {
      cwd: work,
      env: { ...t.env, OPS_WORKER: "held" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    let combinedOutput = "";
    try {
      const firstLine = await readFirstLineWithTimeout(
        worker.stdout,
        LIMITS.startup_s * 1000,
        "startup timeout",
      );
      require(firstLine === "READY", `worker failed before admission: ${firstLine}`);

      const stderrPromise = new Response(worker.stderr).text();
      const writer = new Database(join(t.folder, "journal.db"));
      try {
        writer.exec("BEGIN IMMEDIATE");
        const stdin = worker.stdin as import("bun").FileSink;
        stdin.write("!");
        stdin.end();
        const exited = await Promise.race([
          worker.exited,
          Bun.sleep(LIMITS.drain_s * 1000).then(() => {
            throw new Error("drain timeout");
          }),
        ]);
        require(exited !== 0, "expected refused worker exit");
        writer.exec("ROLLBACK");
      } finally {
        try {
          writer.close();
        } catch {
          // Ignore close error.
        }
      }
      combinedOutput = await stderrPromise;
    } finally {
      if (worker.exitCode === null) {
        worker.kill("SIGKILL");
        await worker.exited;
      }
    }

    const lines = combinedOutput.split(/\r?\n/);
    require(
      worker.exitCode !== 0 &&
        lines.includes("worker=held turn=0 operation=recover_expired backend=Error.Busy"),
      combinedOutput,
    );

    require(canonical(t.state()) === canonical(before), "refused writer changed the backlog");
    const activeResult = await profile(t, 1);
    require(activeResult, "missing active profile samples");
    const [samples] = activeResult;
    const settled = t.state();
    verify(settled, samples, 8);
    await profile(t, 1);
    require(
      canonical(t.state()) === canonical(settled),
      "idle restart changed a parked or completed attempt",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const folder = mkdtempSync(join(tmpdir(), "flatline-contention-build-"));
  try {
    const [binary, evaluated] = build(folder);
    await check(binary);
    console.log(`SQLite contention verified on ${evaluated}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
