/** Disposable fault-writer builder and scenario matrix execution helpers. */
import assert from "node:assert";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

import { type FaultRow, passed } from "../../verdicts/fault-verdict.ts";
import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import {
  type AnyRow,
  runSyncChecked,
  withPostgres,
  withTempDir,
} from "../../upgrades/test-journal-upgrade.ts";
import { cases as boundaryCases } from "../fault_boundaries.ts";
import { catalogue } from "../fault_catalogue.ts";
import { legacy_collision } from "../fault_collision.ts";
import { interrupted_payment } from "../fault_commit.ts";
import { compensate } from "../fault_compensation.ts";
import { historical_expiry, install_boundary_clock } from "../fault_expiry.ts";
import { rehearse } from "../fault_operations.ts";
import { install_wait_cut, race_cases, wait_registration } from "../fault_race.ts";
import { retry_and_lease } from "../fault_retry.ts";
import { submission } from "../fault_submission.ts";
import { CHARGE, FAULTS_DIR, OLD, ROOT, unpack } from "./expected.ts";
import { Trial } from "./runner.ts";

export type TransformFn = (src: string, legacy: boolean) => string;

export interface BuildOptions {
  wait_cut?: boolean;
  boundary_clock?: boolean;
  transform?: TransformFn | null;
}

export function build(folder: string, legacy = false, opts: BuildOptions = {}): string {
  const wait_cut = opts.wait_cut ?? false;
  const boundary_clock = opts.boundary_clock ?? false;
  const transform = opts.transform ?? null;
  const name = legacy
    ? "old"
    : wait_cut
      ? "wait-cut"
      : boundary_clock
        ? "boundary-clock"
        : "candidate";
  const dest = join(folder, name);
  mkdirSync(dest, { recursive: true });
  let demo: string;
  if (legacy) {
    const archive = Bun.spawnSync(
      [
        "git",
        "archive",
        OLD,
        "workspace.blood",
        "package.lock",
        "state",
        "workflow",
        "patterns",
        "stores",
        "runner",
        "ops",
        "examples",
        "bench",
        "sim-core",
        "sim-wasm",
        "sim",
      ],
      { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
    );
    if (archive.exitCode !== 0) {
      throw new Error(`git archive failed: ${archive.stderr.toString()}`);
    }
    runSyncChecked(["tar", "-xf", "-"], { cwd: dest, input: archive.stdout });
    demo = join(dest, "examples/demo");
  } else {
    for (const file of ["workspace.blood", "package.lock", "blood-lint.json"]) {
      copyFileSync(join(ROOT, file), join(dest, file));
    }
    for (const dir of [
      "packages",
      "apps/demo",
      "apps/cli",
      "apps/bench",
      "apps/dev-cli",
      "apps/sim",
    ]) {
      cpSync(join(ROOT, dir), join(dest, dir), { recursive: true });
    }
    demo = join(dest, "apps/demo");
  }
  // Only the special cut writer has an extra pause in its scratch adapters.
  // Use the unmodified adapters for takeover, controls and every other test.
  if (wait_cut) {
    for (const backend of ["pg", "sqlite"]) {
      install_wait_cut(join(dest, "packages/stores", backend, "store.blood"));
    }
  }
  renameSync(demo, join(dest, "unused-demo"));
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(dest, "unused-demo/package.blood"), join(demo, "package.blood"));
  const fixture = resolve(FAULTS_DIR, "fault_writer.blood.in");
  let src = readFileSync(fixture, "utf8");
  if (transform !== null) {
    src = transform(src, legacy);
  }
  if (legacy) {
    src = src.replaceAll(', std.sys.Env.var("FAULT_UPGRADE").is_some()', "");
    src = src.replaceAll("ack_signal: .Some(approval)", "ack_signal_id: .Some(approval.signal_id)");
    const start = src.indexOf("        // Candidate operations");
    const end = src.indexOf(
      '        _ => fail flatline.workflow.StoreError.InvalidState { detail: "unknown fault step" }',
      start,
    );
    assert(start !== -1 && end !== -1);
    src = src.slice(0, start) + src.slice(end);
  }
  writeFileSync(join(demo, "main.blood"), src);
  if (boundary_clock) {
    install_boundary_clock(dest, demo);
  }
  if (!legacy) {
    copyFileSync(resolve(FAULTS_DIR, "fault_race.blood.in"), join(demo, "race.blood"));
  }
  copyFileSync(resolve(FAULTS_DIR, "fault_saga.blood.in"), join(demo, "recovery.blood"));
  const machine = readFileSync(
    join(ROOT, "packages/stores/conformance/suites/faults/fault_order.blood"),
    "utf8",
  );
  writeFileSync(
    join(demo, "order.blood"),
    machine.replace("namespace flatline.store.conformance", "namespace flatline.example.demo"),
  );
  const checkRes = Bun.spawnSync(
    ["blood", "--frozen", "--json", "check", relative(dest, join(demo, "main.blood"))],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  const report = parseJsonStrict(checkRes.stdout.toString()) as AnyRow;
  if (checkRes.exitCode !== 0) {
    throw new Error(canonical(report.diagnostics ?? report));
  }
  assert(
    report.ok && Array.isArray(report.diagnostics) && report.diagnostics.length === 0,
    canonical(report.diagnostics),
  );
  const binary = join(dest, "writer");
  runSyncChecked(["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary], {
    cwd: dest,
  });
  const sha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
  console.log(
    JSON.stringify({
      legacy,
      wait_cut,
      boundary_clock,
      evaluated: report.evaluated,
      sha256,
    }),
  );
  return binary;
}

type OptPgFn<T> = (url: string | null) => Promise<T>;

export async function withOptionalPostgres<T>(
  port: number | null,
  fn: OptPgFn<T>,
): Promise<T> {
  if (port !== null) {
    return await withPostgres(port, (url) => fn(url));
  }
  return await fn(null);
}

export async function runJournalCases(
  folder: string,
  candidate: string,
  baselines: ReadonlyArray<string | null>,
  ports: ReadonlyArray<number | null>,
  observed: FaultRow[],
): Promise<void> {
  for (const legacy of baselines) {
    for (const port of ports) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          const trial = new Trial(work, candidate, url);
          if (
            url &&
            Math.floor(Number.parseInt(trial.psql("SHOW server_version_num"), 10) / 10000) !== 16
          ) {
            throw new Error("The live fault matrix requires PostgreSQL 16");
          }
          const metrics = await trial.run(legacy);
          passed(observed, url, "journal", legacy ? "historical" : "candidate", metrics);
        });
      }, folder);
    }
  }
}

export async function runHistoricalCases(
  folder: string,
  candidate: string,
  legacyBin: string,
  ports: ReadonlyArray<number | null>,
  observed: FaultRow[],
): Promise<void> {
  const clock = build(folder, false, { boundary_clock: true });
  for (const port of ports) {
    await withTempDir(async (work) => {
      await withOptionalPostgres(port, async (url) => {
        const metrics = await retry_and_lease(new Trial(work, candidate, url), unpack, legacyBin);
        passed(observed, url, "retry-and-lease", "historical", metrics);
      });
    }, folder);
    await withTempDir(async (work) => {
      await withOptionalPostgres(port, async (url) => {
        const metrics = await historical_expiry(
          new Trial(work, candidate, url),
          unpack,
          legacyBin,
          clock,
          CHARGE,
        );
        passed(observed, url, "lease_boundary", "historical", metrics);
      });
    }, folder);
    for (const status of ["Pending", "Processed"] as const) {
      await withTempDir(async (original) => {
        await withTempDir(async (copy) => {
          await withOptionalPostgres(port, async (oldUrl) => {
            await withOptionalPostgres(port, async (newUrl) => {
              const metrics = await legacy_collision(
                new Trial(original, legacyBin, oldUrl),
                new Trial(copy, candidate, newUrl),
                unpack,
                status,
                CHARGE,
              );
              passed(observed, newUrl, "legacy_collision", status, metrics);
            });
          });
        }, folder);
      }, folder);
    }
    for (const cancel of [false, true]) {
      await withTempDir(async (original) => {
        await withTempDir(async (copy) => {
          await withOptionalPostgres(port, async (oldUrl) => {
            await withOptionalPostgres(port, async (newUrl) => {
              const metrics = await submission(
                new Trial(original, candidate, oldUrl),
                new Trial(copy, candidate, newUrl),
                unpack,
                legacyBin,
                CHARGE,
                cancel,
              );
              passed(observed, newUrl, "submission", cancel ? "cancelled" : "partial", metrics);
            });
          });
        }, folder);
      }, folder);
    }
  }
}

export async function runBoundaryCases(
  folder: string,
  candidate: string,
  baselines: ReadonlyArray<string | null>,
  historical: boolean,
  ports: ReadonlyArray<number | null>,
  observed: FaultRow[],
): Promise<void> {
  const cut_writer = build(folder, false, { wait_cut: true });
  for (const port of ports) {
    for (const caseName of ["aborted", "race", "lost"] as const) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          await interrupted_payment(
            new Trial(work, candidate, url),
            unpack,
            caseName,
            cut_writer,
          );
          passed(observed, url, "payment_commit", caseName);
        });
      }, folder);
    }
    for (const caseName of [
      "before",
      "during",
      "after",
      "cut-pending",
      "cut-arrival",
    ] as const) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          await wait_registration(
            new Trial(work, candidate, url),
            unpack,
            caseName,
            cut_writer,
          );
          passed(observed, url, "wait_registration", caseName);
        });
      }, folder);
    }
    for (const [checkFn, caseValue] of [...boundaryCases(), ...race_cases()]) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          await checkFn(new Trial(work, candidate, url), unpack, caseValue);
          passed(observed, url, checkFn.name, caseValue);
        });
      }, folder);
    }
    for (const legacy of baselines) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          await catalogue(new Trial(work, candidate, url), unpack, legacy);
          passed(observed, url, "catalogue", legacy ? "historical" : "candidate");
        });
      }, folder);
    }
    const orders: Array<readonly [string, string | null]> = [
      ["success", null],
      ["failed", null],
      ["uncertain", null],
      ["one-step", null],
    ];
    if (historical) {
      orders.push(["legacy", baselines[1]!]);
    }
    for (const [caseName, legacy] of orders) {
      await withTempDir(async (work) => {
        await withOptionalPostgres(port, async (url) => {
          await compensate(new Trial(work, candidate, url), unpack, caseName, legacy);
          passed(observed, url, "compensation", caseName);
        });
      }, folder);
    }
  }
}

export async function runRestoreCases(
  folder: string,
  candidate: string,
  ports: ReadonlyArray<number | null>,
  observed: FaultRow[],
): Promise<void> {
  for (const port of ports) {
    for (const tick of [1, 11]) {
      await withTempDir(async (original) => {
        await withTempDir(async (restored) => {
          await withOptionalPostgres(port, async (oldUrl) => {
            await withOptionalPostgres(port, async (newUrl) => {
              const counts = await rehearse(
                new Trial(original, candidate, oldUrl),
                new Trial(restored, candidate, newUrl),
                unpack,
                tick,
              );
              passed(observed, newUrl, "restore", tick, counts);
            });
          });
        }, folder);
      }, folder);
    }
  }
}
