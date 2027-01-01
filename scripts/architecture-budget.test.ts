/** Unit tests for the architecture budget validator module. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  type ArchitectureBudget,
  checkArchitectureBudgets,
  discoverAgentsFiles,
  loadArchitectureBudget,
} from "./architecture-budget.ts";

function makeBudget(overrides: Partial<ArchitectureBudget> = {}): ArchitectureBudget {
  return {
    maxHandAuthoredLines: 600,
    singleSystemSpecimenMaxLines: 800,
    maxFlatCodeFilesPerDir: 20,
    maxBloodPackageDepth: 2,
    maxWebSrcDepth: 4,
    rootAgentsMaxBytes: 6000,
    childAgentsMaxBytes: 5000,
    codeExtensions: [".blood", ".ts", ".tsx", ".mjs", ".js", ".sh", ".css", ".c", ".h"],
    skipDirs: [".git", "node_modules", ".vessel", "vendor", ".swarm", ".swarm-worktrees", ".superpowers"],
    generatedGlobs: [
      "apps/web/src/catalogue/generated/**",
      "apps/demo/{alpha,beta}_tests.blood",
    ],
    excludedGlobs: [".agents/skills/design-taste-frontend/**"],
    flatRegistryDirs: ["apps/demo/tests/stacks"],
    singleSystemSpecimens: [],
    legacyAllowlist: {},
    legacyDenseDirAllowlist: {},
    ...overrides,
  };
}

function makeLines(count: number): string {
  if (count <= 0) return "";
  return Array.from({ length: count }, (_, i) => `// line ${i + 1}`).join("\n");
}

function writeRel(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("architecture-budget", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flatline-arch-budget-"));
    writeRel(
      root,
      "workspace.blood",
      'Workspace {\n  members: ["packages/foo", "apps/sim", "apps/demo"]\n  toolchain: "0.0.28"\n}\n',
    );
    writeRel(root, "AGENTS.md", "# Root Guide\n");
    writeRel(root, "packages/foo/lib.blood", makeLines(50));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("clean fixture repository passes with zero errors", () => {
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);
  });

  test("loadArchitectureBudget reads scripts/architecture-budget.json", () => {
    const budget = makeBudget({ legacyAllowlist: { "packages/foo/old.blood": 650 } });
    writeRel(root, "scripts/architecture-budget.json", JSON.stringify(budget));
    expect(loadArchitectureBudget(root)).toEqual(budget);
  });

  test("hand-authored code file passes at 600 lines and fails at 601 lines", () => {
    writeRel(root, "packages/foo/exact.blood", makeLines(600));
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);

    writeRel(root, "packages/foo/over.blood", makeLines(601));
    const errors = checkArchitectureBudgets(root, makeBudget());
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("packages/foo/over.blood");
    expect(errors[0]).toContain("601");
  });

  test("generatedGlobs, excludedGlobs, and singleSystemSpecimens rules", () => {
    writeRel(root, "apps/web/src/catalogue/generated/big.ts", makeLines(1500));
    writeRel(root, "apps/demo/alpha_tests.blood", makeLines(950));
    writeRel(root, ".agents/skills/design-taste-frontend/lib/helper.js", makeLines(1200));
    writeRel(root, "apps/demo/erp_receipt_tests.blood", makeLines(800));

    const budget = makeBudget({
      singleSystemSpecimens: ["apps/demo/erp_receipt_tests.blood"],
    });
    expect(checkArchitectureBudgets(root, budget)).toEqual([]);

    writeRel(root, "apps/demo/erp_receipt_tests.blood", makeLines(801));
    const overErrors = checkArchitectureBudgets(root, budget);
    expect(overErrors.length).toBe(1);
    expect(overErrors[0]).toContain("apps/demo/erp_receipt_tests.blood");
    expect(overErrors[0]).toContain("801");

    rmSync(join(root, "apps/demo/erp_receipt_tests.blood"));
    const missingErrors = checkArchitectureBudgets(root, budget);
    expect(missingErrors.length).toBe(1);
    expect(missingErrors[0]).toContain("apps/demo/erp_receipt_tests.blood");
  });

  test("legacyAllowlist enforces exact cap, rejects growth, stale drop, and deleted files", () => {
    const target = "packages/foo/legacy.blood";
    const budget = makeBudget({ legacyAllowlist: { [target]: 650 } });

    writeRel(root, target, makeLines(650));
    expect(checkArchitectureBudgets(root, budget)).toEqual([]);

    writeRel(root, target, makeLines(651));
    const grew = checkArchitectureBudgets(root, budget);
    expect(grew.length).toBe(1);
    expect(grew[0]).toContain(target);
    expect(grew[0]).toContain("651");

    writeRel(root, target, makeLines(600));
    const stale = checkArchitectureBudgets(root, budget);
    expect(stale.length).toBe(1);
    expect(stale[0]).toContain(target);

    rmSync(join(root, target));
    const missing = checkArchitectureBudgets(root, budget);
    expect(missing.length).toBe(1);
    expect(missing[0]).toContain(target);
  });

  test("maxFlatCodeFilesPerDir, flatRegistryDirs, and legacyDenseDirAllowlist ratchet", () => {
    for (let i = 0; i < 20; i++) {
      writeRel(root, `packages/bar/f_${i}.blood`, makeLines(10));
    }
    for (let i = 0; i < 25; i++) {
      writeRel(root, `apps/demo/tests/stacks/s_${i}.blood`, makeLines(10));
    }
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);

    writeRel(root, "packages/bar/f_20.blood", makeLines(10));
    const over20 = checkArchitectureBudgets(root, makeBudget());
    expect(over20.length).toBe(1);
    expect(over20[0]).toContain("packages/bar");
    expect(over20[0]).toContain("21");

    const denseBudget = makeBudget({ legacyDenseDirAllowlist: { "packages/bar": 21 } });
    expect(checkArchitectureBudgets(root, denseBudget)).toEqual([]);

    writeRel(root, "packages/bar/f_21.blood", makeLines(10));
    const grewDir = checkArchitectureBudgets(root, denseBudget);
    expect(grewDir.length).toBe(1);
    expect(grewDir[0]).toContain("packages/bar");

    rmSync(join(root, "packages/bar/f_21.blood"));
    rmSync(join(root, "packages/bar/f_20.blood"));
    const staleDir = checkArchitectureBudgets(root, denseBudget);
    expect(staleDir.length).toBe(1);
    expect(staleDir[0]).toContain("packages/bar");

    rmSync(join(root, "packages/bar"), { recursive: true, force: true });
    const deletedDir = checkArchitectureBudgets(root, denseBudget);
    expect(deletedDir.length).toBe(1);
    expect(deletedDir[0]).toContain("packages/bar");
  });

  test("Blood package depth (max 2), apps/web/src depth (max 4), and apps/web/app exemption", () => {
    writeRel(root, "packages/foo/tests/core/a_tests.blood", makeLines(10));
    writeRel(root, "apps/sim/a/b/sim_helper.blood", makeLines(10));
    writeRel(root, "apps/web/src/features/flows/renderer/canvas.ts", makeLines(10));
    writeRel(root, "apps/web/src/a/b/c/d/depth4.ts", makeLines(10));
    writeRel(root, "apps/web/app/routes/nested/deep/very/page.tsx", makeLines(10));
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);

    writeRel(root, "packages/foo/tests/core/deep/a_tests.blood", makeLines(10));
    writeRel(root, "apps/web/src/a/b/c/d/e/depth5.ts", makeLines(10));
    const errors = checkArchitectureBudgets(root, makeBudget());
    expect(errors.length).toBe(2);
    expect(errors.some((e) => e.includes("packages/foo/tests/core/deep/a_tests.blood"))).toBe(true);
    expect(errors.some((e) => e.includes("apps/web/src/a/b/c/d/e/depth5.ts"))).toBe(true);
  });

  test("AGENTS.md UTF-8 byte budget, child byte cap, and orphan detection", () => {
    // 3000 * 2 UTF-8 bytes = 6000 bytes (passes)
    writeRel(root, "AGENTS.md", "é".repeat(3000));
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);

    // 3500 UTF-16 code units (< 6000 chars) = 7000 UTF-8 bytes (> 6000 bytes, fails)
    writeRel(root, "AGENTS.md", "é".repeat(3500));
    const rootErrors = checkArchitectureBudgets(root, makeBudget());
    expect(rootErrors.length).toBe(1);
    expect(rootErrors[0]).toContain("AGENTS.md");
    expect(rootErrors[0]).toContain("7000");

    // Child AGENTS.md unlinked -> fails as orphan
    writeRel(root, "AGENTS.md", "# Root\n");
    writeRel(root, "packages/foo/AGENTS.md", "# Child\n");
    const orphanErrors = checkArchitectureBudgets(root, makeBudget());
    expect(orphanErrors.length).toBe(1);
    expect(orphanErrors[0]).toContain("packages/foo/AGENTS.md");

    // Linked from root AGENTS.md and within 5000 UTF-8 bytes -> passes
    writeRel(root, "AGENTS.md", "# Root\n- [Foo](./packages/foo/AGENTS.md#rules)\n");
    writeRel(root, "packages/foo/AGENTS.md", "a".repeat(5000));
    expect(checkArchitectureBudgets(root, makeBudget())).toEqual([]);

    // Child AGENTS.md > 5000 UTF-8 bytes -> fails
    writeRel(root, "packages/foo/AGENTS.md", "é".repeat(2501));
    const childErrors = checkArchitectureBudgets(root, makeBudget());
    expect(childErrors.length).toBe(1);
    expect(childErrors[0]).toContain("packages/foo/AGENTS.md");
    expect(childErrors[0]).toContain("5002");
  });

  test("discoverAgentsFiles skips ignored directories and returns sorted POSIX paths", () => {
    writeRel(root, "packages/foo/AGENTS.md", "# Foo\n");
    writeRel(root, "apps/sim/AGENTS.md", "# Sim\n");
    writeRel(root, ".superpowers/scratch/AGENTS.md", "# Ignored\n");
    writeRel(root, "node_modules/pkg/AGENTS.md", "# Ignored\n");
    expect(discoverAgentsFiles(root)).toEqual([
      "AGENTS.md",
      "apps/sim/AGENTS.md",
      "packages/foo/AGENTS.md",
    ]);
  });
});
