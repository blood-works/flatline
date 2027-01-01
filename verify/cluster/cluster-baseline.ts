#!/usr/bin/env bun
/** FL-35 offline comparison. Run only the file SQLite branch of the P1 worker. */
import { writeFileSync } from "node:fs";

import { canonical } from "../verdicts/history-verdict.ts";
import { checkJournal, verifyOperations } from "./baseline/journal.ts";
import {
  checkPlan,
  COUNT,
  digest,
  LIMIT,
  MANIFEST,
  NS,
  PLAN,
  proposedSchedule,
  PROTOCOL,
  requireCondition,
  snapshot,
} from "./baseline/queries.ts";
import { loadCaptureFile, verify } from "./baseline/report.ts";
import { capture } from "./baseline/runner.ts";
import { prettyCanonical } from "./cluster-harness.ts";

export {
  capture,
  checkJournal,
  checkPlan,
  COUNT,
  digest,
  LIMIT,
  loadCaptureFile,
  MANIFEST,
  NS,
  PLAN,
  proposedSchedule,
  PROTOCOL,
  requireCondition,
  snapshot,
  verify,
  verifyOperations,
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  let schedule = false;
  let savePath: string | null = null;
  let checkPath: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--schedule") {
      schedule = true;
    } else if (arg === "--save") {
      savePath = args[++i] ?? null;
      if (!savePath) {
        console.error("error: --save requires a path");
        process.exit(2);
      }
    } else if (arg === "--check") {
      checkPath = args[++i] ?? null;
      if (!checkPath) {
        console.error("error: --check requires a path");
        process.exit(2);
      }
    } else if (arg === "-h" || arg === "--help") {
      console.log("usage: cluster-baseline.ts [--schedule | --save PATH | --check PATH]");
      process.exit(0);
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  const modes = [schedule, savePath !== null, checkPath !== null].filter(Boolean).length;
  if (modes > 1) {
    console.error("error: --schedule, --save, and --check are mutually exclusive");
    process.exit(2);
  }
  try {
    if (schedule) {
      console.log(prettyCanonical(proposedSchedule(PLAN), 2));
      process.exit(0);
    }
    const rec = checkPath ? loadCaptureFile(checkPath) : capture();
    if (savePath) {
      writeFileSync(savePath, canonical(rec), { flag: "wx" });
    }
    console.log(prettyCanonical(verify(rec), 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
