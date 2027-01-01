/** FL-38 offline evidence checks. Use fixed backups and a synthetic SQLite journal. */
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { canonical, isJsonInt, toBigInt } from "../verdicts/history-verdict.ts";
import {
  BIAS,
  deepEqual,
  normalizeInt,
  sameFile,
  sha256Hex,
} from "./cluster-harness.ts";

export { BIAS };

export const ACTIVE: Readonly<Record<string, string>> = {
  schema_version: "2",
  reader_version: "2",
  writer_version: "2",
  active_protocol: "2",
  migration_state: "active",
};

export type HandlerId = readonly [string, number];
export type ClaimEntry = readonly [string, string, string, string, number | bigint];
export type WorkEntry = readonly [string, string, string, number | bigint];
export type RetainedEntry = readonly [
  string,
  string,
  number | bigint,
  string,
  readonly WorkEntry[],
];

export interface Summary {
  readonly handler: HandlerId;
  readonly phase: "draining" | "drained";
  readonly claims: readonly ClaimEntry[];
  readonly retained: readonly RetainedEntry[];
}

const SUMMARY_FIELDS = ["handler", "phase", "claims", "retained"] as const;
const MAX_U32 = 1n << 32n;

function compareValues(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const c = compareValues(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (isJsonInt(a) && isJsonInt(b)) {
    const ba = toBigInt(a);
    const bb = toBigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Record the fixed SQLite image at backup creation, before the drain report. */
export function backupDigest(path: string): string {
  const full = resolve(path);
  statSync(full); // surface ENOENT directly if missing
  const db = new Database(full, { readonly: true });
  try {
    return sha256Hex(db.serialize());
  } finally {
    db.close();
  }
}

function readSnapshot(
  path: string,
  label: string,
  handler: HandlerId,
  expected: string | null,
): [ClaimEntry[], RetainedEntry[]] {
  // Read ALL rows in one snapshot. Expiry alone never removes a claim.
  const full = resolve(path);
  statSync(full);
  const db = new Database(full, { readonly: true, safeIntegers: true });
  try {
    db.run("BEGIN");
    const metaRows = db.query("SELECT key, value FROM schema_meta").values();
    const meta: Record<string, string> = {};
    for (const [k, v] of metaRows) {
      meta[String(k)] = String(v);
    }
    if (!deepEqual(meta, ACTIVE)) {
      throw new Error(`${label}: unsupported journal`);
    }
    if (label !== "current" && sha256Hex(db.serialize()) !== expected) {
      throw new Error(`${label}: restore image changed`);
    }

    const workflows = new Map<
      string,
      { binding: HandlerId; rev: number | bigint; closure: string; work: WorkEntry[] }
    >();
    const wfRows = db
      .query(
        "SELECT workflow_id, workflow_type, definition_version, revision, closure FROM workflows",
      )
      .values();
    for (const [widRaw, kindRaw, versionRaw, revisionRaw, closureRaw] of wfRows) {
      const wid = typeof widRaw === "string" ? widRaw : "";
      const kind = typeof kindRaw === "string" ? kindRaw : "";
      const closure = typeof closureRaw === "string" ? closureRaw : "";
      if (
        !wid ||
        !kind ||
        !["Open", "Completed", "Cancelled"].includes(closure) ||
        !isJsonInt(versionRaw) ||
        toBigInt(versionRaw) <= 0n ||
        toBigInt(versionRaw) >= MAX_U32
      ) {
        throw new Error(`${label}: ambiguous workflow ${String(widRaw)}`);
      }
      workflows.set(wid, {
        binding: [kind, Number(versionRaw)],
        rev: normalizeInt(toBigInt(revisionRaw as number | bigint) + BIAS),
        closure,
        work: [],
      });
    }

    const claims: ClaimEntry[] = [];
    const negBias = (-BIAS).toString();
    const specs: ReadonlyArray<
      readonly [string, string, readonly string[], readonly string[]]
    > = [
      [
        "intent",
        "SELECT workflow_id, idempotency_key, status, lease_owner, attempt FROM intents",
        ["Succeeded", "Failed"],
        ["Pending", "InFlight", "UnknownOutcome", "DeadLetter"],
      ],
      [
        "signal",
        "SELECT workflow_id, signal_id, status, lease_owner, claim_generation FROM signals",
        ["Processed"],
        ["Pending", "InFlight", "Parked"],
      ],
      [
        "timer",
        "SELECT workflow_id, timer_id, status, '', fire_at_ns FROM timers",
        ["Cancelled", "Fired"],
        ["Scheduled"],
      ],
      [
        "barrier",
        `SELECT parent_workflow_id, barrier_id,
           CASE WHEN completed=1 AND dead_lettered=${negBias} THEN 'Complete' ELSE 'Review' END,
           '', revision FROM barriers`,
        ["Complete"],
        ["Review"],
      ],
    ];

    for (const [kind, query, terminal, outstanding] of specs) {
      const allowed = new Set([...terminal, ...outstanding]);
      const outstandingSet = new Set(outstanding);
      for (const [widRaw, keyRaw, stateRaw, ownerRaw, genRaw] of db.query(query).values()) {
        const wid = String(widRaw);
        const key = String(keyRaw);
        const state = String(stateRaw);
        const owner = String(ownerRaw ?? "");
        const entry = workflows.get(wid);
        if (!entry || !allowed.has(state)) {
          throw new Error(`${label}: unclassified ${kind} ${key}`);
        }
        if (Boolean(owner) !== (state === "InFlight")) {
          throw new Error(`${label}: inconsistent lease ${key}`);
        }
        if (
          entry.binding[0] === handler[0] &&
          entry.binding[1] === handler[1] &&
          outstandingSet.has(state)
        ) {
          const decodedGen = normalizeInt(toBigInt(genRaw as number | bigint) + BIAS);
          entry.work.push([kind, key, state, decodedGen]);
          if (owner && label === "current") {
            claims.push([kind, wid, key, owner, decodedGen]);
          }
        }
      }
    }

    const retained: RetainedEntry[] = [];
    for (const [wid, entry] of workflows.entries()) {
      if (
        entry.binding[0] === handler[0] &&
        entry.binding[1] === handler[1] &&
        (entry.closure === "Open" || entry.work.length > 0)
      ) {
        const sortedWork = [...entry.work].sort(compareValues);
        retained.push([label, wid, entry.rev, entry.closure, sortedWork]);
      }
    }
    return [claims, retained];
  } finally {
    try {
      db.run("ROLLBACK");
    } catch {
      // ignore if already ended
    }
    db.close();
  }
}

/** Match the presented copies to the separately recorded restore set. */
export function inventory(
  current: string,
  backups: Readonly<Record<string, string>>,
  handler: HandlerId,
  manifest: Readonly<Record<string, string>>,
): Summary {
  if (
    !Array.isArray(handler) ||
    handler.length !== 2 ||
    typeof handler[0] !== "string" ||
    !handler[0].trim() ||
    !isJsonInt(handler[1]) ||
    toBigInt(handler[1]) <= 0n ||
    toBigInt(handler[1]) >= MAX_U32
  ) {
    throw new Error("expected a bound definition");
  }
  const backupKeys = Object.keys(backups).sort();
  const manifestKeys = Object.keys(manifest).sort();
  if (!deepEqual(backupKeys, manifestKeys)) {
    throw new Error(
      `restore set differs: expected [${manifestKeys.join(", ")}], found [${backupKeys.join(", ")}]`,
    );
  }
  const [claims, retained] = readSnapshot(current, "current", handler, null);
  for (const [label, path] of Object.entries(backups)) {
    if (!label || label === "current" || sameFile(path, current)) {
      throw new Error("expected a distinct backup");
    }
    const [, older] = readSnapshot(path, label, handler, manifest[label]);
    retained.push(...older);
  }
  return {
    handler: [handler[0], Number(handler[1])],
    phase: claims.length > 0 ? "draining" : "drained",
    claims: [...claims].sort(compareValues),
    retained: [...retained].sort(compareValues),
  };
}

export function discrepancies(
  reported: Summary | null | undefined,
  actual: Summary,
): string[] {
  if (reported === null || reported === undefined) {
    return ["missing summary"];
  }
  return SUMMARY_FIELDS.filter((field) => !deepEqual(reported[field], actual[field]));
}

/** A diagnostic for the named copies only. Never change a handler or a journal. */
export function checkRetirement(
  reported: Summary | null | undefined,
  current: string,
  backups: Readonly<Record<string, string>>,
  handler: HandlerId,
  manifest: Readonly<Record<string, string>>,
): void {
  const actual = inventory(current, backups, handler, manifest);
  const mismatch = discrepancies(reported, actual);
  if (mismatch.length > 0 || actual.claims.length > 0 || actual.retained.length > 0) {
    throw new Error(
      `keep handler: discrepancies=${JSON.stringify(mismatch)}, inventory=${canonical(actual)}`,
    );
  }
}
