import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { ROOT } from "./constants.ts";
import { require, run } from "./fs-utils.ts";

export function members(text: string): string[] {
  const match = text.match(/\bmembers\s*:\s*\[([^\]]*)\]/);
  require(match, "Expected explicit workspace members");
  const items = match[1]!.replace(/\/\/[^\n]*/g, "");
  require(!items.replace(/"[^"]+"|[,\s]+/g, ""), "Expected explicit member paths");
  const paths = [...items.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  require(
    paths.every(
      (name) =>
        typeof name === "string" &&
        name.length > 0 &&
        !isAbsolute(name) &&
        !name.split(/[\\/]/).includes(".."),
    ),
    "Unsafe workspace member",
  );
  return paths;
}

// Find only direct list fields. Nested dependency caps, strings and comments
// must never be treated as the application's own capability ceiling.
export function listField(text: string, field: string): { start: number; end: number } | null {
  let depth = 0;
  const re = /\/\/[^\n]*|"(?:\\.|[^"\\])*"|[{}]|\b(\w+)\s*:\s*\[/g;
  for (const token of text.matchAll(re)) {
    if (depth === 1 && token[1] === field) {
      return { start: token.index!, end: token.index! + token[0].length };
    }
    depth += (token[0] === "{" ? 1 : 0) - (token[0] === "}" ? 1 : 0);
  }
  return null;
}

export function extend(text: string, field: string, items: string[]): string {
  if (items.length === 0) return text;
  const match = listField(text, field);
  if (match) {
    let depth = 1;
    const re = /\/\/[^\n]*|"(?:\\.|[^"\\])*"|\[|\]/g;
    for (const token of text.slice(match.end).matchAll(re)) {
      depth += (token[0] === "[" ? 1 : 0) - (token[0] === "]" ? 1 : 0);
      if (depth === 0) {
        const end = match.end + token.index!;
        return (
          text.slice(0, end) +
          "\n        " +
          items.join("\n        ") +
          "\n    " +
          text.slice(end)
        );
      }
    }
    throw new Error("Unclosed list " + field);
  }
  const end = text.lastIndexOf("}");
  require(end >= 0, "Expected Blood manifest");
  return (
    text.slice(0, end) +
    "\n    " +
    field +
    ": [\n        " +
    items.join("\n        ") +
    "\n    ]\n" +
    text.slice(end)
  );
}

export function locked(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of text.matchAll(/LockedDep\s*\{\s*name: "([^"]+)"[^}]*?hash: "([^"]+)"/g)) {
    result[m[1]!] = m[2]!;
  }
  return result;
}

export function seedLock(stage: string, existing: string): void {
  // A sandbox can read the package cache even when Blood cannot update
  // its mirror. Offer the tested receipts and let Blood verify and prune.
  const release = readFileSync(join(ROOT, "package.lock"), "utf8");
  if (!existsSync(existing)) {
    writeFileSync(join(stage, "package.lock"), release, "utf8");
    return;
  }
  let text = readFileSync(existing, "utf8");
  const entries = release.match(/    LockedDep \{\n[\s\S]*?\n    \}\n/g) ?? [];
  const present = locked(text);
  const missing = entries
    .filter((entry) => Object.keys(locked(entry)).every((k) => !(k in present)))
    .join("");
  const deps = listField(text, "deps");
  if (deps && missing) {
    text = text.slice(0, deps.end) + "\n" + missing + text.slice(deps.end);
  }
  writeFileSync(join(stage, "package.lock"), text, "utf8");
}

export function verify(stage: string, app: string, namespace: string): void {
  run(stage, "blood", "--frozen", "check");
  const probe = join(stage, app, "flatline_setup_tests.blood");
  require(!existsSync(probe), "Reserved setup test path already exists");
  writeFileSync(
    probe,
    `namespace ${namespace}\n\ntest "installation verifies an accepted decision" {\n` +
      `    let step = flatline.state.accept_quiet<u64, u64>(1)\n` +
      `    assert step.is_accepted()\n}\n`,
    "utf8",
  );
  const data = JSON.parse(
    run(stage, "blood", "--frozen", "--json", "test", relative(stage, probe)),
  ) as {
    ok: boolean;
    executed: number;
    passed: number;
    refused: number;
    skipped: number;
  };
  require(
    data.ok && data.executed === 1 && data.passed === 1 && !data.refused && !data.skipped,
    "Installation smoke test did not execute",
  );
  unlinkSync(probe);
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
