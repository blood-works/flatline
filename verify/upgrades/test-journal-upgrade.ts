#!/usr/bin/env bun
/** Reopen a synthetic, interrupted 0.1.0 demo journal with the candidate demo. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { check, interrupt_charge, resolve_and_reopen, verify_binding } from "./journal/cases.ts";
import {
  ADMIN,
  cleanDemoEnv,
  COMPLETE,
  completed,
  type DemoFn,
  type DemoOptions,
  isPgUrl,
  PARKED,
  type PostgresFn,
  type PredicateFn,
  request,
  RESOLVE,
  sqliteBackup,
  submit,
  type TempDirFn,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./journal/postgres.ts";
import {
  acquireExclusiveFileLock,
  type AnyRow,
  BufferedProcess,
  type BufferedSpawnOpts,
  deepEqual,
  normalizeInt,
  normalizeRow,
  normalizeTuple,
  normalizeValue,
  type ReadUntilResult,
  runSyncChecked,
  sleep,
  type SpawnCheckedOpts,
  stopAndWaitPid,
  timeNs,
} from "./journal/process.ts";

export {
  acquireExclusiveFileLock,
  ADMIN,
  type AnyRow,
  BufferedProcess,
  type BufferedSpawnOpts,
  check,
  cleanDemoEnv,
  COMPLETE,
  completed,
  deepEqual,
  type DemoFn,
  type DemoOptions,
  interrupt_charge,
  isPgUrl,
  normalizeInt,
  normalizeRow,
  normalizeTuple,
  normalizeValue,
  PARKED,
  type PostgresFn,
  type PredicateFn,
  type ReadUntilResult,
  request,
  RESOLVE,
  resolve_and_reopen,
  runSyncChecked,
  sleep,
  type SpawnCheckedOpts,
  sqliteBackup,
  stopAndWaitPid,
  submit,
  type TempDirFn,
  timeNs,
  verify_binding,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
};

function parseUpgradeArgs(argv: string[]) {
  const positional: string[] = [];
  let inflightWriter: string | null = null;
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrades/test-journal-upgrade.ts <old> <candidate> [--inflight-writer PATH] [--pg-port PORT]",
      );
      process.exit(0);
    } else if (arg === "--inflight-writer") {
      inflightWriter = argv[++i] ?? null;
      if (!inflightWriter) throw new Error("--inflight-writer requires a path");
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
  if (positional.length !== 2) {
    throw new Error("Expected positional arguments: <old> <candidate>");
  }
  return {
    old: resolve(positional[0]),
    candidate: resolve(positional[1]),
    inflight_writer: inflightWriter ? resolve(inflightWriter) : null,
    pg_port: pgPort,
  };
}

if (import.meta.main) {
  const args = parseUpgradeArgs(process.argv.slice(2));
  const versions = [args.old, args.candidate].map((p) => runSyncChecked([p, "--version"]).trim());
  assert(versions[0] === "0.1.0" && versions[1] !== versions[0], JSON.stringify(versions));
  if (args.inflight_writer) {
    assert(runSyncChecked([args.inflight_writer, "--version"]).trim() === versions[0]);
  }
  await withTempDir(async (folder) => {
    await check(args.old, args.candidate, join(folder, "upgrade.sqlite"));
    if (args.inflight_writer) {
      await interrupt_charge(
        args.inflight_writer,
        args.candidate,
        join(folder, "active.sqlite"),
        join(folder, "receipt"),
      );
      console.log("PASS SQLite active lease -> expiry -> review -> settlement -> reopen");
    }
  });
  console.log(`PASS SQLite demo ${versions[0]} -> ${versions[1]} -> reopen, one charge attempt`);
  if (args.pg_port !== null) {
    await withPostgres(args.pg_port, async (url) => {
      await check(args.old, args.candidate, url);
    });
    if (args.inflight_writer) {
      await withPostgres(args.pg_port, async (url) => {
        await withTempDir(async (folder) => {
          await interrupt_charge(args.inflight_writer!, args.candidate, url, join(folder, "receipt"));
        });
      });
      console.log("PASS PostgreSQL active lease -> expiry -> review -> settlement -> reopen");
    }
    console.log(
      `PASS PostgreSQL demo ${versions[0]} -> ${versions[1]} -> reopen, one charge attempt`,
    );
  }
}
