#!/usr/bin/env bun
/** Join each P0 issue and upgrade fixture to a mandatory test and a source assertion. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { normalizeTsAssert } from "./p0-trace/ts-graph.ts";
import { CAMPAIGN_CASES, readSource, requireCondition, ROOT } from "./p0-trace/types.ts";
import { expectFailure, verify } from "./p0-trace/verify.ts";

export { CAMPAIGN_CASES, normalizeTsAssert, readSource, verify };

if (import.meta.main) {
  try {
    const lines = readFileSync(join(ROOT, "verify/p0-assertions.tsv"), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.length > 0);
    const rows = lines.slice(1).map((line) => line.split("\t"));
    verify(rows);

    // Negative control 1: missing mapping
    expectFailure(rows.slice(1), "Missing or repeated mapping");

    // Negative control 2: remove just the C006 assertion. C004 and the rest of this shared fixture survive.
    const c006 = rows.find((row) => row[0] === "C006");
    requireCondition(Boolean(c006), "Missing C006 row");
    const c006Path = c006![3];
    const c006Assertion = c006![4];
    const originalC006 = readSource(c006Path);
    const changedC006 = originalC006.replace(`assert(${c006Assertion});`, "");
    requireCondition(changedC006 !== originalC006, "Expected the active-wake assertion");
    expectFailure(rows, "C006 assertion outside release selection", (src) =>
      src === c006Path ? changedC006 : readSource(src),
    );

    // Negative control 3: leave the assertion intact but disconnect the nested helper on just one store.
    const pgStartPath = "packages/stores/pg/tests/core/start_tests.blood";
    const changedPg = readSource(pgStartPath).replace(
      "flatline.store.conformance.verify_purchase_rollback()?",
      "// flatline.store.conformance.verify_purchase_rollback()?",
    );
    expectFailure(rows, "C001 assertion outside release selection", (src) =>
      src === pgStartPath ? changedPg : readSource(src),
    );

    // Negative controls 4-8: swap both unrelated tests and adjacent tests in the same fixture.
    for (const [left, right] of [
      ["C001", "C003"],
      ["C001", "C002"],
      ["C004", "C005"],
      ["C045", "C048"],
      ["C053", "C058"],
    ] as const) {
      const byCase = new Map(rows.map((r) => [r[0], [...r]]));
      const a = byCase.get(left)!;
      const b = byCase.get(right)!;
      const tmp = a[2];
      a[2] = b[2];
      b[2] = tmp;
      expectFailure([...byCase.values()], "assertion outside release selection");
    }

    console.log(
      "Verified 74 P0 issue links and 12 upgrade fixtures. Missing, deleted and swapped evidence rejected.",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
