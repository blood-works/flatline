/** Constants, u64 unpacking, and independent transition model for fault journal trials. */
import assert from "node:assert";
import { resolve } from "node:path";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual, normalizeInt } from "../../upgrades/test-journal-upgrade.ts";
import { type StateRows } from "../fault_operations.ts";

export const ROOT = resolve(import.meta.dir, "../../..");
export const FAULTS_DIR = resolve(import.meta.dir, "..");
export const TABLES = [
  "workflows",
  "intents",
  "signals",
  "audit_log",
  "timers",
  "barriers",
  "barrier_children",
  "queues",
] as const;

export const STEPS = [
  "create",
  "schedule",
  "send",
  "claim",
  "advance",
  "timers",
  "catchup",
  "take-charge",
  "paid",
  "partial",
  "duplicate",
  "conflict",
  "take-ship",
  "dead",
  "complete",
  "replay",
  "take-ship",
  "sent",
  "converge",
  "duplicate",
  "conflict",
] as const;

export const TICK = 60_000_000_000;
export const CHARGE = "5:batch/1/0/6:charge";
export const SHIP = "5:batch/1/1/4:ship";
export const OLD = "4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4";

const BIT63 = 1n << 63n;
const U64_KEYS = new Set([
  "attempt",
  "retry_attempt",
  "seq",
  "revision",
  "workflow_revision",
  "cmd_index",
  "total",
  "succeeded",
  "failed",
  "dead_lettered",
  "claim_generation",
]);

export function unpack(rows: AnyRow[]): AnyRow[] {
  // The adapters flip bit 63 on u64 fields. Decode directly from SQL so
  // these expectations are independent of the code that made the write.
  return rows.map((row) => {
    const out: AnyRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (
        (key.endsWith("_ns") || U64_KEYS.has(key)) &&
        (typeof value === "bigint" || typeof value === "number")
      ) {
        out[key] = normalizeInt(BigInt(value) + BIT63);
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

export class Expected {
  /** A small, independent transition table for this one batch. */
  revision = 0;
  state = "0";
  audit: string[] = [];
  signals: Record<string, [string, string]> = {};
  timers: Record<string, [string, number]> = {};
  children: Record<string, string> = {};
  barrier: [number, number, number, boolean] | null = null;
  intents: Record<string, [string, number, number]> = {};

  step(name: string): void {
    switch (name) {
      case "create":
        this.audit.push("Initialized");
        break;
      case "schedule":
        this.timers.cancel = ["Scheduled", TICK];
        break;
      case "send":
      case "resend": {
        const key = name === "send" ? "approval" : "recheck";
        this.signals[key] = ["approved", "Pending"];
        break;
      }
      case "claim": {
        const key = Object.prototype.hasOwnProperty.call(this.signals, "recheck")
          ? "recheck"
          : "approval";
        this.signals[key] = ["approved", "InFlight"];
        break;
      }
      case "ack":
        this.signals.recheck = ["approved", "Processed"];
        break;
      case "advance":
        this.revision = 1;
        this.state = "1";
        this.signals.approval = ["approved", "Processed"];
        this.intents = {
          [CHARGE]: ["Pending", 0, 0],
          [SHIP]: ["Pending", 0, 0],
        };
        this.timers = {
          cancel: ["Cancelled", TICK],
          once: ["Scheduled", TICK],
          cron: ["Scheduled", TICK],
        };
        this.barrier = [0, 0, 0, false];
        this.audit.push("TransitionAccepted");
        break;
      case "timers":
        this.timers.once = ["Fired", TICK];
        this.timers.cron = ["Scheduled", TICK * 2];
        this.signals["timer:4:once/60000000000"] = ["wake", "Pending"];
        this.signals["timer:4:cron/60000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired", "TimerFired");
        break;
      case "catchup":
        this.timers.cron = ["Scheduled", TICK * 3];
        this.signals["timer:4:cron/120000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired");
        break;
      case "take-charge":
      case "take-ship": {
        const key = name === "take-charge" ? CHARGE : SHIP;
        this.intents[key] = ["InFlight", this.intents[key][1] + 1, 0];
        break;
      }
      case "paid":
        this.intents[CHARGE] = ["Succeeded", 1, 0];
        this.signals[`intent:20:${CHARGE}/1/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "partial":
        this.children.charge = "Succeeded";
        this.barrier = [1, 0, 0, false];
        break;
      case "dead":
        this.intents[SHIP] = ["DeadLetter", 1, 2];
        this.signals[`intent:18:${SHIP}/1/11:dead_letter`] = ["activity.dead_letter", "Pending"];
        this.audit.push("ActivityDeadLettered");
        break;
      case "complete":
        this.children.ship = "DeadLettered";
        this.barrier = [1, 1, 1, true];
        this.signals["barrier:4:join/rev/1"] = ["joined", "Pending"];
        this.audit.push("BarrierCompleted");
        break;
      case "replay":
        this.intents[SHIP] = ["Pending", 1, 0];
        this.audit.push("DeadLetterReplayed");
        break;
      case "sent":
        this.intents[SHIP] = ["Succeeded", 2, 0];
        this.signals[`intent:18:${SHIP}/2/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "converge":
        this.children.ship = "Succeeded";
        this.barrier = [2, 0, 2, true];
        this.signals["barrier:4:join/rev/2"] = ["joined", "Pending"];
        this.audit.push("BarrierUpdated");
        break;
      case "migrate":
        this.revision += 1;
        this.audit.push("DefinitionMigrated");
        break;
      case "duplicate":
      case "conflict":
      case "stale":
        break;
      default:
        throw new Error(`unknown expected step: ${name}`);
    }
  }

  verify(rows: StateRows): void {
    const wfs = unpack(rows.workflows);
    assert(wfs.length === 1);
    const workflow = wfs[0];
    assert(
      deepEqual(
        [workflow.workflow_id, workflow.dedupe_key, workflow.revision, workflow.state_json],
        ["batch", "order-1", this.revision, this.state],
      ),
      canonical(workflow),
    );
    assert(rows.queues.length === 0);
    const audit = unpack(rows.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    assert(
      deepEqual(
        audit.map((x) => [x.seq, x.workflow_id, x.kind]),
        this.audit.map((kind, i) => [i + 1, "batch", kind]),
      ),
      canonical(audit),
    );
    const intents = unpack(rows.intents);
    assert(
      deepEqual(
        Object.fromEntries(
          intents.map((x) => [x.idempotency_key, [x.status, x.attempt, x.retry_attempt]]),
        ),
        this.intents,
      ),
      canonical(intents),
    );
    for (const x of intents) {
      assert(
        deepEqual(
          [x.workflow_id, x.workflow_revision, x.payload_json],
          ["batch", 1, '{"amount":12}'],
        ),
        canonical(x),
      );
      assert(
        deepEqual(
          [x.cmd_index, x.activity_name],
          x.idempotency_key === CHARGE ? [0, "charge"] : [1, "ship"],
        ),
        canonical(x),
      );
      assert(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), canonical(x));
      if (x.status === "Succeeded") {
        assert(x.output_json === "42");
      }
    }
    const signals = unpack(rows.signals);
    assert(
      signals.length === Object.keys(this.signals).length &&
        signals.every((x) => x.workflow_id === "batch"),
    );
    assert(
      deepEqual(
        Object.fromEntries(signals.map((x) => [x.signal_id, [x.signal_name, x.status]])),
        this.signals,
      ),
      canonical(signals),
    );
    for (const x of signals) {
      assert(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), canonical(x));
      if (String(x.signal_id).startsWith("intent:")) {
        const payload = parseJsonStrict(String(x.payload_json)) as AnyRow;
        assert(Object.prototype.hasOwnProperty.call(this.intents, String(payload.idempotency_key)));
        assert(payload.payload_json === '{"amount":12}');
        const parts = String(x.signal_id).split("/");
        const attempt = parts[parts.length - 2];
        const origin = parts.slice(0, -2).join("/");
        assert(Number.parseInt(attempt, 10) === payload.attempt);
        const firstColon = origin.indexOf(":");
        const secondColon = origin.indexOf(":", firstColon + 1);
        assert(origin.slice(secondColon + 1) === payload.idempotency_key);
      }
    }
    assert(deepEqual(Object.fromEntries(unpack(rows.timers).map((x) => [x.timer_id, [x.status, x.fire_at_ns]])), this.timers));
    assert(
      deepEqual(
        Object.fromEntries(rows.barrier_children.map((x) => [x.child_workflow_id, x.outcome])),
        this.children,
      ),
    );
    if (this.barrier === null) {
      assert(rows.barriers.length === 0);
    } else {
      const barriers = unpack(rows.barriers);
      assert(barriers.length === 1);
      const barrier = barriers[0];
      assert(
        deepEqual([barrier.parent_workflow_id, barrier.total, barrier.failed], ["batch", 2, 0]),
      );
      assert(deepEqual([barrier.succeeded, barrier.dead_lettered, barrier.revision, Boolean(barrier.completed)], this.barrier), canonical(barrier));
    }
  }
}
