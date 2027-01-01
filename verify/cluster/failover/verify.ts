/** Saved-witness verification and mutation challenge suite for FL-37 failover rehearsal. */
import { toBigInt } from "../../verdicts/history-verdict.ts";
import { CHARGE, deepEqual, TICK } from "../cluster-harness.ts";
import {
  checkLease,
  checkLedger,
  checkOrder,
  checkProcesses,
  payment,
  timer,
} from "./assertions.ts";
import { assertEq, CASES, FailoverAssertionError, type FailoverCase, round3 } from "./types.ts";

/** Recheck the saved witness. Recovery here ends at a local double reopen. */
export function verify(
  caseName: FailoverCase,
  events: Array<Record<string, any>>,
): Record<string, any> {
  assertEq((CASES as readonly string[]).includes(caseName), "unknown case");
  assertEq(events[0].event === "local" && events[0].case === caseName, "local header");
  for (let i = 1; i < events.length; i++) {
    assertEq(toBigInt(events[i - 1].ns) <= toBigInt(events[i].ns), "event order");
  }
  checkOrder(caseName, events);
  checkProcesses(caseName, events);

  const snapshots: Record<string, Record<string, any>> = {};
  for (const e of events) {
    if ("journal" in e) snapshots[e.event] = e;
  }
  const replies = events
    .filter(
      (e) =>
        e.event === "reply" &&
        (e.result === "COMMIT" || String(e.result).startsWith("FOUND ")),
    )
    .map((e) => String(e.step));
  const requests = events.filter((e) => e.event === "request");
  const results = events.filter((e) => e.event === "result").map((e) => String(e.result));
  const finalEv = events[events.length - 1];
  const ledger = finalEv.ledger as Record<string, unknown[][]>;

  const journal = (name: string): Record<string, Array<Record<string, any>>> =>
    snapshots[name].journal;
  const elapsed = (startEv: Record<string, any>, endName: string): number =>
    round3(Number(toBigInt(snapshots[endName].ns) - toBigInt(startEv.ns)) / 1e6);
  const cut = (name: string, n = 0): Record<string, any> => {
    const step = events.filter((e) => e.event === name)[n];
    const exits = events.filter((e) => e.event === "exit" && e.pid === step.pid);
    assertEq(exits.length === 1 && exits[0].code === -9, "missing cut");
    return exits[0];
  };

  let times: Record<string, number>;
  if (caseName === "occurrence") {
    timer(journal("acknowledged timer"), false);
    assertEq(deepEqual(journal("rollback"), journal("acknowledged timer")), "lost schedule");
    timer(journal("reply lost"), true);
    assertEq(deepEqual(journal("reply lost"), journal("repeated tick")), "duplicate tick");
    timer(journal("first claim"), true, 1);
    assertEq(deepEqual(journal("aborted ack"), journal("first claim")), "partial ack");
    timer(journal("replacement claim"), true, 2);
    assertEq(deepEqual(journal("stale ack"), journal("replacement claim")), "stale ack");
    timer(journal("committed ack"), true, 2, true);
    assertEq(deepEqual(journal("drained"), journal("committed ack")), "lost ack");
    assertEq(requests.length === 0, "unexpected request");
    checkLedger(ledger);
    times = {
      rollback: elapsed(cut("fire"), "rollback"),
      committed: elapsed(cut("fire", 1), "reply lost"),
      ack: elapsed(cut("ack", 2), "committed ack"),
    };
  } else {
    payment(journal("expired"), "UnknownOutcome", 1);
    assertEq(deepEqual(journal("no automatic retry"), journal("expired")), "premature retry");
    assertEq(requests.length === 1, "missing request");
    const [request] = requests;
    const takeoverCase = caseName === "takeover";
    const n = takeoverCase ? 2 : 1;
    const tick = takeoverCase ? 225 : caseName === "kill" ? 111 : 223;
    checkLease(request.command, n, takeoverCase ? 225 : 110);
    checkLedger(ledger, tick, n, caseName === "lost");
    assertEq(request.tick === tick, "request tick");
    assertEq(
      (toBigInt(request.ns) < toBigInt(snapshots.expired.ns)) === (caseName === "kill"),
      "late send",
    );
    if (takeoverCase) {
      for (const [label, stamp] of [
        ["old claim", 100],
        ["last lease", 110],
      ] as const) {
        const intents = journal(label).intents;
        assertEq(intents.length === 1, "lease witness");
        checkLease(intents[0], 1, stamp);
      }
      assertEq(deepEqual(journal("failed final check"), journal("old claim")), "unconfirmed lease");
      for (const label of ["lease clock moved backwards", "activity lease expired"] as const) {
        assertEq(
          results.includes(`INVALID ${label}`) &&
            deepEqual(journal(label), journal("last lease")),
          label,
        );
      }
      assertEq(deepEqual(results.slice(-2), ["STALE 1 2", "CONFLICT"]), "stale writer");
      assertEq(
        replies.indexOf("negative") < replies.indexOf("lookup") &&
          replies.indexOf("lookup") < replies.indexOf("finish"),
        "reply order",
      );
      payment(journal("ambiguous settlement"), "Succeeded", 2);
      assertEq(
        deepEqual(journal("blocked resend"), journal("ambiguous settlement")),
        "resend changed settlement",
      );
      payment(journal("winner"), "Succeeded", 2, true);
      assertEq(deepEqual(journal("winner"), journal("stale decision refused")), "overwritten winner");
      times = { settlement: elapsed(cut("send", 3), "ambiguous settlement") };
    } else {
      assertEq(
        deepEqual(journal("before explicit review"), journal("expired")),
        "unreviewed settlement",
      );
      payment(journal("reviewed"), "Succeeded", 1);
      assertEq(deepEqual(journal("reviewed"), journal("no resend")), "review changed");
      times = { review: elapsed(cut("send"), "reviewed") };
    }
  }

  // Compare each observed cut, including the earlier immutable audit
  // prefix. Agreement at the end alone cannot rule out a lost write.
  let prefix: Array<Record<string, any>> = [];
  const live = new Map<number, Record<string, any>>();
  let seen = false;
  for (const e of events.slice(1)) {
    if ("clock" in e) {
      assertEq(!live.has(e.pid), "overlapping worker");
      live.set(e.pid, e);
    } else if (e.event === "exit") {
      assertEq(live.has(e.pid), "unknown process");
      live.delete(e.pid);
    } else if (e.event === "request") {
      assertEq(live.get(e.pid)?.event === "send" && !seen, "unauthorised request");
      assertEq(live.get(e.pid)?.owner === e.command.lease_owner, "request owner");
      seen = true;
    } else if ("journal" in e) {
      if (seen) {
        assertEq(deepEqual(e.ledger, ledger), "ledger changed");
      } else {
        checkLedger(e.ledger);
      }
      const log = e.journal.audit_log as Array<Record<string, any>>;
      assertEq(deepEqual(log.slice(0, prefix.length), prefix), "lost audit prefix");
      prefix = log;
    } else {
      assertEq((e.event === "result" || e.event === "reply") && live.has(e.pid), "unattributed result");
      if (e.event === "reply") {
        assertEq(e.step === live.get(e.pid)?.event, "wrong reply");
      }
    }
  }
  assertEq(live.size === 0, "unfinished process");
  assertEq(Object.values(times).every((v) => v >= 0), "negative duration");
  return {
    local_reopen_ms: times,
    requests: ledger.requests.length,
    effects: ledger.captures.length,
    receipts: ledger.replies.length,
  };
}

/** Break one observation at a time, requiring the intended rejection. */
export function challenge(
  caseName: FailoverCase,
  events: Array<Record<string, any>>,
): string[] {
  function corrupt(
    label: string,
    opts: {
      change?: (
        rows: Record<string, Record<string, Array<Record<string, any>>>>,
        ledger: Record<string, unknown[][]>,
      ) => void;
      substitute?: readonly [string, string];
      edit?: (altered: Array<Record<string, any>>) => void;
    },
  ): string {
    const altered = structuredClone(events);
    const rows: Record<string, Record<string, Array<Record<string, any>>>> = {};
    for (const e of altered) {
      if ("journal" in e) rows[e.event] = e.journal;
    }
    if (opts.edit) {
      opts.edit(altered);
    } else if (opts.substitute) {
      const [oldVal, newVal] = opts.substitute;
      for (const e of altered) {
        if (e.result === oldVal) e.result = newVal;
      }
    } else if (opts.change) {
      opts.change(rows, altered[altered.length - 1].ledger);
    }
    try {
      verify(caseName, altered);
    } catch (err) {
      if (err instanceof FailoverAssertionError) {
        if (err.message !== label) {
          throw new Error(`Expected refusal "${label}", got "${err.message}"`);
        }
        return label;
      }
      throw err;
    }
    throw new Error(`${caseName} accepted ${label}`);
  }

  if (caseName === "occurrence") {
    return [
      corrupt("schedule", { change: (r) => { r["acknowledged timer"].timers[0].cron_expr = "0 0 * * *"; } }),
      corrupt("signal lease", { change: (r) => { r["replacement claim"].signals[0].claimed_at_ns = TICK; } }),
      corrupt("firing audit", { change: (r) => { r["reply lost"].audit_log.at(-1)!.detail = "other"; } }),
      corrupt("ack timeline", { substitute: ["INVALID stale signal claim", "COMMIT"] }),
      corrupt("lost schedule", { change: (r) => { r.rollback.timers = []; } }),
      corrupt("deadline", { change: (r) => { r["reply lost"].timers[0].fire_at_ns = TICK; } }),
      corrupt("timer outbox count", { change: (r) => { r["reply lost"].signals = []; } }),
      corrupt("timer outbox count", { change: (r) => { r["reply lost"].signals.push(r["reply lost"].signals[0]); } }),
      corrupt("stale ack", { change: (r) => { r["stale ack"].signals[0].status = "Processed"; } }),
      corrupt("ack owner", { change: (r) => { r["committed ack"].signals[0].processed_by = "old"; } }),
    ];
  }
  if (caseName === "takeover") {
    const earlyLookup = (trace: Array<Record<string, any>>) => {
      const i = trace.findIndex((ev) => ev.event === "lookup");
      [trace[i - 1], trace[i]] = [trace[i], trace[i - 1]];
      [trace[i - 1].ns, trace[i].ns] = [trace[i].ns, trace[i - 1].ns];
    };
    const lostRenewal = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
      for (const name of ["last lease", "lease clock moved backwards", "activity lease expired"]) {
        rows[name].intents[0].updated_at_ns = 100;
      }
    };
    const lostPrefix = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
      for (const name of ["ambiguous settlement", "blocked resend"]) {
        rows[name].audit_log[0].detail = "changed";
      }
    };
    return [
      corrupt("overlapping operation", { edit: earlyLookup }),
      corrupt("boundary order", {
        edit: (t) => {
          const idx = t.findIndex((e) => e.event === "blocked resend");
          t.splice(idx, 1);
        },
      }),
      corrupt("lease witness", { change: lostRenewal }),
      corrupt("resend changed settlement", { change: (r) => { r["blocked resend"].intents = []; } }),
      corrupt("lookup timeline", { substitute: [`FOUND ${CHARGE} 2 42`, `FOUND ${CHARGE} 2 99`] }),
      corrupt("overwritten winner", { change: (r) => { r["stale decision refused"].workflows[0].state_json = "99"; } }),
      corrupt("lease clock moved backwards", { change: (r) => { r["lease clock moved backwards"].intents[0].updated_at_ns = 109; } }),
      corrupt("activity lease expired", { change: (r) => { r["activity lease expired"].intents[0].status = "Succeeded"; } }),
      corrupt("stable key", { change: (r) => { r["ambiguous settlement"].intents[0].idempotency_key = "other"; } }),
      corrupt("receipt", { change: (r) => { r["ambiguous settlement"].intents[0].output_json = "99"; } }),
      corrupt("audit", { change: (r) => { r.winner.audit_log.pop(); } }),
      corrupt("lost audit prefix", { change: lostPrefix }),
    ];
  }
  const reverseReview = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
    for (const name of ["reviewed", "no resend"]) {
      const auditRow = rows[name].audit_log[3];
      auditRow.detail = String(auditRow.detail).replace("confirmed_succeeded", "confirmed_not_executed");
    }
  };
  const checks = [corrupt("review decision", { change: reverseReview })];
  if (caseName === "receipt") {
    checks.push(corrupt("send timeline", { substitute: ["INVALID intent is not in flight", "COMMIT"] }));
  }
  return [
    ...checks,
    corrupt("premature retry", { change: (r) => { r["no automatic retry"].intents[0].status = "Pending"; } }),
    corrupt("requests", { change: (_, l) => { l.requests.push(l.requests[0]); } }),
    corrupt("captures", { change: (_, l) => { l.captures.push(l.captures[0]); } }),
    corrupt("replies", { change: (_, l) => { l.replies.push([42]); } }),
  ];
}
