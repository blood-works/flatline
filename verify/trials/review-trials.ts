#!/usr/bin/env bun
/** Join the independent histories to both provider ledgers. Read-only reviewer tool. */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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
} from "../trial-kit/review.ts";
import {
  canonical,
  compare,
  manifestFromLine,
  parseJsonStrict,
  rowsFromLines,
  splitJsonl,
} from "./trial-history.ts";

export const KIT = resolve(import.meta.dir, "../trial-kit");
export { CHILD, PHASES, require };
export const WRITERS = ["historical", "candidate"] as const;
export const KIT_VALUES: Readonly<Record<string, number>> = {
  fulfil: 1200, // cents
  publish: 7, // document revision
};
export const CASES: ReadonlyArray<readonly [string, string, string]> = Object.keys(KIT_VALUES).flatMap(
  (kind) =>
    (["sqlite", "pg"] as const).flatMap((store) =>
      (["clean", "lost-reply"] as const).map((scenario) => [kind, store, scenario] as const),
    ),
);

function isPlainObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function readJson(path: string): any {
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

export function link(
  bodyLines: string[],
  ledger: Record<string, any>,
  journal: Array<Record<string, any>>,
): Array<Record<string, any>> {
  /** The provider arrays contain newly recorded rows at each decision. */
  const counts: Record<"requests" | "effects", number> = { requests: 0, effects: 0 };
  const sent = new Set<string>();
  const confirmed = new Set<string>();
  const emitted = new Map<string, unknown>();
  let known: Record<string, any> = {};

  const primary = new Map<string, Record<string, any>>();
  const receipts: Record<string, any> = {};
  for (const r of ledger.requests) {
    if (Object.prototype.hasOwnProperty.call(CHILD, r.kind)) {
      primary.set(r.operation, r);
    }
    receipts[r.command] = r.receipt;
  }
  const followups = new Map<string, Record<string, any>>();
  for (const r of ledger.requests) {
    if (!Object.prototype.hasOwnProperty.call(CHILD, r.kind)) {
      followups.set(r.command, primary.get(r.operation)!);
    }
  }

  const checkpoints = journal[Symbol.iterator]();
  const dispositions = new Map<string, Record<string, any>>();
  for (const r of primary.values()) {
    dispositions.set(r.command, {
      operation: r.operation,
      command: r.command,
      attempt: r.attempt,
      receipt: r.receipt,
      reviews: [],
    });
  }

  let i = 0;
  for (const event of rowsFromLines(bodyLines)) {
    const row = checkpoint(event, checkpoints, primary.size > 1, i);
    checkOperator(row, event, known, i);
    for (const table of ["requests", "effects"] as const) {
      const start = counts[table];
      counts[table] += event[table].length;
      require(
        canonical(event[table]) === canonical(ledger[table].slice(start, counts[table])),
        `${table} differ from provider at decision ${i}`,
      );
    }
    for (let c = 0; c < event.commands.length; c++) {
      const command = event.commands[c];
      const payload = event.payloads[c];
      require(
        Object.prototype.hasOwnProperty.call(receipts, command) && !emitted.has(command),
        `unknown or repeated command at decision ${i}`,
      );
      const parent = followups.get(command);
      if (parent && parent.lost) {
        require(confirmed.has(parent.command), `premature downstream command at decision ${i}`);
      }
      emitted.set(command, payload);
    }
    const attempts: Record<string, any> = {};
    for (const r of event.requests) {
      attempts[r.command] = r.attempt;
    }
    require(canonical(event.attempts) === canonical(attempts), `attempts differ at decision ${i}`);
    for (const req of event.requests) {
      const command: string = req.command;
      require(
        emitted.has(command) && canonical(emitted.get(command)) === canonical(req.value),
        `command or payload differs at decision ${i}`,
      );
      if (!Object.prototype.hasOwnProperty.call(CHILD, req.kind)) {
        const parent = primary.get(req.operation)!;
        require(
          sent.has(parent.command) && (!parent.lost || confirmed.has(parent.command)),
          `premature downstream request at decision ${i}`,
        );
      }
      sent.add(req.command);
    }
    // Each accepted call commits its own effect, in the same transaction.
    const paired = event.requests.map((r: any) => ({
      kind: r.kind,
      operation: r.operation,
      value: r.value,
      receipt: r.receipt,
    }));
    require(canonical(event.effects) === canonical(paired), `unpaired effect at decision ${i}`);
    if (row) {
      const key: string = row.command;
      const phase: string = row.phase;
      require(sent.has(key), `checkpoint before dispatch at decision ${i}`);
      const account = dispositions.get(key)!;
      if (phase === "park") {
        account.parked_at = i;
      }
      if (event.operator) {
        account.reviews.push({
          index: i,
          phase,
          submitted: row.submitted,
          ...event.operator,
        });
        if (phase === "review") {
          confirmed.add(key);
        }
      }
      if (phase === "finish") {
        account.finished_at = i;
        account.downstream = row.downstream;
      }
    }
    for (const prevKey of Object.keys(known)) {
      require(
        Object.prototype.hasOwnProperty.call(event.receipts, prevKey),
        `lost receipt at decision ${i}`,
      );
    }
    known = event.receipts;
    for (const [key, value] of Object.entries(known)) {
      require(
        sent.has(key) && canonical(value) === canonical(receipts[key]),
        `unknown or changed receipt at decision ${i}`,
      );
    }
    if (row && row.downstream) {
      require(
        Object.prototype.hasOwnProperty.call(known, row.downstream.command),
        `missing downstream receipt at decision ${i}`,
      );
    }
    for (const req of primary.values()) {
      if (req.lost) {
        const key: string = req.command;
        require(
          Object.prototype.hasOwnProperty.call(known, key) === confirmed.has(key),
          `unreviewed or absent receipt at decision ${i}`,
        );
      }
    }
    i++;
  }

  require(
    counts.requests === ledger.requests.length && counts.effects === ledger.effects.length,
    "missing provider rows in history",
  );
  require(checkpoints.next().done === true, "missing journal checkpoint in history");
  require(canonical(known) === canonical(receipts), "missing final receipt");
  return [...dispositions.values()];
}

export function checkCase(
  folder: string,
  spec: readonly [string, string, string],
): Record<string, any> {
  const [kind, store, scenario] = spec;
  const plan = readJson(join(folder, "plan.json"));
  const expectedValue = KIT_VALUES[kind]!;
  require(
    Array.isArray(plan) &&
      plan.length > 0 &&
      plan.every(
        (item: any) =>
          isPlainObject(item) &&
          item.kind === kind &&
          reviewInteger(item.value) &&
          toBigInt(item.value) === BigInt(expectedValue),
      ),
    `wrong application plan, expected ${kind} value ${expectedValue}`,
  );

  const roles = ["expected", ...WRITERS] as const;
  const texts = roles.map((role) => readFileSync(join(folder, `${role}.jsonl`), "utf8")) as [
    string,
    string,
    string,
  ];
  const result = compare(texts);
  if (!result.match) {
    return result;
  }
  const heads = result.manifests;
  require(
    heads.expected.store === store && heads.expected.scenario === scenario,
    "wrong store or scenario",
  );
  require(
    (["revision", "flatline", "blood", "lock_sha256"] as const).some(
      (key) => heads.historical[key] !== heads.candidate[key],
    ),
    "identical writer manifests",
  );

  const dispositions: Record<string, Array<Record<string, any>>> = {};
  let lastLedger: Record<string, any> | null = null;
  for (let w = 0; w < WRITERS.length; w++) {
    const role = WRITERS[w]!;
    try {
      const [ledger, journal] = reconcile(join(folder, role), scenario, plan);
      const lines = splitJsonl(texts[w + 1]!);
      require(
        canonical(manifestFromLine(lines[0], role)) === canonical(heads[role]),
        "writer metadata changed",
      );
      dispositions[role] = link(lines.slice(1), ledger, journal);
      lastLedger = ledger;
    } catch (error) {
      throw new Error(`${role} ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Each writer matched the same expected request stream. Keep one account per effect.
  return {
    ...result,
    operations: plan.length,
    effects_per_writer: 2 * plan.length,
    accepted: lastLedger!.requests,
    dispositions,
  };
}

export function check(rootPath: string): Record<string, any> {
  const root = resolve(rootPath);
  const reports: Record<string, any> = {};
  const sources = new Map<string, string>();
  const operationCases = new Map<string, string>();
  let seed: bigint | null = null;

  for (const spec of CASES) {
    const label = spec.join("/");
    try {
      const result = checkCase(join(root, label), spec);
      if (!result.match) {
        return { case: label, ...result, human_review_required: true };
      }
      const current = toBigInt(result.manifests.expected.seed);
      require(seed === null || seed === current, "inconsistent seed across cases");
      seed = current;
      // The two writers share a plan. Separate cases must exercise distinct operations.
      for (const account of result.dispositions.historical) {
        const op: string = account.operation;
        if (operationCases.has(op)) {
          const prior = operationCases.get(op)!;
          require(prior === label, `reused operation '${op}' from ${prior}`);
        } else {
          operationCases.set(op, label);
        }
      }
      for (const role of WRITERS) {
        const head = result.manifests[role];
        const identity = canonical([
          head.application,
          head.revision,
          head.flatline,
          head.blood,
          head.lock_sha256,
        ]);
        const sourceKey = `${spec[0]}/${role}`;
        if (sources.has(sourceKey)) {
          require(sources.get(sourceKey) === identity, "inconsistent writer across cases");
        } else {
          sources.set(sourceKey, identity);
        }
      }
      reports[label] = result;
    } catch (error) {
      throw new Error(`${label} ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { match: true, cases: reports, human_review_required: true };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun review-trials.ts <directory>");
    process.exit(0);
  }
  if (argv.length !== 1) {
    console.error("error: expected 1 argument: <directory>");
    process.exit(2);
  }
  try {
    const report = check(argv[0]!);
    console.log(canonical(report));
    process.exit(report.match ? 0 : 1);
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
