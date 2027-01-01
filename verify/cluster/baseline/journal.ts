/** Row-level operations and durable journal verification for FL-35 baseline captures. */
import { isJsonInt, parseJsonStrict, toBigInt } from "../../verdicts/history-verdict.ts";
import { deepEqual, unpack } from "../cluster-harness.ts";
import {
  COUNT,
  digest,
  NS,
  OPS_FIRST_PROGRESS_S,
  OPS_MAINTENANCE_PER_TURN,
  PLAN,
  requireCondition,
  round2,
} from "./queries.ts";

export function indexTable(
  state: Record<string, Array<Record<string, any>>>,
  table: string,
  field: string,
): Map<string, Record<string, any>> {
  const rows = unpack(state[table]);
  const keyed = new Map<string, Record<string, any>>();
  for (const row of rows) {
    const key = String(row[field]);
    requireCondition(!keyed.has(key), `duplicate ${table} ${field}: ${key}`);
    keyed.set(key, row);
  }
  return keyed;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (isJsonInt(a) && isJsonInt(b)) {
    return toBigInt(a) === toBigInt(b);
  }
  return a === b;
}

function checkFields(row: Record<string, any>, expected: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(expected)) {
    requireCondition(
      valuesEqual(row[field], value),
      `${row.workflow_id} ${field}: got ${String(row[field])}, expected ${String(value)}`,
    );
  }
}

export function countStrings(items: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    out[item] = (out[item] ?? 0) + 1;
  }
  return out;
}

export function verifyOperations(
  state: Record<string, Array<Record<string, any>>>,
  samples: ReadonlyArray<Record<string, any>>,
  n: number,
): Record<string, Record<string, number>> {
  const history = new Map<string, Record<string, number>>();
  for (const row of state.audit_log) {
    const wf = String(row.workflow_id);
    let counts = history.get(wf);
    if (!counts) {
      counts = {};
      history.set(wf, counts);
    }
    const kind = String(row.kind);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  const jobs = new Map<string, Record<string, any>>();
  for (const r of unpack(state.intents)) {
    jobs.set(String(r.workflow_id), r);
  }
  requireCondition(
    jobs.size === state.intents.length &&
      state.intents.length === state.workflows.length &&
      state.workflows.length === n,
    "job count",
  );
  const expectedSamples: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const wf = `work-${i}`;
    const row = jobs.get(wf);
    requireCondition(row !== undefined, `missing job ${wf}`);
    const abandoned = i % 4 === 0;
    const key = `${wf.length}:${wf}/1/0/4:work`;
    const status = abandoned ? "UnknownOutcome" : "Succeeded";
    requireCondition(
      row.idempotency_key === key &&
        row.status === status &&
        valuesEqual(row.attempt, abandoned ? 1 : 2) &&
        valuesEqual(row.retry_attempt, abandoned ? 0 : 1) &&
        row.output_json === (abandoned ? "" : String(i)) &&
        !row.lease_owner,
      `intent mismatch for ${wf}`,
    );
    const events: Record<string, number> = {
      Initialized: 1,
      TransitionAccepted: 1,
      TimerFired: 1,
    };
    if (abandoned) {
      events.LeaseRecovered = 1;
    } else {
      events.ActivityCompleted = 1;
      events.ActivityRetryScheduled = 1;
      events.ActivityHeartbeated = 1;
      const q = i % 8 === 1 ? "minor" : "busy";
      const k = `${key}\0${q}`;
      expectedSamples[k] = (expectedSamples[k] ?? 0) + 1;
    }
    requireCondition(deepEqual(history.get(wf) ?? {}, events), `audit mismatch for ${wf}`);
  }

  const observedSamples: Record<string, number> = {};
  for (const s of samples) {
    if (s.key) {
      const k = `${s.key}\0${s.queue}`;
      observedSamples[k] = (observedSamples[k] ?? 0) + 1;
    }
  }
  requireCondition(deepEqual(observedSamples, expectedSamples), "duplicated or missing work");

  requireCondition(
    deepEqual(
      countStrings(state.timers.map((r) => String(r.status))),
      { Fired: n },
    ),
    "timer loss",
  );
  requireCondition(
    deepEqual(
      countStrings(state.signals.map((r) => String(r.status))),
      { InFlight: 1, Processed: 3 * n - 1 },
    ),
    "signal loss",
  );
  const brokenList = state.signals.filter((r) => r.status === "InFlight");
  requireCondition(brokenList.length === 1, "malformed signal consumed");
  const broken = brokenList[0];
  const malformedSamples = samples.filter((s) => s.malformed).map((s) => s.malformed);
  requireCondition(
    broken.payload_json === "{broken" &&
      broken.signal_id === "input-0" &&
      deepEqual(malformedSamples, ["input-0"]),
    "malformed signal consumed",
  );

  const maintKeys = ["recovered", "fired", "delivered"] as const;
  const maintTotals = [Math.floor(n / 4), n, 3 * n - 1];
  for (let idx = 0; idx < maintKeys.length; idx++) {
    const key = maintKeys[idx];
    const total = maintTotals[idx];
    const limit = OPS_MAINTENANCE_PER_TURN[idx];
    let sum = 0;
    let max = 0;
    for (const s of samples) {
      const v = Number(s[key]);
      sum += v;
      if (v > max) max = v;
    }
    requireCondition(sum === total && max <= limit, key);
  }

  const progress: Record<string, Record<string, number>> = {};
  for (const queue of ["busy", "minor"] as const) {
    const rows = samples.filter((s) => s.key && s.queue === queue);
    requireCondition(rows.length > 0, queue);
    let first = toBigInt(rows[0].finished_ns);
    let maxAge = toBigInt(rows[0].oldest_ns);
    for (const r of rows) {
      const f = toBigInt(r.finished_ns);
      const a = toBigInt(r.oldest_ns);
      if (f < first) first = f;
      if (a > maxAge) maxAge = a;
    }
    requireCondition(first < OPS_FIRST_PROGRESS_S * NS, queue);
    progress[queue] = {
      count: rows.length,
      first_ms: round2(Number(first) / 1e6),
      max_age_ms: round2(Number(maxAge) / 1e6),
    };
  }
  return progress;
}

/** Derive identities from the offer sequence, including notifications with identical totals. */
export function checkJournal(
  state: Record<string, Array<Record<string, any>>>,
  owner: string | null = null,
): [Record<string, Record<string, number>>, string[]] {
  const drained = owner !== null;
  const workflows = indexTable(state, "workflows", "workflow_id");
  const jobs = indexTable(state, "intents", "workflow_id");
  const timers = indexTable(state, "timers", "workflow_id");
  const signals = indexTable(state, "signals", "signal_id");
  const audit = new Map<string, Array<Record<string, any>>>();
  for (const row of unpack(state.audit_log)) {
    const wf = String(row.workflow_id);
    let list = audit.get(wf);
    if (!list) {
      list = [];
      audit.set(wf, list);
    }
    list.push(row);
  }
  requireCondition(
    state.barriers.length === 0 &&
      state.barrier_children.length === 0 &&
      state.queues.length === 0,
    "extra state",
  );
  const totals: Record<string, { offered: number; committed: number; completed: number; parked: number }> = {};
  for (const q of Object.keys(PLAN.queues)) {
    totals[q] = { offered: 0, committed: 0, completed: 0, parked: 0 };
  }
  const parked: string[] = [];

  function notification(
    sid: string,
    wf: string,
    name: string,
    payload: string | Record<string, any>,
    malformed = false,
  ): void {
    requireCondition(signals.has(sid), `${wf}: missing notification ${sid}`);
    const row = signals.get(sid)!;
    signals.delete(sid);
    const claimed = drained && malformed;
    const done = drained && !malformed;
    checkFields(row, {
      workflow_id: wf,
      signal_name: name,
      claim_generation: drained ? 1 : 0,
      status: done ? "Processed" : claimed ? "InFlight" : "Pending",
      lease_owner: claimed ? owner! : "",
      processed_by: done ? owner! : "",
    });
    if (typeof payload === "object" && payload !== null) {
      requireCondition(
        digest(parseJsonStrict(row.payload_json)) === digest(payload),
        `${sid}: outbox payload`,
      );
    } else {
      checkFields(row, { payload_json: payload });
    }
    if (drained) {
      requireCondition(
        0n < toBigInt(row.created_at_ns) &&
          toBigInt(row.created_at_ns) <= toBigInt(row.claimed_at_ns),
        `${sid}: claim time`,
      );
    } else {
      checkFields(row, { claimed_at_ns: 0 });
    }
    if (done) {
      requireCondition(
        toBigInt(row.claimed_at_ns) <= toBigInt(row.processed_at_ns) &&
          toBigInt(row.processed_at_ns) < toBigInt(row.claimed_at_ns) + toBigInt(PLAN.lease_ns),
        `${sid}: acknowledgement`,
      );
    } else {
      checkFields(row, { processed_at_ns: 0 });
    }
    checkFields(row, {
      lease_expires_at_ns: claimed ? toBigInt(row.claimed_at_ns) + toBigInt(PLAN.lease_ns) : 0n,
    });
  }

  for (let i = 0; i < COUNT; i++) {
    const wf = `work-${i}`;
    const key = `${wf.length}:${wf}/1/0/4:work`;
    const minor = PLAN.minor_queue;
    const expired = PLAN.abandoned;
    const queue = i % minor.modulus === minor.remainder ? "minor" : "busy";
    const abandoned = i % expired.modulus === expired.remainder;
    const completed = drained && !abandoned;
    const attempt = 1 + (completed ? 1 : 0);
    const status = drained
      ? abandoned
        ? "UnknownOutcome"
        : "Succeeded"
      : abandoned
        ? "InFlight"
        : "Pending";
    requireCondition(
      workflows.has(wf) && jobs.has(wf) && timers.has(wf) && audit.has(wf),
      `${wf}: incomplete workflow`,
    );
    const flow = workflows.get(wf)!;
    workflows.delete(wf);
    checkFields(flow, {
      revision: 1,
      schema_version: 1,
      definition_version: PLAN.definition_version,
      closure: "Open",
      state_json: "0",
      workflow_type: "fixture",
    });
    const job = jobs.get(wf)!;
    jobs.delete(wf);
    checkFields(job, {
      idempotency_key: key,
      workflow_revision: 1,
      cmd_index: 0,
      queue,
      activity_name: "work",
      payload_json: String(i),
      status,
      attempt,
      priority: 0,
      retry_profile_json: "",
      progress_json: completed ? "1" : "",
      retry_attempt: abandoned ? 0 : 1,
      output_json: completed ? String(i) : "",
      lease_owner: abandoned && !drained ? "abandoned" : "",
    });
    checkFields(job, {
      lease_expires_at_ns: abandoned && !drained ? toBigInt(job.updated_at_ns) + 1n : 0n,
    });
    totals[job.queue].offered += 1;
    totals[job.queue].committed += 1;
    totals[job.queue].completed += job.status === "Succeeded" ? 1 : 0;
    totals[job.queue].parked += job.status === "UnknownOutcome" ? 1 : 0;

    const timer = timers.get(wf)!;
    timers.delete(wf);
    const tid = `deadline-${i}`;
    const due = flow.created_at_ns;
    checkFields(timer, {
      timer_id: tid,
      kind: "OneShot",
      event_name: "wake",
      fire_at_ns: due,
      status: drained ? "Fired" : "Scheduled",
      payload_json: "",
    });
    const malformed = i === PLAN.malformed_input;
    notification(`input-${i}`, wf, "input", malformed ? "{broken" : String(i), malformed);

    const events = [...audit.get(wf)!].sort((a, b) =>
      toBigInt(a.seq) < toBigInt(b.seq) ? -1 : toBigInt(a.seq) > toBigInt(b.seq) ? 1 : 0,
    );
    audit.delete(wf);
    const kinds = ["Initialized", "TransitionAccepted"];
    if (!abandoned) {
      kinds.push("ActivityRetryScheduled");
      requireCondition(events.length >= 3, `${wf}: missing retry audit`);
      checkFields(job, { next_attempt_at_ns: toBigInt(events[2].at_ns) + 1n });
      if (drained) {
        requireCondition(
          toBigInt(job.updated_at_ns) >= toBigInt(job.next_attempt_at_ns),
          `${wf}: early retry`,
        );
      }
    } else {
      checkFields(job, { next_attempt_at_ns: 0 });
    }
    if (drained) {
      if (abandoned) {
        parked.push(key);
        kinds.push("LeaseRecovered");
      } else {
        kinds.push("ActivityHeartbeated", "ActivityCompleted");
      }
      kinds.push("TimerFired");
      notification(`timer:${tid.length}:${tid}/${String(due)}`, wf, "wake", "");
      const tag = abandoned ? "unknown_outcome" : "succeeded";
      const payload: Record<string, any> = { ...job, retry_profile: null };
      delete payload.retry_profile_json;
      notification(
        `intent:${key.length}:${key}/${attempt}/${tag.length}:${tag}`,
        wf,
        `activity.${tag}`,
        payload,
      );
    }
    requireCondition(
      deepEqual(
        countStrings(events.map((r) => String(r.kind))),
        countStrings(kinds),
      ),
      `${wf}: audit membership`,
    );
    requireCondition(
      deepEqual(
        events.filter((r) => r.kind !== "TimerFired").map((r) => r.kind),
        kinds.filter((k) => k !== "TimerFired"),
      ),
      `${wf}: audit order`,
    );
    for (let idx = 0; idx < events.length; idx++) {
      const seq = idx + 1;
      const event = events[idx];
      const keyed =
        String(event.kind).startsWith("Activity") || event.kind === "LeaseRecovered";
      checkFields(event, {
        seq,
        revision: seq > 1 ? 1 : 0,
        idempotency_key: keyed ? key : "",
      });
      if (event.kind === "TimerFired") {
        checkFields(event, {
          event_name: "wake",
          detail: `${tid}@${String(due)}`,
          at_ns: timer.updated_at_ns,
        });
        requireCondition(toBigInt(event.at_ns) >= toBigInt(due), `${wf}: early timer`);
      }
      if (event.kind === "LeaseRecovered") {
        checkFields(event, { at_ns: job.updated_at_ns });
      }
    }
  }
  requireCondition(
    workflows.size === 0 &&
      jobs.size === 0 &&
      timers.size === 0 &&
      signals.size === 0 &&
      audit.size === 0,
    "unexpected journal rows",
  );
  return [totals, parked];
}
