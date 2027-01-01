/** FL-40 mutation controls. Run from the repository root against disposable copies. */
import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

const MUTATIONS: ReadonlyArray<readonly [string, string]> = [
  ["R01 workers", "scale"],
  ["R02", "ownership_and_promotion"],
  ["R03", "ownership_and_promotion"],
  ["R04", "ownership_and_promotion"],
  ["R05", "ownership_and_promotion"],
  ["R06", "mixed_versions"],
  ["R07 promotion", "mixed_versions"],
  ["C093", "C093_deployment"],
  ["C094", "C094_owner"],
  ["C095", "C095_timer"],
  ["effect kill/after-effect", "ledger"],
  ["journal pause/after-effect", "uncertainty"],
  ["ledger context", "swapped_regions_and_roles"],
  ["request late.arrived", "late_request_time"],
  ["requests order", "ledger_order"],
  ["request kill/after-effect.run", "copied_capture"],
];

describe("FL-40 mutation controls", () => {
  test(
    "detects every disabled check in review-cluster.ts",
    () => {
      const root = mkdtempSync(join(tmpdir(), "fl40-mutations-"));
      try {
        for (const rel of [
          "verify/cluster/review-cluster.ts",
          "verify/cluster/review-cluster.test.ts",
          "verify/cluster/review/validators.ts",
          "verify/cluster/review/matrix.ts",
          "verify/cluster/review/test-fixtures.ts",
          "verify/verdicts/history-verdict.ts",
          "docs/core-tickets/p3.md",
          "docs/core-reliability.md",
          "docs/workflow-engine-issues.md",
        ]) {
          const dst = join(root, rel);
          mkdirSync(dirname(dst), { recursive: true });
          copyFileSync(join(ROOT, rel), dst);
        }

        const testPath = "verify/cluster/review-cluster.test.ts";
        const cleanRun = Bun.spawnSync(["bun", "test", testPath], {
          cwd: root,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(cleanRun.exitCode).toBe(0);

        const source = join(root, "verify/cluster/review-cluster.ts");
        const clean = readFileSync(source, "utf8");
        const start = "export function same(observed: unknown, expected: unknown, label: string): void {\n";
        expect(clean.includes(start)).toBe(true);

        for (const [label, testName] of MUTATIONS) {
          const mutated = clean.replace(
            start,
            `${start}  if (label === ${JSON.stringify(label)}) return;\n`,
          );
          writeFileSync(source, mutated);
          const result = Bun.spawnSync(["bun", "test", testPath, "-t", `test_${testName}`], {
            cwd: root,
            stdout: "pipe",
            stderr: "pipe",
          });
          const stderr = result.stderr.toString("utf8");
          if (result.exitCode !== 1 || !stderr.includes("Received function did not throw")) {
            throw new Error(
              `Unexpected mutation outcome for ${label} (${testName}): code=${result.exitCode}\n${stderr}`,
            );
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
