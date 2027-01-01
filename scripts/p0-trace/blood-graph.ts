import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { REQUIRED as BLOOD_REQUIRED, STORE_CASES } from "../check-core-verdict.ts";
import { bump, type Counter, requireCondition, ROOT, type SourceReader } from "./types.ts";

export function walkBloodFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkBloodFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".blood")) out.push(full);
  }
  return out;
}

export function bloodNames(label: string): Record<string, string> {
  const paired = [...STORE_CASES].filter((s) => s.startsWith(label));
  if (paired.length > 0) {
    requireCondition(paired.length === 1, `Ambiguous store selection ${label}`);
    return {
      sqlite: `flatline.store.sqlite.sqlite ${paired[0]}`,
      pg: `flatline.store.pg.pg ${paired[0]}`,
    };
  }
  const matches = [...BLOOD_REQUIRED.sqlite].filter((s) => s.includes(label));
  requireCondition(matches.length === 1, `Missing or ambiguous selection ${label}`);
  return { sqlite: matches[0] };
}

export function extractBloodAssertions(text: string): Counter {
  // Include preceding context where two refusal checks use the same expression.
  const lines = text.split(/\r?\n/).map((s) => s.trim());
  const found: Counter = new Map();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith("assert ")) {
      bump(found, line);
      if (index > 0) {
        bump(found, `${lines[index - 1]} ${line}`);
      }
    }
  }
  return found;
}

export function buildBloodFixtures(read: SourceReader): {
  bodies: Map<string, readonly [string, string]>;
  graph: Map<string, Set<string>>;
} {
  // Only the top-level tests and ordinary helper declarations used by this
  // register. Unknown forms must fail closed instead of matching a whole file.
  const bodies = new Map<string, readonly [string, string]>();
  const graph = new Map<string, Set<string>>();
  for (const directory of ["packages/stores", "packages/runner", "apps/demo"]) {
    for (const full of walkBloodFiles(join(ROOT, directory))) {
      const source = relative(ROOT, full).split("\\").join("/");
      const text = read(source);
      const nsMatch = /^namespace ([\w.]+)/m.exec(text);
      if (!nsMatch) continue;
      const ns = nsMatch[1];
      const blockRe = /^(?:test "([^"]+)"|(?:pub|priv) fn (\w+)\()[\s\S]*?^\}$/gm;
      for (const block of text.matchAll(blockRe)) {
        const name = `${ns}.${block[1] ?? block[2]}`;
        const body = block[0];
        bodies.set(name, [source, body]);
        const code = body.replace(/\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"/g, "");
        const calls = new Set<string>();
        for (const call of code.matchAll(/\b([\w.]+)\s*\(/g)) {
          calls.add(call[1].includes(".") ? call[1] : `${ns}.${call[1]}`);
        }
        graph.set(name, calls);
      }
    }
  }
  return { bodies, graph };
}
