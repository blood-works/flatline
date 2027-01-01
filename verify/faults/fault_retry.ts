/** U04 and U05. Real 0.1.0 scheduled retries and a leased signal spanning migration. */
import assert from "node:assert";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual } from "../upgrades/test-journal-upgrade.ts";
import {
  commit,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export async function retry_and_lease(
  trial: TrialLike,
  unpack: UnpackFn,
  legacy: string,
): Promise<Record<string, unknown>> {
  const candidate = trial.binary;
  trial.binary = legacy;
  let initial: StateRows = {};
  for (const step of ["create", "schedule", "send", "claim"]) {
    initial = await commit(trial, step);
  }
  trial.remember_approval(initial, "approval");
  let before: StateRows = {};
  for (const step of ["advance", "resend", "claim", "retry-charge", "retry-ship"]) {
    before = await commit(trial, step);
  }

  function intents(rows: StateRows): AnyRow[] {
    return unpack(rows.intents).sort((a, b) => Number(a.cmd_index) - Number(b.cmd_index));
  }

  function audit(rows: StateRows): AnyRow[] {
    return unpack(rows.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
  }

  function delivery(rows: StateRows): AnyRow {
    const matched = unpack(rows.signals).filter((s) => s.signal_id === "recheck");
    assert(matched.length === 1);
    return matched[0];
  }

  async function refused(
    step: string,
    expected: string,
    unchanged: StateRows,
  ): Promise<void> {
    const marker = await trial.kill(step);
    assert(marker === expected, `${step}: ${marker}`);
    assert(deepEqual(await trial.reopen_twice(step), unchanged), step);
  }

  // Original policy allows exactly one retry. Read the deadlines and attempt
  // counters independently, before the candidate can rewrite any bytes.
  const [slow, due] = intents(before);
  const beforeAudit = audit(before);
  assert(
    deepEqual(
      beforeAudit.map((r) => r.kind),
      ["Initialized", "TransitionAccepted", "ActivityRetryScheduled", "ActivityRetryScheduled"],
    ),
  );
  const retryTuples: Array<[AnyRow, AnyRow, bigint]> = [
    [slow, beforeAudit[2], 3_600_000_000_000n],
    [due, beforeAudit[3], 1n],
  ];
  for (const [row, event, delay] of retryTuples) {
    assert(row.status === "Pending" && row.attempt === 1 && row.retry_attempt === 1);
    assert(toBigInt(row.next_attempt_at_ns) === toBigInt(event.at_ns) + delay);
    assert(event.idempotency_key === row.idempotency_key);
    assert(row.error_detail === "synthetic retry");
  }
  const old = delivery(before);
  assert(old.status === "InFlight" && old.lease_owner === "worker");

  const imported = await trial.import_journal(candidate, before);
  assert(intents(imported).every((row) => row.retry_profile_json === ""));
  const stale = delivery(imported);
  assert(stale.claimed_at_ns === 0 && stale.claim_generation === 0);
  const staleSubset: AnyRow = {};
  for (const k of Object.keys(old)) staleSubset[k] = stale[k];
  assert(deepEqual(staleSubset, old));
  const mapped = await commit(trial, "migrate");
  assert(
    deepEqual(mapped.intents, imported.intents) && deepEqual(mapped.signals, imported.signals),
  );
  const mappedAudit = audit(mapped);
  assert(
    deepEqual(mappedAudit.slice(0, -1), audit(imported)) &&
      mappedAudit[mappedAudit.length - 1].kind === "DefinitionMigrated",
  );

  const reclaimed = await commit(trial, "claim");
  const fresh = delivery(reclaimed);
  assert(fresh.signal_id === old.signal_id && fresh.lease_owner === old.lease_owner);
  assert(fresh.status === "InFlight");
  assert(fresh.claim_generation === 1 && toBigInt(fresh.claimed_at_ns) >= toBigInt(old.lease_expires_at_ns));
  trial.env.FAULT_APPROVAL = canonical(stale);
  await refused("stale", "INVALID stale signal claim", reclaimed);
  trial.remember_approval(reclaimed, "recheck");
  const acked = await commit(trial, "ack");
  assert(delivery(acked).status === "Processed");
  assert(delivery(acked).processed_by === "worker");
  for (const table of Object.keys(mapped)) {
    if (table === "signals") continue;
    assert(
      deepEqual(mapped[table], reclaimed[table]) && deepEqual(reclaimed[table], acked[table]),
      table,
    );
  }
  assert(deepEqual(await commit(trial, "ack"), acked));
  await refused("retry-charge", `EARLY ${slow.next_attempt_at_ns}`, acked);

  // The due sibling must consume the original last retry. A fresh budget
  // would have left it Pending. Only the reviewed second attempt can replay.
  const dead = await commit(trial, "retry-ship");
  const [pending, failed] = intents(dead);
  assert(deepEqual(pending, intents(mapped)[0]));
  assert(failed.idempotency_key === due.idempotency_key);
  assert(failed.status === "DeadLetter" && failed.attempt === 2 && failed.retry_attempt === 1);
  const deadAudit = audit(dead);
  assert(
    deepEqual(deadAudit.slice(0, -1), mappedAudit) &&
      deadAudit[deadAudit.length - 1].kind === "ActivityDeadLettered",
  );
  assert(dead.signals.length === acked.signals.length + 1);
  assert(acked.signals.every((row) => dead.signals.some((s) => deepEqual(s, row))));
  const wakes = unpack(dead.signals).filter((s) => s.signal_name === "activity.dead_letter");
  assert(wakes.length === 1);
  const wake = wakes[0];
  assert(wake.signal_id === `intent:18:${due.idempotency_key}/2/11:dead_letter`);
  assert((parseJsonStrict(String(wake.payload_json)) as AnyRow).attempt === 2);
  await refused("replay", "STALE 1 2", dead);
  const replayed = await commit(trial, "retry-replay");
  assert(deepEqual(replayed.signals, dead.signals));
  const replayedAudit = audit(replayed);
  assert(
    deepEqual(replayedAudit.slice(0, -1), deadAudit) &&
      replayedAudit[replayedAudit.length - 1].kind === "DeadLetterReplayed",
  );
  const [pendingAfter, ready] = intents(replayed);
  assert(deepEqual(pendingAfter, intents(mapped)[0]));
  assert(ready.status === "Pending" && ready.attempt === 2 && ready.retry_attempt === 0);
  assert(ready.idempotency_key === due.idempotency_key);
  const review = parseJsonStrict(
    String(replayedAudit[replayedAudit.length - 1].detail),
  ) as AnyRow;
  assert(review.expected_attempt === 2 && review.evidence.reference === "ship-2");
  return {
    deadlines: [String(slow.next_attempt_at_ns), String(due.next_attempt_at_ns)],
    reviewed: Number(failed.attempt),
    generation: Number(fresh.claim_generation),
  };
}
