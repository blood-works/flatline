#!/usr/bin/env bun
/** U11. Force two importers to review the same damaged v1 order. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  cleanDemoEnv,
  deepEqual,
  isPgUrl,
  runSyncChecked,
} from "../upgrades/test-journal-upgrade.ts";
import {
  activity,
  copy_database,
  path,
  request,
  snapshot,
  sql,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

type ChildFn<T> = (child: BufferedProcess) => Promise<T> | T;

export async function withBeforeAppend<T>(
  binary: string,
  db: string,
  fn: ChildFn<T>,
): Promise<T> {
  const env = cleanDemoEnv();
  const cmd = [binary, "--port", "0", "--upgrade-v1-offline"];
  if (!isPgUrl(db)) {
    cmd.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const child = new BufferedProcess(cmd, { env, stdin: "pipe" });
  try {
    await child.readUntil(/^INSPECTED\n/m, 30_000);
    return await fn(child);
  } finally {
    await child.killAndWait(10_000);
  }
}

export async function review(port: number, old: AnyRow): Promise<number[]> {
  const row = await request(port, path("broken"));
  assert((await request(port, "/queues/payments")).paused);
  assert(
    deepEqual(row.envelope, {
      ...old.envelope,
      state_json: "{",
      definition_version: 0,
      closure: "Open",
    }),
  );
  assert(
    deepEqual(
      row.intents,
      old.intents.map((i: AnyRow) => ({ ...i, retry_profile: null })),
    ),
  );
  const prior = old.audit_log;
  assert(deepEqual(row.audit_log.slice(0, prior.length), prior));
  const newEntries: AnyRow[] = row.audit_log.slice(prior.length);
  assert(newEntries.length > 0);
  for (let idx = 0; idx < newEntries.length; idx++) {
    const seq = prior.length + 1 + idx;
    const entry = newEntries[idx];
    assert(deepEqual(entry, { ...newEntries[0], seq, at_ns: entry.at_ns }));
    assert(entry.event_name === "legacy_input_blocked" && entry.kind === "TransitionRejected");
    assert(entry.revision === old.envelope.revision);
  }
  return newEntries.map((e) => Number(e.seq));
}

export async function trial(
  candidate: string,
  instrumented: string,
  db: string,
  old: AnyRow,
  caseName: string,
): Promise<number[]> {
  let seen: number[] = [];
  if (caseName === "sequential") {
    await withDemo(candidate, db, { upgrade: true }, async (p: number) => {
      seen = await review(p, old);
    });
    assert(seen.length === 1);
  } else {
    await withBeforeAppend(instrumented, db, async (child) => {
      await withDemo(candidate, db, {}, async (p: number) => {
        seen = await review(p, old);
      });
      assert(seen.length === 1);
      if (caseName === "resume") {
        await child.writeStdin("1");
        const portRes = await child.readUntil(/127\.0\.0\.1:(\d+)\s/, 30_000);
        const port = Number.parseInt(portRes.match[1], 10);
        seen = await review(port, old);
      }
    });
  }
  const snap = snapshot(db);
  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, db, {}, async (p: number) => {
      assert(deepEqual(await review(p, old), seen));
    });
    assert(deepEqual(snapshot(db), snap));
  }
  return seen;
}

export async function run(
  old: string,
  candidate: string,
  instrumented: string,
  port: number | null,
): Promise<void> {
  const failures: Array<Record<string, unknown>> = [];
  for (const engine of port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (root) => {
      async function withDb<T>(name: string, fn: (db: string) => Promise<T>): Promise<T> {
        if (engine === "sqlite") return await fn(join(root, name));
        return await withPostgres(port!, fn);
      }

      await withDb("source", async (source) => {
        if (engine === "pg") {
          assert(String(sql(source, "SHOW server_version")).startsWith("16."));
        }
        let row: AnyRow = {};
        let charge: AnyRow = {};
        await withDemo(old, source, {}, async (p: number) => {
          await request(p, "/queues/payments/pause", {});
          await submit(p, "broken", false);
          row = await wait_for(
            p,
            path("broken"),
            (d) =>
              d.envelope.status_tag === "Charging" &&
              d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
          );
          charge = activity(row, "charge_payment");
          assert(charge.status === "Pending" && charge.attempt === 0);
        });
        const original = snapshot(source);
        for (const caseName of ["sequential", "abandon", "resume"] as const) {
          let seen: number[] = [];
          await withDb(caseName, async (db) => {
            copy_database(source, db);
            sql(db, "UPDATE workflows SET state_json='{' WHERE workflow_id='order:broken'");
            seen = await trial(candidate, instrumented, db, row, caseName);
          });
          assert(deepEqual(snapshot(source), original));
          const result = {
            engine,
            case: caseName,
            review_sequences: seen,
            definition: 0,
            charge_attempt: charge.attempt,
            stable_reopens: 2,
          };
          console.log(canonical(result));
          if (seen.length !== 1) failures.push(result);
        }
      });
    });
  }
  assert(failures.length === 0, canonical(failures));
}

function parseBindRaceArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/bind_race.ts <old> <candidate> <instrumented> [--pg-port PORT]",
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
  if (positional.length !== 3) throw new Error("Expected <old> <candidate> <instrumented>");
  return {
    old: resolve(positional[0]),
    candidate: resolve(positional[1]),
    instrumented: resolve(positional[2]),
    pg_port: pgPort,
  };
}

if (import.meta.main) {
  const args = parseBindRaceArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.old, args.candidate, args.instrumented].map((f) =>
        runSyncChecked([f, "--version"]).trim(),
      ),
      ["0.1.0", "0.1.1", "0.1.1"],
    ),
  );
  await run(args.old, args.candidate, args.instrumented, args.pg_port);
}
