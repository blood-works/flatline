#!/usr/bin/env bun
/** Join each P0 issue and upgrade fixture to a mandatory test and a source assertion. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { REQUIRED as BLOOD_REQUIRED, STORE_CASES } from "./check-core-verdict.ts";
import { REQUIRED as FAULTS } from "../verify/verdicts/fault-verdict.ts";
import { CASES as HISTORY } from "../verify/verdicts/upgrade-verdict.ts";

const ROOT = resolve(import.meta.dir, "..");
const CASES = new Set<string>([
  ...Array.from({ length: 70 }, (_, i) => `C${String(i + 1).padStart(3, "0")}`),
  "C096",
  "C098",
  "C099",
  "C100",
]);
const UPGRADES = new Set<string>(
  Array.from({ length: 12 }, (_, i) => `U${String(i + 1).padStart(2, "0")}`),
);

function requireCondition(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// Independent entry points for the cross-process Bun campaigns. Some groups share a module.
export const CAMPAIGN_CASES: Record<string, readonly [string, string]> = {
  "fault/active_wake": ["verify/faults/fault_race.ts", "active_wake"],
  "fault/wait_registration": ["verify/faults/fault_race.ts", "wait_registration"],
  "fault/three_way": ["verify/faults/fault_race.ts", "three_way"],
  "fault/catalogue": ["verify/faults/fault_catalogue.ts", "catalogue"],
  "fault/payment_commit": ["verify/faults/fault_commit.ts", "interrupted_payment"],
  "fault/compensation": ["verify/faults/fault_compensation.ts", "compensate"],
  "fault/journal": ["verify/faults/fault_transactions.ts", "Expected.verify"],
  "fault/completion": ["verify/faults/fault_boundaries.ts", "completion"],
  "fault/children": ["verify/faults/fault_boundaries.ts", "children"],
  "fault/lease_boundary": ["verify/faults/fault_expiry.ts", "historical_expiry"],
  "fault/retry-and-lease": ["verify/faults/fault_retry.ts", "retry_and_lease"],
  "fault/legacy_collision": ["verify/faults/fault_collision.ts", "legacy_collision"],
  "fault/submission": ["verify/faults/fault_submission.ts", "submission"],
  "history/upgrade": ["verify/upgrades/test-journal-upgrade.ts", "__main__"],
  "history/protocol": ["verify/upgrades/definition-protocol.ts", "verify_protocol"],
  "history/old": ["verify/upgrade-probes/old_pool.ts", "probe"],
  "history/pre": ["verify/upgrade-probes/pre_send.ts", "probe"],
  "history/migration": ["verify/upgrade-probes/migration.ts", "run"],
  "history/relay": ["verify/upgrade-probes/late_sender.ts", "probe"],
};

type Counter = Map<string, number>;
type SourceReader = (source: string) => string;

function bump(counter: Counter, key: string, delta = 1): void {
  counter.set(key, (counter.get(key) ?? 0) + delta);
}

function mergeCounters(target: Counter, source: Counter): void {
  for (const [k, v] of source) {
    target.set(k, (target.get(k) ?? 0) + v);
  }
}

function reachable(graph: Map<string, Set<string>>, start: string): Set<string> {
  const pending = [start];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (graph.has(name) && !visited.has(name)) {
      visited.add(name);
      for (const next of graph.get(name)!) {
        pending.push(next);
      }
    }
  }
  return visited;
}

// ---------------------------------------------------------------------------
// TypeScript witness extractor (supports assert(...), expect(...), require(...))
// ---------------------------------------------------------------------------

function stripTsStringsAndComments(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    if (code[i] === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (code[i] === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      const q = code[i++];
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i++;
          break;
        }
        i++;
      }
      out += " ";
      continue;
    }
    out += code[i++];
  }
  return out;
}

function findBraceBlock(code: string, openBrace: number): number {
  let depth = 0;
  let i = openBrace;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = code[i++];
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return n;
}

function findParenCallEnd(code: string, openParen: number): number {
  let depth = 0;
  let i = openParen;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = code[i++];
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return n;
}

export function normalizeTsAssert(expr: string): string {
  return expr.replace(/\s+/g, " ").trim().replace(/;$/, "");
}

function extractTsAsserts(code: string): Counter {
  const found: Counter = new Map();
  let i = 0;
  const n = code.length;
  while (i < n) {
    if (code[i] === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (code[i] === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      const q = code[i++];
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    const call = /^(assert|expect|require)\s*\(/.exec(code.slice(i));
    if (call && (i === 0 || !/[\w.$]/.test(code[i - 1]))) {
      const kind = call[1];
      const openParen = i + call[0].length - 1;
      let end = findParenCallEnd(code, openParen);
      if (kind === "expect") {
        // Consume chained `.not.toEqual(...)` matchers
        while (end < n) {
          const rest = code.slice(end);
          const chain = /^\s*\.\s*([A-Za-z_$]\w*)/.exec(rest);
          if (!chain) break;
          end += chain[0].length;
          const afterProp = code.slice(end);
          const paren = /^\s*\(/.exec(afterProp);
          if (paren) {
            end = findParenCallEnd(code, end + paren[0].length - 1);
          }
        }
      }
      const fullStmt = normalizeTsAssert(code.slice(i, end));
      bump(found, fullStmt);
      if (kind === "assert" || kind === "require") {
        const inner = code.slice(openParen + 1, end - 1);
        let argDepth = 0;
        let comma = -1;
        for (let k = 0; k < inner.length; k++) {
          const c = inner[k];
          if (c === '"' || c === "'" || c === "`") {
            const q = inner[k++];
            while (k < inner.length) {
              if (inner[k] === "\\") {
                k += 2;
                continue;
              }
              if (inner[k] === q) break;
              k++;
            }
            continue;
          }
          if (c === "(" || c === "[" || c === "{") argDepth++;
          else if (c === ")" || c === "]" || c === "}") argDepth--;
          else if (argDepth === 0 && c === ",") {
            comma = k;
            break;
          }
        }
        const firstArg = normalizeTsAssert(comma === -1 ? inner : inner.slice(0, comma));
        if (firstArg && firstArg !== fullStmt) bump(found, firstArg);
      }
      i = end;
      continue;
    }
    i++;
  }
  return found;
}

function extractTsFunctions(text: string): Map<string, string> {
  const functions = new Map<string, string>();
  const fnRe =
    /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$]\w*)\s*(?:<[^>]*>)?\s*\([^)]*\)[^{]*\{/gm;
  for (const m of text.matchAll(fnRe)) {
    const start = m.index!;
    const openBrace = start + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    functions.set(m[1], text.slice(start, end));
  }
  const arrowRe =
    /^(?:export\s+)?const\s+([A-Za-z_$]\w*)\s*=\s*(?:async\s+)?\([^)]*\)\s*(?::[^=]+)?=>\s*\{/gm;
  for (const m of text.matchAll(arrowRe)) {
    const start = m.index!;
    const openBrace = start + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    functions.set(m[1], text.slice(start, end));
  }
  const mainRe = /^if\s*\(\s*import\.meta\.main\s*\)\s*\{/gm;
  for (const m of text.matchAll(mainRe)) {
    const start = m.index!;
    const openBrace = start + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    functions.set("__main__", text.slice(start, end));
  }
  const classRe = /^(?:export\s+)?class\s+([A-Za-z_$]\w*)[^{]*\{/gm;
  for (const m of text.matchAll(classRe)) {
    const className = m[1];
    const start = m.index!;
    const openBrace = start + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    const classBody = text.slice(openBrace + 1, end - 1);
    const methodRe = /^\s+(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*([A-Za-z_$]\w*)\s*\([^)]*\)[^{]*\{/gm;
    for (const mm of classBody.matchAll(methodRe)) {
      if (["if", "for", "while", "switch", "catch"].includes(mm[1])) continue;
      const mStart = mm.index!;
      const mOpen = mStart + mm[0].length - 1;
      const mEnd = findBraceBlock(classBody, mOpen);
      functions.set(`${className}.${mm[1]}`, classBody.slice(mStart, mEnd));
    }
  }
  return functions;
}

function tsWitnesses(text: string, entry: string): Counter {
  const functions = extractTsFunctions(text);
  const graph = new Map<string, Set<string>>();
  for (const [name, body] of functions) {
    const clean = stripTsStringsAndComments(body);
    const calls = new Set<string>();
    for (const m of clean.matchAll(/\b([A-Za-z_$]\w*)\s*\(/g)) {
      calls.add(m[1]);
    }
    for (const m of clean.matchAll(/\bfor\s*\(\s*(?:const|let)\s+(\w+)\s+of\s*\[([^\]]+)\]\s*\)/g)) {
      const loopVar = m[1];
      if (new RegExp(`\\b${loopVar}\\s*\\(`).test(clean)) {
        for (const id of m[2].matchAll(/\b([A-Za-z_$]\w*)\b/g)) {
          calls.add(id[1]);
        }
      }
    }
    graph.set(name, calls);
  }
  const found: Counter = new Map();
  for (const name of reachable(graph, entry)) {
    const body = functions.get(name);
    if (body) mergeCounters(found, extractTsAsserts(body));
  }
  return found;
}

// ---------------------------------------------------------------------------
// Blood fixture and assertion extraction
// ---------------------------------------------------------------------------

function walkBloodFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkBloodFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".blood")) out.push(full);
  }
  return out;
}

function bloodNames(label: string): Record<string, string> {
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

function extractBloodAssertions(text: string): Counter {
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

function buildBloodFixtures(read: SourceReader): {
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

function assertionsForFile(source: string, text: string): Counter {
  if (source.endsWith(".ts")) return extractTsAsserts(text);
  requireCondition(source.endsWith(".blood"), source);
  return extractBloodAssertions(text);
}

function normalizeMarker(source: string, marker: string): string {
  if (source.endsWith(".ts")) return normalizeTsAssert(marker);
  return marker;
}

const defaultSourceCache = new Map<string, string>();
export function readSource(source: string): string {
  let content = defaultSourceCache.get(source);
  if (content === undefined) {
    content = readFileSync(join(ROOT, source), "utf8");
    defaultSourceCache.set(source, content);
  }
  return content;
}

export function verify(rows: string[][], read: SourceReader = readSource): void {
  const tickets = readFileSync(join(ROOT, "docs/core-tickets/p0.md"), "utf8");
  const register = readFileSync(join(ROOT, "docs/workflow-engine-issues.md"), "utf8");
  const coverage = readFileSync(join(ROOT, "docs/p0-coverage.md"), "utf8");

  const issues = new Map<string, string>();
  for (const m of tickets.matchAll(/^\| (C\d+) \| .*?https:\/\/github\.com\/([^)]+)\)/gm)) {
    issues.set(m[1], m[2]);
  }
  requireCondition(
    issues.size === CASES.size && [...issues.keys()].every((k) => CASES.has(k)),
    "P0 issue index differs",
  );

  const expectedCases = new Set([...CASES, ...UPGRADES]);
  const rowCounts = new Map<string, number>();
  for (const row of rows) bump(rowCounts, row[0]);
  requireCondition(
    rowCounts.size === expectedCases.size &&
      [...expectedCases].every((c) => rowCounts.get(c) === 1),
    "Missing or repeated mapping",
  );

  const linkCounts = new Map<string, number>();
  for (const m of register.matchAll(/https:\/\/github\.com\/([^)\s]+\/(?:issues|pull)\/\d+)/g)) {
    bump(linkCounts, m[1]);
  }

  const outcomes = new Set<string>();
  for (const m of coverage.matchAll(/^(?:\| |- \*\*)([CU]\d+)\b(.+)$/gm)) {
    outcomes.add(m[1]);
  }
  requireCondition(
    outcomes.size === expectedCases.size && [...expectedCases].every((c) => outcomes.has(c)),
    "Missing case boundary",
  );

  let bloodCache: ReturnType<typeof buildBloodFixtures> | null = null;
  const getBloodFixtures = () => {
    if (!bloodCache) bloodCache = buildBloodFixtures(read);
    return bloodCache;
  };
  const fileAssertCache = new Map<string, Counter>();
  const getFileAsserts = (path: string) => {
    let cached = fileAssertCache.get(path);
    if (!cached) {
      cached = assertionsForFile(path, read(path));
      fileAssertCache.set(path, cached);
    }
    return cached;
  };
  const campaignCache = new Map<string, Counter>();
  const getCampaignWitnesses = (path: string, entry: string) => {
    const key = `${path}::${entry}`;
    let cached = campaignCache.get(key);
    if (!cached) {
      requireCondition(path.endsWith(".ts"), `Expected TypeScript campaign fixture: ${path}`);
      cached = tsWitnesses(read(path), entry);
      campaignCache.set(key, cached);
    }
    return cached;
  };

  function findWitnesses(label: string, source: string): Counter[] {
    if (label.startsWith("fault/") || label.startsWith("history/")) {
      const campaign = label.startsWith("fault/") ? FAULTS : HISTORY;
      const key = label.slice(label.indexOf("/") + 1);
      requireCondition(
        Object.prototype.hasOwnProperty.call(campaign, key) &&
          Object.prototype.hasOwnProperty.call(CAMPAIGN_CASES, label),
        `Missing campaign ${label}`,
      );
      const [path, entry] = CAMPAIGN_CASES[label];
      return source === path ? [getCampaignWitnesses(path, entry)] : [];
    }
    const { bodies, graph } = getBloodFixtures();
    const results: Counter[] = [];
    for (const [store, name] of Object.entries(bloodNames(label))) {
      requireCondition(
        BLOOD_REQUIRED[store as "sqlite" | "pg"].has(name),
        `Missing mandatory test ${name}`,
      );
      const path = source.replaceAll("{store}", store);
      const found: Counter = new Map();
      for (const helper of reachable(graph, name)) {
        const entry = bodies.get(helper);
        if (entry && entry[0] === path) {
          mergeCounters(found, extractBloodAssertions(entry[1]));
        }
      }
      results.push(found);
    }
    return results;
  }

  const seen = new Set<string>();
  for (const [caseId, issue, label, source, marker] of rows) {
    const expectedIssue = issues.get(caseId) ?? "upgrade";
    requireCondition(
      issue === expectedIssue && (UPGRADES.has(caseId) || linkCounts.get(issue) === 1),
      `${caseId} issue mismatch`,
    );
    requireCondition(Boolean(marker) && !seen.has(marker), `${caseId} assertion reused`);
    seen.add(marker);

    const normalized = normalizeMarker(source, marker);
    const matched = findWitnesses(label, source);
    requireCondition(
      matched.length > 0 && matched.every((group) => group.get(normalized) === 1),
      `${caseId} assertion outside release selection ${label}`,
    );

    const stores = source.includes("{store}") ? ["sqlite", "pg"] : [""];
    for (const store of stores) {
      const path = source.replaceAll("{store}", store);
      requireCondition(
        getFileAsserts(path).get(normalized) === 1,
        `${caseId} changed assertion in ${source}`,
      );
    }
  }
}

function expectFailure(rows: string[][], expected: string, read: SourceReader = readSource): void {
  try {
    verify(rows, read);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(expected)) return;
    throw error;
  }
  throw new Error(`Gate accepted a broken trace: ${expected}`);
}

if (import.meta.main) {
  try {
    const lines = readFileSync(join(ROOT, "verify/p0-assertions.tsv"), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.length > 0);
    const rows = lines.slice(1).map((line) => line.split("\t"));
    verify(rows);

    // Negative control 1: missing mapping
    expectFailure(rows.slice(1), "Missing or repeated mapping");

    // Negative control 2: remove just the C006 assertion. C004 and the rest of this shared fixture survive.
    const c006 = rows.find((row) => row[0] === "C006");
    requireCondition(Boolean(c006), "Missing C006 row");
    const c006Path = c006![3];
    const c006Assertion = c006![4];
    const originalC006 = readSource(c006Path);
    const changedC006 = originalC006.replace(`assert(${c006Assertion});`, "");
    requireCondition(changedC006 !== originalC006, "Expected the active-wake assertion");
    expectFailure(rows, "C006 assertion outside release selection", (src) =>
      src === c006Path ? changedC006 : readSource(src),
    );

    // Negative control 3: leave the assertion intact but disconnect the nested helper on just one store.
    const pgStartPath = "packages/stores/pg/tests/core/start_tests.blood";
    const changedPg = readSource(pgStartPath).replace(
      "flatline.store.conformance.verify_purchase_rollback()?",
      "// flatline.store.conformance.verify_purchase_rollback()?",
    );
    expectFailure(rows, "C001 assertion outside release selection", (src) =>
      src === pgStartPath ? changedPg : readSource(src),
    );

    // Negative controls 4-8: swap both unrelated tests and adjacent tests in the same fixture.
    for (const [left, right] of [
      ["C001", "C003"],
      ["C001", "C002"],
      ["C004", "C005"],
      ["C045", "C048"],
      ["C053", "C058"],
    ] as const) {
      const byCase = new Map(rows.map((r) => [r[0], [...r]]));
      const a = byCase.get(left)!;
      const b = byCase.get(right)!;
      const tmp = a[2];
      a[2] = b[2];
      b[2] = tmp;
      expectFailure([...byCase.values()], "assertion outside release selection");
    }

    console.log(
      "Verified 74 P0 issue links and 12 upgrade fixtures. Missing, deleted and swapped evidence rejected.",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
