import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { HOOK_EVENTS, type HookArgs, type WriteFn } from "./constants.ts";
import { expandUser, require, resolvePath, safePath, shellJoin, shellQuote } from "./fs-utils.ts";

/** Parse JSON while rejecting duplicate object keys at any nesting level. */
function parseJsonUniqueKeys(text: string): unknown {
  let i = 0;
  const n = text.length;

  function skipWs(): void {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) {
      i++;
    }
  }

  function parseString(): string {
    const start = i;
    if (text[i] !== '"') throw new Error("Invalid JSON string");
    i++;
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += 2;
      } else if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i)) as string;
      } else {
        i++;
      }
    }
    throw new Error("Unterminated JSON string");
  }

  function parseValue(): unknown {
    skipWs();
    if (i >= n) throw new Error("Unexpected end of JSON");
    const ch = text[i]!;
    if (ch === "{") {
      i++;
      skipWs();
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      if (text[i] === "}") {
        i++;
        return obj;
      }
      while (true) {
        skipWs();
        const key = parseString();
        require(!seen.has(key), "Duplicate JSON key in hooks.json");
        seen.add(key);
        skipWs();
        if (text[i] !== ":") throw new Error("Expected ':' in JSON object");
        i++;
        obj[key] = parseValue();
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return obj;
        }
        throw new Error("Expected ',' or '}' in JSON object");
      }
    }
    if (ch === "[") {
      i++;
      skipWs();
      const arr: unknown[] = [];
      if (text[i] === "]") {
        i++;
        return arr;
      }
      while (true) {
        arr.push(parseValue());
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return arr;
        }
        throw new Error("Expected ',' or ']' in JSON array");
      }
    }
    if (ch === '"') {
      return parseString();
    }
    const rest = text.slice(i);
    const literal = rest.match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
    if (!literal) throw new Error("Invalid JSON token");
    i += literal[0].length;
    return JSON.parse(literal[0]);
  }

  const value = parseValue();
  skipWs();
  if (i !== n) throw new Error("Trailing characters in JSON");
  return value;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, idx) => deepEqual(v, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return (
      keysA.length === keysB.length &&
      keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
    );
  }
  return false;
}

export function configureHooks(
  args: HookArgs,
  kit: string,
  write: WriteFn,
  remove = false,
  opts?: { binary?: string | null },
): { path: string; events: string[]; review: string } {
  // Only change exact Flatline entries. Leave unrelated groups and trust decisions alone.
  const home = expandUser(args.codexHome);
  require(isAbsolute(home), "Codex home must be absolute");
  const path = safePath(resolvePath(home), "hooks.json");
  const before = existsSync(path) ? readFileSync(path) : null;
  const config =
    before !== null ? parseJsonUniqueKeys(before.toString("utf8")) : ({} as Record<string, unknown>);
  require(isPlainObject(config), "Expected an object in hooks.json");
  if (!Object.prototype.hasOwnProperty.call(config, "hooks")) {
    config.hooks = {};
  }
  const hooks = config.hooks;
  require(isPlainObject(hooks), "Expected hooks to be an object");

  let command: string;
  let marker: string;
  if (!opts?.binary) {
    const script = safePath(kit, "tools/agents/codex_hook.ts");
    command = shellJoin([process.execPath, script]);
    marker = shellQuote(script);
  } else {
    command = marker = shellJoin([opts.binary, "hook"]);
  }

  const entry = { hooks: [{ type: "command", command, timeout: 3 }] };
  let changed = false;

  for (const event of HOOK_EVENTS) {
    const groupsRaw = Object.prototype.hasOwnProperty.call(hooks, event) ? hooks[event] : [];
    require(Array.isArray(groupsRaw), `Expected an array for ${event}`);
    const groups = groupsRaw as unknown[];
    let found = false;
    for (const group of [...groups]) {
      require(isPlainObject(group) && Array.isArray(group.hooks), `Invalid group in ${event}`);
      for (const item of group.hooks) {
        require(isPlainObject(item), `Invalid handler in ${event}`);
        if (!String(item.command ?? "").includes(marker)) {
          continue;
        }
        require(
          !found && deepEqual(group, entry),
          `Review modified or duplicate Flatline handler in ${event}`,
        );
        found = true;
        if (remove) {
          const idx = groups.indexOf(group);
          if (idx >= 0) groups.splice(idx, 1);
          changed = true;
          if (groups.length === 0) {
            delete hooks[event];
          }
        }
      }
    }
    if (!found && !remove) {
      if (!Object.prototype.hasOwnProperty.call(hooks, event)) {
        hooks[event] = [];
      }
      (hooks[event] as unknown[]).push(entry);
      changed = true;
    }
  }

  if (changed) {
    const current = existsSync(path) ? readFileSync(path) : null;
    const unchanged =
      before === null
        ? current === null
        : current !== null && Buffer.compare(current, before) === 0;
    require(unchanged, "Concurrent hooks.json edit");
    write(path, Buffer.from(JSON.stringify(config, null, 2) + "\n", "utf8"), 0o600);
  }

  return {
    path,
    events: remove ? [] : [...HOOK_EVENTS],
    review: remove
      ? "Removed Flatline registrations"
      : "Review new or changed commands with /hooks in Codex. Registration does not grant trust.",
  };
}
