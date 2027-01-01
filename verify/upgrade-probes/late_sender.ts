#!/usr/bin/env bun
/** FL-16/18/20. Resume a legacy sender after restoring an isolated backup. */
import assert from "node:assert";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  cleanDemoEnv,
  deepEqual,
  isPgUrl,
  runSyncChecked,
  timeNs,
} from "../upgrades/test-journal-upgrade.ts";
import { charge, path } from "./pre_send.ts";
import {
  activity,
  completed,
  copy_database,
  request,
  RESOLVE,
  snapshot,
  sql,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

export interface SuspendedHandle {
  child: BufferedProcess;
  marker: string;
  port: number;
}

export interface MonitoredHandle {
  port: number;
  worker: BufferedProcess | null;
}

type SuspendedFn<T> = (handle: SuspendedHandle) => Promise<T> | T;
type MonitoredFn<T> = (handle: MonitoredHandle) => Promise<T> | T;

export async function withSuspended<T>(
  writer: string,
  source: string,
  fn: SuspendedFn<T>,
): Promise<T> {
  const env = cleanDemoEnv();
  const cmd = [writer, "--port", "0"];
  if (!isPgUrl(source)) {
    cmd.push("--sqlite", source);
  } else {
    env.FLATLINE_PG_URL = source;
  }
  const child = new BufferedProcess(cmd, { env, stdin: "pipe" });
  let result: T;
  try {
    const portRes = await child.readUntil(/127\.0\.0\.1:(\d+)\s/, 30_000);
    const port = Number.parseInt(portRes.match[1], 10);
    await submit(port, "cut", true);
    const beforeRes = await child.readUntil(/^BEFORE_SEND (.+)\n/m, 30_000);
    assert(!beforeRes.consumed.includes("\nSENT "));
    child.stopAndWait();
    assert(!(await child.hasUnreadOutput(0)));
    result = await fn({ child, marker: beforeRes.match[1], port });
  } finally {
    await child.killAndWait(10_000);
    const rest = await child.drainRemaining();
    assert(child.signalCode === "SIGKILL" && !/^SENT /m.test(rest));
  }
  return result;
}

export function record(ledger: string, entry: Record<string, unknown>): void {
  const fd = openSync(ledger, "a");
  try {
    writeSync(fd, `${canonical(entry)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readLedger(ledger: string): AnyRow[] {
  return readFileSync(ledger, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((l) => parseJsonStrict(l) as AnyRow);
}

export function receive(ledger: string, key: string, payload: string): void {
  // A test receiver observes the original pipe. Its sender generation is
  // independent of the workflow's claim counter and the restored database.
  const rows = readLedger(ledger);
  assert(rows.length === 1);
  const gate = rows[0];
  assert(gate.key === key && gate.payload === payload);
  const accepted = gate.generation === 1;
  const entry = {
    key,
    payload,
    sender_generation: 1,
    accepted,
    receipt: accepted ? { payment_id: "late-cut-receipt" } : null,
  };
  record(ledger, entry);
}

export async function withMonitored<T>(
  candidate: string,
  db: string,
  receiver: string | null,
  upgrade: boolean,
  fn: MonitoredFn<T>,
): Promise<T> {
  if (receiver === null) {
    return await withDemo(candidate, db, { upgrade }, async (port: number) => {
      return await fn({ port, worker: null });
    });
  }
  const env = cleanDemoEnv();
  const cmd = [receiver, "--port", "0"];
  if (!isPgUrl(db)) {
    cmd.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  if (upgrade) cmd.push("--upgrade-v1-offline");
  const child = new BufferedProcess(cmd, { env, stdin: "pipe" });
  let result: T;
  try {
    const portRes = await child.readUntil(/127\.0\.0\.1:(\d+)\s/, 30_000);
    assert(!portRes.consumed.includes("REPLACEMENT "));
    result = await fn({ port: Number.parseInt(portRes.match[1], 10), worker: child });
  } finally {
    await child.killAndWait(10_000);
    const rest = await child.drainRemaining();
    assert(child.signalCode === "SIGKILL");
    assert(!rest.includes("REPLACEMENT "), "unexpected replacement request");
  }
  return result;
}

export async function confirm_replacement(worker: BufferedProcess, ledger: string): Promise<void> {
  const res = await worker.readUntil(/^REPLACEMENT (.+)\n/m, 30_000);
  const raw = res.match[1];
  const allMatches = [...res.consumed.matchAll(/^REPLACEMENT (.+)\n/gm)].map((m) => m[1]);
  assert(deepEqual(allMatches, [raw]));
  const [key, payload, attempt] = parseJsonStrict(raw) as [string, string, string];
  const [gate, prior] = readLedger(ledger);
  assert(gate.generation === 2 && prior.accepted === false);
  assert(deepEqual([key, payload, attempt], [gate.key, gate.payload, "2"]));
  record(ledger, {
    key,
    payload,
    sender_generation: 2,
    accepted: true,
    receipt: { payment_id: "pay-cut" },
  });
  await worker.writeStdin("1");
}

export async function probe(
  writer: string,
  candidate: string,
  source: string,
  target: string,
  ledger: string,
  revoke: boolean,
  receiver: string | null,
): Promise<Record<string, unknown>> {
  let key = "";
  let payload = "";
  let first: AnyRow = {};
  let parked: AnyRow = {};
  let recovery: AnyRow = {};
  let before: string | string[] = "";
  let decision: AnyRow = {};

  await withSuspended(writer, source, async ({ child, marker, port }) => {
    [key, payload] = parseJsonStrict(marker) as [string, string];
    assert((parseJsonStrict(payload) as AnyRow).order_id === "cut");
    copy_database(source, target);
    record(ledger, { key, payload, generation: revoke ? 2 : 1 });
    await withMonitored(candidate, target, receiver, true, async ({ port: p }) => {
      const initial = await request(p, path);
      first = charge(initial);
      assert(deepEqual([first.idempotency_key, first.payload_json], [key, payload]));
      assert(initial.envelope.definition_version === 1);
      assert(first.status === "InFlight" && first.attempt === 1);
      assert(toBigInt(first.lease_expires_at_ns) > timeNs());
      parked = await wait_for(
        p,
        path,
        (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key === key,
      );
      const recoveries = parked.audit_log.filter((a: AnyRow) => a.kind === "LeaseRecovered");
      assert(recoveries.length === 1);
      recovery = recoveries[0];
      assert(
        toBigInt(recovery.at_ns) >= toBigInt(first.lease_expires_at_ns) &&
          recovery.idempotency_key === key,
      );
      assert(charge(parked).status === "UnknownOutcome" && charge(parked).attempt === 1);
      assert(!parked.intents.some((i: AnyRow) => i.activity_name === "ship_order"));
      const uncertain = {
        actor: "fixture-reviewer",
        reference: "no-receipt-yet",
        late_effect_excluded: false,
      };
      decision = {
        idempotency_key: key,
        expected_attempt: 1,
        outcome: "ConfirmedNotExecuted",
        evidence: uncertain,
      };
      await request(p, RESOLVE, decision, 400);
      assert(deepEqual(await request(p, path), parked));
      assert(readLedger(ledger).length === 1);
      before = snapshot(target);
      assert(child.isAlive());
      child.resume();
      child.closeStdin();
      const sentRes = await child.readUntil(/^SENT (.+)\n/m, 30_000);
      const sent = sentRes.match[1];
      const sentAll = [...sentRes.consumed.matchAll(/^SENT (.+)\n/gm)].map((m) => m[1]);
      assert(sent === marker && deepEqual(sentAll, [marker]));
      const [sentKey, sentPayload] = parseJsonStrict(sent) as [string, string];
      receive(ledger, sentKey, sentPayload);
      // Confirm that the returning process can still write its old database.
      await request(port, "/queues/payments/pause", {});
      assert((await request(port, "/queues/payments")).paused);
      assert(!(await request(p, "/queues/payments")).paused);
      assert(deepEqual(await request(p, path), parked));
      assert(deepEqual(snapshot(target), before));
    });
  });

  const [gate, delivery] = readLedger(ledger);
  assert(delivery.accepted === !revoke);
  assert(deepEqual([delivery.key, delivery.payload], [key, payload]));
  assert(gate.generation === (revoke ? 2 : 1));
  for (let i = 0; i < 2; i++) {
    await withMonitored(candidate, target, receiver, false, async ({ port: p }) => {
      assert(deepEqual(await request(p, path), parked));
      assert(deepEqual((await request(p, "/intents/unknown-outcomes")).items, [charge(parked)]));
      await request(p, RESOLVE, decision, 400);
      assert(deepEqual(await request(p, path), parked));
    });
    assert(deepEqual(snapshot(target), before));
  }

  const evidence = {
    actor: "fixture-reviewer",
    reference: revoke ? "generation-2-denial" : "late-cut-receipt",
    late_effect_excluded: revoke,
  };
  const verdict: AnyRow = { ...decision, evidence };
  if (!revoke) {
    verdict.outcome = { ConfirmedSucceeded: { output_json: canonical(delivery.receipt) } };
  }

  let done: AnyRow = {};
  let reviewed: AnyRow = {};
  let paid: AnyRow = {};
  const receipt = revoke ? "pay-cut" : "late-cut-receipt";
  await withMonitored(candidate, target, receiver, false, async ({ port: p, worker }) => {
    await request(p, RESOLVE, { ...verdict, expected_attempt: 2 }, 409);
    assert(deepEqual(await request(p, path), parked));
    const result = await request(p, RESOLVE, verdict);
    assert(result.status === (revoke ? "Pending" : "Succeeded"));
    if (revoke && receiver && worker) {
      await confirm_replacement(worker, ledger);
    }
    done = await wait_for(p, path, completed);
    assert(done.envelope.closure === "Completed");
    assert(deepEqual(done.audit_log.slice(0, parked.audit_log.length), parked.audit_log));
    const reviews = done.audit_log.filter((a: AnyRow) => a.kind === "ActivityReconciled");
    assert(reviews.length === 1);
    reviewed = parseJsonStrict(reviews[0].detail) as AnyRow;
    assert(deepEqual(reviewed.evidence, evidence) && reviewed.expected_attempt === 1);
    paid = charge(done);
    const shipped = activity(done, "ship_order");
    assert(deepEqual([paid.idempotency_key, paid.payload_json], [key, payload]));
    assert(paid.status === "Succeeded" && paid.attempt === (revoke ? 2 : 1));
    assert((parseJsonStrict(paid.output_json) as AnyRow).payment_id === receipt);
    assert(shipped.status === "Succeeded" && shipped.attempt === 1);
    assert((parseJsonStrict(shipped.payload_json) as AnyRow).payment_id === receipt);
  });

  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, target, {}, async (p: number) => {
      assert(deepEqual(await request(p, path), done));
      assert(deepEqual((await request(p, "/intents/unknown-outcomes")).items, []));
    });
  }

  const entries = readLedger(ledger);
  assert(deepEqual(entries.slice(0, 2), [gate, delivery]));
  assert(entries.length === 2 + (revoke && receiver !== null ? 1 : 0));
  if (receiver) {
    const acceptedList = entries.slice(1).filter((r) => r.accepted);
    assert(acceptedList.length === 1);
    const accepted = acceptedList[0];
    assert(accepted.receipt.payment_id === receipt && accepted.key === key);
  }
  return {
    provider_generation: gate.generation,
    old_sender_generation: delivery.sender_generation,
    replacement_sends: receiver ? entries.length - 2 : null,
    accepted_total: receiver ? entries.slice(1).filter((r) => r.accepted).length : null,
    key,
    lease_end: first.lease_expires_at_ns,
    recovered_at: recovery.at_ns,
    after_expiry: "UnknownOutcome",
    old_sends: 1,
    old_accepts: delivery.accepted ? 1 : 0,
    original_pause: true,
    restored_pause: false,
    restored_unchanged: true,
    parked_reopens: 2,
    explicit_review: reviewed.outcome,
    successful_attempt: paid.attempt,
    shipment_receipt: receipt,
    shipments: 1,
    final_reopens: 2,
  };
}

function parseLateSenderArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  let instrumented: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/late_sender.ts <writer> <candidate> [--pg-port PORT] [--instrumented PATH]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--instrumented") {
      instrumented = argv[++i] ?? null;
      if (!instrumented) throw new Error("--instrumented requires a path");
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) throw new Error("Expected <writer> <candidate>");
  return {
    writer: resolve(positional[0]),
    candidate: resolve(positional[1]),
    pg_port: pgPort,
    instrumented: instrumented ? resolve(instrumented) : null,
  };
}

if (import.meta.main) {
  const args = parseLateSenderArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.writer, args.candidate].map((b) => runSyncChecked([b, "--version"]).trim()),
      ["0.1.0", "0.1.1"],
    ),
  );
  const receiver = args.instrumented;
  if (receiver) {
    assert(receiver !== args.candidate);
    assert(runSyncChecked([receiver, "--version"]).trim() === "0.1.1");
  }
  for (const backend of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    for (const revoke of [false, true]) {
      await withTempDir(async (tmp) => {
        if (backend === "sqlite") {
          const result = await probe(
            args.writer,
            args.candidate,
            join(tmp, "source"),
            join(tmp, "copy"),
            join(tmp, "ledger"),
            revoke,
            receiver,
          );
          console.log(canonical({ engine: backend, ...result }));
        } else {
          await withPostgres(args.pg_port!, async (source) => {
            await withPostgres(args.pg_port!, async (target) => {
              assert(String(sql(source, "SHOW server_version")).startsWith("16."));
              const result = await probe(
                args.writer,
                args.candidate,
                source,
                target,
                join(tmp, "ledger"),
                revoke,
                receiver,
              );
              console.log(canonical({ engine: backend, ...result }));
            });
          });
        }
      });
    }
  }
}
