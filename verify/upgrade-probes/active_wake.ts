#!/usr/bin/env bun
/** FL-07, C004 and C006. Deliver old events with fulfilment already claimed. */
import assert from "node:assert";
import { resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import { expire } from "../faults/fault_boundaries.ts";
import { commit, type StateRows, type TrialLike } from "../faults/fault_operations.ts";
import { release, withPrepared } from "../faults/fault_race.ts";
import { build, Trial, unpack } from "../faults/fault_transactions.ts";
import {
  type AnyRow,
  deepEqual,
  timeNs,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export async function exercise(trial: TrialLike, stop: boolean): Promise<Record<string, unknown>> {
  await commit(trial, "create");
  await withPrepared(trial, "race-enter", {}, async (entering) => {
    await release(entering, "COMMIT");
  });
  await commit(trial, "race-payment");
  await commit(trial, "race-timeout");
  await commit(trial, "race-claim");
  const claims = await commit(trial, "race-claim");
  const events: Record<string, AnyRow> = {};
  for (const r of unpack(claims.signals)) events[String(r.signal_name)] = r;
  assert(deepEqual(Object.keys(events).sort(), ["payment", "timeout"]));
  assert(Object.values(events).every((s) => s.status === "InFlight"));
  await withPrepared(
    trial,
    "race-decide",
    { RACE_SIGNAL: canonical(events.payment) },
    async (deciding) => {
      await release(deciding, "COMMIT");
    },
  );
  const winner = await trial.reopen_twice("winner");
  const wfs = unpack(winner.workflows);
  const cmds = unpack(winner.intents);
  assert(wfs.length === 1 && cmds.length === 1);
  const wf = wfs[0];
  const command = cmds[0];
  assert(wf.revision === 2 && (parseJsonStrict(String(wf.state_json)) as AnyRow).winner === "payment");
  assert(command.activity_name === "fulfill" && command.status === "Pending");
  const key = String(command.idempotency_key);
  trial.env.FAULT_KEY = key;
  trial.env.RACE_SIGNAL = canonical(events.timeout);
  if (stop) trial.env.FAULT_SHORT = "yes";

  let active: AnyRow = {};
  let after: StateRows = {};
  let newLog: AnyRow[] = [];
  await trial.hold("reserve", async (result) => {
    assert(result === "COMMIT");
    const before = trial.state();
    const actives = unpack(before.intents);
    assert(actives.length === 1);
    active = actives[0];
    assert(active.status === "InFlight" && active.attempt === 1);
    assert((await trial.kill("race-payment")) === "DUPLICATE");
    assert(deepEqual(trial.state(), before));
    assert((await trial.kill("race-decide")) === "INELIGIBLE");
    assert(deepEqual(trial.state(), before));
    assert((await trial.kill("race-dispose")) === "COMMIT");
    after = trial.state();
    assert(timeNs() < toBigInt(active.lease_expires_at_ns), "delivery missed the active lease");
    assert(
      deepEqual(after.workflows, winner.workflows) && deepEqual(after.intents, before.intents),
    );
    assert(deepEqual(after.timers, before.timers));
    assert(after.signals.length === 2 && after.signals.every((s) => s.status === "Processed"));
    const oldLog = unpack(before.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    newLog = unpack(after.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    assert(
      deepEqual(newLog.slice(0, -1), oldLog) &&
        newLog[newLog.length - 1].kind === "TransitionIgnored",
    );
    assert(newLog[newLog.length - 1].event_name === "timeout");
    assert(newLog[newLog.length - 1].detail === `superseded:${events.timeout.signal_id}`);
    if (!stop) {
      assert((await trial.kill("receipt")) === "COMMIT");
    }
  });
  if (stop) {
    assert(deepEqual(await trial.reopen_twice("lost worker"), after));
    await expire(active);
  }
  const final = await commit(trial, "recover");
  const finalIntents = unpack(final.intents);
  assert(finalIntents.length === 1);
  const intent = finalIntents[0];
  assert(intent.attempt === 1 && intent.idempotency_key === key);
  assert(intent.status === (stop ? "UnknownOutcome" : "Succeeded"));
  assert(deepEqual(final.workflows, winner.workflows));
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await commit(trial, "recover"), final));
  const notices = final.signals.filter((s) => s.status === "Pending");
  assert(notices.length === 1);
  const notice = notices[0];
  assert(notice.signal_name === (stop ? "activity.unknown_outcome" : "activity.succeeded"));
  assert((parseJsonStrict(String(notice.payload_json)) as AnyRow).idempotency_key === key);
  return {
    worker: stop ? "stopped" : "settled",
    key,
    revision: wf.revision,
    duplicate: "DUPLICATE",
    timeout: newLog[newLog.length - 1].kind,
    attempt: intent.attempt,
    status: intent.status,
    notification: notice.signal_name,
    reclaim: "NOT-CLAIMABLE",
  };
}

function parseActiveWakeArgs(argv: string[]) {
  let pgPort: number | null = null;
  let writer: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/active_wake.ts [--pg-port PORT] [--writer PATH]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--writer") {
      writer = argv[++i] ?? null;
      if (!writer) throw new Error("--writer requires a path");
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { pg_port: pgPort, writer: writer ? resolve(writer) : null };
}

if (import.meta.main) {
  const args = parseActiveWakeArgs(process.argv.slice(2));
  await withTempDir(async (root) => {
    const binary = args.writer ?? build(root);
    for (const backend of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
      for (const stop of [false, true]) {
        await withTempDir(async (tmp) => {
          if (backend === "pg") {
            await withPostgres(args.pg_port!, async (url) => {
              const trial = new Trial(tmp, binary, url);
              assert(trial.psql("SHOW server_version").startsWith("16."));
              console.log(canonical({ backend, ...(await exercise(trial, stop)) }));
            });
          } else {
            const trial = new Trial(tmp, binary, null);
            console.log(canonical({ backend, ...(await exercise(trial, stop)) }));
          }
        });
      }
    }
  });
}
