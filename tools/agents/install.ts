#!/usr/bin/env bun
/** Install a matched user kit, or stage and verify an offline Blood project. */
import { homedir } from "node:os";
import { join } from "node:path";

import { initialise, install } from "./install/commands.ts";
import {
  BLOOD,
  type CliArgs,
  DISCOVERY,
  FOLDERS,
  GUIDE,
  HOOK_EVENTS,
  type HookArgs,
  type InitArgs,
  type InstallArgs,
  MARK,
  ROOT,
  SKILLS,
  VERSION,
  type WriteFn,
} from "./install/constants.ts";
import {
  expandUser,
  require,
  resolvePath,
  run,
  safePath,
  shellJoin,
  shellQuote,
  transferSources,
  withTransaction,
} from "./install/fs-utils.ts";
import { configureHooks } from "./install/hooks.ts";

export {
  BLOOD,
  configureHooks,
  DISCOVERY,
  expandUser,
  FOLDERS,
  GUIDE,
  HOOK_EVENTS,
  type HookArgs,
  type InitArgs,
  initialise,
  install,
  type InstallArgs,
  MARK,
  require,
  resolvePath,
  ROOT,
  run,
  safePath,
  shellJoin,
  shellQuote,
  SKILLS,
  transferSources,
  VERSION,
  withTransaction,
  type WriteFn,
};

function parseCli(argv: string[]): CliArgs {
  let action: "install" | "init" | "remove-hooks" | null = null;
  let prefix = join(homedir(), ".local");
  let skillsDir = join(homedir(), ".agents/skills");
  let codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
  let noCodexHooks = false;
  let guideDir: string | undefined;
  let binary: string | undefined;
  let project = process.cwd();
  let profile = "state";
  let dryRun = false;
  let json = false;

  const takeValue = (flag: string, i: number, eqVal?: string): [string, number] => {
    if (eqVal !== undefined) return [eqVal, i];
    const next = argv[i + 1];
    if (next === undefined) throw new Error(`Missing value for ${flag}`);
    return [next, i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "-h" || raw === "--help") {
      console.log(
        "usage: install.ts [install|init|remove-hooks] [--prefix DIR] [--skills-dir DIR]\n" +
          "                  [--codex-home DIR] [--no-codex-hooks] [--guide-dir DIR]\n" +
          "                  [--binary PATH] [--project DIR] [--profile PROFILE]\n" +
          "                  [--dry-run] [--json]",
      );
      process.exit(0);
    }
    if (raw.startsWith("--")) {
      const eq = raw.indexOf("=");
      const flag = eq >= 0 ? raw.slice(0, eq) : raw;
      const eqVal = eq >= 0 ? raw.slice(eq + 1) : undefined;
      switch (flag) {
        case "--prefix":
          [prefix, i] = takeValue(flag, i, eqVal);
          break;
        case "--skills-dir":
          [skillsDir, i] = takeValue(flag, i, eqVal);
          break;
        case "--codex-home":
          [codexHome, i] = takeValue(flag, i, eqVal);
          break;
        case "--guide-dir":
          [guideDir, i] = takeValue(flag, i, eqVal);
          break;
        case "--binary":
          [binary, i] = takeValue(flag, i, eqVal);
          break;
        case "--project":
          [project, i] = takeValue(flag, i, eqVal);
          break;
        case "--profile":
          [profile, i] = takeValue(flag, i, eqVal);
          break;
        case "--no-codex-hooks":
          noCodexHooks = true;
          break;
        case "--dry-run":
          dryRun = true;
          break;
        case "--json":
          json = true;
          break;
        default:
          throw new Error(`Unknown option: ${flag}`);
      }
    } else if (raw === "install" || raw === "init" || raw === "remove-hooks") {
      if (action !== null) throw new Error(`Unexpected argument: ${raw}`);
      action = raw;
    } else {
      throw new Error(`Unexpected argument: ${raw}`);
    }
  }

  return {
    action: action ?? "install",
    prefix,
    skillsDir,
    codexHome,
    noCodexHooks,
    guideDir,
    binary,
    project,
    profile,
    dryRun,
    json,
  };
}

if (import.meta.main) {
  try {
    const args = parseCli(process.argv.slice(2));
    require(args.action === "init" || !args.dryRun, "Use init --dry-run for project preview");
    let info: Record<string, unknown>;
    if (args.action === "remove-hooks") {
      info = withTransaction((write) => {
        const kit = safePath(resolvePath(expandUser(args.prefix)), "share/flatline");
        return { codex_hooks: configureHooks(args, kit, write, true) };
      });
    } else if (args.action === "init") {
      info = initialise(args);
    } else {
      info = install(args);
    }
    console.log(JSON.stringify({ ok: true, ...info }, null, args.json ? undefined : 2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ ok: false, error: message }));
    process.exit(1);
  }
}
