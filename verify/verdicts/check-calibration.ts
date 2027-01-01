#!/usr/bin/env bun
/** Reproduce the local SimFS calibration or validate a saved paired run. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "./history-verdict.ts";

export const CASES: ReadonlyArray<readonly [string, number, number]> = [
  ["steady", 120, 10],
  ["chaos", 120, 10],
  ["combined", 240, 10],
  ["combined", 120, 100],
];

function requireCondition(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

export function run(binary: string, folder: string): Array<Record<string, any>> {
  mkdirSync(folder, { recursive: false });
  const rows: Array<Record<string, any>> = [];
  for (const [profile, ticks, end] of CASES) {
    const cmd = [
      binary,
      "run",
      "--profile",
      profile,
      "--ticks",
      String(ticks),
      "--seeds",
      `0:${end}`,
      "--store",
      "simfs",
      "--json",
    ];
    for (const index of [1, 2] as const) {
      const name = `sim-${profile}-${ticks}-${index}`;
      const started = performance.now();
      const proc = Bun.spawnSync(cmd, {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 900_000,
      });
      const elapsed = (performance.now() - started) / 1000;
      const stdoutBytes = Buffer.from(proc.stdout);
      writeFileSync(join(folder, `${name}.json`), stdoutBytes);
      if (proc.exitCode !== 0) {
        writeFileSync(join(folder, `${name}.err`), Buffer.from(proc.stderr));
        throw new Error(`${name} exited with status ${proc.exitCode}`);
      }
      const row = parseJsonStrict(stdoutBytes.toString("utf8")) as Record<string, any>;
      const seeds: Array<Record<string, any>> = row.results;
      delete row.results;
      requireCondition(
        Array.isArray(seeds) &&
          seeds.length === end &&
          seeds.every((s, idx) => s.seed === idx),
        name,
      );
      requireCondition(
        seeds.every(
          (s) =>
            Boolean(s.drained) &&
            !s.violations &&
            !s.double_executions &&
            s.ticks_executed === ticks,
        ),
        name,
      );
      row.run = name;
      row.seconds = Math.round(elapsed * 1000) / 1000;
      row.sha256 = createHash("sha256").update(stdoutBytes).digest("hex");
      console.log(JSON.stringify(row));
      rows.push(row);
    }
  }
  return rows;
}

export function verify(rows: Iterable<Record<string, any>>): void {
  const iter = rows[Symbol.iterator]();
  for (const [profile, ticks, end] of CASES) {
    let first: string | null = null;
    for (const index of [1, 2] as const) {
      const next = iter.next();
      const row = next.done ? null : next.value;
      const name = `sim-${profile}-${ticks}-${index}`;
      requireCondition(
        row && row.run === name && row.profile === profile && row.store === "simfs",
        name,
      );
      requireCondition(
        row.seconds > 0 &&
          row.seed_start === 0 &&
          row.seed_end === end &&
          row.seeds_run === end,
        `incomplete run ${name}`,
      );
      requireCondition(
        Boolean(row.all_drained) &&
          row.total_workflows > 0 &&
          row.total_transitions > 0 &&
          row.total_worker_crashes > 0 &&
          row.disk_crashes_survived > 0 &&
          row.total_violations === 0 &&
          row.total_double_executions === 0,
        `trial failed ${name}`,
      );
      requireCondition(
        typeof row.sha256 === "string" && /^[0-9a-f]{64}$/.test(row.sha256),
        `missing digest ${name}`,
      );
      const comparableObj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k !== "seconds" && k !== "run" && k !== "same") {
          comparableObj[k] = v;
        }
      }
      const comparable = canonical(comparableObj);
      requireCondition(first === null || first === comparable, `replay differs ${name}`);
      first = comparable;
    }
  }
  requireCondition(iter.next().done === true, "unexpected trial");
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    let saved: string | null = null;
    let binary: string | null = null;
    let artifacts: string | null = null;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "--saved") saved = argv[++i] ?? null;
      else if (arg.startsWith("--saved=")) saved = arg.slice("--saved=".length);
      else if (arg === "--binary") binary = argv[++i] ?? null;
      else if (arg.startsWith("--binary=")) binary = arg.slice("--binary=".length);
      else if (arg === "--artifacts") artifacts = argv[++i] ?? null;
      else if (arg.startsWith("--artifacts=")) artifacts = arg.slice("--artifacts=".length);
      else throw new Error(`Unknown argument: ${arg}`);
    }
    if ((saved && binary) || (!saved && !binary)) {
      throw new Error("Specify exactly one of --saved or --binary");
    }
    if (saved) {
      const rows = readFileSync(saved, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.length > 0)
        .map((line) => parseJsonStrict(line) as Record<string, any>);
      verify(rows);
    } else if (artifacts) {
      verify(run(resolve(binary!), artifacts));
    } else {
      throw new Error("choose a new output folder with --artifacts");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
