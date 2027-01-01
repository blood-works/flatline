/** Journal, ledger, process timeline, and ordering assertions for FL-37 failover traces. */
import { parseJsonStrict, toBigInt } from "../../verdicts/history-verdict.ts";
import { CHARGE, deepEqual, TICK } from "../cluster-harness.ts";
import { assertEq, type FailoverCase } from "./types.ts";

export function checkLedger(
  ledger: Record<string, unknown[][]>,
  tick: number | null = null,
  attempt = 1,
  lost = false,
): void {
  const identity = ["shop", "order-1"];
  assertEq(
    deepEqual(ledger.requests, tick === null ? [] : [[...identity, tick]]),
    "requests",
  );
  assertEq(
    deepEqual(ledger.captures, tick === null ? [] : [[...identity, tick, 12, 42]]),
    "captures",
  );
  assertEq(
    deepEqual(ledger.replies, tick === null || lost ? [] : [[42]]),
    "replies",
  );
  assertEq(
    deepEqual(
      ledger.reviews,
      tick === null ? [] : [[...identity, "batch", CHARGE, attempt, "send"]],
    ),
    "reservation",
  );
}

export function checkIntent(row: Record<string, any>, status: string, attempt: number): void {
  assertEq(
    deepEqual(
      [row.workflow_id, row.workflow_revision, row.cmd_index, row.activity_name, row.idempotency_key],
      ["batch", 1, 0, "charge", CHARGE],
    ),
    "stable key",
  );
  assertEq(row.payload_json === '{"scope":"shop","operation":"order-1","amount":12}', "payload");
  assertEq(deepEqual([row.status, row.attempt, row.retry_attempt], [status, attempt, 0]), "disposition");
  assertEq(row.output_json === (status === "Succeeded" ? "42" : ""), "receipt");
  if (status !== "InFlight") {
    assertEq(deepEqual([row.lease_owner, row.lease_expires_at_ns], ["", 0]), "lease");
  }
}

export function checkLease(row: Record<string, any>, attempt: number, stamp: number): void {
  checkIntent(row, "InFlight", attempt);
  const owner = attempt === 1 ? "old" : "new";
  assertEq(
    deepEqual(
      [row.lease_owner, row.updated_at_ns, row.lease_expires_at_ns],
      [owner, stamp, stamp + 100],
    ),
    "lease witness",
  );
}

function auditCheck(rows: Record<string, Array<Record<string, any>>>, kinds: string[]): void {
  assertEq(
    deepEqual(
      rows.audit_log.map((a) => [a.seq, a.workflow_id, a.kind]),
      kinds.map((k, i) => [i + 1, "batch", k]),
    ),
    "audit",
  );
}

export function payment(
  rows: Record<string, Array<Record<string, any>>>,
  status: string,
  attempt: number,
  finished = false,
): void {
  assertEq(rows.workflows.length === 1, "decision");
  const [env] = rows.workflows;
  assertEq(
    deepEqual(
      [env.workflow_id, env.dedupe_key, env.revision, env.state_json],
      ["batch", "order-1", finished ? 2 : 1, finished ? "42" : "1"],
    ),
    "decision",
  );
  assertEq(rows.intents.length === 1, "stable key");
  const [row] = rows.intents;
  checkIntent(row, status, attempt);
  const kinds = ["Initialized", "TransitionAccepted", "LeaseRecovered"];
  const notices: Array<[string, number, string]> = [["unknown_outcome", 1, ""]];
  if (status === "Succeeded") {
    kinds.push("ActivityReconciled");
    const review = JSON.parse(rows.audit_log[3].detail);
    const reference = attempt === 2 ? "sender-retired" : "shop/order-1/42";
    const outcome = attempt === 2 ? "confirmed_not_executed" : "confirmed_succeeded";
    assertEq(review.expected_attempt === 1 && review.outcome === outcome, "review decision");
    assertEq(
      deepEqual(review.evidence, {
        actor: "fixture-reviewer",
        reference,
        late_effect_excluded: attempt === 2,
      }),
      "review",
    );
    if (attempt === 2) {
      kinds.push("ActivityCompleted");
    }
    notices.push(["succeeded", attempt, "42"]);
  }
  if (finished) {
    kinds.push("TransitionAccepted");
  }
  auditCheck(rows, kinds);
  assertEq(rows.signals.length === notices.length, "notification count");
  for (const [tag, n, output] of notices) {
    const matching = rows.signals.filter((s) => s.signal_name === `activity.${tag}`);
    assertEq(matching.length === 1, "notification");
    const [sig] = matching;
    assertEq(
      deepEqual(
        [sig.workflow_id, sig.signal_id, sig.status],
        ["batch", `intent:20:${CHARGE}/${n}/${tag.length}:${tag}`, "Pending"],
      ),
      "notification",
    );
    const body = parseJsonStrict(sig.payload_json) as Record<string, any>;
    checkIntent(body, output ? "Succeeded" : "UnknownOutcome", n);
    assertEq(toBigInt(body.updated_at_ns) === toBigInt(sig.created_at_ns), "notification time");
  }
}

export function timer(
  rows: Record<string, Array<Record<string, any>>>,
  fired: boolean,
  generation = 0,
  processed = false,
): void {
  assertEq(rows.timers.length === 1, "schedule");
  const [item] = rows.timers;
  assertEq(
    deepEqual(
      [item.kind, item.cron_expr, item.cron_missed_policy, item.event_name, item.payload_json],
      ["Cron", "* * * * *", "CatchUp", "wake", ""],
    ),
    "schedule",
  );
  assertEq(
    deepEqual(
      [item.timer_id, item.workflow_id, item.status, item.fire_at_ns],
      ["cron", "batch", "Scheduled", TICK * (fired ? 2 : 1)],
    ),
    "deadline",
  );
  assertEq(rows.signals.length === (fired ? 1 : 0), "timer outbox count");
  auditCheck(rows, fired ? ["Initialized", "TimerFired"] : ["Initialized"]);
  if (fired) {
    const firing = rows.audit_log[rows.audit_log.length - 1];
    assertEq(
      deepEqual([firing.at_ns, firing.event_name, firing.detail], [TICK, "wake", `cron@${TICK}`]),
      "firing audit",
    );
    const [sig] = rows.signals;
    assertEq(
      deepEqual(
        [sig.workflow_id, sig.signal_id, sig.signal_name, sig.created_at_ns],
        ["batch", `timer:4:cron/${TICK}`, "wake", TICK],
      ),
      "occurrence",
    );
    const status = processed ? "Processed" : generation ? "InFlight" : "Pending";
    assertEq(deepEqual([sig.status, sig.claim_generation], [status, generation]), "acknowledgement");
    const claimed = [0, TICK, TICK + 101][generation];
    const expires = generation && !processed ? claimed + 100 : 0;
    assertEq(
      deepEqual(
        [sig.claimed_at_ns, sig.lease_expires_at_ns, sig.processed_at_ns],
        [claimed, expires, processed ? TICK + 103 : 0],
      ),
      "signal lease",
    );
    if (processed) {
      assertEq(sig.processed_by === "new", "ack owner");
    } else if (generation) {
      assertEq(sig.lease_owner === (generation === 1 ? "old" : "new"), "claim owner");
    }
  }
}

/** A per-PID transcript alone cannot prove the ordering of two owners. */
export function checkOrder(caseName: FailoverCase, events: Array<Record<string, any>>): void {
  const parkSteps = ["recover", "expired", "claim", "recover", "no automatic retry"];
  let expected: string[];
  if (caseName === "occurrence") {
    expected = [
      "create",
      "schedule",
      "acknowledged timer",
      "fire",
      "rollback",
      "fire",
      "reply lost",
      "fire",
      "repeated tick",
      "receive",
      "first claim",
      "ack",
      "aborted ack",
      "receive",
      "replacement claim",
      "ack",
      "stale ack",
      "ack",
      "committed ack",
      "receive",
      "drained",
    ];
  } else if (caseName === "takeover") {
    expected = [
      "create",
      "start",
      "claim",
      "old claim",
      "send",
      "failed final check",
      "heartbeat",
      "last lease",
      "cached",
      "send",
      "lease clock moved backwards",
      "send",
      "activity lease expired",
      ...parkSteps,
      "negative",
      "claim",
      "send",
      "request",
      "lookup",
      "ambiguous settlement",
      "claim",
      "blocked resend",
      "finish",
      "winner",
      "stale decision refused",
    ];
  } else {
    const send = caseName === "kill" ? ["request", ...parkSteps] : [...parkSteps, "request"];
    expected = [
      "create",
      "start",
      "claim",
      "send",
      ...send,
      "before explicit review",
      "review",
      "reviewed",
      "claim",
      "no resend",
    ];
  }
  const order = events
    .slice(1)
    .filter((e) => e.event !== "exit" && e.event !== "result" && e.event !== "reply")
    .map((e) => e.event);
  assertEq(deepEqual(order, expected), "boundary order");

  // Only the cached reader and the late sender can remain suspended.
  // All synchronous steps must exit before the next step or observation.
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!("clock" in e)) continue;
    const stream: number[] = [];
    for (let j = 0; j < events.length; j++) {
      if (events[j].pid === e.pid) stream.push(j);
    }
    if (e.event === "cached") {
      assertEq(
        deepEqual(stream, [i, i + 1, events.length - 4, events.length - 3, events.length - 2]),
        "cached return",
      );
    } else if (e.event === "send" && (caseName === "receipt" || caseName === "lost")) {
      const reqIdx = events.findIndex((item) => item.event === "request");
      const tail = Array.from({ length: stream.length - 2 }, (_, k) => reqIdx + k);
      assertEq(deepEqual(stream, [i, i + 1, ...tail]), "late return");
    } else {
      const contiguous = Array.from({ length: stream.length }, (_, k) => i + k);
      assertEq(deepEqual(stream, contiguous), "overlapping operation");
    }
  }
}

/** Bind private markers, delivered replies and lost replies to their sender. */
export function checkProcesses(caseName: FailoverCase, events: Array<Record<string, any>>): void {
  const workers = events.filter((e) => "clock" in e);
  assertEq(new Set(workers.map((w) => w.pid)).size === workers.length, "ambiguous PID");
  const observed: Record<string, Array<[number, string, string[], number]>> = {};
  for (const worker of workers) {
    const name: string = worker.event;
    const stream = events.filter((e) => e.pid === worker.pid);
    const markers = stream.filter((e) => e.event === "result").map((e) => String(e.result));
    const replies = stream.filter((e) => e.event === "reply").map((e) => String(e.result));
    assertEq(markers.length > 0 && stream[stream.length - 1].event === "exit", "incomplete operation");
    const code: number = stream[stream.length - 1].code;
    assertEq(
      (code === 0 || code === -9) &&
        deepEqual(replies, code === 0 ? [markers[markers.length - 1]] : []),
      "reply mismatch",
    );
    if (markers[0].startsWith("BACKEND ")) {
      assertEq(
        events[0].store === "pg"
          ? markers[0].includes("fault-probe")
          : markers[0] === "BACKEND Error.Constraint",
        "wrong fault",
      );
      markers[0] = "ABORT";
    }
    if (!observed[name]) observed[name] = [];
    observed[name].push([worker.clock, worker.owner, markers, code]);
  }

  function expectSteps(name: string, steps: Array<[number, string, string[], number]>): void {
    const actual = observed[name] ?? [];
    delete observed[name];
    assertEq(deepEqual(actual, steps), `${name} timeline`);
  }

  expectSteps("create", [[100, "old", ["COMMIT"], 0]]);
  if (caseName === "occurrence") {
    expectSteps("schedule", [[100, "old", ["COMMIT"], 0]]);
    expectSteps("fire", [
      [TICK, "old", ["ABORT"], -9],
      [TICK, "old", ["FIRED 1"], -9],
      [TICK, "new", ["FIRED 0"], 0],
    ]);
    expectSteps("receive", [
      [TICK, "old", ["CLAIMED 1"], 0],
      [TICK + 101, "new", ["CLAIMED 1"], 0],
      [TICK + 204, "new", ["CLAIMED 0"], 0],
    ]);
    expectSteps("ack", [
      [TICK + 1, "old", ["ABORT"], -9],
      [TICK + 102, "old", ["INVALID stale signal claim"], 0],
      [TICK + 103, "new", ["COMMIT"], -9],
    ]);
  } else {
    expectSteps("start", [[100, "old", ["COMMIT"], 0]]);
    expectSteps("recover", [
      [220, "new", ["COMMIT"], 0],
      [222, "new", ["COMMIT"], 0],
    ]);
    const claims: Array<[number, string, string[], number]> = [
      [100, "old", ["COMMIT"], 0],
      [221, "new", ["NOT-CLAIMABLE"], 0],
    ];
    if (caseName === "takeover") {
      expectSteps("heartbeat", [[110, "old", ["COMMIT"], 0]]);
      expectSteps("cached", [[111, "old", ["CACHED 1 1 old", "STALE 1 2", "CONFLICT"], -9]]);
      expectSteps("send", [
        [101, "old", ["ABORT"], -9],
        [109, "old", ["INVALID lease clock moved backwards"], 0],
        [211, "old", ["INVALID activity lease expired"], 0],
        [225, "new", ["READY", "COMMIT"], -9],
      ]);
      expectSteps("negative", [[223, "reviewer", ["COMMIT"], 0]]);
      expectSteps("lookup", [[226, "new", [`FOUND ${CHARGE} 2 42`], 0]]);
      expectSteps("finish", [[227, "new", ["COMMIT"], 0]]);
      claims.push([224, "new", ["COMMIT"], 0], [226, "new", ["NOT-CLAIMABLE"], 0]);
    } else {
      const lateMarkers = caseName === "receipt" ? ["INVALID intent is not in flight"] : [];
      expectSteps("send", [[110, "old", ["READY", ...lateMarkers], -9]]);
      expectSteps("review", [[224, "reviewer", ["COMMIT"], 0]]);
      claims.push([225, "new", ["NOT-CLAIMABLE"], 0]);
    }
    expectSteps("claim", claims);
  }
  assertEq(Object.keys(observed).length === 0, "extra operation");

  if (caseName !== "occurrence") {
    const reqs = events.filter((e) => e.event === "request");
    assertEq(reqs.length === 1, "request before authority");
    const [request] = reqs;
    const sender = events.filter((e) => e.pid === request.pid);
    assertEq(sender[1]?.result === "READY" && sender[2] === request, "request before authority");
    const revs = workers.filter((w) => w.event === "negative" || w.event === "review");
    assertEq(revs.length === 1, "early review");
    const [review] = revs;
    const parkedEvs = events.filter((e) => e.event === "no automatic retry");
    assertEq(parkedEvs.length === 1, "early review");
    const [parkedEv] = parkedEvs;
    assertEq(toBigInt(parkedEv.ns) < toBigInt(review.ns), "early review");
    if (caseName === "takeover") {
      assertEq(toBigInt(review.ns) < toBigInt(sender[0].ns), "early retry");
    } else {
      assertEq(toBigInt(sender[sender.length - 1].ns) < toBigInt(review.ns), "review before exit");
    }
  }
}
