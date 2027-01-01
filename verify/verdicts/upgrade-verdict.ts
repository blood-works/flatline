#!/usr/bin/env bun
/** Require complete results from both historical binaries and both databases. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { canonical, isJsonInt, parseJsonStrict, toBigInt } from "./history-verdict.ts";

export const STORES = { sqlite: "SQLite", pg: "PostgreSQL" } as const;
export type UpgradeStore = keyof typeof STORES;
export type UpgradeTuple = readonly [UpgradeStore, string, string | number];

export const TEXT: Readonly<Record<string, readonly string[]>> = {
  upgrade: [
    "active lease -> expiry -> review -> settlement -> reopen",
    "demo 0.1.0 -> 0.1.1 -> reopen, one charge attempt",
  ],
  pages: ["1001 parked payments and two reopens"],
};

export const REPORTS: Readonly<Record<string, readonly string[]>> = {
  reservations: "donor intact payload snapshot result missing unreadable future".split(" "),
  commands: "control missing duplicate moved wrong-key wrong-revision".split(" "),
  shipping: "paid reviewed foreign prior changed absent".split(" "),
};

export const CUTS =
  "schema definition_version request_identity retry_profile_json required_children_json closure claim_generation claimed_at_ns processed_by layout remove_v1_marker insert_v2_markers check_protocol before_binding first_binding".split(
    " ",
  );

export const PROTOCOL =
  "exercise incompatible-None incompatible-amount_cents incompatible-order_id inconsistent_history pending_charges parked_evidence receipt_delivery lost_reply current_rollback legacy_partial race".split(
    " ",
  );

export const CASES: Readonly<Record<string, readonly (string | number)[]>> = {
  ...TEXT,
  ...REPORTS,
  migration: CUTS,
  protocol: PROTOCOL,
  "bind-race": ["sequential", "abandon", "resume"],
  old: ["same_journal", "restored_copy"],
  pre: ["pre-send"],
  late: [1, 2],
  relay: [1, 2],
};

function tupleKey(tuple: UpgradeTuple): string {
  return JSON.stringify(tuple);
}

export const EXPECTED: readonly UpgradeTuple[] = Object.freeze([
  ...(["sqlite", "pg"] as const).flatMap((store) =>
    Object.entries(CASES).flatMap(([name, cases]) =>
      cases.map((caseId): UpgradeTuple => Object.freeze([store, name, caseId])),
    ),
  ),
  Object.freeze(["sqlite", "protocol", "admission"] as const),
  Object.freeze(["pg", "protocol", "worker_role"] as const),
]);

const EXPECTED_KEYS = new Set(EXPECTED.map(tupleKey));

function sameTypedValue(actual: unknown, expected: unknown): boolean {
  if (expected === null) return actual === null;
  if (typeof expected === "boolean") return typeof actual === "boolean" && actual === expected;
  if (typeof expected === "number") {
    return isJsonInt(actual) && toBigInt(actual) === BigInt(expected);
  }
  if (typeof expected === "string") return typeof actual === "string" && actual === expected;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((v, idx) => sameTypedValue(actual[idx], v))
    );
  }
  return canonical(actual) === canonical(expected);
}

export function requireFields(row: Record<string, unknown>, fields: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(fields)) {
    if (!Object.prototype.hasOwnProperty.call(row, field) || !sameTypedValue(row[field], value)) {
      throw new Error(`Expected ${field}=${JSON.stringify(value)} in ${canonical(row)}`);
    }
  }
}

export function identify(name: string, row: Record<string, any>): string | number {
  if (name === "protocol") {
    return row.case;
  }
  if (name === "migration") {
    const idx = CUTS.indexOf(row.checkpoint);
    if (idx === -1) throw new Error(`Unknown migration checkpoint: ${row.checkpoint}`);
    const stage = idx + 1;
    requireFields(row, {
      stage,
      schema_before_restart: stage <= 13 ? 1 : 2,
      bindings_before_restart: stage === 15 ? 1 : 0,
      stable_reopens: 2,
      parked_attempt: 1,
    });
    return row.checkpoint;
  }
  if (name === "bind-race") {
    requireFields(row, {
      review_sequences: [5],
      definition: 0,
      charge_attempt: 0,
      stable_reopens: 2,
    });
    return row.case;
  }
  if (name === "old") {
    const isolated = row.target === "restored_copy";
    requireFields(row, {
      original_paused: false,
      upgraded_paused: isolated,
      upgraded_unchanged: isolated,
      stable_reopens: 2,
    });
    return row.target;
  }
  requireFields(row, {
    after_expiry: "UnknownOutcome",
    parked_reopens: 2,
    shipments: 1,
  });
  if (!isJsonInt(row.lease_end) || !isJsonInt(row.recovered_at)) {
    throw new Error("Invalid lease/recovery timestamps");
  }
  const leaseEnd = toBigInt(row.lease_end);
  const recoveredAt = toBigInt(row.recovered_at);
  if (!(leaseEnd > 0n && leaseEnd <= recoveredAt)) {
    throw new Error("Recovery preceded expiry");
  }
  if (name === "pre") {
    requireFields(row, {
      before: "InFlight",
      before_send_count: 0,
      released_send_count: 1,
      refused_reviews_per_open: 2,
      reviewed_attempt: 1,
      successful_attempt: 2,
      settled_reopens: 2,
    });
    return "pre-send";
  }
  const generation = row.provider_generation;
  if (!isJsonInt(generation) || (generation !== 1 && generation !== 2)) {
    throw new Error("Unexpected provider generation");
  }
  requireFields(row, {
    old_sends: 1,
    old_sender_generation: 1,
    old_accepts: 2 - generation,
    original_pause: true,
    restored_pause: false,
    restored_unchanged: true,
    final_reopens: 2,
    explicit_review: generation === 1 ? "confirmed_succeeded" : "confirmed_not_executed",
    successful_attempt: generation,
    replacement_sends: name === "relay" ? generation - 1 : null,
    accepted_total: name === "relay" ? 1 : null,
  });
  return generation;
}

export function results(folder: string): UpgradeTuple[] {
  const out: UpgradeTuple[] = [];
  for (const name of Object.keys(CASES)) {
    const lines = readFileSync(join(folder, `${name}.log`), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.length > 0);
    if (Object.prototype.hasOwnProperty.call(TEXT, name)) {
      const labels = new Map<string, UpgradeTuple>();
      for (const [store, label] of Object.entries(STORES) as Array<[UpgradeStore, string]>) {
        for (const caseText of TEXT[name]) {
          labels.set(`PASS ${label} ${caseText}`, [store, name, caseText]);
        }
      }
      for (const line of lines) {
        const mapped = labels.get(line);
        if (!mapped) throw new Error(`Unexpected text result line in ${name}.log: ${line}`);
        out.push(mapped);
      }
      continue;
    }
    const summaries = new Set<string>();
    for (const line of lines) {
      const row = parseJsonStrict(line) as Record<string, any>;
      const store = (name === "pre" || name === "reservations"
        ? row.backend
        : row.engine) as UpgradeStore;
      if (Object.prototype.hasOwnProperty.call(REPORTS, name)) {
        requireFields(row, { original_unchanged: true, reopens: 2 });
        if (summaries.has(store)) {
          throw new Error(`Repeated ${name} report for ${store}`);
        }
        summaries.add(store);
        for (const item of row.cases) {
          out.push([store, name, item.case]);
        }
      } else {
        out.push([store, name, identify(name, row)]);
      }
    }
  }
  return out;
}

export function verify(observed: readonly UpgradeTuple[]): void {
  const counts = new Map<string, number>();
  for (const item of observed) {
    const k = tupleKey(item);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const missing = [...EXPECTED_KEYS].filter((k) => !counts.has(k));
  const unexpected = [...counts.keys()].filter((k) => !EXPECTED_KEYS.has(k));
  const duplicates = [...counts.entries()].filter(([, v]) => v > 1).map(([k]) => k);
  if (missing.length > 0 || unexpected.length > 0 || duplicates.length > 0 || observed.length !== EXPECTED.length) {
    throw new Error(
      `Missing [${missing.join(", ")}], unexpected [${unexpected.join(", ")}], duplicates [${duplicates.join(", ")}]`,
    );
  }
}

export function checkOmissions(observed: readonly UpgradeTuple[]): void {
  // Exercise the gate against this run, including historical writer results.
  verify(observed);
  for (let i = 0; i < observed.length; i++) {
    const item = observed[i];
    for (const broken of [
      [...observed.slice(0, i), ...observed.slice(i + 1)],
      [...observed, item],
    ]) {
      let rejected = false;
      try {
        verify(broken);
      } catch {
        rejected = true;
      }
      if (!rejected) {
        throw new Error(`Accepted a missing or duplicate result for ${JSON.stringify(item)}`);
      }
    }
  }
}

if (import.meta.main) {
  try {
    const folder = process.argv[2];
    if (!folder || process.argv.length !== 3) {
      throw new Error("Usage: bun verify/verdicts/upgrade-verdict.ts <folder>");
    }
    const observed = results(folder);
    checkOmissions(observed);
    console.log(
      `Verified ${observed.length} named upgrade results and rejected each omission and duplicate`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
