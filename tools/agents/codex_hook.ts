#!/usr/bin/env bun
/** Codex discovery context. Never run project code or forward prompt text. */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit"] as const;

// Recognise an explicit programming request even before the first manifest exists.
export const NEW_BLOOD =
  /\bblood\s+(?:new|project|package|workspace|compiler|code|language|cli|library|program)\b|\b(?:package|workspace)\.blood\b|\b(?:write|implement|build|code|develop)\b[^\n]{0,100}\bin blood\b/i;

export const RELEVANT =
  /\b(?:events?|modes?|states?|stateful|transitions?|toggles?|controllers?|turnstiles?|parsers?|parsing|repeated|duplicates?|deduplicat\w*|branch\w*|nested|if[ /-]+else|lifecycles?|approv\w*|compensat\w*|retri\w*|retry|backoff|workers?|restart\w*|recover\w*|crash\w*|payments?|charg\w*|webhooks?|sync\w*|checkpoints?|workflows?|outbox|leases?|confidence|batch\w*|orchestrat\w*|side effects?)\b/i;

export function shellQuote(s: string): string {
  if (s === "") return "''";
  if (/^[a-zA-Z0-9_@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\"'\"'") + "'";
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function bloodProject(cwd: unknown): boolean {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) {
    return false;
  }
  let current = cwd;
  while (true) {
    if (isFile(join(current, "package.blood")) || isFile(join(current, "workspace.blood"))) {
      return true;
    }
    if (existsSync(join(current, ".git"))) {
      break;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return false;
}

export function context(event: unknown): string {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return "";
  }
  const record = event as Record<string, unknown>;
  const eventName = record.hook_event_name;
  if (typeof eventName !== "string" || !(EVENTS as readonly string[]).includes(eventName)) {
    return "";
  }
  const submit = eventName === "UserPromptSubmit";
  const prompt = submit ? (record.prompt ?? "") : "";
  if (typeof prompt !== "string") {
    return "";
  }
  const explicit = NEW_BLOOD.test(prompt);
  if (!explicit && !bloodProject(record.cwd)) {
    return "";
  }
  if (submit && !explicit && !RELEVANT.test(prompt)) {
    return "";
  }
  const kit = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");
  const cli = join(resolve(kit, "..", ".."), "bin", "flatline");
  let command = shellQuote(cli);
  const defaultKit = join(homedir(), ".local", "share", "flatline");
  if (kit !== defaultKit) {
    command = "FLATLINE_HOME=" + shellQuote(kit) + " " + command;
  }
  if (submit) {
    return (
      `For Blood design choices, check \`${command} --json recommend "short non-sensitive task"\` ` +
      "before choosing a dependency or hand-writing state transitions. Use --in-memory for the local decision. " +
      "Skip dependencies for input-only logic. Respect planning-only and dependency constraints."
    );
  }
  return (
    `Blood project. In planning, delegation, implementation and review, run ` +
    `\`${command} --json recommend "short non-sensitive task"\` for state-dependent branching, ` +
    "repeated events, modes, approvals, retries, sync or uncertain writes. " +
    "When the same event behaves differently by phase, consider flatline.state even without storage. " +
    "Use --in-memory for that decision and test command counts. Read the blood-state-machines or " +
    "flatline-architecture skill. Keep input-only conditions, calculations and lookups in ordinary Blood. " +
    "Check the suggested pattern and failure case. Only for authorised implementation preview init with " +
    "--dry-run before installing the smallest appropriate profile. No installs during planning. " +
    "Never retry UnknownOutcome automatically."
  );
}

if (import.meta.main) {
  try {
    const raw = readFileSync(0, "utf8");
    const data = JSON.parse(raw) as Record<string, unknown>;
    const guidance = context(data);
    if (guidance) {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: data.hook_event_name,
            additionalContext: guidance,
          },
        }),
      );
    }
  } catch {
    // Invalid input or inaccessible directory must never block unrelated work.
  }
}
