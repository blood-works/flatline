/** Historical evidence, pending charge, parked evidence, and receipt-delivery protocol cases. */
import assert from "node:assert";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { verify_binding } from "../journal/cases.ts";
import { completed, isPgUrl, request, submit, wait_for, withDemo } from "../journal/postgres.ts";
import { type AnyRow, deepEqual } from "../journal/process.ts";
import { complete, parked, sql } from "./fixtures.ts";

export async function pending_charges(old: string, candidate: string, db: string): Promise<void> {
  /** Only the intact never-claimed charge is eligible after releasing the queue. */
  const cases = [
    "order_id",
    "amount_cents",
    "customer_id",
    "reservation_id",
    "simulate_crash_on_charge",
    "missing_receipt",
    "control",
  ] as const;
  const paths: Record<string, string> = {};
  for (const c of cases) paths[c] = `/workflows/order%3Aheld-${c}`;
  const originals: Record<string, AnyRow> = {};
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/payments/pause", {});
    for (const c of cases) {
      await submit(port, `held-${c}`, false);
    }
    for (const c of cases) {
      const detail = await wait_for(
        port,
        paths[c],
        (d) =>
          d.envelope.status_tag === "Charging" &&
          d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
      );
      const charges = detail.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      const charge = charges[0];
      assert(charge.attempt === 0 && charge.status === "Pending");
      originals[c] = charge;
    }
  });
  for (const c of cases.slice(0, -1)) {
    const target = `workflow_id='order:held-${c}'`;
    if (c === "missing_receipt") {
      sql(db, `DELETE FROM audit_log WHERE ${target} AND kind='ActivityCompleted'`);
    } else {
      const payload = parseJsonStrict(originals[c].payload_json) as AnyRow;
      payload[c] =
        c === "amount_cents" ? 12901 : c === "simulate_crash_on_charge" ? true : "foreign";
      const raw = canonical(payload);
      assert(!raw.includes("'"));
      originals[c] = { ...originals[c], payload_json: raw };
      sql(
        db,
        `UPDATE intents SET payload_json='${raw}' WHERE ${target} AND activity_name='charge_payment'`,
      );
    }
  }
  const blocked: Record<string, AnyRow> = {};
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      if (first) {
        await request(port, "/queues/payments/resume", {});
      }
      const healthy = await wait_for(port, paths.control, completed);
      assert((parseJsonStrict(healthy.envelope.state_json) as AnyRow).payment_id === "pay-held-control");
      for (const c of cases.slice(0, -1)) {
        const order = await request(port, paths[c]);
        assert(order.envelope.definition_version === 0, `activated inconsistent ${c}`);
        const charges = order.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(charges.length === 1);
        assert(deepEqual(charges[0], { ...originals[c], retry_profile: null }));
        const entries = order.audit_log.filter(
          (e: AnyRow) => e.event_name === "legacy_input_blocked",
        );
        assert(entries.length === 1);
        const field = c === "missing_receipt" ? "audit_log.receipt" : c;
        assert((parseJsonStrict(entries[0].detail) as AnyRow).field === field);
        if (!blocked[c]) blocked[c] = order;
        assert(deepEqual(blocked[c], order));
      }
    });
  }
}

export async function inconsistent_history(
  old: string,
  candidate: string,
  db: string,
): Promise<void> {
  /** An otherwise decodable audit entry attributes the charge to a different order. */
  let control: AnyRow = {};
  let original: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    control = await wait_for(port, complete, completed);
    original = await wait_for(
      port,
      parked,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
  });
  const chargeList = original.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
  const otherList = control.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
  assert(chargeList.length === 1 && otherList.length === 1);
  const charge = chargeList[0];
  const other = otherList[0];
  const receiptList = original.audit_log.filter(
    (a: AnyRow) =>
      a.idempotency_key === charge.idempotency_key && a.kind === "ActivityUnknownOutcome",
  );
  assert(receiptList.length === 1);
  const receipt = receiptList[0];
  const wrongKey = other.idempotency_key;
  assert(wrongKey !== charge.idempotency_key && !wrongKey.includes("'"));
  sql(
    db,
    `UPDATE audit_log SET idempotency_key='${wrongKey}' WHERE workflow_id='order:demo-crash-1' ` +
      "AND kind='ActivityUnknownOutcome'",
  );
  receipt.idempotency_key = wrongKey;
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      verify_binding(control, await request(port, complete));
      const bad = await request(port, parked);
      assert(bad.envelope.definition_version === 0, "contradictory history was activated");
      assert(bad.envelope.state_json === original.envelope.state_json);
      assert(deepEqual(bad.audit_log.slice(0, -1), original.audit_log));
      const incident = bad.audit_log[bad.audit_log.length - 1];
      assert(incident.event_name === "legacy_input_blocked");
      assert((parseJsonStrict(incident.detail) as AnyRow).field === "audit_log.idempotency_key");
      assert(!incident.detail.includes(wrongKey));
      const retained = bad.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(retained.length === 1);
      assert(deepEqual(retained[0], { ...charge, retry_profile: null }));
    });
  }
}

export async function parked_evidence(old: string, candidate: string, db: string): Promise<void> {
  /** Valid types still need a matching key, review event and absent success result. */
  const fields: Record<string, string> = {
    foreign_key: "unknown_charge_key",
    missing_event: "audit_log.receipt",
    stale_result: "output_json",
  };
  const records: Record<string, [AnyRow, AnyRow]> = {};
  await withDemo(old, db, {}, async (port: number) => {
    for (const c of Object.keys(fields)) {
      await submit(port, c, true);
    }
    for (const c of Object.keys(fields)) {
      const item = await wait_for(
        port,
        `/workflows/order%3A${c}`,
        (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
      );
      const charges = item.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      records[c] = [charges[0], parseJsonStrict(item.envelope.state_json) as AnyRow];
    }
  });
  records.foreign_key[1].unknown_charge_key = records.missing_event[0].idempotency_key;
  const stateRaw = canonical(records.foreign_key[1]).replaceAll("'", "''");
  sql(db, `UPDATE workflows SET state_json='${stateRaw}' WHERE workflow_id='order:foreign_key'`);
  sql(
    db,
    "DELETE FROM audit_log WHERE workflow_id='order:missing_event' AND kind='ActivityUnknownOutcome'",
  );
  records.stale_result[0].output_json = '{"payment_id":"other-receipt"}';
  sql(
    db,
    `UPDATE intents SET output_json='{"payment_id":"other-receipt"}' ` +
      "WHERE workflow_id='order:stale_result' AND activity_name='charge_payment'",
  );
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      for (const [c, [charge, state]] of Object.entries(records)) {
        const item = await request(port, `/workflows/order%3A${c}`);
        assert(item.envelope.definition_version === 0);
        assert(deepEqual(parseJsonStrict(item.envelope.state_json), state));
        const retained = item.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(retained.length === 1);
        assert(deepEqual(retained[0], { ...charge, retry_profile: null }));
        assert(retained[0].status === "UnknownOutcome" && retained[0].attempt === 1);
        const diagnostics = item.audit_log.filter(
          (e: AnyRow) => e.event_name === "legacy_input_blocked",
        );
        assert(diagnostics.length === 1);
        assert((parseJsonStrict(diagnostics[0].detail) as AnyRow).field === fields[c]);
      }
    });
  }
}

export async function receipt_delivery(old: string, candidate: string, db: string): Promise<void> {
  /** Hold real historical notifications between activity settlement and delivery. */
  await withDemo(old, db, {}, async () => {});
  if (!isPgUrl(db)) {
    // Suppress the historical pump without aborting its other queues.
    // Restore the pristine outbox rows before opening the candidate.
    sql(db, "CREATE TABLE held_charge AS SELECT * FROM signals WHERE 0");
    sql(
      db,
      "CREATE TRIGGER wait_charge AFTER INSERT ON signals WHEN NEW.payload_json LIKE '%charge_payment%' " +
        "BEGIN INSERT INTO held_charge SELECT * FROM signals WHERE signal_id=NEW.signal_id; " +
        "DELETE FROM signals WHERE signal_id=NEW.signal_id; END",
    );
  } else {
    sql(
      db,
      "CREATE FUNCTION wait_charge() RETURNS trigger LANGUAGE plpgsql AS $$ " +
        "BEGIN RETURN NULL; END $$; " +
        "CREATE TRIGGER wait_charge BEFORE UPDATE ON signals FOR EACH ROW " +
        "WHEN (OLD.payload_json LIKE '%charge_payment%') EXECUTE FUNCTION wait_charge()",
    );
  }
  const cases = ["control", "changed", "missing", "attempt", "spacing"] as const;
  const paths: Record<string, string> = {};
  for (const c of cases) paths[c] = `/workflows/order%3Areceipt-${c}`;
  const settled: Record<string, AnyRow> = {};
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/payments/pause", {});
    for (const c of cases) {
      await submit(port, `receipt-${c}`, false);
      await wait_for(
        port,
        paths[c],
        (d) =>
          d.envelope.status_tag === "Charging" &&
          d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
      );
    }
    await request(port, "/queues/payments/resume", {});
    for (const c of cases) {
      const original = await wait_for(
        port,
        paths[c],
        (d) =>
          d.envelope.status_tag === "Charging" &&
          d.intents.some(
            (i: AnyRow) => i.activity_name === "charge_payment" && i.status === "Succeeded",
          ),
      );
      assert(original.envelope.status_tag === "Charging");
      const charges = original.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      settled[c] = charges[0];
    }
  });
  sql(
    db,
    !isPgUrl(db)
      ? "DROP TRIGGER wait_charge"
      : "DROP TRIGGER wait_charge ON signals; DROP FUNCTION wait_charge()",
  );
  if (!isPgUrl(db)) {
    assert(deepEqual(sql(db, "SELECT count(*) FROM held_charge"), [[cases.length]]));
    sql(db, "INSERT INTO signals SELECT * FROM held_charge");
    sql(db, "DROP TABLE held_charge");
  }

  function cell(caseName: string, column: string): string {
    const raw = sql(
      db,
      `SELECT ${column} FROM signals WHERE workflow_id='order:receipt-${caseName}' ` +
        "AND payload_json LIKE '%charge_payment%'",
    );
    if (typeof raw === "string") return raw.trim();
    assert(raw.length === 1 && raw[0].length === 1);
    return String(raw[0][0]);
  }

  for (const c of cases) {
    assert(cell(c, "status") === "Pending");
    const sig = parseJsonStrict(cell(c, "payload_json")) as AnyRow;
    assert(sig.output_json === settled[c].output_json);
    if (c !== "control") {
      if (c === "attempt") {
        sig.attempt = Number(sig.attempt) + 1;
      } else if (c === "spacing") {
        sig.output_json = `${sig.output_json} `;
      } else {
        sig.output_json = c === "missing" ? "{}" : '{"payment_id":"different-receipt"}';
      }
      const raw = canonical(sig).replaceAll("'", "''");
      sql(
        db,
        `UPDATE signals SET payload_json='${raw}' WHERE workflow_id='order:receipt-${c}' ` +
          "AND payload_json LIKE '%charge_payment%'",
      );
    }
  }
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      for (const c of cases) {
        const row = await wait_for(
          port,
          paths[c],
          (d) => completed(d) || d.audit_log.some((a: AnyRow) => a.kind === "SignalParked"),
        );
        const savedList = row.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(savedList.length === 1);
        const saved = savedList[0];
        assert(deepEqual(saved, { ...settled[c], retry_profile: null }));
        const shipped = row.intents
          .filter((i: AnyRow) => i.activity_name === "ship_order")
          .map((i: AnyRow) => (parseJsonStrict(i.payload_json) as AnyRow).payment_id);
        if (c === "control") {
          assert(deepEqual(shipped, ["pay-receipt-control"]) && cell(c, "status") === "Processed");
          continue;
        }
        assert(shipped.length === 0 && row.envelope.status_tag === "Charging");
        assert(!(parseJsonStrict(row.envelope.state_json) as AnyRow).payment_id);
        assert(cell(c, "status") === "Parked");
        const parkedLogs = row.audit_log.filter((a: AnyRow) => a.kind === "SignalParked");
        assert(parkedLogs.length === 1);
        const audit = parkedLogs[0];
        assert(audit.event_name === "activity.succeeded");
        const reason = parseJsonStrict(audit.detail) as AnyRow;
        assert(reason.signal_id === cell(c, "signal_id"));
        assert(reason.expected_attempt === saved.attempt && saved.attempt === 1);
        assert(!audit.detail.includes("different-receipt"));
      }
    });
  }
}
