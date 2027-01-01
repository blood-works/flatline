/** Plan, scaling, ledger reconciliation, protocol activation, and issue-register validators for FL-40. */
import { canonical, toBigInt } from "../../verdicts/history-verdict.ts";
import {
  CUTS,
  fields,
  identity,
  index,
  isPlainObject,
  ISSUES,
  number,
  requireCondition,
  same,
} from "../review-cluster.ts";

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
