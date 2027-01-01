#!/usr/bin/env bun
/** Compare bounded 0.1.0 batch decisions and check a separate receipt ledger. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { require, Trial, unpack, withPostgres } from "../operations/_trial.ts";
import { buildFaultWriter, catalogue, CHARGE, Expected, SHIP, TICK } from "./_fault-harness.ts";
import { fork, tickNs } from "./fork-history.ts";
import { canonical, difference, toBigInt } from "./trial-history.ts";

export function decision(
  step: string,
  rows: Record<string, Array<Record<string, any>>>,
): Record<string, any> {
  const workflows = unpack(rows.workflows!);
  require(workflows.length === 1, workflows);
  const wf = workflows[0]!;
  const intents = unpack(rows.intents!).sort((a, b) =>
    toBigInt(a.cmd_index) < toBigInt(b.cmd_index)
      ? -1
      : toBigInt(a.cmd_index) > toBigInt(b.cmd_index)
        ? 1
        : 0,
  );
  const attempts: Record<string, [string, number, number]> = {};
  const receipts: Record<string, string> = {};
  for (const i of intents) {
    attempts[i.idempotency_key] = [i.status, Number(i.attempt), Number(i.retry_attempt)];
    if (i.status === "Succeeded") receipts[i.idempotency_key] = i.output_json;
  }
  const timers: Record<string, [string, number | bigint]> = {};
  for (const t of unpack(rows.timers!)) {
    timers[t.timer_id] = [t.status, t.fire_at_ns];
  }
  const signals: Record<string, string> = {};
  for (const s of rows.signals!) {
    signals[s.signal_id] = s.status;
  }
  const children: Record<string, string> = {};
  for (const c of rows.barrier_children!) {
    children[c.child_workflow_id] = c.outcome;
  }
  return {
    input: step,
    tick_ns: tickNs(step),
    state: wf.state_json,
    revision: wf.revision,
    commands: intents.map((i) => i.idempotency_key),
    payloads: intents.map((i) => i.payload_json),
    attempts,
    receipts,
    timers,
    signals,
    children,
  };
}

export async function batch(t: Trial, legacy: string): Promise<Array<Record<string, any>>> {
  const candidate = t.binary;
  t.binary = legacy;
  const expected = new Expected();
  const trace: Array<Record<string, any>> = [];
  const names = (
    "create schedule send claim advance resend claim take-charge paid partial take-ship dead " +
    "upgrade migrate stale claim ack timers catchup duplicate conflict complete replay take-ship " +
    "sent converge conflict"
  ).split(" ");

  let rows!: Record<string, Array<Record<string, any>>>;
  for (const name of names) {
    if (name === "upgrade") {
      rows = t.importJournal(candidate, rows);
      t.rememberApproval(rows, "recheck");
    } else {
      const marker = await t.kill(name);
      require(
        name === "stale" || name === "conflict"
          ? marker.startsWith("INVALID ")
          : marker === "COMMIT",
        marker,
      );
      rows = t.reopenTwice(name);
      if (name === "claim") {
        t.rememberApproval(rows, "recheck" in expected.signals ? "recheck" : "approval");
      }
      expected.step(name);
    }
    expected.verify(rows);
    trace.push(decision(name, rows));
  }
  return trace;
}

export function mutations(trace: Array<Record<string, any>>): Array<Record<string, any>> {
  require(difference(trace, structuredClone(trace)) === null, "control");
  const cases: Array<[string, string, unknown]> = [
    ["advance", "commands", [SHIP, CHARGE]],
    ["advance", "payloads", ['{"amount":1200}', '{"amount":12}']],
    ["dead", "attempts", { [CHARGE]: ["Succeeded", 1, 0], [SHIP]: ["Pending", 1, 2] }],
    ["catchup", "timers", { cron: ["Scheduled", 4 * TICK] }],
    ["ack", "signals", { recheck: "Pending" }],
    ["partial", "children", { charge: "Failed" }],
    ["paid", "state", "2"],
  ];
  const detected: Array<Record<string, any>> = [];
  for (const [name, field, change] of cases) {
    const altered = structuredClone(trace);
    const index = trace.findIndex((r) => r.input === name);
    require(index >= 0, `missing step ${name}`);
    const value = altered[index]![field];
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(value, change);
    } else {
      altered[index]![field] = change;
    }
    require(
      canonical(altered[altered.length - 1]) === canonical(trace[trace.length - 1]),
      "different end state",
    );
    const found = difference(trace, altered);
    require(found !== null && found.index === index && found.field === field, `missed ${name}`);
    detected.push(found);
  }
  return detected;
}

export class ReceiptTrial extends Trial {
  checkpoints: Array<[string, Record<string, [string, number, string]>]> = [];

  override reopenTwice(step: string): Record<string, Array<Record<string, any>>> {
    const rows = super.reopenTwice(step);
    if (step === "park" || step === "recover" || step === "review") {
      const counts: Record<string, [string, number, string]> = {};
      for (const i of unpack(rows.intents!)) {
        counts[i.activity_name] = [i.status, Number(i.attempt), i.output_json];
      }
      const reviewed = step === "review";
      require(
        canonical(counts) ===
          canonical({
            exit: ["Pending", 0, ""],
            enter: ["Pending", 0, ""],
            book: [reviewed ? "Succeeded" : "UnknownOutcome", 1, reviewed ? "42" : ""],
          }),
        counts,
      );
      this.checkpoints.push([step, counts]);
    }
    return rows;
  }
}

function pyJsonDumpsSorted(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => pyJsonDumpsSorted(v)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${pyJsonDumpsSorted(v)}`).join(", ")}}`;
  }
  throw new Error(`Unsupported value in pyJsonDumpsSorted: ${typeof value}`);
}

export async function exercise(candidate: string, legacy: string, port: number): Promise<void> {
  let reference: Array<Record<string, any>> | null = null;
  let forkDigest: string | null = null;

  for (const live of [false, true] as const) {
    const store = live ? "pg" : "sqlite";
    const branches = await fork(candidate, legacy, live ? port : null);
    if (forkDigest !== null) {
      require(forkDigest === branches.digest, "historical fork differs across adapters");
    }
    forkDigest = branches.digest;
    console.log(canonical(branches));

    const batchFolder = mkdtempSync(join(tmpdir(), "flatline-history-batch-"));
    try {
      const runBatch = async (url: string | null) => {
        const trace = await batch(new Trial(batchFolder, candidate, url), legacy);
        if (reference !== null) {
          const found = difference(reference, trace);
          require(found === null, found);
        }
        reference = trace;
        const result = {
          store,
          steps: trace.length,
          differences: mutations(trace),
          digest: createHash("sha256").update(pyJsonDumpsSorted(trace), "utf8").digest("hex"),
        };
        console.log(canonical(result));
      };
      if (live) {
        await withPostgres(port, runBatch);
      } else {
        await runBatch(null);
      }
    } finally {
      rmSync(batchFolder, { recursive: true, force: true });
    }

    for (const old of [null, legacy] as const) {
      const receiptFolder = mkdtempSync(join(tmpdir(), "flatline-history-receipt-"));
      try {
        const runCatalogue = async (url: string | null) => {
          const trial = new ReceiptTrial(receiptFolder, candidate, url);
          await catalogue(trial, old);
          require(
            canonical(trial.checkpoints.map((p) => p[0])) ===
              canonical(["park", "recover", "review"]),
            "missing checkpoint",
          );
          console.log(
            canonical({
              store,
              legacy: Boolean(old),
              checkpoints: trial.checkpoints,
            }),
          );
        };
        if (live) {
          await withPostgres(port, runCatalogue);
        } else {
          await runCatalogue(null);
        }
      } finally {
        rmSync(receiptFolder, { recursive: true, force: true });
      }
    }
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun check-history.ts --pg-port <port>");
    process.exit(0);
  }
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else {
      console.error(`error: unrecognized argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  if (pgPort === null || !Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
    console.error("error: --pg-port is required");
    process.exit(2);
  }

  const directory = mkdtempSync(join(tmpdir(), "flatline-check-history-"));
  try {
    const candidate = buildFaultWriter(directory, false);
    const legacy = buildFaultWriter(directory, true);
    await exercise(candidate, legacy, pgPort);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
