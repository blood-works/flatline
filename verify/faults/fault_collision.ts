/** FL-04 / U07. A real v1 public approval occupies the later payment result ID. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { join } from "node:path";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  deepEqual,
  normalizeTuple,
} from "../upgrades/test-journal-upgrade.ts";
import {
  commit,
  restore,
  snapshot,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export async function legacy_collision(
  original: TrialLike,
  copy: TrialLike,
  unpack: UnpackFn,
  status: string,
  key: string,
): Promise<Record<string, unknown>> {
  // The historical public API still allowed the now-reserved prefix. Either
  // consume that approval in the first transition or enqueue it afterwards.
  const occupied = `intent:${key.length}:${key}/1/9:succeeded`;
  let rows: StateRows = {};
  for (const step of ["create", "schedule", status === "Processed" ? "occupy" : "send", "claim"]) {
    rows = await commit(original, step);
  }
  original.remember_approval(rows, status === "Processed" ? occupied : "approval");
  await commit(original, "advance");
  if (status === "Pending") {
    await commit(original, "occupy");
  }
  const baseline = await commit(original, "take-charge");
  const approvals = baseline.signals.filter((s) => s.signal_id === occupied);
  assert(approvals.length === 1);
  const approval = approvals[0];
  assert(approval.status === status && approval.payload_json === "prior public approval");
  const actives = unpack(baseline.intents).filter((r) => r.idempotency_key === key);
  assert(actives.length === 1);
  const active = actives[0];
  assert(active.status === "InFlight" && active.attempt === 1);
  // Independent synthetic settlement. There is no second provider call.
  const ledger = join(original.folder, "bank.db");
  const ledgerDb = new Database(ledger, { safeIntegers: true });
  try {
    ledgerDb.exec("CREATE TABLE captures(command TEXT, amount INTEGER, receipt INTEGER)");
    ledgerDb
      .query("INSERT INTO captures VALUES (?,?,42)")
      .run(key, Number((parseJsonStrict(String(active.payload_json)) as AnyRow).amount));
  } finally {
    ledgerDb.close();
  }

  restore(snapshot(original), copy);
  await copy.import_journal(copy.binary, baseline);
  await commit(copy, "migrate");
  copy.env.FAULT_KEY = key;
  copy.env.FAULT_OUTPUT = "42";
  copy.env.FAULT_REFERENCE = "bank/42";
  const parked = await commit(copy, "recover");
  const payments = unpack(parked.intents).filter((r) => r.idempotency_key === key);
  assert(payments.length === 1);
  const payment = payments[0];
  assert(payment.status === "UnknownOutcome" && payment.attempt === 1);
  const priors = parked.signals.filter((r) => r.signal_id === occupied);
  assert(priors.length === 1);
  const prior = priors[0];
  const priorSubset: AnyRow = {};
  for (const k of Object.keys(approval)) priorSubset[k] = prior[k];
  assert(deepEqual(priorSubset, approval));
  assert((await copy.kill("occupy")) === "INVALID signal ID reserved for workflow notifications");
  const error = await copy.kill("review");
  assert(error === "EXISTS", error);
  assert((await copy.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await copy.reopen_twice("blocked settlement"), parked));

  // Offline repair on the isolated copy only. Preserve the original row and
  // its delivery history under a reviewed public ID, then settle by receipt.
  const rename = `UPDATE signals SET signal_id='reviewed-approval' WHERE signal_id='${occupied}'`;
  if (copy.url) {
    copy.psql(rename);
  } else {
    const db = new Database(join(copy.folder, "journal.db"), { safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      assert(db.query(rename).run().changes === 1);
    } finally {
      db.close();
    }
  }
  const repaired = await copy.reopen_twice("reviewed approval");
  const renamedList = repaired.signals.filter((r) => r.signal_id === "reviewed-approval");
  assert(renamedList.length === 1);
  const renamed = renamedList[0];
  assert(deepEqual(renamed, { ...prior, signal_id: "reviewed-approval" }));
  assert(deepEqual({ ...repaired, signals: parked.signals }, parked));
  const final = await commit(copy, "review");
  const successes = unpack(final.intents).filter((r) => r.idempotency_key === key);
  assert(successes.length === 1);
  const success = successes[0];
  assert(
    success.attempt === 1 && success.status === "Succeeded" && success.output_json === "42",
  );
  const notices = final.signals.filter((s) => s.signal_id === occupied);
  assert(notices.length === 1);
  const notice = notices[0];
  assert(notice.status === "Pending" && notice.signal_name === "activity.succeeded");
  assert((parseJsonStrict(String(notice.payload_json)) as AnyRow).output_json === "42");
  assert(
    final.signals.some((s) => deepEqual(s, renamed)) &&
      final.signals.length === parked.signals.length + 1,
  );
  const reviews = final.audit_log.filter((a) => a.kind === "ActivityReconciled");
  assert(reviews.length === 1);
  assert((parseJsonStrict(String(reviews[0].detail)) as AnyRow).evidence.reference === "bank/42");
  assert((await copy.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await copy.reopen_twice("no redispatch"), final));
  assert(deepEqual(original.state(), baseline));
  const verifyDb = new Database(ledger, { safeIntegers: true });
  try {
    assert(
      deepEqual(
        verifyDb.query("SELECT * FROM captures").values().map(normalizeTuple),
        [[key, 12, 42]],
      ),
    );
  } finally {
    verifyDb.close();
  }
  return { approval: status, captures: 1, reviewed_attempt: 1, original_unchanged: true };
}
