/** Challenge the roadmap inventory on temporary copies of the documentation. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ISSUE, ROOT, summary } from "./check-roadmap.ts";

describe("roadmap tracking", () => {
  let tmpDir: string;
  let root: string;
  let record: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "flatline-roadmap-"));
    root = join(tmpDir, "core-tickets");
    mkdirSync(root, { recursive: true });
    for (const name of [
      "README",
      "p0",
      "p1",
      "p2",
      "p3",
      "release",
      "progress",
      "../core-reliability",
      "../workflow-engine-issues",
      "../p0-coverage",
      "../p1-coverage",
    ]) {
      const file = `${name}.md`;
      copyFileSync(join(ROOT, file), join(root, file));
    }
    record = readFileSync(join(root, "progress.md"), "utf8");
    expect(record).toContain(summary(record, root));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function replace(name: string, oldText: string, newText: string): void {
    const path = join(root, name);
    const contents = readFileSync(path, "utf8");
    expect(contents).toContain(oldText);
    writeFileSync(path, contents.replace(oldText, newText), "utf8");
  }

  test("swapped issue links preserve totals but change the test", () => {
    const pattern = new RegExp(`^\\| C00[45] \\| [^|\\n]*?(${ISSUE})`, "gm");
    const matches = [...readFileSync(join(root, "p0.md"), "utf8").matchAll(pattern)].map((m) => m[1]);
    expect(matches.length).toBe(2);
    const [a, b] = matches;
    replace("p0.md", a, "PLACEHOLDER");
    replace("p0.md", b, a);
    replace("p0.md", "PLACEHOLDER", b);
    expect(() => summary(record, root)).toThrow(/stable case C004/);
  });

  test("duplicate operations case", () => {
    replace("../p1-coverage.md", "C097", "C089");
    expect(() => summary(record, root)).toThrow(/P1 coverage/);
  });

  test("duplicate coverage entry", () => {
    replace("../p0-coverage.md", "| C004 |", "| C005 |");
    expect(() => summary(record, root)).toThrow(/P0 coverage/);
  });

  test("mislabelled upgrade while count remains twelve", () => {
    replace("p0.md", "| U03 |", "| U04 |");
    expect(() => summary(record, root)).toThrow(/U fixtures/);
  });

  test("missing upgrade in coverage", () => {
    replace("../p0-coverage.md", "| U03 |", "| U04 |");
    expect(() => summary(record, root)).toThrow(/upgrade coverage/);
  });

  test("wrong ticket in coverage", () => {
    replace("../p0-coverage.md", "| C053 | FL-20 |", "| C053 | FL-19 |");
    expect(() => summary(record, root)).toThrow(/C053 belongs to FL-20/);
  });

  test("reopening without a plan change", () => {
    const reliability = readFileSync(join(dirname(root), "core-reliability.md"), "utf8");
    const match = /^- \[([ x])\] P0\.1/m.exec(reliability);
    expect(match).not.toBeNull();
    const action = match![1] === "x" ? "Reopened" : "Closed locally";
    expect(() =>
      summary(`${record}\n| 2026-12-31 | FL-01 | ${action} | Test only |\n`, root),
    ).toThrow(/sign-off history for FL-01/);
  });

  test("duplicate closure does not create another signoff", () => {
    const history = "| 2026-12-31 | FL-01 | Closed locally | Test only |\n".repeat(2);
    expect(() => summary(history + record, root)).toThrow(/Repeated decision for FL-01/);
  });

  test("reopen requires a prior closure", () => {
    expect(() =>
      summary(`| 2026-12-31 | FL-01 | Reopened | Test only |\n${record}`, root),
    ).toThrow(/before closure/);
  });

  test("missing evidence or bad date", () => {
    for (const [stamp, evidence, error] of [
      ["2026-12-31", "", /Missing evidence/],
      ["2026-02-31", "Test only", /Invalid date/],
    ] as const) {
      expect(() =>
        summary(`| ${stamp} | FL-01 | Closed locally | ${evidence} |\n${record}`, root),
      ).toThrow(error);
    }
  });

  test("reopen and reclose keep the complete history", () => {
    const history =
      "| 2026-12-31 | FL-01 | Closed locally | Test only |\n" +
      "| 2026-12-31 | FL-01 | Reopened | Regression |\n";
    expect(record).toContain(summary(history + record, root));
  });
});
