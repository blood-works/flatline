/** Provider evidence and failure boundaries for the recovery order fixture. */
import { Database } from "bun:sqlite";
import assert from "node:assert";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual } from "../upgrades/test-journal-upgrade.ts";
import { expire } from "./fault_boundaries.ts";
import {
  commit,
  Gateway,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export function order(rows: StateRows): AnyRow {
  assert(rows.workflows.length === 1);
  return parseJsonStrict(String(rows.workflows[0].state_json)) as AnyRow;
}

export async function inject(
  trial: TrialLike,
  step: string,
  stops: readonly number[],
): Promise<void> {
  for (const ordinal of stops) {
    const before = trial.state(ordinal);
    const marker = await trial.kill(step);
    assert(
      trial.url ? marker.includes("fault-probe") : marker === "BACKEND Error.Constraint",
      `${step}: ${marker}`,
    );
    assert(deepEqual(await trial.reopen_twice(step), before));
  }
  trial.state(0);
}

export async function compensate(
  trial: TrialLike,
  unpack: UnpackFn,
  caseName: string,
  legacy: string | null = null,
): Promise<void> {
  const gateway = new Gateway(trial.folder);
  const candidate = trial.binary;
  if (legacy) trial.binary = legacy;
  await commit(trial, "saga-new");
  await commit(trial, "saga-start");
  if (!legacy) trial.setup();

  function find(name: string): AnyRow {
    const matched = unpack(trial.state().intents).filter((i) => i.activity_name === name);
    assert(matched.length === 1);
    return matched[0];
  }

  async function perform(
    name: string,
    receipt: number,
    reverses: string | null = null,
    uncertain = false,
    refused = false,
  ): Promise<StateRows> {
    const item = find(name);
    const revision = item.workflow_revision;
    assert(item.idempotency_key === `5:batch/${revision}/0/${name.length}:${name}`);
    assert(item.status === "Pending" && item.attempt === 0);
    trial.env.FAULT_KEY = String(item.idempotency_key);
    trial.env.FAULT_OUTPUT = String(receipt);
    trial.env.FAULT_REFERENCE = `shop/${name}/${receipt}`;
    if (uncertain && name === "refund") {
      trial.env.FAULT_SHORT = "yes";
      await commit(trial, "reserve");
      delete trial.env.FAULT_SHORT;
    } else {
      await commit(trial, "saga-claim");
    }
    const claimed = find(name);
    assert(claimed.attempt === 1 && claimed.status === "InFlight");
    const payload = parseJsonStrict(String(claimed.payload_json)) as AnyRow;
    assert(payload.operation === name);
    if (reverses) {
      const original = find(reverses);
      assert(payload.reverses === reverses && original.status === "Succeeded");
      assert(String(payload.receipt) === original.output_json);
    }
    assert(gateway.reserve("order", claimed) === "send");
    if (refused) {
      const db = new Database(gateway.provider, { safeIntegers: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        db.query("INSERT INTO requests VALUES (?,?,?)").run("shop", name, receipt);
      } finally {
        db.close();
      }
      await commit(trial, "decline");
    } else if (uncertain) {
      if (name === "refund") {
        assert(gateway.capture(claimed, receipt) === receipt);
        // Interrupt a reversal write twice, then lose the worker before
        // it can report the outcome. The receipt dies with this worker.
        await inject(trial, "result", [1, 2]);
        await expire(claimed);
        await commit(trial, "recover");
      } else {
        assert(gateway.capture(claimed, receipt, true) === null);
        await commit(trial, "park");
      }
      const parked = await trial.reopen_twice("parked");
      assert(find(name).status === "UnknownOutcome");
      assert((await trial.kill("saga-receipt")) === "INVALID no definitive disposition");
      assert((await trial.kill("saga-claim")) === "NOT-CLAIMABLE");
      assert(deepEqual(await commit(trial, "recover"), parked));
      const captures = gateway.inspect("captures");
      assert(deepEqual(captures[captures.length - 1], ["shop", name, receipt, 12, receipt]));
      await commit(trial, "review");
    } else {
      assert(gateway.capture(claimed, receipt) === receipt);
      await commit(trial, "result");
    }
    const settled = find(name);
    assert(settled.attempt === 1);
    assert(settled.status === (refused ? "Failed" : "Succeeded"));
    assert(refused || settled.output_json === String(receipt));
    return await commit(trial, "saga-receipt");
  }

  const reserved = await perform("reserve", 42, null, caseName === "success");
  assert(order(reserved).stage === "reserved");
  assert(deepEqual(order(reserved).tracker.completed_steps, ["reserve"]));
  if (caseName === "one-step") {
    await inject(trial, "saga-reject", [1, 2]);
    const rejected = await commit(trial, "saga-reject");
    assert(order(rejected).tracker.failure_reason === "inspection failed");
    assert(deepEqual((await commit(trial, "saga-reject")).intents, rejected.intents));
    const final = await perform("release", 43, "reserve", true);
    assert(order(final).stage === "reversed");
    assert(deepEqual(order(final).tracker.compensated_steps, ["reserve"]));
    assert(deepEqual((await commit(trial, "saga-receipt")).intents, final.intents));
    assert(
      deepEqual(gateway.inspect("requests"), [
        ["shop", "reserve", 42],
        ["shop", "release", 43],
      ]),
    );
    assert(
      deepEqual(gateway.inspect("captures"), [
        ["shop", "reserve", 42, 12, 42],
        ["shop", "release", 43, 12, 43],
      ]),
    );
    assert(deepEqual(gateway.inspect("replies"), [[42]]));
    return;
  }
  if (caseName === "success") {
    // The first failed transaction and the restarted attempt both roll
    // back. Neither can be interpreted as the business rejection.
    await inject(trial, "saga-advance", [1, 2, 3]);
    assert(deepEqual(order(trial.state()), order(reserved)));
    assert(trial.state().intents.length === 1);
  }
  const advance = await commit(trial, "saga-advance");
  assert(order(advance).stage === "charging");
  // Replay a lost successful scheduling reply on a replacement worker.
  const retry = await commit(trial, "saga-advance");
  assert(deepEqual(advance.intents, retry.intents) && deepEqual(order(advance), order(retry)));
  assert(retry.intents.length === 2);
  const charged = await perform("charge", 43);
  assert(deepEqual(order(charged).tracker.completed_steps, ["reserve", "charge"]));
  let final: StateRows;
  let expected: string[];
  if (caseName === "success") {
    final = await commit(trial, "saga-accept");
    assert(order(final).stage === "delivered");
    assert(order(final).tracker.failure_reason === "");
    assert(final.intents.length === 2);
    expected = ["reserve", "charge"];
  } else {
    if (!legacy) {
      await inject(trial, "saga-reject", [1, 2]);
      assert(deepEqual(order(trial.state()), order(charged)));
    }
    const rejected = await commit(trial, "saga-reject");
    assert(order(rejected).stage === "refunding");
    assert(order(rejected).tracker.failure_reason === "inspection failed");
    const repeat = await commit(trial, "saga-reject");
    assert(deepEqual(repeat.intents, rejected.intents) && deepEqual(order(repeat), order(rejected)));
    const refunded = await perform(
      "refund",
      44,
      "charge",
      caseName === "uncertain",
      caseName === "failed",
    );
    assert(order(refunded).tracker.failure_reason === "inspection failed");
    if (caseName === "failed") {
      final = refunded;
      const tracker = order(final).tracker;
      assert(order(final).stage === "review" && tracker.escalation_reason === "refund declined");
      assert(deepEqual(tracker.completed_steps, ["reserve"]) && deepEqual(tracker.compensated_steps, []));
      assert(find("refund").error_detail === "refund declined");
      assert((await trial.kill("saga-claim")) === "NOT-CLAIMABLE");
      assert(final.intents.length === 3);
      expected = ["reserve", "charge"];
    } else {
      assert(order(refunded).stage === "releasing");
      assert(deepEqual(order(refunded).tracker.compensated_steps, ["charge"]));
      if (legacy) {
        trial.binary = candidate;
        trial.env.FAULT_UPGRADE = "isolated";
        trial.read();
        delete trial.env.FAULT_UPGRADE;
        const old = await trial.reopen_twice("upgrade");
        assert(deepEqual(order(old), order(refunded)));
        assert(old.workflows[0].definition_version === 0);
        const mapped = await commit(trial, "migrate");
        assert(deepEqual(order(mapped), order(old)) && deepEqual(mapped.intents, old.intents));
      }
      const again = await commit(trial, "saga-receipt");
      assert(deepEqual(order(again), order(refunded)));
      assert((await trial.kill("saga-claim")) === "NOT-CLAIMABLE");
      final = await perform("release", 45, "reserve");
      assert(order(final).stage === "reversed");
      assert(deepEqual(order(final).tracker.compensated_steps, ["charge", "reserve"]));
      assert(order(final).tracker.failure_reason === "inspection failed");
      expected = ["reserve", "charge", "refund", "release"];
    }
  }
  assert(deepEqual(await trial.reopen_twice("end"), final));
  assert(deepEqual(gateway.inspect("captures").map((r) => r[1]), expected));
  assert(
    deepEqual(
      gateway.inspect("requests").map((r) => r[1]),
      caseName === "failed" ? [...expected, "refund"] : expected,
    ),
  );
  assert(
    deepEqual(
      gateway.inspect("reviews").map((r) => r[r.length - 1]),
      Array(final.intents.length).fill("send"),
    ),
  );
}
