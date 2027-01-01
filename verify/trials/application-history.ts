#!/usr/bin/env bun
/** FL-32 local comparison with real historical stores and the kit's synthetic provider. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  commitStep,
  require,
  restoreJournal,
  ROOT,
  snapshotJournal,
  Trial,
  unpack,
  withPostgres,
} from "../operations/_trial.ts";
import { buildFaultWriter, TICK } from "./_fault-harness.ts";
import { canonical, compare, toBigInt } from "./trial-history.ts";

export const PROVIDER = join(ROOT, "verify/trial-kit/provider.ts");
export const APPLICATIONS: Readonly<Record<string, readonly [number, string]>> = {
  fulfil: [1200, "ship"],
  publish: [7, "notify"],
};
export const ROLES = ["expected", "historical", "candidate"] as const;

export function historyWriter(src: string, legacy: boolean): string {
  const steps = readFileSync(join(import.meta.dir, "history_steps.blood.in"), "utf8");
  // The old API lacked attempt fencing. Check attempt 1 in the isolated
  // single-worker fixture before calling either API. Never downgrade a client.
  const review = legacy
    ? "key, outcome, 2"
    : 'key, 1, outcome, 2, flatline.workflow.OperatorEvidence { actor: "fixture", reference: "ledger/1" }';
  const marker = "        // Candidate operations";
  for (const fragment of [
    marker,
    '.Some("order-1"), fault_audit',
    'accepted_activities: ["reserve"',
    '"retry-charge" | "retry-ship" =>',
    'let key = if step == "retry-charge"',
  ]) {
    const count = src.split(fragment).length - 1;
    require(count === 1, `changed writer at ${fragment}`);
  }
  let out = src.replace(
    '.Some("order-1"), fault_audit',
    '.Some(std.sys.Env.var("FAULT_OPERATION") ?? ""), fault_audit',
  );
  out = out.replace(marker, steps.replace("/*REVIEW*/", review) + marker);
  out = out.replace(
    'accepted_activities: ["reserve"',
    'accepted_activities: ["fulfil", "publish", "reserve"',
  );
  out = out.replace(
    '"retry-charge" | "retry-ship" =>',
    '"retry-index" | "retry-charge" | "retry-ship" =>',
  );
  return out.replace(
    'let key = if step == "retry-charge"',
    'let key = if step == "retry-index" { std.sys.Env.var("FAULT_KEY") ?? "" } else if step == "retry-charge"',
  );
}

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

export function* expected(kind: string, lost: boolean): Generator<Record<string, any>> {
  /** Table for one isolated schedule, independent of the writer snapshots. */
  const [value, child] = APPLICATIONS[kind]!;
  const primary = intentKey(kind);
  const follow = intentKey(child, 3);
  const local = intentKey("index", 3, 1);
  const audit = ["Initialized"];
  const attempts: Record<string, [string, number, number]> = {};
  const receipts: Record<string, number> = {};
  const signals: Record<string, [string, string]> = {};
  let deadline = TICK;
  let state = 1;
  let revision = 1;

  const wake = (command: string, tag: string, attempt = 1) => {
    signals[`intent:${command.length}:${command}/${attempt}/${tag.length}:${tag}`] = [
      "Pending",
      "",
    ];
  };

  let index = 0;
  for (const step of plan(kind, lost)) {
    const row = event(kind, step, index);
    if (step === kind) {
      row.commands = [primary];
      row.payloads = [value];
      attempts[primary] = ["Pending", 0, 0];
      audit.push("TransitionAccepted");
    } else if (step === "handover") {
      revision = 2;
      audit.push("Handover");
    } else if (step === "claim-primary" || step === "claim-child") {
      attempts[step === "claim-primary" ? primary : follow] = ["InFlight", 1, 0];
    } else if (step === "lost" || step === "settle" || step === "finish") {
      const downstream = step === "finish";
      const command = downstream ? follow : primary;
      const receipt = downstream ? 2 : 1;
      const effect = {
        operation: `${kind}-31`,
        kind: downstream ? child : kind,
        value: downstream ? 1 : value,
        receipt,
      };
      row.effects = [effect];
      row.requests = [
        {
          ...effect,
          seq: receipt,
          command,
          result: "accepted",
          attempt: 1,
          lost: step === "lost" ? 1 : 0,
        },
      ];
      if (step === "lost") {
        attempts[command] = ["UnknownOutcome", 1, 0];
        wake(command, "unknown_outcome");
        audit.push("ActivityUnknownOutcome");
      } else {
        receipts[command] = receipt;
        attempts[command] = ["Succeeded", 1, 0];
        wake(command, "succeeded");
        audit.push("ActivityCompleted");
      }
    } else if (step === "reclaim") {
      row.outcome = "NOT-CLAIMABLE";
    } else if (step === "premature") {
      row.outcome = "NO-RECEIPT";
    } else if (step === "confirm") {
      row.operator = "confirmed_succeeded";
      receipts[primary] = 1;
      attempts[primary] = ["Succeeded", 1, 0];
      wake(primary, "succeeded");
      audit.push("ActivityReconciled");
    } else if (step === child) {
      state = 2;
      revision = 3;
      row.commands = [follow, local];
      row.payloads = [1, 1];
      attempts[follow] = ["Pending", 0, 0];
      attempts[local] = ["Pending", 0, 0];
      audit.push("TransitionAccepted");
    } else if (step === "timers" || step === "catchup") {
      signals[`timer:4:cron/${deadline}`] = ["Pending", ""];
      deadline += TICK;
      audit.push("TimerFired");
    } else if (step === "retry") {
      attempts[local] = ["Pending", 1, 1];
      audit.push("ActivityRetryScheduled");
    } else if (step === "exhaust") {
      attempts[local] = ["DeadLetter", 2, 1];
      wake(local, "dead_letter", 2);
      audit.push("ActivityDeadLettered");
    } else {
      require(step === "restart", step);
      row.outcome = "READ";
    }
    yield structuredClone({
      ...row,
      state,
      revision,
      audit,
      attempts,
      timers: { cron: ["Scheduled", deadline] },
      signals,
      receipts,
    });
    index++;
  }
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

export async function runCase(
  folder: string,
  legacy: string,
  candidate: string,
  kind: string,
  port: number | null,
  lost: boolean,
): Promise<Record<string, any>> {
  const store = port ? "pg" : "sqlite";
  const scenario = lost ? "lost-reply" : "clean";
  const output = join(folder, kind, store, scenario);
  mkdirSync(output, { recursive: true });
  const wanted = Array.from(expected(kind, lost));
  const histories: Record<string, Array<Record<string, any>>> = { expected: wanted };
  const headers: Record<string, Record<string, any>> = {};

  const sourceFiles: readonly [string, string][] = [
    ["expected", import.meta.path],
    ["historical", legacy],
    ["candidate", candidate],
  ];
  for (const [role, source] of sourceFiles) {
    const lock = join(role === "expected" ? ROOT : dirname(source), "package.lock");
    headers[role] = {
      role,
      application: `maintainer-${kind}`,
      store,
      scenario,
      steps: wanted.length,
      blood: "0.0.28",
      flatline: role === "historical" ? "0.1.0" : "0.1.1",
      seed: 31,
      revision: createHash("sha256").update(readFileSync(source)).digest("hex"),
      lock_sha256: createHash("sha256").update(readFileSync(lock)).digest("hex"),
    };
  }
  writeFileSync(join(output, "expected.jsonl"), trace(headers.expected!, wanted), "utf8");

  const workOld = mkdtempSync(join(tmpdir(), "flatline-apphist-old-"));
  const workNew = mkdtempSync(join(tmpdir(), "flatline-apphist-new-"));
  const runBranches = async (urlOld: string | null, urlNew: string | null) => {
    const oldTrial = new Trial(workOld, legacy, urlOld);
    const newTrial = new Trial(workNew, legacy, urlNew);
    if (port) {
      require(oldTrial.psql("SHOW server_version").startsWith("16."), "PostgreSQL 16 required");
      require(newTrial.psql("SHOW server_version").startsWith("16."), "PostgreSQL 16 required");
    }
    oldTrial.env.FAULT_OPERATION = `${kind}-31`;
    await commitStep(oldTrial, "create");
    const initial = await commitStep(oldTrial, kind);
    restoreJournal(snapshotJournal(oldTrial), newTrial);
    require(canonical(newTrial.state()) === canonical(initial), "backup differs");
    for (const [role, trial, upgrade] of [
      ["historical", oldTrial, null],
      ["candidate", newTrial, candidate],
    ] as const) {
      const roleDir = join(output, role);
      mkdirSync(roleDir);
      histories[role] = await observe(trial, initial, upgrade, kind, lost, roleDir);
      writeFileSync(
        join(output, `${role}.jsonl`),
        trace(headers[role]!, histories[role]!),
        "utf8",
      );
    }
  };

  try {
    if (port !== null) {
      await withPostgres(port, (urlOld) =>
        withPostgres(port, (urlNew) => runBranches(urlOld, urlNew)),
      );
    } else {
      await runBranches(null, null);
    }
  } finally {
    rmSync(workOld, { recursive: true, force: true });
    rmSync(workNew, { recursive: true, force: true });
  }

  const differences = challenge(output, kind, headers, histories);
  const candidateBody = histories.candidate!.map((r) => `${canonical(r)}\n`).join("");
  return {
    application: kind,
    store,
    scenario,
    steps: wanted.length,
    digest: createHash("sha256").update(candidateBody, "utf8").digest("hex"),
    differences,
  };
}

export async function exercise(
  folder: string,
  legacy: string,
  candidate: string,
  port: number,
): Promise<void> {
  for (const kind of Object.keys(APPLICATIONS)) {
    for (const lost of [false, true] as const) {
      let baseline: string | null = null;
      for (const server of [null, port] as const) {
        const result = await runCase(folder, legacy, candidate, kind, server, lost);
        if (baseline !== null) {
          require(result.digest === baseline, "cross-store divergence");
        }
        baseline = result.digest;
        console.log(canonical(result));
      }
    }
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun application-history.ts <output> --pg-port <port>");
    process.exit(0);
  }
  let outputArg: string | null = null;
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else if (!arg.startsWith("-") && outputArg === null) {
      outputArg = arg;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!outputArg || pgPort === null || !Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
    console.error("error: specify output directory and a valid local --pg-port");
    process.exit(2);
  }
  const outputDir = resolve(outputArg);
  mkdirSync(outputDir);
  const directory = mkdtempSync(join(tmpdir(), "flatline-app-history-"));
  try {
    const legacy = buildFaultWriter(directory, true, { transform: historyWriter });
    const candidate = buildFaultWriter(directory, false, { transform: historyWriter });
    await exercise(outputDir, legacy, candidate, pgPort);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
