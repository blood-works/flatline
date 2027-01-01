/** Synthetic claim, run/ledger sample, and bundle fixtures for FL-40 review tests. */
export function claim(region = "east", candidate = "b"): Record<string, any> {
  const build = (label: string) => ({
    flatline: `0.1.1-${label}`,
    blood: "0.0.28",
    source: label.repeat(64),
  });
  return {
    topology: {
      region,
      postgres: "16.16",
      nodes: 2,
      synchronous_commit: "on",
      promotion: "synchronous-only",
      endpoint: "private-primary",
    },
    old: build("a"),
    new: build(candidate),
    seed: 40,
    workload: { hot: 8, cold: 2, timers: 1, signals: 2, retries: 1 },
    limits: {
      recovery_ms: 500,
      concurrency: 12,
      rate_per_s: 50,
      connections: 20,
      skew_ms: 5,
    },
  };
}

export function sample(
  plan: Record<string, any>,
  role: string,
  serial: number,
): [Record<string, any>, Record<string, any>] {
  const prefix = `mock-${serial}-${role}`;
  const header = { run: prefix, role, claim: structuredClone(plan) };
  const journal: Array<Record<string, any>> = [];
  const requests: Array<Record<string, any>> = [];
  const effects: Array<Record<string, any>> = [];
  const receipts: Array<Record<string, any>> = [];
  const parked: Array<Record<string, any>> = [];

  function operation(
    key: string,
    opts: { lost?: boolean; unresolved?: boolean; sent?: boolean } = {},
  ): string {
    const lost = opts.lost ?? false;
    const unresolved = opts.unresolved ?? false;
    const sent = opts.sent ?? true;
    const command = { run: prefix, key, attempt: 1, payload: `value-${key}` };
    const receipt = `receipt-${key.replaceAll("/", "-")}`;
    if (sent) {
      requests.push(key === "late" ? { ...command, arrived: 13 } : { ...command });
      effects.push({ run: prefix, key, payload: command.payload, receipt });
      receipts.push({ run: prefix, key, receipt, delivered: !lost });
    }
    let review: Record<string, any> | null = null;
    if (unresolved || !sent) {
      parked.push({ run: prefix, key, attempt: 1, reason: "receipt uncertain" });
    } else if (lost) {
      review = {
        actor: "operator",
        reviewed_attempt: 1,
        decision: "ConfirmedSucceeded",
        reference: receipt,
      };
    }
    let history = ["InFlight", "Completed"];
    if (unresolved || !sent) {
      history = ["InFlight", "UnknownOutcome"];
    } else if (lost) {
      history = ["InFlight", "UnknownOutcome", "ConfirmedSucceeded", "Completed"];
    }
    journal.push({
      ...command,
      history,
      state: unresolved || !sent ? "UnknownOutcome" : "Completed",
      receipt: sent && !unresolved ? receipt : null,
      review,
    });
    return key;
  }

  const queue = (n: number) => ({
    offered: n,
    committed: n,
    completed: n,
    parked: 0,
    age_ms: 10,
    drain_ms: 40,
  });

  const scale = [1, 3, 6, 1].map((count) => ({
    workers: count,
    hot: queue(8),
    cold: queue(2),
    concurrency: count,
    connections: count + 1,
    rate_per_s: 10,
    abandoned_leases: 0,
    timers: 1,
    signals: 2,
    retries: 1,
  }));

  const cuts: Array<Record<string, any>> = [];
  for (const fault of ["kill", "pause", "restart"]) {
    for (const cut of ["before-send", "after-effect", "during-ack"]) {
      const key = operation(`${fault}/${cut}`, {
        sent: cut !== "before-send",
        lost: cut !== "before-send",
      });
      cuts.push({
        fault,
        cut,
        key,
        stale_write: "rejected",
        stale_ack: "rejected",
        survivor: "drained",
      });
    }
  }
  const winner = operation("winner");
  const late = operation("late", { lost: true, unresolved: true });
  const commit = operation("commit");
  const skew = operation("skew", { sent: false });
  const protocols = ["normal", "promotion"].map((mode) => ({
    mode,
    readers_at: 10,
    isolated_at: 11,
    rollback_at: 12,
    activated_at: 13,
    first_write_at: 14,
    durable_protocol: 2,
    current_writer: 2,
    promoted_at: mode === "promotion" ? 13 : null,
    paused_claim: "rejected",
    stale_settlement: "rejected",
    promoted: mode === "promotion" ? `${prefix}-standby` : null,
    rollback_after: "refused",
    refused: ["existing", "restart"].map((conn) => ({
      connection: conn,
      build: plan.old.source,
      observed_protocol: 2,
      writes: 0,
      decision: "rejected",
    })),
  }));

  const old = `${prefix}-old`;
  const newer = `${prefix}-new`;
  const primary = `${prefix}-primary`;
  const promoted = `${prefix}-standby`;
  const extraDbs: string[] = [];
  for (let n = 2; n < plan.topology.nodes; n++) {
    extraDbs.push(`${prefix}-standby-${n}`);
  }
  const run: Record<string, any> = {
    ...header,
    cached: false,
    status: "complete",
    installation: `${prefix}-install`,
    processes: [
      {
        process: old,
        deployment: `${old}-deploy`,
        replica: `${old}-replica`,
        build: plan.old.source,
      },
      {
        process: newer,
        deployment: `${newer}-deploy`,
        replica: `${newer}-replica`,
        build: plan.new.source,
      },
    ],
    databases: [primary, promoted, ...extraDbs],
    journal,
    parked,
    inventory: {
      claims: ["claim-1"],
      retained: ["run-1"],
      after_drain: { claims: [], retained: [] },
    },
    exercises: {
      R01: scale,
      R02: { cuts, winner, loser: "ignored", redelivery: "same-receipt" },
      R03: {
        isolated: true,
        provider_reachable: true,
        new_dispatches: 0,
        last_check: 10,
        expired: 12,
        arrived: 13,
        key: late,
        settlement: "rejected",
      },
      R04: {
        primary,
        promoted,
        endpoint: "private-primary",
        synchronous: [promoted],
        under_load: true,
        committed: ["acked", commit],
        lost_reply: commit,
        lookup: commit,
        resumed_after_lookup: true,
      },
      R05: {
        written: 100,
        expires: 120,
        behind: 96,
        beyond: 123,
        regression: "rejected",
        stale: "rejected",
        parked: skew,
        monitor: "store samples",
        blind_spot: "between durable samples",
      },
      R06: {
        overlap: [old, newer],
        grace_ms: 50,
        drain_claims: 0,
        forced_kill: true,
        in_flight: { handler: old, replacement: newer, decision: "refused" },
        incompatible_dispatches: 0,
        incompatible_acks: 0,
        rollback: "compatible-copy",
      },
      R07: protocols,
    },
    cases: {
      C093: {
        issue: "temporalio/temporal#14013",
        process: old,
        dropped: true,
        summary: "draining",
        claims: ["claim-1"],
        retained: ["run-1"],
        handler: "kept",
        retirement: "refused",
        discrepancy: true,
        stale_after_drain: "draining",
        corrected: "drained",
      },
      C094: {
        issue: "temporalio/temporal#13833",
        key: winner,
        former: old,
        owner: newer,
        timeline: ["cached", "transfer", "complete", "locked", "reject"],
        cached: { state: "Running", revision: 1, attempt: 0 },
        locked: { state: "Completed", revision: 2, attempt: 1 },
        after: { state: "Completed", revision: 2, attempt: 1 },
        receipt: "receipt-winner",
        view: "flagged",
        decision: "rejected",
        emitted: [],
      },
      C095: {
        issue: "temporalio/temporal#11932",
        database: promoted,
        deadline: 100,
        before: { due: 100, outbox: [] },
        lost_reply: { due: null, outbox: ["timer@100"] },
      },
    },
  };
  run.recovery_ms = Object.fromEntries(Object.keys(run.exercises).map((k) => [k, 20]));
  const ledger = {
    run: prefix,
    database: primary,
    acknowledged: ["acked"],
    context: { role, installation: `${prefix}-install`, claim: structuredClone(plan) },
    requests,
    effects,
    receipts,
  };
  return [run, ledger];
}

export function bundle(
  ...claims: Array<Record<string, any>>
): [Record<string, any>, Record<string, any>, Record<string, any>] {
  const runs: Array<Record<string, any>> = [];
  const ledgers: Array<Record<string, any>> = [];
  for (let serial = 0; serial < claims.length; serial++) {
    const plan = claims[serial];
    for (const role of ["initial", "repeat"]) {
      const [run, ledger] = sample(plan, role, serial);
      runs.push(run);
      ledgers.push(ledger);
    }
  }
  return [{ format: "FL-40-synthetic-v1", claims: [...claims] }, { runs }, { ledgers }];
}
