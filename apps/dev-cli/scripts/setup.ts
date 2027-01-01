#!/usr/bin/env bun
/** Developer CLI entry point for the packaged project installer and discovery hooks. */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as InstallModule from "../../../tools/agents/install.ts";

// Import only from this release's sibling install.ts when packaged (or repo fallback in dev).
const scriptDir = dirname(realpathSync(fileURLToPath(import.meta.url)));
const siblingInstall = join(scriptDir, "install.ts");
const repoInstall = resolve(scriptDir, "..", "..", "..", "tools", "agents", "install.ts");
const installModulePath = existsSync(siblingInstall) ? siblingInstall : repoInstall;
const {
  DISCOVERY,
  ROOT,
  configureHooks,
  expandUser,
  initialise,
  require,
  resolvePath,
  withTransaction,
} = (await import(pathToFileURL(installModulePath).href)) as typeof InstallModule;

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

interface SetupArgs {
  action: "configure" | "preview" | "remove" | "init";
  binary?: string;
  profile: string;
  project: string;
  dryRun: boolean;
  codexHome: string;
}

function discovery(args: SetupArgs): Record<string, unknown> {
  const home = resolvePath(expandUser(args.codexHome));
  require(typeof args.binary === "string" && args.binary.length > 0, "Invalid install location");
  const binary = args.binary;
  const kit = join(dirname(binary), "kit");
  require(isAbsolute(binary) && resolvePath(kit, true) === ROOT, "Invalid install location");

  const remove = args.action === "remove";
  const preview = args.action === "preview";
  const links: Array<readonly [dest: string, target: string]> = [];
  const kept: string[] = [];

  for (const name of [...DISCOVERY, "flatline", "flatline-patterns", "flatline-review"]) {
    const folder = join(home, "skills");
    require(!isSymlink(folder), "Review linked skills directory");
    const dest = join(folder, name);
    const target = join(kit, ".agents/skills", name);
    require(isFile(join(target, "SKILL.md")), "Missing skill " + name);
    if (isSymlink(dest) && readlinkSync(dest) === target) {
      if (remove) {
        links.push([dest, target]);
      }
    } else if (isSymlink(dest) || existsSync(dest)) {
      kept.push(name);
    } else if (!remove) {
      links.push([dest, target]);
    }
  }

  const changed: Array<readonly [dest: string, target: string]> = [];
  let info: { path: string; events: string[]; review: string };
  try {
    info = withTransaction((write) => {
      const hookInfo = configureHooks(
        args,
        kit,
        preview ? () => {} : write,
        remove,
        { binary },
      );
      if (!preview) {
        for (const [dest, target] of links) {
          if (remove) {
            unlinkSync(dest);
          } else {
            mkdirSync(dirname(dest), { recursive: true });
            symlinkSync(target, dest, "dir");
          }
          changed.push([dest, target]);
        }
      }
      return hookInfo;
    });
  } catch (err) {
    for (const [dest, target] of changed.reverse()) {
      if (remove) {
        symlinkSync(target, dest, "dir");
      } else {
        unlinkSync(dest);
      }
    }
    throw err;
  }

  return {
    action: args.action,
    command: [binary, "mcp", "serve"],
    hooks: info,
    skills_changed: links.map(([p]) => p),
    preserved: kept,
  };
}

function parseCli(argv: string[]): SetupArgs {
  let action: "configure" | "preview" | "remove" | "init" | null = null;
  let binary: string | undefined;
  let profile = "state";
  let project = process.cwd();
  let dryRun = false;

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
        "usage: setup.ts {configure,preview,remove,init} [binary] [--profile PROFILE] [--project DIR] [--dry-run]",
      );
      process.exit(0);
    }
    if (raw.startsWith("--")) {
      const eq = raw.indexOf("=");
      const flag = eq >= 0 ? raw.slice(0, eq) : raw;
      const eqVal = eq >= 0 ? raw.slice(eq + 1) : undefined;
      switch (flag) {
        case "--profile":
          [profile, i] = takeValue(flag, i, eqVal);
          break;
        case "--project":
          [project, i] = takeValue(flag, i, eqVal);
          break;
        case "--dry-run":
          dryRun = true;
          break;
        default:
          throw new Error(`Unknown option: ${flag}`);
      }
    } else if (action === null) {
      if (raw !== "configure" && raw !== "preview" && raw !== "remove" && raw !== "init") {
        throw new Error(`Invalid action: ${raw}`);
      }
      action = raw;
    } else if (binary === undefined) {
      binary = raw;
    } else {
      throw new Error(`Unexpected argument: ${raw}`);
    }
  }

  if (action === null) {
    throw new Error("Expected action: configure, preview, remove or init");
  }

  return {
    action,
    binary,
    profile,
    project,
    dryRun,
    codexHome: process.env.CODEX_HOME || join(homedir(), ".codex"),
  };
}

if (import.meta.main) {
  try {
    const args = parseCli(process.argv.slice(2));
    const result = args.action === "init" ? initialise(args) : discovery(args);
    console.log(JSON.stringify({ ok: true, ...result }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(JSON.stringify({ ok: false, error: message }));
    process.exit(1);
  }
}
