/** Result, child and recovery scenarios for the isolated durability writer. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { join } from "node:path";

import { toBigInt } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  deepEqual,
  sleep,
  timeNs,
} from "../upgrades/test-journal-upgrade.ts";
import {
  commit,
  Gateway,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export const CHILD_KEY = "5:child/1/0/6:charge";

export type BoundaryCaseFn = (
  trial: TrialLike,
  unpack: UnpackFn,
  caseValue: string | number,
) => Promise<void>;

export async function short_claim(
  trial: TrialLike,
  key: string,
  unpack: UnpackFn,
): Promise<AnyRow> {
  trial.env.FAULT_KEY = key;
  trial.env.FAULT_SHORT = "yes";
  const state = await commit(trial, "reserve");
  const matched = unpack(state.intents).filter((r) => r.idempotency_key === key);
  assert(matched.length === 1);
  const claimed = matched[0];
  assert(claimed.status === "InFlight" && claimed.attempt === 1);
  assert(toBigInt(claimed.lease_expires_at_ns) > timeNs());
  return claimed;
}

export async function expire(claimed: AnyRow): Promise<void> {
  const waitSec = Number(toBigInt(claimed.lease_expires_at_ns) - timeNs()) / 1e9;
  assert(waitSec < 5, String(waitSec));
  await sleep((Math.max(0, waitSec) + 0.05) * 1000);
}

export function limit_result(trial: TrialLike): void {
  // A permanent 256-byte output limit belongs to this deployment fixture.
  if (trial.url) {
    trial.psql(
      "ALTER TABLE intents ADD CONSTRAINT result_limit CHECK(octet_length(output_json)<=256)",
    );
  } else {
    const db = new Database(join(trial.folder, "journal.db"), { safeIntegers: true });
    try {
      db.exec(`CREATE TRIGGER result_limit BEFORE UPDATE ON intents
        WHEN length(CAST(NEW.output_json AS BLOB)) > 256
        BEGIN SELECT RAISE(ABORT, 'result_limit'); END;`);
    } finally {
      db.close();
    }
  }
}

export async function completion(
  trial: TrialLike,
  unpack: UnpackFn,
  caseValue: string | number,
): Promise<void> {
  await commit(trial, "create");
  await commit(trial, "original");
  limit_result(trial);
  const gateway = new Gateway(trial.folder);
  const key = "5:batch/1/0/6:charge";
  const claimed = await short_claim(trial, key, unpack);
  assert(gateway.reserve("run", claimed) === "send");
  assert(gateway.capture(claimed, 0) === 42);
  const size = typeof caseValue === "number" ? caseValue : 2;
  trial.env.FAULT_OUTPUT = size === 2 ? "42" : `"42${"X".repeat(size - 4)}"`;
  assert(Buffer.byteLength(trial.env.FAULT_OUTPUT, "utf8") === size);

  if (caseValue === "delayed") {
    await expire(claimed);
    const [result, recovered] = await Promise.all([
      trial.kill("result"),
      trial.kill("recover"),
    ]);
    assert(
      result === "INVALID intent is not in flight" || result === "INVALID activity lease expired",
      result,
    );
    assert(recovered === "COMMIT");
    // A PG reaper may skip the row while the late writer holds its lock.
    // Once both return, exactly one more sweep must settle the disposition.
    const before = await trial.reopen_twice("raced");
    const activities = before.intents.filter((r) => r.idempotency_key === key);
    assert(activities.length === 1);
    const activity = activities[0];
    if (activity.status === "InFlight") {
      assert(Boolean(trial.url) && before.signals.length === 0);
      await commit(trial, "recover");
    } else {
      assert(activity.status === "UnknownOutcome");
    }
  } else if (caseValue === "lost") {
    await trial.hold("result", async (marker) => {
      assert(marker === "COMMIT");
      assert(timeNs() < toBigInt(claimed.lease_expires_at_ns));
      await expire(claimed);
      await commit(trial, "recover");
    });
  } else if (caseValue === 257) {
    const marker = await trial.kill("result");
    assert(trial.url ? marker.includes("result_limit") : marker === "BACKEND Error.Constraint", marker);
    const reopenedIntents = unpack((await trial.reopen_twice(String(caseValue))).intents);
    assert(reopenedIntents.some((row) => deepEqual(row, claimed)));
    await expire(claimed);
    await commit(trial, "recover");
  } else {
    await commit(trial, "result");
  }

  const final = await trial.reopen_twice(String(caseValue));
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await commit(trial, "recover"), final));
  const matched = unpack(final.intents).filter((i) => i.idempotency_key === key);
  assert(matched.length === 1);
  const intent = matched[0];
  const parked = caseValue === "delayed" || caseValue === 257;
  assert(intent.attempt === 1 && intent.status === (parked ? "UnknownOutcome" : "Succeeded"));
  assert(intent.output_json === (parked ? "" : trial.env.FAULT_OUTPUT));
  assert(final.signals.length === 1);
  const signal = final.signals[0];
  assert(signal.signal_name === (parked ? "activity.unknown_outcome" : "activity.succeeded"));
  assert(
    deepEqual(
      final.audit_log.filter((a) => a.idempotency_key === key).map((a) => a.kind),
      [parked ? "LeaseRecovered" : "ActivityCompleted"],
    ),
  );
  assert(deepEqual(gateway.inspect("requests"), [["shop", "order-1-part-1", 0]]));
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1-part-1", 0, 12, 42]]));
  assert(deepEqual(gateway.inspect("replies"), [[42]]));
}

export async function children(
  trial: TrialLike,
  unpack: UnpackFn,
  caseValue: string | number,
): Promise<void> {
  await commit(trial, "create");
  await commit(trial, "join");
  const submissions = (
    await Promise.all([trial.kill("child"), trial.kill("child")])
  ).sort();
  assert(deepEqual(submissions, ["COMMIT", "DUPLICATE"]), JSON.stringify(submissions));
  const rows = await trial.reopen_twice("child");
  assert(rows.workflows.length === 2 && rows.audit_log.length === 2);
  if (caseValue === "conflicts") {
    const before = await commit(trial, "second-join");
    for (const step of ["changed", "other", "elsewhere", "wrong-join", "stranger"]) {
      const reason = await trial.kill(step);
      assert(reason.startsWith("INVALID ") || reason === "EXISTS", `${step}: ${reason}`);
      assert(deepEqual(before, await trial.reopen_twice(step)));
    }
  }
  await commit(trial, "schedule-child");
  const gateway = new Gateway(trial.folder);
  const intent = await short_claim(trial, CHILD_KEY, unpack);
  assert(gateway.reserve("child", intent) === "send");
  if (caseValue === "late") {
    await expire(intent);
    const parked = await commit(trial, "recover");
    assert(parked.intents[0].status === "UnknownOutcome");
    assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
    assert((await trial.kill("child-done")) === "INVALID child has no confirmed receipt");
    assert((await trial.kill("consume")) === "EMPTY");
    assert(gateway.capture(intent, 0, true) === null);
    assert((await trial.kill("result")) === "INVALID intent is not in flight");
    assert(deepEqual(await trial.reopen_twice("late"), parked));
    assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1-part-1", 0, 12, 42]]));
    await commit(trial, "review");
  } else {
    assert(gateway.capture(intent, 0) === 42);
    await commit(trial, "result");
  }
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  // No parent runs until after a separate child process exits and both
  // journals are reopened. Each report commits once before any consumption.
  const order =
    caseValue === "report-first" ? (["report", "child-done"] as const) : (["child-done", "report"] as const);
  let consumed: StateRows = {};
  for (let index = 0; index < order.length; index++) {
    const step = order[index];
    const written = await commit(trial, step);
    assert(deepEqual(await commit(trial, step), written));
    assert(
      deepEqual(
        written.signals
          .filter((s) => s.workflow_id === "batch" && s.status !== "Processed")
          .map((s) => s.status),
        ["Pending"],
      ),
    );
    consumed = await commit(trial, "consume");
    assert(deepEqual(await commit(trial, step), consumed));
    assert((await trial.kill("consume")) === "EMPTY");
    const parents = unpack(consumed.workflows).filter((w) => w.workflow_id === "batch");
    assert(parents.length === 1);
    const parent = parents[0];
    assert(parent.revision === index + 1);
    assert(parent.state_json === (index ? "3" : step === "child-done" ? "1" : "2"));
    const final = consumed.intents.filter((i) => i.workflow_id === "batch");
    assert(deepEqual(final.map((i) => i.idempotency_key), index ? ["5:batch/2/0/5:final"] : []));
  }
  const barriers = unpack(consumed.barriers).filter((b) => b.barrier_id === "join");
  assert(barriers.length === 1);
  const barrier = barriers[0];
  assert(barrier.succeeded === 1 && barrier.total === 1 && barrier.revision === 1);
  assert(consumed.barrier_children.length === 1);
  assert(deepEqual(consumed.signals.filter((s) => s.workflow_id === "batch").map((s) => s.status), ["Processed", "Processed"]));
  assert(gateway.inspect("requests").length === 1 && gateway.inspect("captures").length === 1);
}

export function cases(): Array<readonly [BoundaryCaseFn, string | number]> {
  const out: Array<readonly [BoundaryCaseFn, string | number]> = [];
  for (const item of [255, 256, 257, "delayed", "lost"] as const) {
    out.push([completion, item]);
  }
  for (const item of ["report-first", "completion-first", "late", "conflicts"] as const) {
    out.push([children, item]);
  }
  return out;
}
