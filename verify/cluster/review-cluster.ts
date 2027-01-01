#!/usr/bin/env bun
/** FL-40 offline consistency check for a bounded synthetic plan, reports and provider ledger. */
import { readFileSync } from "node:fs";

import { canonical, isJsonInt, record, toBigInt } from "../verdicts/history-verdict.ts";
import { check, checkRun } from "./review/matrix.ts";
import {
  checkCases,
  checkProtocol,
  checkScale,
  reconcile,
  validatePlan,
} from "./review/validators.ts";

export { check, checkCases, checkProtocol, checkRun, checkScale, reconcile, validatePlan };

export const EXERCISES = ["R01", "R02", "R03", "R04", "R05", "R06", "R07"] as const;

export const ISSUES: Readonly<Record<string, string>> = {
  C093: "temporalio/temporal#14013",
  C094: "temporalio/temporal#13833",
  C095: "temporalio/temporal#11932",
};

export const CUTS: ReadonlyArray<readonly [string, string]> = [
  "kill",
  "pause",
  "restart",
].flatMap((fault) =>
  (["before-send", "after-effect", "during-ack"] as const).map(
    (cut) => [fault, cut] as const,
  ),
);

const MAX_U64 = (1n << 64n) - 1n;

export function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireCondition(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message);
  }
}

export function fields(
  obj: unknown,
  names: Iterable<string> | Record<string, unknown>,
  label: string,
): asserts obj is Record<string, any> {
  requireCondition(isPlainObject(obj), `${label} must be an object`);
  const expectedNames = Array.isArray(names)
    ? names
    : Symbol.iterator in Object(names)
      ? [...(names as Iterable<string>)]
      : Object.keys(names as Record<string, unknown>);
  const expectedSet = new Set(expectedNames);
  const actualSet = new Set(Object.keys(obj));
  const missing = [...expectedSet].filter((k) => !actualSet.has(k)).sort();
  const extra = [...actualSet].filter((k) => !expectedSet.has(k)).sort();
  requireCondition(
    missing.length === 0 && extra.length === 0,
    `${label} missing [${missing.join(", ")}], extra [${extra.join(", ")}]`,
  );
}

export function same(observed: unknown, expected: unknown, label: string): void {
  // JSON booleans, floats and integers must not compare interchangeably.
  if (isPlainObject(expected)) {
    fields(observed, Object.keys(expected), label);
    for (const [key, value] of Object.entries(expected)) {
      same(observed[key], value, `${label}.${key}`);
    }
  } else if (Array.isArray(expected)) {
    requireCondition(
      Array.isArray(observed) && observed.length === expected.length,
      `${label} expected ${expected.length} rows`,
    );
    for (let i = 0; i < expected.length; i++) {
      same(observed[i], expected[i], `${label}[${i}]`);
    }
  } else if (expected === null) {
    requireCondition(observed === null, `${label} expected null, found ${JSON.stringify(observed)}`);
  } else if (typeof expected === "boolean") {
    requireCondition(
      typeof observed === "boolean" && observed === expected,
      `${label} expected ${String(expected)}, found ${JSON.stringify(observed)}`,
    );
  } else if (typeof expected === "string") {
    requireCondition(
      typeof observed === "string" && observed === expected,
      `${label} expected ${JSON.stringify(expected)}, found ${JSON.stringify(observed)}`,
    );
  } else if (isJsonInt(expected)) {
    requireCondition(
      isJsonInt(observed) && toBigInt(observed) === toBigInt(expected),
      `${label} expected ${String(expected)}, found ${String(observed)}`,
    );
  } else {
    requireCondition(
      typeof observed === typeof expected && observed === expected,
      `${label} expected ${String(expected)}, found ${String(observed)}`,
    );
  }
}

export function number(
  n: unknown,
  label: string,
  minimum: number | bigint = 1,
  maximum: number | bigint = MAX_U64,
): number | bigint {
  requireCondition(
    isJsonInt(n) && toBigInt(n) >= toBigInt(minimum) && toBigInt(n) <= toBigInt(maximum),
    `${label} outside [${minimum}, ${maximum}]`,
  );
  return n;
}

export function identity(value: unknown, label: string): string {
  requireCondition(
    typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value),
    `invalid ${label}`,
  );
  return value;
}

export function index(
  rows: unknown,
  field: string,
  label: string,
): Record<string, Record<string, any>> {
  requireCondition(Array.isArray(rows), `missing ${label} list`);
  const result: Record<string, Record<string, any>> = {};
  for (const row of rows) {
    requireCondition(isPlainObject(row) && typeof row[field] === "string", `invalid ${label} ${field}`);
    const name: string = row[field];
    requireCondition(!Object.prototype.hasOwnProperty.call(result, name), `duplicate ${label} ${name}`);
    result[name] = row;
  }
  return result;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args.includes("-h") || args.includes("--help")) {
    console.error("usage: review-cluster.ts <plan> <evidence> <provider>");
    process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
  }
  try {
    const [plan, evidence, provider] = args.map((p) => record(readFileSync(p, "utf8")));
    console.log(canonical(check(plan, evidence, provider)));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`FL-40 rejected: ${msg}`);
    process.exit(1);
  }
}
