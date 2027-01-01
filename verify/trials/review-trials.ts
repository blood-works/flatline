#!/usr/bin/env bun
/** Join the independent histories to both provider ledgers. Read-only reviewer tool. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  CHILD,
  integer as reviewInteger,
  PHASES,
  require,
  toBigInt,
} from "../trial-kit/review.ts";
import {
  checkOperator,
  checkpoint,
  cleanControl,
  isPlainObject,
  readJson,
  reconcile,
} from "./lib/review-checks.ts";
import {
  canonical,
  compare,
  manifestFromLine,
  rowsFromLines,
  splitJsonl,
} from "./trial-history.ts";

export const KIT = resolve(import.meta.dir, "../trial-kit");
export { checkOperator, checkpoint, CHILD, cleanControl, PHASES, reconcile, require };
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
