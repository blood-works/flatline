#!/usr/bin/env bun
/** FL-37 local fault rehearsal. No hosted targets or actual promotion. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { deepEqual, sha256Hex } from "./cluster-harness.ts";
import {
  checkIntent,
  checkLease,
  checkLedger,
  checkOrder,
  checkProcesses,
  payment,
  timer,
} from "./failover/assertions.ts";
import { build, runCases, sqliteVersion, withPostgresDocker } from "./failover/runner.ts";
import { exercise, Probe } from "./failover/scenarios.ts";
import { assertEq, CASES, type FailoverCase } from "./failover/types.ts";
import { challenge, verify } from "./failover/verify.ts";

export {
  build,
  CASES,
  challenge,
  checkIntent,
  checkLease,
  checkLedger,
  checkOrder,
  checkProcesses,
  exercise,
  type FailoverCase,
  payment,
  Probe,
  runCases,
  timer,
  verify,
};

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let dockerSocket: string | null = null;
  let colima = false;
  let replay: string | null = null;
  let evidence: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--docker-socket") {
      dockerSocket = args[++i] ?? null;
      if (!dockerSocket) {
        console.error("error: --docker-socket requires a path");
        process.exit(2);
      }
    } else if (arg === "--colima") {
      colima = true;
    } else if (arg === "--replay") {
      replay = args[++i] ?? null;
      if (!replay) {
        console.error("error: --replay requires a directory");
        process.exit(2);
      }
    } else if (arg === "--evidence") {
      evidence = args[++i] ?? null;
      if (!evidence) {
        console.error("error: --evidence requires a directory");
        process.exit(2);
      }
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: failover.ts [--docker-socket PATH | --colima | --replay DIR] [--evidence DIR]",
      );
      return;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }

  const exclusive = [dockerSocket !== null, colima, replay !== null].filter(Boolean).length;
  if (exclusive > 1) {
    console.error("error: --docker-socket, --colima, and --replay are mutually exclusive");
    process.exit(2);
  }
  if (replay) {
    if (evidence) {
      console.error("error: replay cannot create evidence");
      process.exit(2);
    }
    const inventory = parseJsonStrict(readFileSync(join(replay, "local.json"), "utf8")) as Record<
      string,
      any
    >;
    assertEq(
      deepEqual(inventory.stores, ["sqlite"]) || deepEqual(inventory.stores, ["sqlite", "pg"]),
      "invalid stores inventory",
    );
    for (const store of inventory.stores as string[]) {
      for (const caseName of CASES) {
        const events = parseJsonStrict(
          readFileSync(join(replay, `${store}-${caseName}.json`), "utf8"),
        ) as Array<Record<string, any>>;
        assertEq(
          events[0].store === store && events[0].binary === inventory.binary,
          "store or binary mismatch",
        );
        console.log(store, caseName, verify(caseName, events), challenge(caseName, events).length);
      }
    }
    return;
  }

  if (evidence) {
    mkdirSync(evidence);
  }
  const root = mkdtempSync(join(tmpdir(), "fl37-build-"));
  try {
    const binary = build(root);
    if (evidence) {
      const stores = colima || dockerSocket ? ["sqlite", "pg"] : ["sqlite"];
      writeFileSync(
        join(evidence, "local.json"),
        JSON.stringify({ stores, binary: sha256Hex(readFileSync(binary)) }),
      );
    }
    console.log("sqlite observer", sqliteVersion());
    await runCases(binary, evidence);
    if (colima || dockerSocket) {
      const sock = dockerSocket ?? join(homedir(), ".colima/default/docker.sock");
      await withPostgresDocker(sock, colima, async (database) => {
        await runCases(binary, evidence, database);
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
