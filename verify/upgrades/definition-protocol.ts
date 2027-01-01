#!/usr/bin/env bun
/** Exercise transactional DDL against real, isolated v1 journals on both stores. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { withPostgres, withTempDir } from "./journal/postgres.ts";
import { runSyncChecked } from "./journal/process.ts";
import {
  inconsistent_history,
  parked_evidence,
  pending_charges,
  receipt_delivery,
} from "./protocol/cases.ts";
import {
  admission,
  exercise,
  incompatible_input,
  interrupted_start,
  race,
  worker_role,
} from "./protocol/checks.ts";
import {
  COLUMNS,
  complete,
  parked,
  pg_args,
  pgEnv,
  type ProtocolArgs,
  refuse,
  snapshot,
  sql,
  TABLES,
} from "./protocol/fixtures.ts";

export {
  admission,
  COLUMNS,
  complete,
  exercise,
  incompatible_input,
  inconsistent_history,
  interrupted_start,
  parked,
  parked_evidence,
  pending_charges,
  pg_args,
  pgEnv,
  type ProtocolArgs,
  race,
  receipt_delivery,
  refuse,
  snapshot,
  sql,
  TABLES,
  worker_role,
};

export async function verify_protocol(args: ProtocolArgs, root: string | null): Promise<void> {
  const backend = root !== null ? "sqlite" : "pg";

  async function withDatabase<T>(name: string, fn: (db: string) => Promise<T>): Promise<T> {
    if (root !== null) return await fn(join(root, `${name}.db`));
    return await withPostgres(args.pg_port, fn);
  }

  function passed(name: string): void {
    console.log(JSON.stringify({ engine: backend, case: name }));
  }

  await withDatabase("journal", async (db) => {
    await withDatabase("backup", async (backup) => {
      await exercise(args.old, args.candidate, db, backup);
    });
  });
  passed("exercise");
  for (const field of [null, "amount_cents", "order_id"]) {
    const label = field === null ? "None" : field;
    await withDatabase(`incompatible-${label}`, async (db) => {
      await incompatible_input(args.old, args.candidate, db, field);
    });
    passed(`incompatible-${label}`);
  }
  for (const probe of [inconsistent_history, pending_charges, parked_evidence, receipt_delivery]) {
    await withDatabase(probe.name, async (db) => {
      await probe(args.old, args.candidate, db);
    });
    passed(probe.name);
  }
  for (const caseName of ["lost_reply", "current_rollback", "legacy_partial"]) {
    await withDatabase(caseName, async (db) => {
      await interrupted_start(args.old, args.candidate, db, caseName);
    });
    passed(caseName);
  }
  if (root !== null) {
    await admission(args.candidate, join(root, "admission.db"));
    passed("admission");
  }
  await withDatabase("race", async (db) => {
    await race(args.old, args.candidate, db);
    passed("race");
    if (root === null) {
      await worker_role(args.candidate, db);
      passed("worker_role");
    }
  });
}

function parseProtocolArgs(argv: string[]): ProtocolArgs {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrades/definition-protocol.ts <old> <candidate> --pg-port PORT",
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
  if (positional.length !== 2 || pgPort === null) {
    throw new Error("Expected <old> <candidate> --pg-port PORT");
  }
  return {
    old: resolve(positional[0]),
    candidate: resolve(positional[1]),
    pg_port: pgPort,
  };
}

if (import.meta.main) {
  const args = parseProtocolArgs(process.argv.slice(2));
  assert(runSyncChecked([args.old, "--version"]).trim() === "0.1.0");
  assert(runSyncChecked([args.candidate, "--version"]).trim() === "0.1.1");
  await withTempDir(async (folder) => {
    await verify_protocol(args, folder);
  });
  await verify_protocol(args, null);
}
