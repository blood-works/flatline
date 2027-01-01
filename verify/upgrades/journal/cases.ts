/** Journal upgrade, interrupted-charge lease recovery, and definition-binding verification cases. */
import assert from "node:assert";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

import { canonical, parseJsonStrict, toBigInt } from "../../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual, timeNs } from "./process.ts";
import { COMPLETE, completed, PARKED, request, RESOLVE, wait_for, withDemo } from "./postgres.ts";

export async function interrupt_charge(
  writer: string,
  candidate: string,
  db: string,
  ledger: string,
): Promise<void> {
  let key = "";
  let payload = "";
  await withDemo(writer, db, { hold_charge: true }, (pair) => {
    [key, payload] = pair;
    assert((parseJsonStrict(payload) as AnyRow).order_id === "demo-crash-1");
    const receipt = { payment_id: "historical-demo-receipt" };
    // Commit outside the workflow journal before killing the old worker.
    const fd = openSync(ledger, "wx");
    try {
      writeSync(fd, canonical([key, payload, receipt]));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  });

  let normal: AnyRow = {};
  let pending: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(candidate, db, { upgrade: true }, async (port: number) => {
    const initial = await request(port, PARKED);
    assert(initial.envelope.definition_version === 1);
    assert(
      initial.audit_log.filter((a: AnyRow) => a.kind === "DefinitionMigrated").length === 1,
    );
    const activeList = initial.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
    assert(activeList.length === 1);
    const active = activeList[0];
    assert(active.status === "InFlight" && active.attempt === 1, canonical(active));
    assert(active.lease_owner && toBigInt(active.lease_expires_at_ns) > timeNs());
    assert(deepEqual([active.idempotency_key, active.payload_json], [key, payload]));
    assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
    normal = await wait_for(port, COMPLETE, completed);
    pending = await wait_for(
      port,
      PARKED,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key === key,
    );
    const unknownItems = (await request(port, "/intents/unknown-outcomes")).items;
    assert(unknownItems.length === 1);
    charge = unknownItems[0];
    assert(charge.status === "UnknownOutcome" && charge.attempt === 1);
    assert(deepEqual([charge.idempotency_key, charge.payload_json], [key, payload]));
    assert(deepEqual(pending.audit_log.slice(0, initial.audit_log.length), initial.audit_log));
    const recoveries = pending.audit_log.filter((a: AnyRow) => a.kind === "LeaseRecovered");
    assert(recoveries.length === 1);
    const recovery = recoveries[0];
    assert(
      recovery.idempotency_key === key &&
        toBigInt(recovery.at_ns) >= toBigInt(active.lease_expires_at_ns),
    );
  });
  const [saved_key, saved_payload, saved_receipt] = parseJsonStrict(
    readFileSync(ledger, "utf8"),
  ) as [string, string, AnyRow];
  assert(deepEqual([saved_key, saved_payload], [key, payload]));
  await resolve_and_reopen(candidate, db, normal, pending, charge, saved_receipt);
}

export async function check(old: string, candidate: string, db: string): Promise<void> {
  let normal: AnyRow = {};
  let pending: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    normal = await wait_for(port, COMPLETE, completed);
    pending = await wait_for(
      port,
      PARKED,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
    const unknownItems = await request(port, "/intents/unknown-outcomes");
    assert(Array.isArray(unknownItems) && unknownItems.length === 1);
    charge = unknownItems[0];
    assert(charge.activity_name === "charge_payment" && charge.attempt === 1);
    const key = charge.idempotency_key;
    assert((parseJsonStrict(pending.envelope.state_json) as AnyRow).unknown_charge_key === key);
  });
  await resolve_and_reopen(candidate, db, normal, pending, charge, {
    payment_id: "historical-demo-receipt",
  });
}

export function verify_binding(original: AnyRow, reopened: AnyRow): AnyRow {
  /** Only permit the exact audited mapping, with the old state and work intact. */
  const old = original.envelope;
  if (Object.prototype.hasOwnProperty.call(old, "definition_version")) {
    assert(deepEqual(reopened, original));
    return reopened;
  }
  const wf = old.workflow_id;
  const nextEnv = reopened.envelope;
  assert(
    deepEqual(nextEnv, {
      ...old,
      definition_version: 1,
      closure: "Open",
      revision: old.revision + 1,
      updated_at_ns: nextEnv.updated_at_ns,
    }),
  );
  const log = original.audit_log;
  const migration = reopened.audit_log[reopened.audit_log.length - 1];
  const intents = original.intents.map((command: AnyRow) => ({ ...command, retry_profile: null }));
  assert(
    deepEqual(reopened, {
      ...original,
      envelope: nextEnv,
      intents,
      audit_log: [...log, migration],
    }),
  );
  assert(
    deepEqual(migration, {
      workflow_id: wf,
      seq: log.length + 1,
      revision: nextEnv.revision,
      at_ns: nextEnv.updated_at_ns,
      kind: "DefinitionMigrated",
      event_name: "definition_migration",
      idempotency_key: "",
      detail: migration.detail,
    }),
  );
  assert(
    deepEqual(parseJsonStrict(migration.detail), {
      workflow_id: wf,
      workflow_type: old.workflow_type,
      expected_revision: old.revision,
      expected_definition: 0,
      target_definition: 1,
      operator: "flatline-demo",
      quarantine: false,
      accepted_events: [
        "activity.succeeded",
        "activity.failed",
        "activity.dead_letter",
        "activity.unknown_outcome",
      ],
      accepted_activities: [
        "reserve_inventory",
        "charge_payment",
        "ship_order",
        "refund_payment",
        "release_inventory",
      ],
      evidence_ref: "cli-v0.1.0/order.fulfillment/v1",
    }),
  );
  return reopened;
}

export async function resolve_and_reopen(
  candidate: string,
  db: string,
  normalIn: AnyRow,
  pendingIn: AnyRow,
  charge: AnyRow,
  receipt: AnyRow,
): Promise<void> {
  const key = charge.idempotency_key;
  let normal = normalIn;
  let pending = pendingIn;
  let settled: AnyRow = {};
  await withDemo(
    candidate,
    db,
    { upgrade: !Object.prototype.hasOwnProperty.call(pending.envelope, "definition_version") },
    async (port: number) => {
      normal = verify_binding(normal, await request(port, COMPLETE));
      pending = verify_binding(pending, await request(port, PARKED));
      assert(
        deepEqual((await request(port, "/intents/unknown-outcomes")).items, [
          { ...charge, retry_profile: null },
        ]),
      );
      const decision = { idempotency_key: key, outcome: "ConfirmedNotExecuted" };
      await request(port, RESOLVE, decision, 422);
      await request(port, RESOLVE, { ...decision, expected_attempt: 1 }, 422);
      const evidence = {
        actor: "upgrade-reviewer",
        reference: "historical-demo-receipt",
        late_effect_excluded: false,
      };
      await request(port, RESOLVE, { ...decision, expected_attempt: 1, evidence }, 400);
      await request(port, RESOLVE, { ...decision, expected_attempt: 2, evidence }, 409);
      assert(deepEqual(await request(port, PARKED), pending));
      const verdict = {
        idempotency_key: key,
        expected_attempt: charge.attempt,
        evidence,
        outcome: { ConfirmedSucceeded: { output_json: canonical(receipt) } },
      };
      assert((await request(port, RESOLVE, verdict)).status === "Succeeded");
      settled = await wait_for(port, PARKED, completed);
      assert(settled.envelope.closure === "Completed");
      assert(
        (parseJsonStrict(settled.envelope.state_json) as AnyRow).payment_id === receipt.payment_id,
      );
      const paidList = settled.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(paidList.length === 1);
      const paid = paidList[0];
      for (const field of ["idempotency_key", "attempt", "payload_json", "workflow_id"]) {
        assert(deepEqual(paid[field], charge[field]));
      }
      assert(paid.status === "Succeeded");
      assert(deepEqual(settled.audit_log.slice(0, pending.audit_log.length), pending.audit_log));
      const reviews = settled.audit_log.filter((a: AnyRow) => a.kind === "ActivityReconciled");
      assert(reviews.length === 1);
      const review = reviews[0];
      assert(review.idempotency_key === key && toBigInt(review.at_ns) > 0n);
      const reviewDecision = parseJsonStrict(review.detail) as AnyRow;
      assert(
        reviewDecision.expected_attempt === charge.attempt &&
          deepEqual(reviewDecision.evidence, evidence),
      );
      assert(reviewDecision.outcome === "confirmed_succeeded");
    },
  );

  await withDemo(candidate, db, {}, async (port: number) => {
    assert(deepEqual(await request(port, PARKED), settled));
    assert(deepEqual(await request(port, COMPLETE), normal));
    assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
  });
}
