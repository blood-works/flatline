#!/usr/bin/env bun
/** FL-40 offline consistency check for a bounded synthetic plan, reports and provider ledger. */
import { readFileSync } from "node:fs";

import { canonical, isJsonInt, record, toBigInt } from "../verdicts/history-verdict.ts";

export const EXERCISES = ["R01", "R02", "R03", "R04", "R05", "R06", "R07"] as const;

export const ISSUES: Readonly<Record<string, string>> = {
  C093: "temporalio/temporal#14013",
  C094: "temporalio/temporal#13833",
  C095: "temporalio/temporal#11932",
};

export const CUTS: ReadonlyArray<readonly [string, string]> = [
  "kill",
  "pause",
  "restart",
].flatMap((fault) =>
  (["before-send", "after-effect", "during-ack"] as const).map(
    (cut) => [fault, cut] as const,
  ),
);

const MAX_U64 = (1n << 64n) - 1n;

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireCondition(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message);
  }
}

export function fields(
  obj: unknown,
  names: Iterable<string> | Record<string, unknown>,
  label: string,
): asserts obj is Record<string, any> {
  requireCondition(isPlainObject(obj), `${label} must be an object`);
  const expectedNames = Array.isArray(names)
    ? names
    : Symbol.iterator in Object(names)
      ? [...(names as Iterable<string>)]
      : Object.keys(names as Record<string, unknown>);
  const expectedSet = new Set(expectedNames);
  const actualSet = new Set(Object.keys(obj));
  const missing = [...expectedSet].filter((k) => !actualSet.has(k)).sort();
  const extra = [...actualSet].filter((k) => !expectedSet.has(k)).sort();
  requireCondition(
    missing.length === 0 && extra.length === 0,
    `${label} missing [${missing.join(", ")}], extra [${extra.join(", ")}]`,
  );
}

export function same(observed: unknown, expected: unknown, label: string): void {
  // JSON booleans, floats and integers must not compare interchangeably.
  if (isPlainObject(expected)) {
    fields(observed, Object.keys(expected), label);
    for (const [key, value] of Object.entries(expected)) {
      same(observed[key], value, `${label}.${key}`);
    }
  } else if (Array.isArray(expected)) {
    requireCondition(
      Array.isArray(observed) && observed.length === expected.length,
      `${label} expected ${expected.length} rows`,
    );
    for (let i = 0; i < expected.length; i++) {
      same(observed[i], expected[i], `${label}[${i}]`);
    }
  } else if (expected === null) {
    requireCondition(observed === null, `${label} expected null, found ${JSON.stringify(observed)}`);
  } else if (typeof expected === "boolean") {
    requireCondition(
      typeof observed === "boolean" && observed === expected,
      `${label} expected ${String(expected)}, found ${JSON.stringify(observed)}`,
    );
  } else if (typeof expected === "string") {
    requireCondition(
      typeof observed === "string" && observed === expected,
      `${label} expected ${JSON.stringify(expected)}, found ${JSON.stringify(observed)}`,
    );
  } else if (isJsonInt(expected)) {
    requireCondition(
      isJsonInt(observed) && toBigInt(observed) === toBigInt(expected),
      `${label} expected ${String(expected)}, found ${String(observed)}`,
    );
  } else {
    requireCondition(
      typeof observed === typeof expected && observed === expected,
      `${label} expected ${String(expected)}, found ${String(observed)}`,
    );
  }
}

export function number(
  n: unknown,
  label: string,
  minimum: number | bigint = 1,
  maximum: number | bigint = MAX_U64,
): number | bigint {
  requireCondition(
    isJsonInt(n) && toBigInt(n) >= toBigInt(minimum) && toBigInt(n) <= toBigInt(maximum),
    `${label} outside [${minimum}, ${maximum}]`,
  );
  return n;
}

export function identity(value: unknown, label: string): string {
  requireCondition(
    typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value),
    `invalid ${label}`,
  );
  return value;
}

export function index(
  rows: unknown,
  field: string,
  label: string,
): Record<string, Record<string, any>> {
  requireCondition(Array.isArray(rows), `missing ${label} list`);
  const result: Record<string, Record<string, any>> = {};
  for (const row of rows) {
    requireCondition(isPlainObject(row) && typeof row[field] === "string", `invalid ${label} ${field}`);
    const name: string = row[field];
    requireCondition(!Object.prototype.hasOwnProperty.call(result, name), `duplicate ${label} ${name}`);
    result[name] = row;
  }
  return result;
}

export function validatePlan(plan: Record<string, any>): Record<string, number> {
  fields(plan, ["format", "claims"], "plan");
  same(plan.format, "FL-40-synthetic-v1", "synthetic format");
  requireCondition(Array.isArray(plan.claims) && plan.claims.length > 0, "empty claims");
  const claims: Record<string, number> = {};
  for (let i = 0; i < plan.claims.length; i++) {
    const claim = plan.claims[i];
    fields(claim, ["topology", "old", "new", "seed", "workload", "limits"], "claim");
    const top = claim.topology;
    fields(
      top,
      ["region", "postgres", "nodes", "synchronous_commit", "promotion", "endpoint"],
      "topology",
    );
    identity(top.region, "region");
    requireCondition(/^16\.\d+$/.test(identity(top.postgres, "postgres")), "expected PostgreSQL 16");
    number(top.nodes, "database nodes", 2);
    requireCondition(
      top.endpoint === "private-primary" &&
        top.synchronous_commit === "on" &&
        top.promotion === "synchronous-only",
      "unverified durability profile",
    );
    for (const writer of ["old", "new"] as const) {
      const build = claim[writer];
      fields(build, ["flatline", "blood", "source"], writer);
      for (const name of ["flatline", "blood"] as const) {
        requireCondition(
          /^\d+\.\d+\.\d+([-+].+)?$/.test(identity(build[name], name)),
          `missing exact ${name} version`,
        );
      }
      requireCondition(/^[0-9a-f]{64}$/.test(identity(build.source, "source")), "bad source");
    }
    requireCondition(claim.old.source !== claim.new.source, "identical builds");
    number(claim.seed, "seed", 0);
    const load = claim.workload;
    fields(load, ["hot", "cold", "timers", "signals", "retries"], "workload");
    for (const [key, count] of Object.entries(load)) {
      number(count, key);
    }
    requireCondition(toBigInt(load.hot) > toBigInt(load.cold), "R01 missing skew");
    const limits = claim.limits;
    fields(
      limits,
      ["recovery_ms", "concurrency", "rate_per_s", "connections", "skew_ms"],
      "limits",
    );
    for (const [name, limit] of Object.entries(limits)) {
      number(limit, name);
    }
    const key = canonical([top, claim.old, claim.new]);
    requireCondition(!Object.prototype.hasOwnProperty.call(claims, key), "duplicate topology and version pair");
    claims[key] = i;
  }
  return claims;
}

export function checkScale(
  stages: unknown,
  limits: Record<string, any>,
  load: Record<string, any>,
): void {
  requireCondition(Array.isArray(stages) && stages.length === 4, "R01 missing scale stage");
  const expectedWorkers = [1, 3, 6, 1];
  for (let idx = 0; idx < expectedWorkers.length; idx++) {
    const stage = stages[idx];
    const count = expectedWorkers[idx];
    fields(
      stage,
      [
        "workers",
        "hot",
        "cold",
        "concurrency",
        "connections",
        "rate_per_s",
        "abandoned_leases",
        "timers",
        "signals",
        "retries",
      ],
      "R01",
    );
    same(stage.workers, count, "R01 workers");
    same(stage.abandoned_leases, 0, "R01 leases");
    for (const k of ["concurrency", "connections", "rate_per_s"] as const) {
      number(stage[k], `R01 ${k}`, 1, limits[k]);
    }
    for (const k of ["timers", "signals", "retries"] as const) {
      same(stage[k], load[k], `R01 ${k}`);
    }
    // This control offers only internal work during scaling. No parked provider calls.
    for (const name of ["hot", "cold"] as const) {
      const queue = stage[name];
      requireCondition(isPlainObject(queue), `R01 ${name} must be an object`);
      const offered = load[name];
      const age = number(queue.age_ms, "R01 age", 0, limits.recovery_ms);
      const drain = number(queue.drain_ms, "R01 drain", age, limits.recovery_ms);
      same(
        queue,
        {
          offered,
          committed: offered,
          completed: offered,
          parked: 0,
          age_ms: age,
          drain_ms: drain,
        },
        `R01 ${name}`,
      );
    }
  }
}

export function reconcile(run: Record<string, any>, ledger: Record<string, any>): string {
  // Account from the prescribed cuts, never from either export's own totals.
  fields(
    ledger,
    ["run", "context", "database", "acknowledged", "requests", "effects", "receipts"],
    "ledger",
  );
  same(
    ledger.context,
    { role: run.role, installation: run.installation, claim: run.claim },
    "ledger context",
  );
  const capture: string = run.run;
  const journal = index(run.journal, "key", "journal");
  const parked = index(run.parked, "key", "parked");
  const requests = index(ledger.requests, "key", "request");
  const effects = index(ledger.effects, "key", "effect");
  const receipts = index(ledger.receipts, "key", "receipt");
  const seen = new Set<string>();
  const sentKeys: string[] = [];

  function popKey(map: Record<string, Record<string, any>>, key: string): Record<string, any> | null {
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      const val = map[key];
      delete map[key];
      return val;
    }
    return null;
  }

  function operation(
    key: string,
    opts: { sent?: boolean; lost?: boolean; pending?: boolean; arrival?: number | bigint | null } = {},
  ): string | null {
    const sent = opts.sent ?? true;
    const lost = opts.lost ?? false;
    const pending = opts.pending ?? false;
    const arrival = opts.arrival ?? null;
    const command = { run: capture, key, attempt: 1, payload: `value-${key}` };
    let receipt: string | null = null;
    if (sent) {
      sentKeys.push(key);
      const request = arrival !== null ? { ...command, arrived: arrival } : command;
      same(popKey(requests, key), request, `request ${key}`);
      const effect = popKey(effects, key);
      requireCondition(effect !== null, `missing effect ${key}`);
      receipt = identity(effect.receipt, "receipt");
      requireCondition(!seen.has(receipt), `reused receipt ${receipt}`);
      seen.add(receipt);
      same(
        effect,
        { run: capture, key, payload: command.payload, receipt },
        `effect ${key}`,
      );
      same(
        popKey(receipts, key),
        { run: capture, key, receipt, delivered: !lost },
        `receipt ${key}`,
      );
    }
    let review: Record<string, any> | null = null;
    if (pending) {
      same(
        popKey(parked, key),
        { run: capture, key, attempt: 1, reason: "receipt uncertain" },
        `parked ${key}`,
      );
    } else if (lost) {
      review = {
        actor: "operator",
        reviewed_attempt: 1,
        decision: "ConfirmedSucceeded",
        reference: receipt,
      };
    }
    const history = ["InFlight"];
    if (lost || !sent) history.push("UnknownOutcome");
    if (review) history.push("ConfirmedSucceeded");
    if (!pending) history.push("Completed");
    same(
      popKey(journal, key),
      {
        ...command,
        history,
        state: pending ? "UnknownOutcome" : "Completed",
        receipt: pending ? null : receipt,
        review,
      },
      `journal ${key}`,
    );
    return receipt;
  }

  for (const [fault, cut] of CUTS) {
    const sent = cut !== "before-send";
    operation(`${fault}/${cut}`, { sent, lost: sent, pending: !sent });
  }
  const winner = operation("winner")!;
  operation("late", { lost: true, pending: true, arrival: run.exercises.R03.arrived });
  operation("commit");
  operation("skew", { sent: false, pending: true });

  for (const [name, rows] of [
    ["journal", journal],
    ["parked", parked],
    ["requests", requests],
    ["effects", effects],
    ["receipts", receipts],
  ] as const) {
    const remaining = Object.keys(rows).sort();
    requireCondition(remaining.length === 0, `unaccounted ${name} [${remaining.join(", ")}]`);
  }
  // The synthetic cuts run serially, so each provider stream must also
  // preserve that schedule. Indexing by key alone loses this information.
  for (const table of ["requests", "effects", "receipts"] as const) {
    same(
      (ledger[table] as Array<Record<string, any>>).map((row) => row.key),
      sentKeys,
      `${table} order`,
    );
  }
  return winner;
}

export function checkProtocol(rows: unknown, old: string, promoted: string): void {
  const modes = index(rows, "mode", "R07");
  fields(modes, ["normal", "promotion"], "R07");
  for (const [mode, row] of Object.entries(modes)) {
    const timeKeys = [
      "readers_at",
      "isolated_at",
      "rollback_at",
      "activated_at",
      "first_write_at",
    ] as const;
    const times: Record<string, number | bigint> = {};
    for (const key of timeKeys) {
      times[key] = number(row[key], `R07 ${key}`);
    }
    const vals = timeKeys.map((k) => toBigInt(times[k]));
    for (let i = 1; i < vals.length; i++) {
      requireCondition(vals[i - 1] < vals[i], "R07 unsafe activation order");
    }
    const refused = (["existing", "restart"] as const).map((connection) => ({
      connection,
      build: old,
      observed_protocol: 2,
      writes: 0,
      decision: "rejected",
    }));
    same(
      row,
      {
        ...times,
        mode,
        durable_protocol: 2,
        current_writer: 2,
        paused_claim: "rejected",
        stale_settlement: "rejected",
        promoted: mode === "promotion" ? promoted : null,
        promoted_at: mode === "promotion" ? times.activated_at : null,
        rollback_after: "refused",
        refused,
      },
      `R07 ${mode}`,
    );
  }
}

export function checkCases(
  run: Record<string, any>,
  old: string,
  newer: string,
  promoted: string,
  winner: string,
): void {
  const cases = run.cases;
  fields(cases, Object.keys(ISSUES), "register cases");
  // The summary remains "draining" through the dropped update. Compare both
  // the live inventory and the empty inventory before accepting correction.
  const inventory = run.inventory;
  same(
    inventory,
    {
      claims: ["claim-1"],
      retained: ["run-1"],
      after_drain: { claims: [], retained: [] },
    },
    "C093 inventory",
  );
  same(
    cases.C093,
    {
      issue: ISSUES.C093,
      process: old,
      dropped: true,
      summary: "draining",
      claims: inventory.claims,
      retained: inventory.retained,
      handler: "kept",
      retirement: "refused",
      discrepancy: true,
      stale_after_drain: "draining",
      corrected: "drained",
    },
    "C093",
  );
  const current = { state: "Completed", revision: 2, attempt: 1 };
  const row = cases.C094;
  requireCondition(isPlainObject(row) && (row.view === "flagged" || row.view === "refreshed"), "C094 stale view");
  same(
    row,
    {
      issue: ISSUES.C094,
      key: "winner",
      former: old,
      owner: newer,
      timeline: ["cached", "transfer", "complete", "locked", "reject"],
      cached: { state: "Running", revision: 1, attempt: 0 },
      locked: current,
      after: current,
      receipt: winner,
      view: row.view,
      decision: "rejected",
      emitted: [],
    },
    "C094",
  );
  same(
    cases.C095,
    {
      issue: ISSUES.C095,
      database: promoted,
      deadline: 100,
      before: { due: 100, outbox: [] },
      lost_reply: { due: null, outbox: ["timer@100"] },
    },
    "C095",
  );
}

export function checkRun(
  run: Record<string, any>,
  ledger: Record<string, any>,
  identities: Set<string>,
): Record<string, any> {
  fields(
    run,
    [
      "run",
      "role",
      "claim",
      "cached",
      "status",
      "installation",
      "processes",
      "databases",
      "journal",
      "parked",
      "inventory",
      "exercises",
      "cases",
      "recovery_ms",
    ],
    "run",
  );
  requireCondition(run.cached === false && run.status === "complete", "cached or incomplete run");
  const claim = run.claim;
  const limits = claim.limits;

  function fresh(value: unknown, label: string): string {
    const id = identity(value, label);
    requireCondition(!identities.has(id), `reused ${label} ${id}`);
    identities.add(id);
    return id;
  }

  fresh(run.installation, "installation");
  requireCondition(
    Array.isArray(run.databases) && BigInt(run.databases.length) === toBigInt(claim.topology.nodes),
    "database node count",
  );
  const dbs = (run.databases as unknown[]).map((db) => fresh(db, "database"));
  const [primary, promoted] = dbs;
  requireCondition(Array.isArray(run.processes) && run.processes.length === 2, "process pair");
  const sides = ["old", "new"] as const;
  for (let i = 0; i < 2; i++) {
    const worker = run.processes[i];
    const version = sides[i];
    fields(worker, ["process", "deployment", "replica", "build"], "worker");
    for (const key of ["process", "deployment", "replica"] as const) {
      fresh(worker[key], key);
    }
    same(worker.build, claim[version].source, "process build");
  }
  const [old, newer] = (run.processes as Array<Record<string, any>>).map((w) => w.process as string);
  const ex = run.exercises;
  fields(ex, EXERCISES, "exercises");
  fields(run.recovery_ms, EXERCISES, "recovery");
  for (const [key, elapsed] of Object.entries(run.recovery_ms)) {
    number(elapsed, `${key} recovery`, 0, limits.recovery_ms);
  }

  checkScale(ex.R01, limits, claim.workload);
  const cuts = CUTS.map(([fault, cut]) => ({
    fault,
    cut,
    key: `${fault}/${cut}`,
    stale_write: "rejected",
    stale_ack: "rejected",
    survivor: "drained",
  }));
  same(
    ex.R02,
    { cuts, winner: "winner", loser: "ignored", redelivery: "same-receipt" },
    "R02",
  );

  const late = ex.R03;
  requireCondition(isPlainObject(late), "R03 must be an object");
  const checkVal = number(late.last_check, "R03 last_check");
  const expiry = number(late.expired, "R03 expired");
  const arrival = number(late.arrived, "R03 arrived");
  requireCondition(
    toBigInt(checkVal) < toBigInt(expiry) && toBigInt(expiry) < toBigInt(arrival),
    "R03 missing late request",
  );
  same(
    late,
    {
      isolated: true,
      provider_reachable: true,
      new_dispatches: 0,
      last_check: checkVal,
      expired: expiry,
      arrived: arrival,
      key: "late",
      settlement: "rejected",
    },
    "R03",
  );

  same(ledger.database, primary, "R04 ledger database");
  same(ledger.acknowledged, ["acked"], "R04 external acknowledgements");
  same(
    ex.R04,
    {
      primary,
      promoted,
      endpoint: claim.topology.endpoint,
      synchronous: [promoted],
      under_load: true,
      committed: [...ledger.acknowledged, "commit"],
      lost_reply: "commit",
      lookup: "commit",
      resumed_after_lookup: true,
    },
    "R04",
  );

  const clock = ex.R05;
  requireCondition(isPlainObject(clock), "R05 must be an object");
  const write = number(clock.written, "R05 written");
  const expires = number(clock.expires, "R05 expires");
  const behind = number(clock.behind, "R05 behind");
  const beyond = number(clock.beyond, "R05 beyond");
  // The two independent cuts sample the previous primary at write and expiry.
  const skewLimit = toBigInt(limits.skew_ms);
  requireCondition(
    toBigInt(behind) < toBigInt(write) &&
      toBigInt(write) < toBigInt(expires) &&
      toBigInt(expires) < toBigInt(beyond) &&
      toBigInt(write) - toBigInt(behind) <= skewLimit &&
      toBigInt(beyond) - toBigInt(expires) <= skewLimit,
    "R05 missing or out-of-bound clock cuts",
  );
  same(
    clock,
    {
      written: write,
      expires,
      behind,
      beyond,
      regression: "rejected",
      stale: "rejected",
      parked: "skew",
      monitor: "store samples",
      blind_spot: "between durable samples",
    },
    "R05",
  );

  requireCondition(isPlainObject(ex.R06), "R06 must be an object");
  const grace = number(ex.R06.grace_ms, "R06 grace");
  same(
    ex.R06,
    {
      overlap: [old, newer],
      grace_ms: grace,
      drain_claims: 0,
      forced_kill: true,
      in_flight: { handler: old, replacement: newer, decision: "refused" },
      incompatible_dispatches: 0,
      incompatible_acks: 0,
      rollback: "compatible-copy",
    },
    "R06",
  );

  checkProtocol(ex.R07, claim.old.source, promoted);
  const winner = reconcile(run, ledger);
  checkCases(run, old, newer, promoted, winner);

  return {
    run: run.run,
    installation: run.installation,
    recovery_ms: run.recovery_ms,
    requests: ledger.requests.length,
    effects: ledger.effects.length,
    receipts: ledger.receipts.length,
    parked: (run.parked as Array<Record<string, any>>).map((row) => row.key),
  };
}

export function check(
  plan: Record<string, any>,
  evidence: Record<string, any>,
  provider: Record<string, any>,
): Record<string, any> {
  const claims = validatePlan(plan);
  fields(evidence, ["runs"], "evidence");
  fields(provider, ["ledgers"], "provider");
  const runs = index(evidence.runs, "run", "run");
  const ledgers = index(provider.ledgers, "run", "ledger");
  fields(ledgers, Object.keys(runs), "provider runs");
  const reports: Array<{ claim: Record<string, any>; runs: Record<string, any> }> = (
    plan.claims as Array<Record<string, any>>
  ).map((claim) => ({ claim, runs: {} }));
  const identities = new Set<string>();
  for (const [name, run] of Object.entries(runs)) {
    identity(name, "run");
    try {
      const claim = run.claim;
      requireCondition(isPlainObject(claim), "missing claim");
      const key = canonical([claim.topology, claim.old, claim.new]);
      requireCondition(
        Object.prototype.hasOwnProperty.call(claims, key),
        "undeclared topology or version pair",
      );
      const report = reports[claims[key]];
      same(claim, report.claim, "frozen claim");
      const role = run.role;
      requireCondition(
        (role === "initial" || role === "repeat") &&
          !Object.prototype.hasOwnProperty.call(report.runs, role),
        "invalid or repeated role",
      );
      report.runs[role] = checkRun(run, ledgers[name], identities);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`run ${name}: ${msg}`);
    }
  }
  for (let i = 0; i < reports.length; i++) {
    fields(reports[i].runs, ["initial", "repeat"], `claim[${i}]`);
  }
  return {
    scope: "synthetic-only",
    qualified: false,
    independent_review_required: true,
    claims: reports,
    exercises: [...EXERCISES],
    cases: { ...ISSUES },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args.includes("-h") || args.includes("--help")) {
    console.error("usage: review-cluster.ts <plan> <evidence> <provider>");
    process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
  }
  try {
    const [plan, evidence, provider] = args.map((p) => record(readFileSync(p, "utf8")));
    console.log(canonical(check(plan, evidence, provider)));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`FL-40 rejected: ${msg}`);
    process.exit(1);
  }
}
