/** Schedule observation, synthetic provider dispatch, projection, and mutation challenges. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { commitStep, require, ROOT, type Trial, unpack } from "../../operations/_trial.ts";
import { TICK } from "../_fault-harness.ts";
import { canonical, compare, toBigInt } from "../trial-history.ts";

export const PROVIDER = join(ROOT, "verify/trial-kit/provider.ts");
export const APPLICATIONS: Readonly<Record<string, readonly [number, string]>> = {
  fulfil: [1200, "ship"],
  publish: [7, "notify"],
};
export const ROLES = ["expected", "historical", "candidate"] as const;

export function intentKey(name: string, revision = 1, position = 0): string {
  return `5:batch/${revision}/${position}/${name.length}:${name}`;
}

export function* plan(kind: string, lost: boolean): Generator<string> {
  const [, child] = APPLICATIONS[kind]!;
  yield kind;
  yield "handover";
  yield "claim-primary";
  if (lost) {
    yield* ["lost", "reclaim", "premature", "confirm"];
  } else {
    yield "settle";
  }
  yield* [child, "timers", "catchup", "retry", "exhaust", "claim-child", "finish", "restart", "restart"];
}

export function event(kind: string, step: string, index: number): Record<string, any> {
  // Deterministic supervisor ticks. Preserve the actual SQL clocks separately.
  const request: Record<string, any> = { operation: `${kind}-31`, step };
  if (step === kind) {
    Object.assign(request, {
      value: APPLICATIONS[kind]![0],
      cron: "* * * * *",
      missed: "CatchUp",
      due_ns: TICK,
    });
  } else if (step === "timers" || step === "catchup") {
    request.now_ns = 3 * TICK;
  } else if (step === "confirm") {
    Object.assign(request, { now_ns: 2, attempt: 1, receipt: 1 });
  } else if (step === "retry" || step === "exhaust") {
    Object.assign(request, { limit: 1, delay_ns: 1, on_exhausted: "SendToDeadLetter" });
  }
  return {
    input: request,
    tick_ns: index,
    schedule: ["worker"],
    entropy: step === "retry" || step === "exhaust" ? [0] : [],
    children: {},
    operator: null,
    requests: [],
    effects: [],
    commands: [],
    payloads: [],
    outcome: "COMMIT",
  };
}

export function provider(folder: string, args: Array<string | number | bigint>, code = 0): any {
  const proc = Bun.spawnSync(
    [process.execPath, PROVIDER, folder, ...args.map((a) => String(a))],
    { stdout: "pipe", stderr: "pipe", timeout: 15_000 },
  );
  const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
  require(proc.exitCode === code, [args, stderr]);
  if (code === 75) {
    require(!stdout, "reply was not lost");
  }
  return stdout ? JSON.parse(stdout) : null;
}

export function project(
  row: Record<string, any>,
  rows: Record<string, Array<Record<string, any>>>,
  previous: Record<string, any>,
  upgraded: boolean,
): Record<string, any> {
  const workflows = unpack(rows.workflows!);
  require(workflows.length === 1, workflows);
  const workflow = workflows[0]!;
  require(workflow.dedupe_key === row.input.operation, "wrong operation identity");
  const intents = unpack(rows.intents!).sort((a, b) => {
    const revDiff = toBigInt(a.workflow_revision) - toBigInt(b.workflow_revision);
    if (revDiff !== 0n) return revDiff < 0n ? -1 : 1;
    const cmdDiff = toBigInt(a.cmd_index) - toBigInt(b.cmd_index);
    return cmdDiff < 0n ? -1 : cmdDiff > 0n ? 1 : 0;
  });
  const emitted = intents.filter((i) => !Object.prototype.hasOwnProperty.call(previous, i.idempotency_key));
  const audit = unpack(rows.audit_log!).sort((a, b) =>
    toBigInt(a.seq) < toBigInt(b.seq) ? -1 : toBigInt(a.seq) > toBigInt(b.seq) ? 1 : 0,
  );
  const names = audit.map((a) => a.kind);
  if (audit.length >= 3) {
    const note = audit[2]!;
    if (upgraded) {
      require(
        note.kind === "DefinitionMigrated" &&
          toBigInt(workflow.definition_version) === 1n &&
          JSON.parse(note.detail).evidence_ref === "fault-v1",
        "missing migration",
      );
    } else {
      require(
        note.kind === "TransitionAccepted" && note.event_name === "handover",
        "legacy handover",
      );
    }
    names[2] = "Handover";
  }
  if (row.input.step === "confirm") {
    let detail: string = audit[audit.length - 1]!.detail;
    if (upgraded) {
      const review = JSON.parse(detail);
      require(
        review.expected_attempt === 1 && review.evidence.reference === "ledger/1",
        "wrong review authority",
      );
      detail = review.outcome;
    }
    row.operator = detail;
  }
  if (
    row.input.step === "timers" ||
    row.input.step === "catchup" ||
    row.input.step === "confirm"
  ) {
    require(
      toBigInt(audit[audit.length - 1]!.at_ns) === toBigInt(row.input.now_ns),
      "unexpected decision clock",
    );
  }
  if (row.input.step === "retry") {
    const actions = intents.filter((i) => i.activity_name === "index");
    require(actions.length === 1, actions);
    require(
      toBigInt(actions[0]!.next_attempt_at_ns) === toBigInt(audit[audit.length - 1]!.at_ns) + 1n,
      "retry delay",
    );
  }

  const attempts: Record<string, [string, number, number]> = {};
  const receipts: Record<string, any> = {};
  for (const i of intents) {
    attempts[i.idempotency_key] = [i.status, Number(i.attempt), Number(i.retry_attempt)];
    if (i.output_json) receipts[i.idempotency_key] = JSON.parse(i.output_json);
  }
  const timers: Record<string, [string, number | bigint]> = {};
  for (const t of unpack(rows.timers!)) {
    timers[t.timer_id] = [t.status, t.fire_at_ns];
  }
  const signals: Record<string, [string, string]> = {};
  for (const s of rows.signals!) {
    signals[s.signal_id] = [s.status, s.lease_owner];
  }
  return {
    ...row,
    state: JSON.parse(workflow.state_json),
    revision: workflow.revision,
    audit: names,
    commands: emitted.map((i) => i.idempotency_key),
    payloads: emitted.map((i) => JSON.parse(i.payload_json)),
    attempts,
    receipts,
    timers,
    signals,
  };
}

export async function observe(
  trial: Trial,
  initial: Record<string, Array<Record<string, any>>>,
  candidate: string | null,
  kind: string,
  lost: boolean,
  output: string,
): Promise<Array<Record<string, any>>> {
  /** Dispatch only a claimed command, once per branch, to the local kit provider. */
  const [, child] = APPLICATIONS[kind]!;
  const ledger = join(output, "provider");
  provider(ledger, ["init"]);
  let previous: Record<string, any> = {};
  let rows = initial;
  const results: Array<Record<string, any>> = [];

  let index = 0;
  for (const step of plan(kind, lost)) {
    const row = event(kind, step, index);
    if (step === "handover") {
      if (candidate) {
        const imported = trial.importJournal(candidate, initial);
        writeFileSync(join(output, "import.json"), canonical(imported), "utf8");
      }
      rows = await commitStep(trial, candidate ? "migrate" : "handover");
    } else if (
      step === "claim-primary" ||
      step === "claim-child" ||
      step === "reclaim" ||
      step === "retry" ||
      step === "exhaust"
    ) {
      if (step === "retry" || step === "exhaust") {
        trial.env.FAULT_KEY = intentKey("index", 3, 1);
        rows = await commitStep(trial, "retry-index");
      } else {
        trial.env.FAULT_KEY = step === "claim-child" ? intentKey(child, 3) : intentKey(kind);
        row.outcome = await trial.kill("saga-claim");
        rows = trial.reopenTwice(step);
      }
    } else if (step === "lost" || step === "settle" || step === "finish") {
      const inFlight = unpack(rows.intents!).filter((i) => i.status === "InFlight");
      require(inFlight.length === 1, inFlight);
      const item = inFlight[0]!;
      require(toBigInt(item.attempt) === 1n && item.lease_owner === "worker", "unexpected dispatch");
      const reply = provider(
        ledger,
        [
          "issue",
          item.activity_name,
          `${kind}-31`,
          item.idempotency_key,
          item.attempt,
          item.payload_json,
          ...(step === "lost" ? ["--lose-reply"] : []),
        ],
        step === "lost" ? 75 : 0,
      );
      const exported = provider(ledger, ["ledger"]);
      writeFileSync(join(output, `${step}.json`), canonical(exported), "utf8");
      for (const table of ["requests", "effects"] as const) {
        row[table] = exported[table].slice(step === "finish" ? 1 : 0);
      }
      if (step === "lost") {
        rows = await commitStep(trial, "lost");
      } else {
        trial.env.FAULT_OUTPUT = String(reply.receipt);
        rows = await commitStep(trial, "result");
      }
    } else if (step === "confirm") {
      const reqs = provider(ledger, ["ledger"]).requests;
      require(reqs.length === 1, reqs);
      const entry = reqs[0]!;
      require(
        entry.command === intentKey(kind) &&
          entry.attempt === 1 &&
          entry.lost === 1 &&
          entry.operation === `${kind}-31` &&
          entry.kind === kind &&
          entry.value === APPLICATIONS[kind]![0] &&
          entry.result === "accepted",
        "unmatched receipt",
      );
      trial.env.FAULT_OUTPUT = String(entry.receipt);
      rows = await commitStep(trial, "confirm");
    } else if (step === "premature") {
      row.outcome = await trial.kill(child);
      rows = trial.reopenTwice(step);
    } else if (step === "restart") {
      rows = trial.reopenTwice(step);
      row.outcome = "READ";
    } else if (step !== kind) {
      rows = await commitStep(trial, step);
    }
    writeFileSync(join(output, `${index}.json`), canonical(rows), "utf8");
    const result = project(row, rows, previous, Boolean(candidate));
    previous = result.attempts;
    results.push(result);
    index++;
  }
  return results;
}

export function trace(header: Record<string, any>, records: Array<Record<string, any>>): string {
  return [header, ...records].map((row) => `${canonical(row)}\n`).join("");
}

export function* mutations(
  kind: string,
  history: Array<Record<string, any>>,
): Generator<[number, string, Record<string, any>]> {
  /** Change one detached field per run. Keep the original terminal observation. */
  const [, child] = APPLICATIONS[kind]!;
  const local = intentKey("index", 3, 1);
  const targets: Array<[string, string]> = [
    [kind, "payloads"],
    [child, "commands"],
    [child, "state"],
    ["timers", "signals"],
    ["catchup", "timers"],
    ["retry", "attempts"],
    ["exhaust", "attempts"],
    ["finish", "effects"],
  ];
  for (const [step, field] of targets) {
    const index = history.findIndex((r) => r.input.step === step);
    require(index >= 0, `missing step ${step}`);
    const changed = structuredClone(history[index]!);
    if (field === "payloads") {
      changed[field][0] = kind === "fulfil" ? 12 : 8;
    } else if (field === "commands") {
      changed[field].reverse();
    } else if (field === "state") {
      changed[field] = 1;
    } else if (field === "signals") {
      changed[field][`timer:4:cron/${TICK}`][0] = "Processed";
    } else if (field === "timers") {
      changed[field].cron[1] = 4 * TICK;
    } else if (field === "attempts") {
      changed[field][local][0] = step === "retry" ? "DeadLetter" : "Pending";
    } else {
      changed[field] = [];
    }
    yield [index, field, changed];
  }
}

export function challenge(
  folder: string,
  kind: string,
  headers: Record<string, Record<string, any>>,
  histories: Record<string, Array<Record<string, any>>>,
): Array<Record<string, any>> {
  /** Compare originals first. A genuine disagreement stops the exercise. */
  const sources: Record<string, string> = {};
  for (const role of ROLES) {
    sources[role] = readFileSync(join(folder, `${role}.jsonl`), "utf8");
  }
  const check = (altered: Partial<Record<(typeof ROLES)[number], string>>) =>
    compare([
      altered.expected ?? sources.expected!,
      altered.historical ?? sources.historical!,
      altered.candidate ?? sources.candidate!,
    ]);
  const control = check({});
  writeFileSync(join(folder, "comparison.json"), canonical(control), "utf8");
  require(control.match, control);

  const results: Array<Record<string, any>> = [];
  for (const role of ROLES.slice(1)) {
    const original = histories[role]!;
    for (const [index, field, changed] of mutations(kind, original)) {
      const altered = [...original];
      altered[index] = changed;
      require(
        index < original.length - 1 &&
          canonical(altered[altered.length - 1]) === canonical(original[original.length - 1]),
        "changed final record",
      );
      const report = check({ [role]: trace(headers[role]!, altered) });
      const first = report.first;
      const wanted = original[index]!;
      const expectedFirst = {
        index,
        field,
        input: wanted.input,
        tick_ns: wanted.tick_ns,
        prior_receipts: index ? original[index - 1]!.receipts : {},
        expected: wanted[field],
        actual: changed[field],
      };
      require(
        report.source === role &&
          canonical(first) === canonical(expectedFirst) &&
          canonical(report.decisions) === canonical({ expected: wanted, [role]: changed }),
        report,
      );
      results.push({ source: role, ...first });
    }
  }
  require(results.length === 16, "incomplete mutation suite");
  return results;
}
