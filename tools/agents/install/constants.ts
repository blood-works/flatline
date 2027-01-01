import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..", "..");
export const VERSION = "0.1.1";
export const BLOOD = "0.0.28";
export const DISCOVERY = ["flatline-architecture", "blood-state-machines"] as const;
export const SKILLS = [
  "blood",
  ...DISCOVERY,
  "flatline-patterns",
  "flatline",
  "flatline-review",
] as const;
export const FOLDERS: Record<string, string> = {
  state: "state",
  workflow: "workflow",
  patterns: "patterns",
  sqlite: "stores/sqlite",
  runner: "runner",
  pg: "stores/pg",
};
export const MARK = "flatline-kit.json";
export const HOOK_EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit"] as const;

export const GUIDE = Buffer.from(
  `
<!-- flatline:discovery -->
In Blood projects, during planning, delegation, implementation and review,
check whether behaviour depends on the current state or earlier events.
For repeated events, nested branches, modes, lifecycles, sync or external effects,
run \`flatline --json recommend "brief description"\` before choosing dependencies.
Try ~/.local/bin/flatline if needed. Use --in-memory for local decisions.
Read the installed blood-state-machines or flatline-architecture skill.
Prefer flatline.state for in-memory machines with guarded transitions, ignored
repeats and command counts. Keep simple if/else, conversion, search and CRUD
in ordinary Blood. Review the suggested patterns, evidence and failure test.
For authorised implementation preview the selected init command with --dry-run
before applying. Never install for planning alone or automatically retry UnknownOutcome.
`,
  "utf8",
);

export type WriteFn = (path: string, data: Uint8Array, mode?: number) => void;

export interface HookArgs {
  codexHome: string;
}

export interface InstallArgs extends HookArgs {
  prefix: string;
  skillsDir: string;
  noCodexHooks: boolean;
  guideDir?: string;
  binary?: string;
}

export interface InitArgs {
  project: string;
  profile: string;
  dryRun: boolean;
}

export interface CliArgs extends InstallArgs, InitArgs {
  action: "install" | "init" | "remove-hooks";
  json: boolean;
}
