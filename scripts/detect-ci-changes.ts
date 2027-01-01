#!/usr/bin/env bun
/**
 * Fail-closed path-based CI change detector for pull requests.
 *
 * - On `push` (main/tags) and `workflow_dispatch`, every flag is unconditionally `true`.
 * - On `pull_request`, classifies changed file paths into conservative CI job groups.
 * - Any unrecognized path, missing diff, or workflow/toolchain/lockfile change fails closed
 *   by enabling all job groups (`run_all = true`).
 */
import { execFileSync } from "node:child_process";

export interface CiFlags {
  run_all: boolean;
  blood_suites: boolean;
  pg_conformance: boolean;
  pg_ops_and_kit: boolean;
  pg_upgrades: boolean;
  pg_history: boolean;
  pg_faults: boolean;
  web_portal: boolean;
  web_catalogue: boolean;
  web_lab: boolean;
  handbook: boolean;
  rail_and_erp: boolean;
  cli_and_runtime: boolean;
  agent_regressions: boolean;
  database_catalogue: boolean;
  containers: boolean;
  dev_cli: boolean;
}

export const FLAG_NAMES: readonly (keyof CiFlags)[] = [
  "run_all",
  "blood_suites",
  "pg_conformance",
  "pg_ops_and_kit",
  "pg_upgrades",
  "pg_history",
  "pg_faults",
  "web_portal",
  "web_catalogue",
  "web_lab",
  "handbook",
  "rail_and_erp",
  "cli_and_runtime",
  "agent_regressions",
  "database_catalogue",
  "containers",
  "dev_cli",
];

export function allFlags(value: boolean): CiFlags {
  return {
    run_all: value,
    blood_suites: value,
    pg_conformance: value,
    pg_ops_and_kit: value,
    pg_upgrades: value,
    pg_history: value,
    pg_faults: value,
    web_portal: value,
    web_catalogue: value,
    web_lab: value,
    handbook: value,
    rail_and_erp: value,
    cli_and_runtime: value,
    agent_regressions: value,
    database_catalogue: value,
    containers: value,
    dev_cli: value,
  };
}

const FULL_RUN_EXACT = new Set([
  "workspace.blood",
  "package.lock",
  "blood-lint.json",
  "scripts/check-core-verdict.ts",
  "scripts/check-core-verdict.test.ts",
  "scripts/detect-ci-changes.ts",
  "scripts/detect-ci-changes.test.ts",
]);

const DOC_ONLY_ROOT_FILES = new Set([
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "LICENSE-APACHE",
  "LICENSE-MIT",
  "GEMINI.md",
  ".gitignore",
  ".gitattributes",
  ".geminiignore",
]);

function normalizePath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

/**
 * Compute CI job flags for an event and list of changed repository-relative paths.
 * Any non-PR event or unknown/unclassified file fails closed to `allFlags(true)`.
 */
export function classifyChanges(eventName: string, rawFiles: readonly string[]): CiFlags {
  if (eventName !== "pull_request") {
    return allFlags(true);
  }
  const files = rawFiles.map(normalizePath).filter((f) => f.length > 0);
  if (files.length === 0) {
    return allFlags(true);
  }

  const flags = allFlags(false);

  for (const file of files) {
    // Toolchain, workflow, lockfile, or verdict-gate changes always run 100% of CI.
    if (file.startsWith(".github/") || FULL_RUN_EXACT.has(file)) {
      return allFlags(true);
    }

    // Progressive AGENTS.md guides (root + child) validate docs, portal links, and agent regressions.
    if (file === "AGENTS.md" || file.endsWith("/AGENTS.md")) {
      flags.web_portal = true;
      flags.agent_regressions = true;
      flags.handbook = true;
      continue;
    }

    // Core foundation package (`packages/state`) is consumed across engine, portal WASM, lab, and dev-cli.
    if (file.startsWith("packages/state/")) {
      return allFlags(true);
    }

    // Core workflow/runner/patterns/stores/telemetry packages affect engine, PG16, upgrades, sim, CLI, portal docs.
    if (
      file.startsWith("packages/workflow/") ||
      file.startsWith("packages/runner/") ||
      file.startsWith("packages/patterns/") ||
      file.startsWith("packages/stores/") ||
      file.startsWith("packages/telemetry/")
    ) {
      flags.blood_suites = true;
      flags.pg_conformance = true;
      flags.pg_ops_and_kit = true;
      flags.pg_upgrades = true;
      flags.pg_history = true;
      flags.pg_faults = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.rail_and_erp = true;
      flags.cli_and_runtime = true;
      flags.agent_regressions = true;
      flags.containers = true;
      continue;
    }

    // Admin package is mounted by demo (used in upgrades/history/faults) and checked by portal API docs.
    if (file.startsWith("packages/admin/")) {
      flags.blood_suites = true;
      flags.pg_ops_and_kit = true;
      flags.pg_upgrades = true;
      flags.pg_history = true;
      flags.pg_faults = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.cli_and_runtime = true;
      continue;
    }

    // Simulation core & WASM bridge (not used by demo upgrades/faults/history or dev-cli).
    if (file.startsWith("packages/sim-core/") || file.startsWith("packages/sim-wasm/")) {
      flags.blood_suites = true;
      flags.pg_conformance = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.rail_and_erp = true;
      flags.cli_and_runtime = true;
      flags.containers = true;
      continue;
    }

    // Standalone apps
    if (file.startsWith("apps/demo/")) {
      flags.blood_suites = true;
      flags.pg_ops_and_kit = true;
      flags.pg_upgrades = true;
      flags.pg_history = true;
      flags.pg_faults = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.cli_and_runtime = true;
      continue;
    }

    if (file.startsWith("apps/sim/")) {
      flags.blood_suites = true;
      flags.pg_conformance = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.rail_and_erp = true;
      flags.cli_and_runtime = true;
      flags.containers = true;
      continue;
    }

    if (file.startsWith("apps/cli/")) {
      flags.blood_suites = true;
      flags.pg_conformance = true;
      flags.pg_ops_and_kit = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.cli_and_runtime = true;
      flags.agent_regressions = true;
      continue;
    }

    if (file.startsWith("apps/dev-cli/")) {
      flags.blood_suites = true;
      flags.web_portal = true;
      flags.handbook = true;
      flags.agent_regressions = true;
      flags.dev_cli = true;
      continue;
    }

    if (file.startsWith("apps/bench/")) {
      flags.blood_suites = true;
      flags.web_portal = true;
      flags.cli_and_runtime = true;
      continue;
    }

    // Web portal, catalogue, lab, ERP scripts, and signed CLI feed assets.
    if (file.startsWith("apps/web/")) {
      flags.web_portal = true;
      flags.web_catalogue = true;
      flags.handbook = true;
      flags.cli_and_runtime = true;
      flags.containers = true;
      if (
        file.startsWith("apps/web/src/catalogue/") ||
        file.startsWith("apps/web/src/features/lab/") ||
        file === "apps/web/src/server/compiler.server.ts" ||
        file === "apps/web/scripts/tools/check-lab.mjs" ||
        file === "apps/web/scripts/tools/lab.mjs" ||
        file === "apps/web/scripts/tests/catalogue/lab.test.mjs" ||
        file === "apps/web/package.json" ||
        file === "apps/web/bun.lock"
      ) {
        flags.web_lab = true;
      }
      if (
        file.startsWith("apps/web/src/catalogue/") ||
        file.startsWith("apps/web/scripts/tests/ops/test-database-") ||
        file.startsWith("apps/web/scripts/tests/ops/database-sqlite-") ||
        file === "apps/web/package.json" ||
        file === "apps/web/bun.lock"
      ) {
        flags.database_catalogue = true;
      }
      if (
        file === "apps/web/scripts/tests/ops/erp-stream.test.mjs" ||
        file === "apps/web/scripts/tools/erp-stream.mjs"
      ) {
        flags.rail_and_erp = true;
      }
      if (
        file.startsWith("apps/web/public/cli/") ||
        file === "apps/web/public/cli-release.pub" ||
        file === "apps/web/public/install.sh" ||
        file === "apps/web/scripts/build/fetch-cli.sh" ||
        file === "apps/web/scripts/tests/catalogue/test-cli.ts"
      ) {
        flags.dev_cli = true;
      }
      continue;
    }

    // Verification harnesses under verify/
    if (file.startsWith("verify/upgrades/") || file.startsWith("verify/upgrade-probes/")) {
      flags.pg_upgrades = true;
      continue;
    }
    if (file.startsWith("verify/faults/")) {
      flags.pg_faults = true;
      continue;
    }
    if (file.startsWith("verify/trials/") || file.startsWith("verify/trial-kit/")) {
      flags.pg_ops_and_kit = true;
      flags.pg_history = true;
      flags.pg_faults = true;
      continue;
    }
    if (file.startsWith("verify/operations/")) {
      flags.blood_suites = true;
      flags.pg_ops_and_kit = true;
      flags.pg_upgrades = true;
      continue;
    }
    if (file.startsWith("verify/rail/")) {
      flags.rail_and_erp = true;
      continue;
    }
    if (file.startsWith("verify/verdicts/")) {
      flags.pg_upgrades = true;
      flags.pg_history = true;
      flags.pg_faults = true;
      continue;
    }
    if (
      file.startsWith("verify/cluster/") ||
      file.startsWith("verify/evidence/") ||
      file.startsWith("verify/repros/") ||
      file === "verify/p0-assertions.tsv"
    ) {
      // Verified in preflight (`bun test verify/`, `check-roadmap`, `check-p0-trace`, `check-restart`)
      // plus history evidence check when evidence changes.
      if (file.startsWith("verify/evidence/")) {
        flags.pg_history = true;
      }
      continue;
    }

    // Agent tooling & skills
    if (file.startsWith("tools/agents/")) {
      flags.agent_regressions = true;
      flags.cli_and_runtime = true;
      continue;
    }
    if (
      file.startsWith(".agents/") ||
      file.startsWith(".opencode/") ||
      file.startsWith(".gemini/") ||
      file.startsWith(".taste-skill/")
    ) {
      flags.web_portal = true;
      flags.agent_regressions = true;
      continue;
    }

    // Containers & deployment manifests
    if (
      file.startsWith("Dockerfile") ||
      file === ".dockerignore" ||
      file === "scripts/test-portal-image.sh"
    ) {
      flags.containers = true;
      continue;
    }
    if (file.startsWith("railway.") && file.endsWith(".toml")) {
      flags.web_portal = true;
      flags.containers = true;
      continue;
    }

    // Docs & static assets (preflight checks check-workspace/check-roadmap/check-p0-trace;
    // portal & handbook verify doc links and code blocks).
    if (file.startsWith("docs/") || file.startsWith("assets/") || DOC_ONLY_ROOT_FILES.has(file)) {
      flags.web_portal = true;
      flags.handbook = true;
      continue;
    }

    // Other scripts in scripts/ (tested in preflight via `bun test scripts/` + validators)
    if (file.startsWith("scripts/")) {
      continue;
    }

    // Unknown or newly introduced top-level path: fail closed and run everything.
    return allFlags(true);
  }

  return flags;
}

export function formatGithubOutputs(flags: CiFlags): string {
  return FLAG_NAMES.map((key) => `${key}=${flags[key] ? "true" : "false"}`).join("\n") + "\n";
}

function readChangedFilesFromGit(baseSha: string, headSha: string): string[] | null {
  try {
    const out = execFileSync("git", ["diff", "--name-only", `${baseSha}...${headSha}`], {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const eventName = process.env.GITHUB_EVENT_NAME ?? "push";
  const baseSha = process.env.PR_BASE_SHA ?? "";
  const headSha = process.env.PR_HEAD_SHA ?? "HEAD";

  let flags: CiFlags;
  if (eventName !== "pull_request") {
    flags = allFlags(true);
    console.error(`[ci-changes] event=${eventName} -> running full CI suite (run_all=true)`);
  } else if (!baseSha) {
    flags = allFlags(true);
    console.error("[ci-changes] missing PR_BASE_SHA -> fail-closed full CI suite");
  } else {
    const files = readChangedFilesFromGit(baseSha, headSha);
    if (!files) {
      flags = allFlags(true);
      console.error("[ci-changes] git diff failed -> fail-closed full CI suite");
    } else {
      flags = classifyChanges(eventName, files);
      const enabled = FLAG_NAMES.filter((k) => flags[k]);
      const skipped = FLAG_NAMES.filter((k) => k !== "run_all" && !flags[k]);
      console.error(
        `[ci-changes] event=pull_request changed=${files.length} enabled=[${enabled.join(", ")}] skipped=[${skipped.join(", ")}]`,
      );
    }
  }

  process.stdout.write(formatGithubOutputs(flags));
}
