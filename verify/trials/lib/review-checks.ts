/** Clean-run ledger control, reconciliation checks, operator audit, and checkpoint verification. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CHILD,
  index as reviewIndex,
  integer as reviewInteger,
  isInt,
  match as reviewMatch,
  names as reviewNames,
  PHASES,
  require,
  toBigInt,
} from "../../trial-kit/review.ts";
import { canonical, parseJsonStrict } from "../trial-history.ts";

export function isPlainObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function readJson(path: string): any {
  const value = parseJsonStrict(readFileSync(path, "utf8"));
  canonical(value); // Reject non-finite values in the original export.
  return value;
}

function keyStr(kind: string, operation: string): string {
  return JSON.stringify([kind, operation]);
}

export function cleanControl(
  plan: Array<Record<string, any>>,
  ledger: Record<string, any>,
  journal: Array<Record<string, any>>,
): void {
  /** Check the final primary and downstream receipts independently of the history. */
  const planned = reviewIndex(plan, "plan");
  const finished = reviewIndex(journal, "clean finish");
  require(
    setsEqual(new Set(planned.keys()), new Set(finished.keys())),
    "clean operations differ from plan",
  );
  const expected = new Map<string, Record<string, any>>();
  for (const [key, item] of planned.entries()) {
    const [kind, operation] = JSON.parse(key) as [string, string];
    const event = finished.get(key)!;
    require(
      event.phase === "finish" &&
        event.status === "Succeeded" &&
        canonical(event.value) === canonical(item.value),
      "unsettled clean operation",
    );
    require(
      isInt(event.revision) &&
        toBigInt(event.revision) >= 0n &&
        (["actor", "decision", "reference", "reviewed_attempt"] as const).every(
          (f) => event[f] === undefined || event[f] === null,
        ),
      "unexpected clean review or invalid revision",
    );
    for (const [name, value, entry] of [
      [kind, item.value, event],
      [CHILD[kind]!, event.receipt, event.downstream],
    ] as const) {
      reviewNames(entry, "command");
      require(
        reviewInteger(entry.receipt) && isInt(entry.attempt) && toBigInt(entry.attempt) === 1n,
        "clean receipt or attempt",
      );
      expected.set(keyStr(name, operation), {
        kind: name,
        operation,
        value,
        command: entry.command,
        receipt: entry.receipt,
        attempt: 1,
        result: "accepted",
        lost: 0,
      });
    }
  }

  const commands = new Set<string>();
  const receipts = new Set<bigint>();
  const effects: Array<Record<string, any>> = [];
  require(Array.isArray(ledger.requests) && Array.isArray(ledger.effects), "malformed export");
  for (let idx = 0; idx < ledger.requests.length; idx++) {
    const seq = idx + 1;
    const row = ledger.requests[idx]!;
    const key = keyStr(row.kind, row.operation);
    require(expected.has(key), "extra clean request");
    if (!planned.has(key)) {
      require(isInt(row.value) && receipts.has(toBigInt(row.value)), "downstream preceded primary");
    }
    const want = expected.get(key)!;
    expected.delete(key);
    require(canonical(row) === canonical({ ...want, seq }), "clean request mismatch");
    require(
      !commands.has(row.command) && !receipts.has(toBigInt(row.receipt)),
      "reused clean identity",
    );
    commands.add(row.command);
    receipts.add(toBigInt(row.receipt));
    effects.push({
      kind: row.kind,
      operation: row.operation,
      value: row.value,
      receipt: row.receipt,
    });
  }
  require(
    expected.size === 0 && canonical(ledger.effects) === canonical(effects),
    "missing or changed clean effect",
  );
}

export function reconcile(
  folder: string,
  scenario: string,
  plan: Array<Record<string, any>>,
): [Record<string, any>, Array<Record<string, any>>] {
  const ledger = readJson(join(folder, "final.json"));
  const journal = readJson(join(folder, "journal.json"));
  require(
    isPlainObject(ledger) &&
      setsEqual(new Set(Object.keys(ledger)), new Set(["requests", "effects"])) &&
      Array.isArray(journal),
    "malformed export",
  );
  if (scenario === "lost-reply") {
    reviewMatch(plan, readJson(join(folder, "parked.json")), ledger, journal);
    // The kit freezes a single ledger for the case after all refusal controls.
    const remaining = new Set<string>(plan.map((item) => item.operation));
    for (const row of journal) {
      if (row.phase === "insufficient") {
        remaining.delete(row.operation);
      }
      if (row.phase === "review") {
        require(remaining.size === 0, "receipt released before all refusal controls");
      }
    }
  } else {
    require(!existsSync(join(folder, "parked.json")), "unexpected parked ledger for clean run");
    cleanControl(plan, ledger, journal);
  }
  return [ledger, journal];
}

export function checkOperator(
  row: Record<string, any> | null,
  event: Record<string, any>,
  previous: Record<string, any>,
  index: number,
): void {
  /** Compare submitted evidence, operator action and newly committed audit separately. */
  const where = `at decision ${index}`;
  let action: Record<string, any> | null = null;
  const expectedAudit: Array<Record<string, any>> = [];
  const phase = row ? row.phase : null;
  if (phase === "stale" || phase === "insufficient" || phase === "review") {
    action = {
      command: row!.command,
      actor: row!.actor,
      reference: row!.reference,
      reviewed_attempt: row!.reviewed_attempt,
      decision: row!.decision,
    };
    for (const field of ["actor", "reference"] as const) {
      const name = action[field];
      const validChars =
        typeof name === "string" &&
        name.length > 0 &&
        name.length <= 256 &&
        [...name].every((ch) => {
          const code = ch.charCodeAt(0);
          return code >= 33 && code <= 126;
        });
      require(validChars, `invalid operator ${field} ${where}`);
    }
    const submitted = {
      outcome: phase === "insufficient" ? "ConfirmedNotExecuted" : "ConfirmedSucceeded",
      late_effect_excluded: false,
      receipt: row!.receipt,
    };
    require(
      canonical(row!.submitted ?? null) === canonical(submitted),
      `operator evidence differs ${where}`,
    );
    if (phase === "review") {
      const evidence = {
        actor: row!.actor,
        reference: row!.reference,
        late_effect_excluded: false,
      };
      const detail = {
        expected_attempt: row!.attempt,
        outcome: "confirmed_succeeded",
        evidence,
        reason: "",
      };
      expectedAudit.push({
        kind: "ActivityReconciled",
        idempotency_key: row!.command,
        detail,
      });
    }
  } else if (row) {
    require(
      row.submitted === undefined || row.submitted === null,
      `unexpected operator evidence ${where}`,
    );
  }
  require(
    canonical(event.operator) === canonical(action),
    `operator differs from journal ${where}`,
  );

  const actual: Array<Record<string, any>> = [];
  const parked: string[] = [];
  const completed: string[] = [];
  for (const entry of event.audit) {
    reviewNames(entry, "kind");
    const kind: string = entry.kind;
    if (kind === "LeaseRecovered" || kind === "ActivityUnknownOutcome") {
      parked.push(entry.idempotency_key);
    } else if (kind === "ActivityCompleted") {
      completed.push(entry.idempotency_key);
    } else if (kind === "ActivityReconciled") {
      actual.push({
        kind: entry.kind,
        idempotency_key: entry.idempotency_key,
        detail: entry.detail,
      });
    } else if (
      kind === "ActivityRetryScheduled" ||
      kind === "ActivityFailed" ||
      kind === "ActivityDeadLettered" ||
      kind === "DeadLetterReplayed" ||
      kind === "SignalParked"
    ) {
      throw new Error(`unexpected ${kind} ${where}`);
    }
  }
  const wantParked = phase === "park" ? [row!.command] : [];
  require(canonical(parked) === canonical(wantParked), `parked audit differs ${where}`);
  require(canonical(actual) === canonical(expectedAudit), `reconciliation audit differs ${where}`);

  const newKeys = new Set<string>(
    Object.keys(event.receipts).filter((k) => !Object.prototype.hasOwnProperty.call(previous, k)),
  );
  if (phase === "review") {
    newKeys.delete(row!.command);
  }
  require(
    completed.length === newKeys.size && setsEqual(new Set(completed), newKeys),
    `completion audit differs ${where}`,
  );
}

const PHASE_SET = new Set<string>(PHASES);

export function checkpoint(
  event: Record<string, any>,
  checkpoints: Iterator<Record<string, any>>,
  multiple: boolean,
  index: number,
): Record<string, any> | null {
  const observation = event.input;
  const phase = isPlainObject(observation) ? observation.phase : observation;
  if (typeof phase !== "string" || !PHASE_SET.has(phase)) {
    return null;
  }
  const next = checkpoints.next();
  const row = next.done ? null : next.value;
  require(
    row !== null &&
      row.phase === phase &&
      isInt(row.revision) &&
      toBigInt(row.revision) === toBigInt(event.revision) &&
      row.status === event.state,
    `journal checkpoint differs at decision ${index}`,
  );
  if (multiple || isPlainObject(observation)) {
    require(
      isPlainObject(observation) && observation.command === row.command,
      `checkpoint command differs at decision ${index}`,
    );
  }
  return row;
}
