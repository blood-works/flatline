import { readFileSync } from "node:fs";
import { join } from "node:path";

import { REQUIRED as BLOOD_REQUIRED } from "../check-core-verdict.ts";
import { REQUIRED as FAULTS } from "../../verify/verdicts/fault-verdict.ts";
import { CASES as HISTORY } from "../../verify/verdicts/upgrade-verdict.ts";
import { bloodNames, buildBloodFixtures, extractBloodAssertions } from "./blood-graph.ts";
import { extractTsAsserts, normalizeTsAssert, tsWitnesses } from "./ts-graph.ts";
import {
  bump,
  CAMPAIGN_CASES,
  CASES,
  type Counter,
  mergeCounters,
  reachable,
  readSource,
  requireCondition,
  ROOT,
  type SourceReader,
  UPGRADES,
} from "./types.ts";

export function assertionsForFile(source: string, text: string): Counter {
  if (source.endsWith(".ts")) return extractTsAsserts(text);
  requireCondition(source.endsWith(".blood"), source);
  return extractBloodAssertions(text);
}

export function normalizeMarker(source: string, marker: string): string {
  if (source.endsWith(".ts")) return normalizeTsAssert(marker);
  return marker;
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
  const campaignCache = new Map<string, Map<string, Counter>>();
  const getCampaignWitnesses = (path: string, entry: string) => {
    const key = `${path}::${entry}`;
    let cached = campaignCache.get(key);
    if (!cached) {
      requireCondition(path.endsWith(".ts"), `Expected TypeScript campaign fixture: ${path}`);
      cached = tsWitnesses(path, entry, read);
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
      const witnessesByFile = getCampaignWitnesses(path, entry);
      return [witnessesByFile.get(source) ?? new Map()];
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

export function expectFailure(
  rows: string[][],
  expected: string,
  read: SourceReader = readSource,
): void {
  try {
    verify(rows, read);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(expected)) return;
    throw error;
  }
  throw new Error(`Gate accepted a broken trace: ${expected}`);
}
