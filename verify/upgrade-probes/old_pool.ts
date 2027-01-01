#!/usr/bin/env bun
/** C096. A live 0.1.0 process after a deliberately unsupported shared upgrade. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical } from "../verdicts/history-verdict.ts";
import { deepEqual, runSyncChecked } from "../upgrades/test-journal-upgrade.ts";
import {
  copy_database,
  request,
  snapshot,
  sql,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

export async function paused(port: number): Promise<boolean> {
  return Boolean((await request(port, "/queues/payments")).paused);
}

export async function probe(
  writer: string,
  candidate: string,
  original: string,
  target: string,
  isolated: boolean,
): Promise<Record<string, unknown>> {
  const active = isolated ? target : original;
  let before: string | string[] = "";
  let after: string | string[] = "";
  let new_value = false;
  await withDemo(writer, original, {}, async (worker: number) => {
    await request(worker, "/queues/payments/pause", {});
    assert(await paused(worker));
    copy_database(original, target);
    const backup = snapshot(target);
    // Negative control only. An actual offline activation requires all
    // legacy workers to be stopped and isolated before the upgrade.
    await withDemo(candidate, active, { upgrade: true }, async (p: number) => {
      assert(await paused(p));
      before = snapshot(active);
      await request(worker, "/queues/payments/resume", {});
      assert(!(await paused(worker)));
      new_value = await paused(p);
      assert(new_value === isolated);
      after = snapshot(active);
      assert(deepEqual(before, after) === isolated);
    });
    if (!isolated) {
      assert(deepEqual(snapshot(target), backup));
    }
  });
  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, active, {}, async (p: number) => {
      assert((await paused(p)) === new_value);
    });
    assert(deepEqual(snapshot(active), after));
  }
  return {
    target: isolated ? "restored_copy" : "same_journal",
    original_paused: false,
    upgraded_paused: new_value,
    upgraded_unchanged: deepEqual(before, after),
    stable_reopens: 2,
  };
}

function parseOldPoolArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/old_pool.ts <writer> <candidate> [--pg-port PORT]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) throw new Error("Expected <writer> <candidate>");
  return { writer: resolve(positional[0]), candidate: resolve(positional[1]), pg_port: pgPort };
}

if (import.meta.main) {
  const args = parseOldPoolArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.writer, args.candidate].map((b) => runSyncChecked([b, "--version"]).trim()),
      ["0.1.0", "0.1.1"],
    ),
  );
  for (const backend of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (tmp) => {
      for (const isolated of [false, true]) {
        if (backend === "sqlite") {
          const result = await probe(
            args.writer,
            args.candidate,
            join(tmp, `source-${isolated}`),
            join(tmp, `copy-${isolated}`),
            isolated,
          );
          console.log(canonical({ engine: backend, ...result }));
        } else {
          await withPostgres(args.pg_port!, async (source) => {
            await withPostgres(args.pg_port!, async (target) => {
              assert(String(sql(source, "SHOW server_version")).startsWith("16."));
              const result = await probe(args.writer, args.candidate, source, target, isolated);
              console.log(canonical({ engine: backend, ...result }));
            });
          });
        }
      }
    });
  }
}
