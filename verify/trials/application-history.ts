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
  withPostgres,
} from "../operations/_trial.ts";
import { buildFaultWriter, TICK } from "./_fault-harness.ts";
import {
  APPLICATIONS,
  challenge,
  event,
  intentKey,
  mutations,
  observe,
  plan,
  project,
  PROVIDER,
  provider,
  ROLES,
  trace,
} from "./lib/history-runner.ts";
import { canonical } from "./trial-history.ts";

export {
  APPLICATIONS,
  challenge,
  event,
  intentKey,
  mutations,
  observe,
  plan,
  project,
  PROVIDER,
  provider,
  ROLES,
  trace,
};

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
