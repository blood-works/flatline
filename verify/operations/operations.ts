#!/usr/bin/env bun
/** Local synthetic restart benchmark. Requires Blood, ps and a disposable PG16 port. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";

import { canonical, parseJsonStrict } from "../trials/trial-history.ts";
import { require, ROOT, Trial, unpack, withPostgres } from "./_trial.ts";
import { distribution, profile, verify } from "./plans/checks.ts";
import {
  build,
  CLIENTS,
  installExplain,
  LIMITS,
  plans,
  type PressureProbe,
  queries,
} from "./plans/sql-plans.ts";

export {
  build,
  CLIENTS,
  distribution,
  installExplain,
  LIMITS,
  plans,
  type PressureProbe,
  profile,
  queries,
  require,
  ROOT,
  Trial,
  unpack,
  verify,
  withPostgres,
};

export async function trial(
  binary: string,
  store: "sqlite" | "pg",
  port: number,
  workers: number,
  n: number,
  interrupt: boolean,
  options: { probe?: PressureProbe } = {},
): Promise<Record<string, any>> {
  const work = mkdtempSync(join(tmpdir(), "flatline-ops-trial-"));
  const runBody = async (url: string | null): Promise<Record<string, any>> => {
    const t = new Trial(work, binary, url);
    for (const k of Object.keys(t.env)) {
      if (k.startsWith("OPS_")) delete t.env[k];
    }
    const seedProc = Bun.spawnSync([binary], {
      cwd: work,
      env: { ...t.env, OPS_COUNT: String(n) },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    require(
      seedProc.exitCode === 0,
      `OPS_COUNT failed: ${new TextDecoder().decode(seedProc.stderr ?? new Uint8Array())}`,
    );
    const before = t.state();
    const backlogPlans = plans(t);
    const intentCounts: Record<string, number> = {};
    for (const r of before.intents!) {
      intentCounts[r.status] = (intentCounts[r.status] ?? 0) + 1;
    }
    require(
      canonical(intentCounts) ===
        canonical({ InFlight: Math.floor(n / 4), Pending: Math.floor((3 * n) / 4) }),
      "seed",
    );
    if (interrupt) {
      await profile(t, workers, true);
      require(canonical(before) === canonical(t.state()), "interruption changed backlog");
    }
    const activeResult = await profile(t, workers, false, { probe: options.probe });
    require(activeResult, "missing active samples");
    const [samples, metrics] = activeResult;
    const state = t.state();
    const progress = verify(state, samples, n);
    const idleResult = await profile(t, workers, false, { phase: "idle" });
    require(idleResult, "missing idle samples");
    const [idle, idleMetrics] = idleResult;
    require(
      !idle.some((s) => s.key || s.recovered || s.fired || s.delivered || s.malformed) &&
        canonical(state) === canonical(t.state()),
      "unexpected replay",
    );
    const idlePlans = plans(t);

    // One active lease and no competing clients. Use the same progress
    // checkpoint as the saturated run. Never write into the input journal
    // until after checking the idle restart against its full snapshot.
    const controlProc = Bun.spawnSync([binary], {
      cwd: work,
      env: { ...t.env, OPS_IDLE: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    require(
      controlProc.exitCode === 0,
      `OPS_IDLE failed: ${new TextDecoder().decode(controlProc.stderr ?? new Uint8Array())}`,
    );
    const control = parseJsonStrict(
      new TextDecoder().decode(controlProc.stdout ?? new Uint8Array()),
    ) as Array<number | bigint>;
    const after = t.state();
    const checks = after.audit_log!.filter((r) => r.workflow_id === "heartbeat-control");
    require(
      control.length === 64 &&
        checks.filter((r) => r.kind === "ActivityHeartbeated").length === 64,
      "idle control",
    );
    for (const table of Object.keys(state)) {
      const filtered = after[table]!.filter((r) => r.workflow_id !== "heartbeat-control");
      require(canonical(state[table]) === canonical(filtered), `control interfered with ${table}`);
    }

    const latencyNs: Record<string, any> = {};
    for (const [phase, rows] of [
      ["active", samples],
      ["idle", idle],
    ] as const) {
      const ops = phase === "active" ? ["claim", "review", "heartbeat"] : ["claim", "review"];
      for (const op of ops) {
        const vals = rows
          .filter((s) => op !== "heartbeat" || s.key)
          .map((s) => s[`${op}_ns`] as number | bigint);
        latencyNs[`${phase}_${op}`] = distribution(vals);
      }
    }

    return {
      plans: { backlog: backlogPlans, idle: idlePlans },
      store,
      workers,
      size: n,
      interrupted: interrupt,
      progress,
      items_per_s: Math.round(((750 * n) / metrics.drain_ms) * 100) / 100,
      active: metrics,
      idle: idleMetrics,
      idle_heartbeat_ns: distribution(control),
      latency_ns: latencyNs,
    };
  };

  try {
    if (store === "pg") {
      return await withPostgres(port, (url) => runBody(url));
    }
    return await runBody(null);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun operations.ts --pg-port <port> [--size {64|128|256}]");
    return;
  }
  let pgPort: number | null = null;
  let size = 128;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else if (arg === "--size") {
      size = Number.parseInt(argv[++i] ?? "", 10);
    } else {
      throw new Error(`unrecognized argument: ${arg}`);
    }
  }
  require(pgPort !== null && Number.isInteger(pgPort) && pgPort >= 1 && pgPort <= 65535, "specify --pg-port");
  require(size === 64 || size === 128 || size === 256, "choose a tested backlog size");

  const work = mkdtempSync(join(tmpdir(), "flatline-ops-build-"));
  try {
    const [binary, evaluated] = build(work);
    const compiler = new TextDecoder()
      .decode(Bun.spawnSync(["blood", "--version"], { stdout: "pipe" }).stdout ?? new Uint8Array())
      .trim();
    const sha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
    console.log(
      canonical({
        limits: LIMITS,
        evaluated,
        os: `${platform()}-${release()}`,
        cores: cpus().length,
        compiler,
        sha256,
      }),
    );
    for (const [workers, interrupt] of [
      [1, false],
      [8, false],
      [32, false],
      [8, true],
    ] as const) {
      for (const store of ["sqlite", "pg"] as const) {
        try {
          const result = await trial(binary, store, pgPort, workers, size, interrupt);
          console.log(canonical(result));
        } catch (error) {
          throw new Error(
            `${store} size=${size} workers=${workers} interrupted=${interrupt}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
