/** FL-35 negative controls. Replays saved FL-35 capture offline and rejects every mutation. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  checkPlan,
  digest,
  loadCaptureFile,
  NS,
  PLAN,
  proposedSchedule,
  requireCondition,
  verify,
} from "./cluster-baseline.ts";
import { ROOT } from "./cluster-harness.ts";

const SAVED_CAPTURE = resolve(
  ROOT,
  process.env.FL35_CAPTURE ?? "verify/evidence/work/FL-35-capture.json.gz",
);
const SAVED_SUMMARY = resolve(ROOT, "verify/evidence/work/FL-35-sqlite.json");
const SAVED_SCHEDULE = resolve(ROOT, "verify/evidence/work/FL-35-schedule.json");

describe("FL-35 cluster baseline negative controls", () => {
  const record = loadCaptureFile(SAVED_CAPTURE);

  test("valid saved capture matches retained FL-35-sqlite.json summary", () => {
    const summary = verify(record);
    expect(summary.unknown_outcome.length).toBe(16);
    expect(summary.signals).toEqual({ InFlight: 1, Processed: 191 });
    const retained = parseJsonStrict(readFileSync(SAVED_SUMMARY, "utf8"));
    expect(canonical(summary)).toBe(canonical(retained));
  });

  test("rejects all 23 corrupted capture mutations", () => {
    function reject(
      name: string,
      change: (e: Record<string, any>) => void,
      reason: string,
      rehash = true,
    ): void {
      const altered = structuredClone(record);
      change(altered);
      // Rehash mutated observations so semantic errors cannot hide behind a checksum failure.
      if (rehash) {
        for (const run of altered.runs as Array<Record<string, any>>) {
          run.journal = digest(run.phase === "seed" ? altered.before : altered.after);
        }
      }
      let caught: Error | null = null;
      try {
        verify(altered);
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      requireCondition(caught !== null, `accepted ${name}`);
      requireCondition(
        caught.message.includes(reason),
        `${name}: unexpected refusal "${caught.message}" (expected "${reason}")`,
      );
    }

    function unknown(e: Record<string, any>): Record<string, any> {
      return (e.after.signals as Array<Record<string, any>>).find(
        (row) => row.workflow_id === "work-0" && row.signal_name === "activity.unknown_outcome",
      )!;
    }

    function changeAttempt(e: Record<string, any>): void {
      const row = unknown(e);
      const parsed = parseJsonStrict(row.payload_json) as Record<string, any>;
      parsed.attempt = 2;
      row.payload_json = canonical(parsed);
    }

    function retry(e: Record<string, any>): void {
      const job = (e.after.intents as Array<Record<string, any>>).find(
        (row) => row.workflow_id === "work-0",
      )!;
      job.attempt = toBigInt(job.attempt) + 1n;
    }

    function earlyRecovery(e: Record<string, any>): void {
      const job = (e.before.intents as Array<Record<string, any>>).find(
        (row) => row.workflow_id === "work-0",
      )!;
      const lease = toBigInt(PLAN.lease_ns);
      job.updated_at_ns = toBigInt(job.updated_at_ns) + lease;
      job.lease_expires_at_ns = toBigInt(job.lease_expires_at_ns) + lease;
    }

    function reverseTime(e: Record<string, any>): void {
      const [a, b] = (e.runs[1].samples as Array<Record<string, any>>).filter((s) => s.key);
      b.finished_ns = toBigInt(a.finished_ns) - 1n;
    }

    function earlyTimer(e: Record<string, any>): void {
      const timer = (e.after.timers as Array<Record<string, any>>).find(
        (row) => row.workflow_id === "work-0",
      )!;
      const event = (e.after.audit_log as Array<Record<string, any>>).find(
        (row) => row.workflow_id === "work-0" && row.kind === "TimerFired",
      )!;
      const early = toBigInt(timer.fire_at_ns) - 1n;
      event.at_ns = early;
      timer.updated_at_ns = early;
    }

    function delay(e: Record<string, any>): void {
      const samples = (e.runs[1].samples as Array<Record<string, any>>).filter(
        (s) => s.queue === "minor" && s.key,
      );
      samples[1].finished_ns =
        toBigInt(samples[0].finished_ns) + toBigInt(PLAN.sqlite.max_progress_gap_s) * NS;
    }

    function corruptTimer(e: Record<string, any>): void {
      const timer = (e.after.signals as Array<Record<string, any>>).find(
        (row) => row.signal_name === "wake",
      )!;
      timer.workflow_id = "absent";
    }

    reject("misdirected unknown", (e) => { unknown(e).workflow_id = "work-1"; }, "workflow_id");
    reject("misdirected timer", corruptTimer, "workflow_id");
    reject("wrong receipt attempt", changeAttempt, "outbox payload");
    reject("stale acknowledgement", (e) => { unknown(e).processed_by = "stale"; }, "processed_by");
    reject(
      "expired acknowledgement",
      (e) => {
        const u = unknown(e);
        u.processed_at_ns = toBigInt(u.claimed_at_ns) + toBigInt(PLAN.lease_ns);
      },
      "acknowledgement",
    );
    reject("silent retry", retry, "attempt");
    reject("early recovery", earlyRecovery, "recovery before expiry");
    reject("premature timer", earlyTimer, "early timer");
    reject("backwards cross-queue time", reverseTime, "completion clock regressed");
    reject("changed command", (e) => { e.before.intents[0].payload_json = "999"; }, "payload_json");
    reject("duplicate signal", (e) => { e.after.signals.push(unknown(e)); }, "duplicate");
    reject(
      "missing signal",
      (e) => {
        const idx = e.after.signals.indexOf(unknown(e));
        e.after.signals.splice(idx, 1);
      },
      "missing notification",
    );
    reject("lost audit", (e) => { e.after.audit_log.pop(); }, "audit membership");
    reject("queue stall", delay, "progress gap");
    reject("reused identity", (e) => { e.runs[2].owner = e.runs[1].owner; }, "reused");
    reject("missing second reopen", (e) => { e.runs.pop(); }, "phase order");
    reject(
      "changed second reopen",
      (e) => { e.runs[3].journal = "changed"; },
      "journal changed",
      false,
    );
    reject("replayed work", (e) => { e.runs[3].samples[0].fired = 1; }, "idle work");
    reject(
      "journal ceiling",
      (e) => { e.runs[1].bytes = Number(PLAN.sqlite.journal_limit_bytes) + 1; },
      "journal size",
    );
    reject(
      "missed deadline",
      (e) => { e.runs[3].elapsed_ns = toBigInt(PLAN.sqlite.worker_timeout_s) * NS; },
      "deadline",
    );
    reject(
      "expired observation",
      (e) => { e.runs[3].start_ns = toBigInt(e.runs[1].start_ns) + 60n * NS; },
      "outside malformed input lease",
    );
    reject("unidentified binary", (e) => { e.build.binary_sha256 = ""; }, "build identity");
    reject("changed plan", (e) => { e.manifest = ""; }, "manifest drift");
  });

  test("rejects all 6 invalid trial_proposal limits", () => {
    const cases: Array<[string, number, string]> = [
      ["acknowledged_writes_lost", 1, "trial safety"],
      ["max_request_starts_per_rolling_second", 0, "invalid trial limit"],
      ["max_eligible_queue_stall_s", 0, "invalid trial limit"],
      ["worker_recovery_s", 60, "full lease window"],
      ["max_database_nodes", 2, "three database nodes"],
      ["max_worker_connections", 23, "connection budget"],
    ];
    for (const [field, value, reason] of cases) {
      const altered = structuredClone(PLAN);
      altered.trial_proposal[field] = value;
      expect(() => checkPlan(altered)).toThrow(reason);
    }
  });

  test("proposed workload projection matches retained FL-35-schedule.json", () => {
    const schedule = proposedSchedule(PLAN);
    const stages = schedule.stages as Array<Record<string, any>>;
    expect(schedule.initial_backlog).toEqual({ first_index: 0, last_index: 63 });
    expect(schedule.block_size).toBe(64);
    expect(schedule.end_s).toBe(120);
    expect(stages.map((s) => s.requested_replicas)).toEqual([1, 3, 6, 1]);
    expect(stages.flatMap((s) => s.offer_times_s)).toEqual(
      Array.from({ length: 24 }, (_, i) => i * 5),
    );
    expect(stages.map((s) => [s.first_index, s.last_index])).toEqual([
      [64, 447],
      [448, 831],
      [832, 1215],
      [1216, 1599],
    ]);
    expect(schedule.expected).toEqual({
      busy: { offered: 1400, parked: 400, eligible: 1000 },
      minor: { offered: 200, parked: 0, eligible: 200 },
    });
    const retainedSchedule = parseJsonStrict(readFileSync(SAVED_SCHEDULE, "utf8"));
    expect(canonical(schedule)).toBe(canonical(retainedSchedule));
  });

  test("CLI --schedule and --check round trip cleanly", () => {
    const script = resolve(import.meta.dir, "cluster-baseline.ts");
    const sched = Bun.spawnSync(["bun", script, "--schedule"], { stdout: "pipe", stderr: "pipe" });
    expect(sched.exitCode).toBe(0);
    expect(canonical(parseJsonStrict(sched.stdout.toString("utf8")))).toBe(
      canonical(parseJsonStrict(readFileSync(SAVED_SCHEDULE, "utf8"))),
    );

    const checked = Bun.spawnSync(["bun", script, "--check", SAVED_CAPTURE], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(checked.exitCode).toBe(0);
    expect(canonical(parseJsonStrict(checked.stdout.toString("utf8")))).toBe(
      canonical(parseJsonStrict(readFileSync(SAVED_SUMMARY, "utf8"))),
    );
  });
});
