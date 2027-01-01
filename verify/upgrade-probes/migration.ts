#!/usr/bin/env bun
/** FL-18/20 · C098/U11. Stop test-only migrators and recover with the clean binary. */
import assert from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  cleanDemoEnv,
  deepEqual,
  isPgUrl,
  runSyncChecked,
  sleep,
} from "../upgrades/test-journal-upgrade.ts";
import {
  complete,
  completed,
  copy_database,
  parked,
  pg_args,
  pgEnv,
  request,
  snapshot,
  sql,
  verify_binding,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

export const POINTS = [
  "schema",
  "definition_version",
  "request_identity",
  "retry_profile_json",
  "required_children_json",
  "closure",
  "claim_generation",
  "claimed_at_ns",
  "processed_by",
  "layout",
  "remove_v1_marker",
  "insert_v2_markers",
  "check_protocol",
  "before_binding",
  "first_binding",
] as const;

export const ACTIVE: Record<string, string> = {
  schema_version: "2",
  reader_version: "2",
  writer_version: "2",
  active_protocol: "2",
  migration_state: "active",
};

type VoidFn = () => Promise<void>;

export function read(db: string, query: string): string[][] {
  const rows = sql(db, query);
  if (typeof rows === "string") {
    return rows
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((line) => line.split("|"));
  }
  return rows.map((row) => row.map((field) => String(field)));
}

function pairsToObject(pairs: string[][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) out[k] = v;
  return out;
}

async function withHoldPg(db: string, step: number, fn: VoidFn): Promise<void> {
  // An independent session holds just this one checkpoint in the test database.
  const lock = new BufferedProcess(
    ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...pg_args(db)],
    { env: pgEnv(), stdin: "pipe" },
  );
  try {
    await lock.writeStdin(`SELECT 'held' FROM pg_advisory_lock(32619,${step});\n`);
    assert((await lock.readLine(10_000)).trim() === "held");
    await fn();
  } finally {
    lock.closeStdin();
    const code = await lock.waitExit(10_000);
    assert(code === 0);
  }
}

export async function interrupt(
  binary: string,
  db: string,
  folder: string,
  step: number,
): Promise<void> {
  const env = cleanDemoEnv();
  const command = [binary, "--port", "0", "--upgrade-v1-offline"];
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const viaPg = isPgUrl(db) && step <= 13;
  if (!viaPg) {
    writeFileSync(join(folder, `pause-${step}`), "");
  }

  async function spawnAndCut(): Promise<void> {
    const child = new BufferedProcess(command, { cwd: folder, env, stdin: "ignore" });
    try {
      const deadline = performance.now() + 20_000;
      const marker = join(folder, "arrived");
      while (true) {
        assert(
          child.isAlive(),
          `step ${step}: migrator exited before checkpoint (${child.exitCode})`,
        );
        assert(performance.now() < deadline, `step ${step}: checkpoint timeout`);
        assert(!(await child.hasUnreadOutput(0)), `step ${step}: unexpected startup`);
        if (viaPg) {
          const held = read(
            db,
            "SELECT count(*) FROM pg_locks WHERE locktype='advisory' " +
              "AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) " +
              `AND classid=32619 AND objid=${step} AND objsubid=2 AND NOT granted`,
          );
          if (deepEqual(held, [["1"]])) break;
        } else if (existsSync(marker) && readFileSync(marker, "utf8") === String(step)) {
          break;
        }
        await sleep(10);
      }
    } finally {
      await child.killAndWait(10_000);
    }
    assert(child.signalCode === "SIGKILL");
  }

  if (viaPg) {
    await withHoldPg(db, step, spawnAndCut);
  } else {
    await spawnAndCut();
  }
  // The database server may need to finish its current SQL batch after the
  // client dies. Wait for the migration transaction to end before inspection.
  if (viaPg) {
    sql(db, "SET statement_timeout='10s'; SELECT pg_advisory_xact_lock(7345291042184930117)");
  }
}

export async function seed(old: string, db: string): Promise<[AnyRow, AnyRow, AnyRow]> {
  let done: AnyRow = {};
  let stopped: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (p: number) => {
    done = await wait_for(p, complete, completed);
    stopped = await wait_for(
      p,
      parked,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
    const items = await request(p, "/intents/unknown-outcomes");
    assert(Array.isArray(items) && items.length === 1);
    charge = items[0];
    assert(charge.attempt === 1 && charge.status === "UnknownOutcome");
    assert(
      charge.idempotency_key ===
        (parseJsonStrict(stopped.envelope.state_json) as AnyRow).unknown_charge_key,
    );
  });
  assert(deepEqual(pairsToObject(read(db, "SELECT key,value FROM schema_meta")), { schema_version: "1" }));
  return [done, stopped, charge];
}

export async function recover(
  candidate: string,
  db: string,
  before: string | string[],
  legacy: [AnyRow, AnyRow, AnyRow],
  step: number,
): Promise<Record<string, unknown>> {
  const [done, stopped, charge] = legacy;
  let markers: Record<string, string>;
  let bindings: number;
  if (step <= 13) {
    assert(deepEqual(snapshot(db), before), `step ${step}: partial pre-commit state`);
    markers = { schema_version: "1" };
    bindings = 0;
  } else {
    markers = ACTIVE;
    bindings = step - 14;
    const expectedVers = [
      ...Array.from({ length: 2 - bindings }, () => ["0"]),
      ...Array.from({ length: bindings }, () => ["1"]),
    ];
    assert(deepEqual(read(db, "SELECT definition_version FROM workflows ORDER BY 1"), expectedVers));
    assert(deepEqual(read(db, "SELECT count(*) FROM audit_log WHERE kind='DefinitionMigrated'"), [[String(bindings)]]));
  }
  assert(deepEqual(pairsToObject(read(db, "SELECT key,value FROM schema_meta")), markers));
  let stable: string | string[] | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await withDemo(candidate, db, { upgrade: step <= 13 && attempt === 0 }, async (p: number) => {
      assert(deepEqual(pairsToObject(read(db, "SELECT key,value FROM schema_meta")), ACTIVE));
      for (const [original, pathStr] of [
        [done, complete],
        [stopped, parked],
      ] as const) {
        verify_binding(original, await request(p, pathStr));
      }
      assert(
        deepEqual((await request(p, "/intents/unknown-outcomes")).items, [
          { ...charge, retry_profile: null },
        ]),
      );
    });
    const current = snapshot(db);
    if (stable === null) stable = current;
    assert(deepEqual(stable, current), `step ${step} attempt ${attempt}: reopen changed durable rows`);
  }
  return {
    checkpoint: POINTS[step - 1],
    stage: step,
    schema_before_restart: Number.parseInt(markers.schema_version, 10),
    bindings_before_restart: bindings,
    stable_reopens: 2,
    parked_attempt: charge.attempt,
  };
}

export async function run(
  old: string,
  candidate: string,
  instrumented: string,
  port: number | null,
  steps: readonly number[],
): Promise<void> {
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
        const legacy = await seed(old, source);
        const before = snapshot(source);
        for (const step of steps) {
          let result: Record<string, unknown> = {};
          await withDb(`copy-${step}`, async (db) => {
            await withTempDir(async (folder) => {
              copy_database(source, db);
              await interrupt(instrumented, db, folder, step);
              result = await recover(candidate, db, before, legacy, step);
            });
          });
          assert(deepEqual(snapshot(source), before));
          console.log(canonical({ engine, ...result }));
        }
      });
    });
  }
}

function parseMigrationArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  let steps: number[] | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/migration.ts <old> <candidate> <instrumented> [--pg-port PORT] [--steps N ...]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--steps") {
      steps = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        const raw = argv[++i];
        const num = Number.parseInt(raw, 10);
        if (!/^\d+$/.test(raw) || num < 1 || num > POINTS.length) {
          throw new Error(`Invalid step: ${raw} (must be 1..${POINTS.length})`);
        }
        steps.push(num);
      }
      if (steps.length === 0) throw new Error("--steps requires at least one integer");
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
    steps: steps ?? Array.from({ length: POINTS.length }, (_, idx) => idx + 1),
  };
}

if (import.meta.main) {
  const args = parseMigrationArgs(process.argv.slice(2));
  const binaries = [args.old, args.candidate, args.instrumented];
  assert(
    deepEqual(
      binaries.map((f) => runSyncChecked([f, "--version"]).trim()),
      ["0.1.0", "0.1.1", "0.1.1"],
    ),
  );
  const digests = new Set(
    binaries.map((f) => createHash("sha256").update(readFileSync(f)).digest("hex")),
  );
  assert(digests.size === 3);
  await run(args.old, args.candidate, args.instrumented, args.pg_port, args.steps);
}
