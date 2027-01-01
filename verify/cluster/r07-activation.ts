#!/usr/bin/env bun
/** FL-39 / R07. Local negative controls and synthetic activation only. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ROOT } from "./cluster-harness.ts";
import {
  activation,
  armUpdateProbe,
  checkBoundary,
  checkpoint,
  digest,
  FIRST,
  queryTime,
  refusal,
  SCOPE,
  SECOND,
  sessions,
  verify,
  VERSION,
} from "./r07/helpers.ts";
import { exercise, run, writers } from "./r07/scenarios.ts";

export {
  activation,
  armUpdateProbe,
  checkBoundary,
  checkpoint,
  digest,
  exercise,
  FIRST,
  queryTime,
  refusal,
  ROOT,
  run,
  SCOPE,
  SECOND,
  sessions,
  verify,
  VERSION,
  writers,
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  let pgPort: number | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pg-port") {
      const raw = args[++i];
      pgPort = raw ? Number.parseInt(raw, 10) : Number.NaN;
      if (!Number.isInteger(pgPort)) {
        console.error("error: --pg-port requires an integer");
        process.exit(2);
      }
    } else if (args[i] === "-h" || args[i] === "--help") {
      console.log("usage: r07-activation.ts [--pg-port PORT]");
      process.exit(0);
    } else {
      console.error(`error: unrecognized argument: ${args[i]}`);
      process.exit(2);
    }
  }
  const tmp = mkdtempSync(join(tmpdir(), "r07-build-"));
  try {
    await run(writers(tmp), pgPort);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
