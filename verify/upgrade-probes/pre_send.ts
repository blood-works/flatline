#!/usr/bin/env bun
/** U03 / C053. Exercise a historical attempt stopped on the near side of the synthetic send. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import { sql } from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  BufferedProcess,
  cleanDemoEnv,
  completed,
  deepEqual,
  isPgUrl,
  request,
  RESOLVE,
  runSyncChecked,
  submit,
  timeNs,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export const path = "/workflows/order%3Acut";

export function charge(detail: AnyRow): AnyRow {
  const matched = detail.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
  assert(matched.length === 1);
  return matched[0];
}

export async function cut(
  writer: string,
  db: string,
  release: boolean,
): Promise<[string, string, number]> {
  const env = cleanDemoEnv();
  const command = [writer, "--port", "0"];
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const child = new BufferedProcess(command, { env, stdin: "pipe" });
  let output = "";
  let markerPayload = "";
  try {
    const portRes = await child.readUntil(/127\.0\.0\.1:(\d+)\s/, 30_000);
    output += portRes.consumed;
    await submit(Number.parseInt(portRes.match[1], 10), "cut", true);
    const beforeRes = await child.readUntil(/^BEFORE_SEND (.+)\n/m, 30_000);
    output += beforeRes.consumed;
    markerPayload = beforeRes.match[1];
    if (release) {
      child.closeStdin();
      const sentRes = await child.readUntil(/^SENT (.+)\n/m, 30_000);
      output += sentRes.consumed;
    }
  } finally {
    await child.killAndWait(10_000);
    output += await child.drainRemaining();
  }
  assert(child.signalCode === "SIGKILL");
  const [key, payload] = parseJsonStrict(markerPayload) as [string, string];
  assert((parseJsonStrict(payload) as AnyRow).order_id === "cut");
  const sent = [...output.matchAll(/^SENT (.+)\n/gm)].map((m) => m[1]);
  assert(deepEqual(sent, release ? [markerPayload] : []), output);
  return [key, payload, sent.length];
}

export async function probe(
  writer: string,
  candidate: string,
  db: string,
): Promise<Record<string, unknown>> {
  const [key, payload, sent] = await cut(writer, db, false);
  let active: AnyRow = {};
  let parked: AnyRow = {};
  let recovery: AnyRow = {};
  await withDemo(candidate, db, { upgrade: true }, async (p: number) => {
    const original = await request(p, path);
    active = charge(original);
    assert(original.envelope.definition_version === 1);
    assert(active.status === "InFlight" && active.lease_owner && active.attempt === 1);
    assert(toBigInt(active.lease_expires_at_ns) > timeNs());
    assert(deepEqual([active.idempotency_key, active.payload_json], [key, payload]));
    parked = await wait_for(
      p,
      path,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key === key,
    );
    const recoveries = parked.audit_log.filter((a: AnyRow) => a.kind === "LeaseRecovered");
    assert(recoveries.length === 1);
    recovery = recoveries[0];
    assert(
      toBigInt(recovery.at_ns) >= toBigInt(active.lease_expires_at_ns) &&
        recovery.idempotency_key === key,
    );
    assert(deepEqual(parked.audit_log.slice(0, original.audit_log.length), original.audit_log));
    assert(charge(parked).status === "UnknownOutcome" && charge(parked).attempt === 1);
    assert(!parked.intents.some((i: AnyRow) => i.activity_name === "ship_order"));
  });

  const evidence = {
    actor: "fixture-reviewer",
    reference: "cut-before-send",
    late_effect_excluded: true,
  };
  const decision = {
    idempotency_key: key,
    expected_attempt: 1,
    evidence,
    outcome: "ConfirmedNotExecuted",
  };
  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, db, {}, async (p: number) => {
      assert(deepEqual(await request(p, path), parked));
      assert(deepEqual((await request(p, "/intents/unknown-outcomes")).items, [charge(parked)]));
      await request(p, RESOLVE, { ...decision, expected_attempt: 2 }, 409);
      await request(
        p,
        RESOLVE,
        { ...decision, evidence: { ...evidence, late_effect_excluded: false } },
        400,
      );
      assert(deepEqual(await request(p, path), parked));
    });
  }

  let final: AnyRow = {};
  let paid: AnyRow = {};
  await withDemo(candidate, db, {}, async (p: number) => {
    assert(deepEqual(await request(p, path), parked));
    assert((await request(p, RESOLVE, decision)).status === "Pending");
    final = await wait_for(p, path, completed);
    paid = charge(final);
    assert(deepEqual([paid.idempotency_key, paid.payload_json], [key, payload]));
    assert(paid.status === "Succeeded" && paid.attempt === 2);
    assert(deepEqual(final.audit_log.slice(0, parked.audit_log.length), parked.audit_log));
    const reviews = final.audit_log.filter((a: AnyRow) => a.kind === "ActivityReconciled");
    assert(reviews.length === 1);
    assert(deepEqual((parseJsonStrict(reviews[0].detail) as AnyRow).evidence, evidence));
    const ships = final.intents.filter((i: AnyRow) => i.activity_name === "ship_order");
    assert(ships.length === 1);
    const ship = ships[0];
    assert(ship.attempt === 1 && ship.status === "Succeeded");
    assert((parseJsonStrict(ship.payload_json) as AnyRow).payment_id === "pay-cut");
  });

  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, db, {}, async (p: number) => {
      assert(deepEqual(await request(p, path), final));
      assert(deepEqual((await request(p, "/intents/unknown-outcomes")).items, []));
    });
  }

  return {
    key,
    before_send_count: sent,
    before: "InFlight",
    after_expiry: "UnknownOutcome",
    lease_end: active.lease_expires_at_ns,
    recovered_at: recovery.at_ns,
    parked_reopens: 2,
    refused_reviews_per_open: 2,
    reviewed_attempt: 1,
    successful_attempt: paid.attempt,
    shipments: 1,
    settled_reopens: 2,
  };
}

function parsePreSendArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/pre_send.ts <writer> <candidate> [--pg-port PORT]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) throw new Error("Expected <writer> <candidate>");
  return { writer: resolve(positional[0]), candidate: resolve(positional[1]), pg_port: pgPort };
}

if (import.meta.main) {
  const args = parsePreSendArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.writer, args.candidate].map((p) => runSyncChecked([p, "--version"]).trim()),
      ["0.1.0", "0.1.1"],
    ),
  );
  for (const backend of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (tmp) => {
      if (backend === "sqlite") {
        const [, , count] = await cut(args.writer, join(tmp, "control"), true);
        const result = await probe(args.writer, args.candidate, join(tmp, "test"));
        console.log(canonical({ backend, released_send_count: count, ...result }));
      } else {
        let count = 0;
        await withPostgres(args.pg_port!, async (db) => {
          assert(String(sql(db, "SHOW server_version")).startsWith("16."));
          count = (await cut(args.writer, db, true))[2];
        });
        await withPostgres(args.pg_port!, async (db) => {
          const result = await probe(args.writer, args.candidate, db);
          console.log(canonical({ backend, released_send_count: count, ...result }));
        });
      }
    });
  }
}
