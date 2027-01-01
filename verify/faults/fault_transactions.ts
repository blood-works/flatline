#!/usr/bin/env bun
/** Exercise real stores with one SQL fault per affected journal row and process loss. */
import { type FaultRow, requiredFor, verify } from "../verdicts/fault-verdict.ts";
import { withTempDir } from "../upgrades/test-journal-upgrade.ts";
import {
  build,
  type BuildOptions,
  runBoundaryCases,
  runHistoricalCases,
  runJournalCases,
  runRestoreCases,
  type TransformFn,
} from "./transactions/cases.ts";
import {
  CHARGE,
  Expected,
  OLD,
  ROOT,
  SHIP,
  STEPS,
  TABLES,
  TICK,
  unpack,
} from "./transactions/expected.ts";
import { Trial } from "./transactions/runner.ts";

export {
  build,
  type BuildOptions,
  CHARGE,
  Expected,
  OLD,
  ROOT,
  SHIP,
  STEPS,
  TABLES,
  TICK,
  type TransformFn,
  Trial,
  unpack,
};

interface CliArgs {
  pg_port: number | null;
  boundaries: boolean;
  release: boolean;
  restore: boolean;
  historical: boolean;
}

function parseFaultArgs(argv: string[]): CliArgs {
  let pgPort: number | null = null;
  let boundaries = false;
  let release = false;
  let restoreFlag = false;
  let historical = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/faults/fault_transactions.ts [--pg-port PORT] [--boundaries] [--release] [--restore] [--historical]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) {
        console.error("error: --pg-port must be an integer");
        process.exit(2);
      }
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--boundaries") {
      boundaries = true;
    } else if (arg === "--release") {
      release = true;
    } else if (arg === "--restore") {
      restoreFlag = true;
    } else if (arg === "--historical") {
      historical = true;
    } else {
      console.error(`error: unknown argument ${arg}`);
      process.exit(2);
    }
  }
  if (pgPort !== null && !(pgPort >= 1 && pgPort <= 65535)) {
    console.error("error: --pg-port must be in 1..65535");
    process.exit(2);
  }
  if (release && !(pgPort !== null && historical && restoreFlag && boundaries)) {
    console.error("error: --release requires --pg-port, --historical, --restore and --boundaries");
    process.exit(2);
  }
  return { pg_port: pgPort, boundaries, release, restore: restoreFlag, historical };
}

export async function main(): Promise<void> {
  const args = parseFaultArgs(process.argv.slice(2));
  const requested = requiredFor(
    args.pg_port !== null,
    args.historical,
    args.boundaries,
    args.restore,
  );
  const observed: FaultRow[] = [];
  const ports: Array<number | null> = args.pg_port !== null ? [null, args.pg_port] : [null];

  await withTempDir(async (folder) => {
    const candidate = build(folder);
    const baselines: Array<string | null> = [null];
    if (args.historical) {
      baselines.push(build(folder, true));
    }

    await runJournalCases(folder, candidate, baselines, ports, observed);
    if (args.historical) {
      await runHistoricalCases(folder, candidate, baselines[1]!, ports, observed);
    }
    if (args.boundaries) {
      await runBoundaryCases(folder, candidate, baselines, args.historical, ports, observed);
    }
    if (args.restore) {
      await runRestoreCases(folder, candidate, ports, observed);
    }

    verify(observed, requested, args.release);
    console.log(JSON.stringify({ release: args.release, passed: observed.length }));
  });
}

if (import.meta.main) {
  await main();
}
