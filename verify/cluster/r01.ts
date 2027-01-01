#!/usr/bin/env bun
/** FL-36 offline scaling exercise. All times, identities and observations are synthetic. */
import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { prettyCanonical } from "./cluster-harness.ts";

export const REPLICAS = [1, 3, 6, 1] as const;
export const SPAN = 14;
export const CUT = 3 * SPAN;
export const LIMITS: Readonly<Record<string, number>> = {
  leases: 3,
  requests_per_4_ticks: 4,
  connections: 6,
  queue_age: 6,
  drain: 17,
  recovery: 3,
};

// Index is the stable per-queue operation number. Times are offsets from admission.
export const WORK: Readonly<Record<string, ReadonlyArray<readonly [string, number]>>> = {
  busy: [
    ["retry", 0],
    ["timer", 1],
    ["signal", 2],
    ["ready", 0],
    ["ready", 0],
    ["timer", 3],
    ["signal", 6],
    ["timer", 7],
    ["lost_reply", 8],
  ],
  minor: [
    ["retry", 0],
    ["timer", 2],
    ["signal", 5],
  ],
};

export function plan(): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  for (let phase = 0; phase < REPLICAS.length; phase++) {
    for (const [queue, tasks] of Object.entries(WORK)) {
      for (let i = 0; i < tasks.length; i++) {
        const [kind, due] = tasks[i];
        out.push({
          key: `${phase}/${queue}/${i}`,
          queue,
          kind,
          offered: phase * SPAN,
          due: phase * SPAN + due,
        });
      }
    }
  }
  return out;
}

export function topology(): Array<Record<string, any>> {
  const spans: ReadonlyArray<readonly [number, number]> = [
    [0, 59],
    [14, CUT + 1],
    [14, CUT + 2],
    [28, CUT],
    [28, CUT],
    [28, CUT],
  ];
  return spans.map(([start, stop], i) => ({
    process: `p${i}`,
    replica: `r${i}`,
    start,
    stop,
  }));
}

export function manifest(): Record<string, any> {
  return {
    mode: "R01-synthetic-v1",
    seed: 36,
    deployment: "offline-36",
    database: "model-db",
    build: "0.1.1/0.0.28",
    replicas: [...REPLICAS],
    limits: { ...LIMITS },
    processes: topology(),
    offers: plan(),
  };
}

export function fixture(stall = false): Record<string, any> {
  // Explicit schedule separate from the checker's eligibility and ownership rules.
  const slots = [
    "busy/0",
    "minor/0",
    "busy/1",
    "busy/2",
    "minor/1",
    "busy/3",
    "busy/4",
    "busy/0",
    "busy/5",
    "minor/0",
    "minor/2",
    "busy/6",
    "busy/7",
    "busy/8",
  ] as const;
  const journal: Array<Record<string, any>> = [];
  const provider: Array<Record<string, any>> = [];
  const wakes: Array<Record<string, any>> = [];
  // Wake events are inputs to these activities. Observe them separately from claims.
  const sources: Record<number, string> = {
    2: "timer",
    3: "signal",
    4: "timer",
    8: "timer",
    10: "signal",
    11: "signal",
    12: "timer",
  };
  for (let phase = 0; phase < REPLICAS.length; phase++) {
    const n = REPLICAS[phase];
    for (let slot = 0; slot < slots.length; slot++) {
      const job = slots[slot];
      if (stall && phase === 2 && job.startsWith("minor/")) {
        continue;
      }
      const key = `${phase}/${job}`;
      const start = phase * SPAN + slot;
      const owner = `p${(slot + 2) % n}`;
      const attempt = slot === 7 || slot === 9 ? 2 : 1;
      const retry = slot === 0 || slot === 1;
      const lost = slot === 13;
      const expired = phase === 2 && lost;
      if (slot in sources) {
        wakes.push({ key, source: sources[slot], tick: start, process: owner });
      }
      const receipt = retry || lost ? null : `ack/${key}`;
      journal.push({
        key,
        attempt,
        owner,
        claim: start,
        expires: start + (expired ? 3 : 4),
        end: start + 3,
        writer: expired ? "p0" : owner,
        receipt,
        state: retry ? "Retry" : lost ? "UnknownOutcome" : "Completed",
      });
      provider.push({
        key,
        attempt,
        process: owner,
        tick: start,
        response: retry ? "rejected" : lost ? "missing" : "accepted",
        effect: retry ? null : `effect/${key}`,
        receipt,
      });
    }
  }
  // End-of-run readback is a separate stream. Preserve a pending row for
  // every stalled operation so a missing claim cannot erase its admission.
  const inventory: Array<Record<string, any>> = [];
  for (const job of plan()) {
    const pending = stall && (job.key as string).startsWith("2/minor/");
    const state = job.kind === "lost_reply" ? "UnknownOutcome" : "Completed";
    inventory.push({
      key: job.key,
      state: pending ? "Pending" : state,
      attempt: pending ? 0 : job.kind === "retry" ? 2 : 1,
      owner: null,
    });
  }
  return {
    ...manifest(),
    sessions: topology().map((p, i) => ({
      id: `s${i}`,
      process: p.process,
      opened: p.start,
      closed: p.stop,
    })),
    admissions: plan().map((o) => ({ key: o.key, committed: o.offered })),
    wakes,
    journal,
    provider,
    inventory,
  };
}

export function requireCondition(ok: unknown, reason: string): asserts ok {
  if (!ok) {
    throw new Error(reason);
  }
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function indexRows(
  rows: unknown,
  fields: string,
  integers: ReadonlySet<string>,
  nullable: ReadonlySet<string>,
  identity: (row: Record<string, any>) => string,
): Map<string, Record<string, any>> {
  // Require typed rows and unique identities before joining observation streams.
  const result = new Map<string, Record<string, any>>();
  requireCondition(Array.isArray(rows), "missing stream");
  const expectedKeys = fields.split(" ");
  const expectedSet = new Set(expectedKeys);
  for (const row of rows) {
    const keys = isPlainObject(row) ? Object.keys(row) : [];
    requireCondition(
      isPlainObject(row) &&
        keys.length === expectedSet.size &&
        keys.every((k) => expectedSet.has(k)),
      `fields ${fields}`,
    );
    for (const [name, value] of Object.entries(row)) {
      if (integers.has(name)) {
        requireCondition(
          typeof value === "number" && Number.isInteger(value) && value >= 0,
          `integer ${name}`,
        );
      } else if (value !== null || !nullable.has(name)) {
        requireCondition(typeof value === "string" && value.length > 0, `text ${name}`);
      }
    }
    const key = identity(row);
    requireCondition(!result.has(key), `duplicate ${key}`);
    result.set(key, row);
  }
  return result;
}

function peaks(
  journal: Iterable<Record<string, any>>,
  provider: Iterable<Record<string, any>>,
  sessions: Iterable<Record<string, any>>,
): Record<string, number[]> {
  // All intervals are half open. Evaluate every rising edge across the entire
  // timeline, including work and rate windows carried across a change in size.
  const intervals: Record<string, Array<readonly [number, number]>> = {
    leases: [...journal].map((r) => [r.claim, r.end] as const),
    requests_per_4_ticks: [...provider].map((r) => [r.tick, r.tick + 4] as const),
    connections: [...sessions].map((s) => [s.opened, s.closed] as const),
  };
  const result: Record<string, number[]> = {};
  for (const [name, spans] of Object.entries(intervals)) {
    const edges = new Map<number, number>();
    for (const [start, end] of spans) {
      requireCondition(start < end, `invalid ${name} interval`);
      edges.set(start, (edges.get(start) ?? 0) + 1);
      edges.set(end, (edges.get(end) ?? 0) - 1);
    }
    for (let i = 0; i < REPLICAS.length; i++) {
      const boundary = i * SPAN;
      if (!edges.has(boundary)) edges.set(boundary, 0); // observe existing load at each boundary
    }
    let active = 0;
    const byPhase = new Array<number>(REPLICAS.length).fill(0);
    const ticks = [...edges.keys()].sort((a, b) => a - b);
    for (const tick of ticks) {
      active += edges.get(tick)!;
      requireCondition(
        active <= LIMITS[name],
        `cluster ${name} at ${tick}: ${active} > ${LIMITS[name]}`,
      );
      const phase = Math.min(Math.floor(tick / SPAN), REPLICAS.length - 1);
      byPhase[phase] = Math.max(byPhase[phase], active);
    }
    result[name] = byPhase;
  }
  return result;
}

function verifyAttempt(
  job: Record<string, any>,
  attempt: number,
  ready: number,
  row: Record<string, any> | undefined,
  request: Record<string, any> | undefined,
  processes: Readonly<Record<string, Record<string, any>>>,
): number {
  const key: string = job.key;
  const dueBy = ready + LIMITS.queue_age;
  requireCondition(row !== undefined && row.claim <= dueBy, `stalled ${key} at ${dueBy + 1}`);
  const { claim: start, end, expires: expiry, owner, writer } = row;
  requireCondition(start >= ready, `early claim ${key}`);
  requireCondition(
    Object.prototype.hasOwnProperty.call(processes, owner) &&
      processes[owner].start <= start &&
      start < processes[owner].stop &&
      (start < CUT || owner === "p0"),
    `ineligible owner ${key}`,
  );
  const deadline = Math.min(expiry, end, processes[owner].stop);
  requireCondition(
    request !== undefined &&
      request.process === owner &&
      start <= request.tick &&
      request.tick < deadline,
    `request authority ${key}`,
  );

  const retry = job.kind === "retry" && attempt === 1;
  const lost = job.kind === "lost_reply";
  const expected = retry ? "Retry" : lost ? "UnknownOutcome" : "Completed";
  requireCondition(row.state === expected, `disposition ${key}`);
  requireCondition(
    request.response === (retry ? "rejected" : lost ? "missing" : "accepted"),
    `provider response ${key}`,
  );
  const receipt = retry || lost ? null : `ack/${key}`;
  requireCondition(
    request.effect === (retry ? null : `effect/${key}`),
    `provider effect ${key}`,
  );
  requireCondition(request.receipt === receipt && row.receipt === receipt, `receipt ${key}`);

  // The last request from p3 has no reply. Only the survivor can reap it,
  // after store expiry. The other departing owner drains before its deadline.
  if (lost && job.offered === CUT - SPAN) {
    requireCondition(
      start < CUT &&
        CUT < expiry &&
        expiry <= end &&
        end <= CUT + LIMITS.recovery &&
        owner === "p3" &&
        writer === "p0",
      `scale-in recovery ${key}`,
    );
  } else {
    requireCondition(
      writer === owner && end < Math.min(expiry, processes[owner].stop),
      `stale settlement ${key}`,
    );
  }
  return start - ready;
}

export function verify(trace: unknown): Record<string, any> {
  const expected = manifest();
  const allowedKeys = new Set([
    ...Object.keys(expected),
    "admissions",
    "sessions",
    "wakes",
    "journal",
    "provider",
    "inventory",
  ]);
  const traceKeys = isPlainObject(trace) ? Object.keys(trace) : [];
  requireCondition(
    isPlainObject(trace) &&
      traceKeys.length === allowedKeys.size &&
      traceKeys.every((k) => allowedKeys.has(k)),
    "incomplete trace",
  );
  for (const [name, value] of Object.entries(expected)) {
    requireCondition(canonical(trace[name]) === canonical(value), `manifest ${name}`);
  }

  const sessions = indexRows(
    trace.sessions,
    "id process opened closed",
    new Set(["opened", "closed"]),
    new Set(),
    (s) => s.id,
  );
  const commits = indexRows(
    trace.admissions,
    "key committed",
    new Set(["committed"]),
    new Set(),
    (r) => r.key,
  );
  const inventory = indexRows(
    trace.inventory,
    "key state attempt owner",
    new Set(["attempt"]),
    new Set(["owner"]),
    (r) => r.key,
  );
  const wakes = indexRows(
    trace.wakes,
    "key source tick process",
    new Set(["tick"]),
    new Set(),
    (r) => r.key,
  );
  const journal = indexRows(
    trace.journal,
    "key attempt owner claim expires end writer state receipt",
    new Set(["attempt", "claim", "expires", "end"]),
    new Set(["receipt"]),
    (r) => `${r.key}\0${r.attempt}`,
  );
  const provider = indexRows(
    trace.provider,
    "key attempt process tick response effect receipt",
    new Set(["attempt", "tick"]),
    new Set(["effect", "receipt"]),
    (r) => `${r.key}\0${r.attempt}`,
  );

  const peak = peaks(journal.values(), provider.values(), sessions.values());
  const processes: Record<string, Record<string, any>> = {};
  for (const p of topology()) {
    processes[p.process] = p;
  }
  const sessionTuples = [...sessions.values()]
    .map((s) => [s.process, s.opened, s.closed])
    .sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0));
  const processTuples = Object.values(processes)
    .map((p) => [p.process, p.start, p.stop])
    .sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0));
  requireCondition(canonical(sessionTuples) === canonical(processTuples), "session coverage");

  const offerKeys = new Set<string>(expected.offers.map((job: Record<string, any>) => job.key));
  requireCondition(
    commits.size === offerKeys.size && [...commits.keys()].every((k) => offerKeys.has(k)),
    "admission coverage",
  );
  requireCondition(
    inventory.size === commits.size && [...inventory.keys()].every((k) => commits.has(k)),
    "inventory coverage",
  );

  const queues: Record<string, Record<string, number>> = {};
  const parked: string[] = [];
  const participants = new Map<number, Set<string>>();
  for (const job of expected.offers as Array<Record<string, any>>) {
    const key: string = job.key;
    const offered: number = job.offered;
    const phase = Math.floor(offered / SPAN);
    const qKey = `${phase}/${job.queue}`;
    if (!queues[qKey]) {
      queues[qKey] = {
        offered: 0,
        committed: 0,
        completed: 0,
        parked: 0,
        attempts: 0,
        max_age: 0,
        drain: 0,
      };
    }
    const stats = queues[qKey];
    stats.offered += 1;
    requireCondition(commits.get(key)!.committed === offered, `commit time ${key}`);
    stats.committed += 1;
    let ready: number = job.due;
    const attempts = job.kind === "retry" ? [1, 2] : [1];
    let lastRow!: Record<string, any>;
    for (const attempt of attempts) {
      const composite = `${key}\0${attempt}`;
      const row = journal.get(composite);
      journal.delete(composite);
      const request = provider.get(composite);
      provider.delete(composite);
      const age = verifyAttempt(job, attempt, ready, row, request, processes);
      lastRow = row!;
      if (job.kind === "timer" || job.kind === "signal") {
        const wake = wakes.get(key);
        wakes.delete(key);
        requireCondition(
          wake !== undefined &&
            wake.source === job.kind &&
            wake.process === lastRow.owner &&
            ready <= wake.tick &&
            wake.tick === lastRow.claim,
          `wake ${key}`,
        );
      }
      if (lastRow.claim < offered + SPAN) {
        let pSet = participants.get(phase);
        if (!pSet) {
          pSet = new Set();
          participants.set(phase, pSet);
        }
        pSet.add(lastRow.owner);
      }
      stats.max_age = Math.max(stats.max_age, age);
      stats.attempts += 1;
      ready = lastRow.end + 2; // backoff after a known negative response
    }
    stats.drain = Math.max(stats.drain, lastRow.end - offered);
    requireCondition(stats.drain <= LIMITS.drain, `drain ${key}`);
    const finalRow = inventory.get(key)!;
    requireCondition(
      finalRow.state === lastRow.state &&
        finalRow.attempt === lastRow.attempt &&
        finalRow.owner === null,
      `inventory mismatch ${key}`,
    );
    if (finalRow.state === "UnknownOutcome") {
      parked.push(key);
      stats.parked += 1;
    } else {
      stats.completed += 1;
    }
  }

  requireCondition(wakes.size === 0, "extra wake");
  requireCondition(journal.size === 0 && provider.size === 0, "extra attempt or provider request");
  for (let phase = 0; phase < REPLICAS.length; phase++) {
    const n = REPLICAS[phase];
    const observed = participants.get(phase) ?? new Set<string>();
    const wanted = new Set(Array.from({ length: n }, (_, i) => `p${i}`));
    requireCondition(
      observed.size === wanted.size && [...observed].every((p) => wanted.has(p)),
      `unused replica phase ${phase}`,
    );
  }

  // Seed 36 has two outstanding claims just after the tick-42 settlements
  // and before the survivor claims. Pin their original deadlines separately
  // so changing expiry and settlement together cannot authorise early recovery.
  const leaving = (trace.journal as Array<Record<string, any>>)
    .filter((r) => r.claim < CUT && CUT < r.end)
    .sort((a, b) => a.claim - b.claim);
  const leavingTuples = leaving.map((r) => [r.key, r.attempt, r.owner, r.claim, r.expires]);
  requireCondition(
    canonical(leavingTuples) ===
      canonical([
        ["2/busy/7", 1, "p2", 40, 44],
        ["2/busy/8", 1, "p3", 41, 44],
      ]),
    "scale-in ownership coverage",
  );

  return {
    mode: expected.mode,
    seed: expected.seed,
    peaks: peak,
    queues,
    parked,
    requests: (trace.provider as unknown[]).length,
    effects: (trace.provider as Array<Record<string, any>>).filter((r) => Boolean(r.effect)).length,
    receipts: (trace.provider as Array<Record<string, any>>).filter((r) => Boolean(r.receipt))
      .length,
    scale_in: leaving.map((r) => ({ ...r, ticks_after_cut: r.end - CUT })),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let stall = false;
  let emit = false;
  let check = false;
  for (const arg of args) {
    if (arg === "--stall") stall = true;
    else if (arg === "--emit") emit = true;
    else if (arg === "--check") check = true;
    else if (arg === "-h" || arg === "--help") {
      console.log("usage: r01.ts [--stall] [--emit | --check]");
      return;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if (emit && check) {
    console.error("error: --emit and --check are mutually exclusive");
    process.exit(2);
  }
  if (check && stall) {
    console.error("error: --stall only applies to generated fixtures");
    process.exit(2);
  }
  try {
    const trace = check ? parseJsonStrict(await Bun.stdin.text()) : fixture(stall);
    console.log(prettyCanonical(emit ? trace : verify(trace), 2));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`R01 synthetic refused: ${msg}`);
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
