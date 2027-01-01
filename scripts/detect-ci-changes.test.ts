import { describe, expect, test } from "bun:test";
import { allFlags, classifyChanges, FLAG_NAMES, formatGithubOutputs } from "./detect-ci-changes.ts";

describe("detect-ci-changes", () => {
  test("non-PR events always run 100% of CI unconditionally", () => {
    for (const eventName of ["push", "workflow_dispatch", "schedule"]) {
      expect(classifyChanges(eventName, ["docs/README.md"])).toEqual(allFlags(true));
      expect(classifyChanges(eventName, [])).toEqual(allFlags(true));
    }
  });

  test("fail-closed on empty diff, unknown top-level paths, workflow, lockfile, or packages/state", () => {
    for (const files of [
      [],
      [".github/workflows/ci.yml"],
      [".github/actions/setup-blood/action.yml"],
      ["workspace.blood"],
      ["package.lock"],
      ["blood-lint.json"],
      ["scripts/check-core-verdict.ts"],
      ["scripts/detect-ci-changes.ts"],
      ["packages/state/machine.blood"],
      ["brand-new-top-level-file.txt"],
    ]) {
      expect(classifyChanges("pull_request", files)).toEqual(allFlags(true));
    }
  });

  test("docs-only PR skips Blood suites, PG16 upgrades/faults, containers, and 3-OS dev-cli", () => {
    const flags = classifyChanges("pull_request", ["docs/core-reliability.md", "README.md"]);
    expect(flags.run_all).toBe(false);
    expect(flags.web_portal).toBe(true);
    expect(flags.handbook).toBe(true);
    expect(flags.blood_suites).toBe(false);
    expect(flags.pg_conformance).toBe(false);
    expect(flags.pg_ops_and_kit).toBe(false);
    expect(flags.pg_upgrades).toBe(false);
    expect(flags.pg_history).toBe(false);
    expect(flags.pg_faults).toBe(false);
    expect(flags.web_lab).toBe(false);
    expect(flags.containers).toBe(false);
    expect(flags.dev_cli).toBe(false);
  });

  test("web portal UI PR skips Blood/PG/dev-cli while testing portal, catalogue, handbook, runtime, containers", () => {
    const flags = classifyChanges("pull_request", ["apps/web/src/routes/index.tsx"]);
    expect(flags.web_portal).toBe(true);
    expect(flags.web_catalogue).toBe(true);
    expect(flags.handbook).toBe(true);
    expect(flags.cli_and_runtime).toBe(true);
    expect(flags.containers).toBe(true);
    expect(flags.web_lab).toBe(false);
    expect(flags.database_catalogue).toBe(false);
    expect(flags.blood_suites).toBe(false);
    expect(flags.pg_upgrades).toBe(false);
    expect(flags.dev_cli).toBe(false);
  });

  test("web lab / catalogue / bun.lock PR enables web_lab and database_catalogue without PG upgrades", () => {
    for (const path of [
      "apps/web/src/catalogue/pilot.ts",
      "apps/web/bun.lock",
      "apps/web/scripts/tests/catalogue/lab.test.mjs",
    ]) {
      const flags = classifyChanges("pull_request", [path]);
      expect(flags.web_lab).toBe(true);
      expect(flags.pg_upgrades).toBe(false);
      expect(flags.dev_cli).toBe(false);
    }
    expect(classifyChanges("pull_request", ["apps/web/bun.lock"]).database_catalogue).toBe(true);
    expect(classifyChanges("pull_request", ["apps/web/scripts/tests/ops/erp-stream.test.mjs"]).rail_and_erp).toBe(true);
  });

  test("storage or workflow PR runs full Blood suites and all PG16 upgrade/fault/history suites", () => {
    for (const path of [
      "packages/stores/pg/store.blood",
      "packages/workflow/store_rules.blood",
      "packages/runner/maintenance.blood",
    ]) {
      const flags = classifyChanges("pull_request", [path]);
      expect(flags.blood_suites).toBe(true);
      expect(flags.pg_conformance).toBe(true);
      expect(flags.pg_ops_and_kit).toBe(true);
      expect(flags.pg_upgrades).toBe(true);
      expect(flags.pg_history).toBe(true);
      expect(flags.pg_faults).toBe(true);
      expect(flags.dev_cli).toBe(false);
    }
  });

  test("sim-only PR skips demo upgrade probes, faults, history, and dev-cli", () => {
    const flags = classifyChanges("pull_request", ["apps/sim/engine.blood"]);
    expect(flags.blood_suites).toBe(true);
    expect(flags.pg_conformance).toBe(true);
    expect(flags.rail_and_erp).toBe(true);
    expect(flags.cli_and_runtime).toBe(true);
    expect(flags.containers).toBe(true);
    expect(flags.pg_upgrades).toBe(false);
    expect(flags.pg_history).toBe(false);
    expect(flags.pg_faults).toBe(false);
    expect(flags.dev_cli).toBe(false);
  });

  test("dev-cli or CLI feed asset PR enables 3-OS developer-cli without PG upgrades", () => {
    for (const path of [
      "apps/dev-cli/tests/update.ts",
      "apps/web/public/install.sh",
      "apps/web/scripts/build/fetch-cli.sh",
    ]) {
      const flags = classifyChanges("pull_request", [path]);
      expect(flags.dev_cli).toBe(true);
      expect(flags.pg_upgrades).toBe(false);
    }
  });

  test("Dockerfile-only PR runs containers only", () => {
    const flags = classifyChanges("pull_request", ["Dockerfile.blood"]);
    expect(flags.containers).toBe(true);
    expect(flags.web_portal).toBe(false);
    expect(flags.blood_suites).toBe(false);
    expect(flags.pg_upgrades).toBe(false);
    expect(flags.dev_cli).toBe(false);
  });

  test("upgrade-probe-only PR runs pg_upgrades only", () => {
    const flags = classifyChanges("pull_request", ["verify/upgrade-probes/migration.ts"]);
    expect(flags.pg_upgrades).toBe(true);
    expect(flags.blood_suites).toBe(false);
    expect(flags.pg_conformance).toBe(false);
    expect(flags.web_portal).toBe(false);
    expect(flags.dev_cli).toBe(false);
  });

  test("nested AGENTS.md edits trigger web_portal and agent_regressions without PG upgrades or Blood suites", () => {
    const nestedFlags = classifyChanges("pull_request", ["packages/AGENTS.md", "verify/AGENTS.md"]);
    expect(nestedFlags.run_all).toBe(false);
    expect(nestedFlags.web_portal).toBe(true);
    expect(nestedFlags.agent_regressions).toBe(true);
    expect(nestedFlags.handbook).toBe(true);
    expect(nestedFlags.blood_suites).toBe(false);
    expect(nestedFlags.pg_upgrades).toBe(false);
    expect(nestedFlags.containers).toBe(false);
    expect(nestedFlags.dev_cli).toBe(false);

    const prefixedAgentsFlags = classifyChanges("pull_request", [
      "AGENTS.md",
      "packages/stores/AGENTS.md",
      "apps/web/AGENTS.md",
    ]);
    expect(prefixedAgentsFlags.run_all).toBe(false);
    expect(prefixedAgentsFlags.web_portal).toBe(true);
    expect(prefixedAgentsFlags.agent_regressions).toBe(true);
    expect(prefixedAgentsFlags.handbook).toBe(true);
    expect(prefixedAgentsFlags.blood_suites).toBe(false);
    expect(prefixedAgentsFlags.pg_upgrades).toBe(false);
    expect(prefixedAgentsFlags.containers).toBe(false);
    expect(prefixedAgentsFlags.dev_cli).toBe(false);

    const budgetFlags = classifyChanges("pull_request", ["scripts/architecture-budget.json"]);
    expect(budgetFlags.run_all).toBe(false);
    expect(budgetFlags.blood_suites).toBe(false);
    expect(budgetFlags.pg_upgrades).toBe(false);
  });

  test("formatGithubOutputs emits every flag cleanly", () => {
    const out = formatGithubOutputs(classifyChanges("pull_request", ["Dockerfile"]));
    const lines = out.trim().split("\n");
    expect(lines.length).toBe(FLAG_NAMES.length);
    expect(lines).toContain("containers=true");
    expect(lines).toContain("pg_upgrades=false");
  });
});
