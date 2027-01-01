/** Live mixed-release overlap and drain/kill settlement scenarios for FL-38. */
import { expect } from "bun:test";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";

import {
  completed,
  copyDb,
  httpRequest,
  RESOLVE,
  sqlExec,
  submitOrder,
  waitFor,
  withDemo,
} from "../cluster-harness.ts";
import {
  backupDigest,
  checkRetirement,
  discrepancies,
  inventory,
  type Summary,
} from "../fl38-inventory.ts";
import { CLEAR, HANDLER, HELD, PEER, QUEUED, withDrainingWorker } from "./fixtures.ts";

export interface Fl38Context {
  readonly builds: string;
  readonly root: string;
  readonly db: string;
  readonly refuse: (summary: Summary | null) => void;
}

export async function runFinish(
  ctx: Fl38Context,
  kill: boolean,
  key: string,
  payload: string,
  ledgerPath: string,
): Promise<void> {
  const { builds, root, db, refuse } = ctx;
  const current = join(builds, "new-demo");
  const [recordedKey, recordedPayload, receipt] = JSON.parse(readFileSync(ledgerPath, "utf8"));
  expect([recordedKey, recordedPayload]).toEqual([key, payload]);
  let parked!: Record<string, any>;
  let settled!: Record<string, any>;
  await withDemo(current, db, {}, async (port) => {
    await waitFor(port, QUEUED, completed);
    if (kill) {
      parked = await waitFor(
        port,
        HELD,
        (d) => JSON.parse(d.envelope.state_json).unknown_charge_key === key,
      );
      const items = (await httpRequest(port, "/intents/unknown-outcomes")).items;
      expect(items.length).toBe(1);
      const [charge] = items;
      expect([charge.idempotency_key, charge.payload_json, charge.attempt]).toEqual([
        key,
        payload,
        1,
      ]);
      expect(
        parked.audit_log.filter((a: Record<string, any>) => a.kind === "LeaseRecovered").length,
      ).toBe(1);
    } else {
      settled = await waitFor(port, HELD, completed);
    }
  });
  if (kill) {
    const backup = copyDb(db, join(root, "parked.db"));
    const manifest = { "before-review": backupDigest(backup) };
    for (let i = 0; i < 2; i++) {
      await withDemo(current, db, {}, async (port) => {
        expect(await httpRequest(port, HELD)).toEqual(parked);
      });
    }
    await withDemo(current, db, {}, async (port) => {
      const review = {
        idempotency_key: key,
        expected_attempt: 1,
        evidence: { actor: "fixture", reference: "receipt-38", late_effect_excluded: false },
        outcome: { ConfirmedSucceeded: { output_json: JSON.stringify(receipt) } },
      };
      await httpRequest(port, RESOLVE, { ...review, expected_attempt: 2 }, 409);
      expect(await httpRequest(port, HELD)).toEqual(parked);
      await httpRequest(port, RESOLVE, review);
      settled = await waitFor(port, HELD, completed);
      expect(
        settled.audit_log.filter((a: Record<string, any>) => a.kind === "ActivityReconciled")
          .length,
      ).toBe(1);
    });
    const backups = { "before-review": backup };
    const actual = inventory(db, backups, HANDLER, manifest);
    expect(actual.retained.map((r) => [r[0], r[1]])).toEqual([["before-review", "order:held"]]);
    for (const report of [CLEAR, actual]) {
      expect(() => checkRetirement(report, db, backups, HANDLER, manifest)).toThrow(/keep handler/);
    }
    expect(() => checkRetirement(CLEAR, db, {}, HANDLER, manifest)).toThrow(/restore set/);
    const restored = copyDb(backup, join(root, "review-copy.db"));
    for (const binName of ["v2-demo", "new-demo"] as const) {
      await withDemo(join(builds, binName), restored, {}, async (port) => {
        expect(await httpRequest(port, HELD)).toEqual(parked);
      });
    }
  }
  expect(JSON.parse(settled.envelope.state_json).payment_id).toBe(receipt.payment_id);
  const paidList = settled.intents.filter(
    (i: Record<string, any>) => i.activity_name === "charge_payment",
  );
  expect(paidList.length).toBe(1);
  const [paid] = paidList;
  expect([paid.idempotency_key, paid.payload_json, JSON.parse(paid.output_json)]).toEqual([
    key,
    payload,
    receipt,
  ]);
  const sortedIntents = settled.intents
    .map((i: Record<string, any>) => [i.activity_name, i.attempt, i.status])
    .sort();
  expect(sortedIntents).toEqual([
    ["charge_payment", 1, "Succeeded"],
    ["reserve_inventory", 1, "Succeeded"],
    ["ship_order", 1, "Succeeded"],
  ]);
  for (let i = 0; i < 2; i++) {
    await withDemo(current, db, {}, async (port) => {
      expect(await httpRequest(port, HELD)).toEqual(settled);
    });
  }
  expect(inventory(db, {}, HANDLER, {})).toEqual(CLEAR);
  if (!kill) {
    refuse({ ...CLEAR, phase: "draining" });
    checkRetirement(CLEAR, db, {}, HANDLER, {});
  }
}

export async function runOverlap(ctx: Fl38Context, kill: boolean): Promise<void> {
  const { builds, root, db, refuse } = ctx;
  let key!: string;
  let payload!: string;
  let ledgerPath!: string;
  let secondPort!: number;
  let summary!: Summary;

  await withDrainingWorker(join(builds, "v1-demo"), db, async (old, first) => {
    await submitOrder(first, "held", true);
    [key, payload] = JSON.parse(await old.waitForPattern(/CHARGE (.+)\n/));
    expect(JSON.parse(payload).order_id).toBe("held");
    // Commit the synthetic payment independently before withholding its reply.
    ledgerPath = join(root, "receipt.json");
    const fd = openSync(ledgerPath, "wx");
    try {
      writeSync(fd, JSON.stringify([key, payload, { payment_id: "receipt-38" }]));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    await httpRequest(first, "/queues/inventory/pause", {});
    await submitOrder(first, "queued", false);
    await withDemo(join(builds, "v2-demo"), db, {}, async (second) => {
      secondPort = second;
      const before = await httpRequest(second, QUEUED);
      expect(before.intents[0].attempt).toBe(0);
      old.terminate();
      await old.waitForPattern(/(DRAINING)\n/);
      await httpRequest(second, "/queues/inventory/resume", {});
      await submitOrder(second, "peer", false);
      const peer = await waitFor(second, PEER, completed);
      expect(peer.envelope.definition_version).toBe(2);
      expect(await httpRequest(second, QUEUED)).toEqual(before);
      const lease = (await httpRequest(second, HELD)).intents.find(
        (i: Record<string, any>) => i.activity_name === "charge_payment",
      );
      expect([lease.status, lease.attempt, lease.idempotency_key, lease.payload_json]).toEqual([
        "InFlight",
        1,
        key,
        payload,
      ]);
      summary = inventory(db, {}, HANDLER, {});
      expect(summary.phase).toBe("draining");
      expect(summary.claims.length).toBe(1);
      const [kind, wid, command, owner, attempt] = summary.claims[0];
      expect([kind, wid, command, attempt]).toEqual(["intent", "order:held", key, 1]);
      expect(owner.startsWith(`fixture-v1-${first}:`)).toBe(true);
      expect(owner).toBe(lease.lease_owner);
      expect(new Set(summary.retained.map((r) => r[1]))).toEqual(
        new Set(["order:held", "order:queued"]),
      );
      refuse(CLEAR);
      refuse(summary);
      const started = performance.now();
      let recoveredNs: number | bigint | null = null;
      if (kill) {
        old.kill();
        const exit = await old.waitExit();
        expect(exit.signal).toBe("SIGKILL");
        const recovered = await waitFor(second, HELD, (d) =>
          d.intents.some((i: Record<string, any>) => i.status === "UnknownOutcome"),
        );
        const recs = recovered.audit_log.filter(
          (a: Record<string, any>) => a.kind === "LeaseRecovered",
        );
        expect(recs.length).toBe(1);
        expect(BigInt(recs[0].at_ns) >= BigInt(lease.lease_expires_at_ns)).toBe(true);
        recoveredNs = recs[0].at_ns;
      } else {
        old.closeStdin();
        const exit = await old.waitExit();
        expect(exit.code).toBe(0);
        expect(await old.readRemainder()).toContain(
          "drained cleanly (claimed=2, succeeded=2, unknown=0",
        );
      }
      expect(await httpRequest(second, QUEUED)).toEqual(before);
      expect(await httpRequest(second, PEER)).toEqual(peer);
      console.log(
        JSON.stringify({
          cut: kill ? "kill" : "EOF",
          owner,
          peer: second,
          key,
          expiry_floor_ns: lease.lease_expires_at_ns,
          recovered_ns: recoveredNs,
          elapsed_ms: Math.round(performance.now() - started),
        }),
      );
    });
  });

  const pending = sqlExec(
    db,
    "SELECT signal_id FROM signals WHERE workflow_id='order:held' AND status='Pending'",
  );
  expect(pending.length).toBe(1);
  const owners = sqlExec(
    db,
    "SELECT DISTINCT processed_by FROM signals WHERE workflow_id='order:peer' AND status='Processed'",
  );
  expect(owners).toEqual([[`fixture-v2-${secondPort}:signal_pump`]]);
  const after = inventory(db, {}, HANDLER, {});
  expect(discrepancies(summary, after)).toEqual(["phase", "claims", "retained"]);
  expect(after.claims).toEqual([]);
  refuse(summary);
  refuse(after);
  await runFinish(ctx, kill, key, payload, ledgerPath);
}
