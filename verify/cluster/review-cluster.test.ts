/** FL-40 constructed observations only. No worker, store or hosted installation. */
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import * as verifier from "./review-cluster.ts";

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

describe("Review", () => {
  let plan: Record<string, any>;
  let evidence: Record<string, any>;
  let provider: Record<string, any>;
  let run: Record<string, any>;
  let ledger: Record<string, any>;

  beforeEach(() => {
    [plan, evidence, provider] = bundle(claim(), claim("west"), claim("west", "c"));
    run = evidence.runs[evidence.runs.length - 1];
    ledger = provider.ledgers[provider.ledgers.length - 1];
  });

  function cli(expected: number, rawPlan: string | null = null): any {
    const folder = mkdtempSync(join(tmpdir(), "fl40-cli-"));
    try {
      const files: string[] = [];
      const pairs: Array<[string, Record<string, any>]> = [
        ["plan", plan],
        ["evidence", evidence],
        ["provider", provider],
      ];
      for (const [name, value] of pairs) {
        const path = join(folder, `${name}.json`);
        writeFileSync(path, name === "plan" && rawPlan !== null ? rawPlan : JSON.stringify(value));
        files.push(path);
      }
      const proc = Bun.spawnSync(
        ["bun", resolve(import.meta.dir, "review-cluster.ts"), ...files],
        { stdout: "pipe", stderr: "pipe" },
      );
      const stderr = proc.stderr.toString("utf8");
      expect(proc.exitCode).toBe(expected);
      return expected ? stderr : JSON.parse(proc.stdout.toString("utf8"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  function reject(target: Record<string, any> | any[], key: string | number, value: unknown, error: string | RegExp): void {
    const previous = (target as any)[key];
    try {
      (target as any)[key] = value;
      expect(() => verifier.check(plan, evidence, provider)).toThrow(
        typeof error === "string" ? new RegExp(error) : error,
      );
    } finally {
      (target as any)[key] = previous;
    }
  }

  test("test_missing_rehearsal", () => {
    const report = cli(0);
    expect(report.claims.length).toBe(3);
    expect(report.qualified).toBe(false);
    expect(report.independent_review_required).toBe(true);
    expect(report.scope).toBe("synthetic-only");
    for (const item of report.claims) {
      for (const r of Object.values(item.runs) as Array<Record<string, any>>) {
        expect([r.requests, r.effects, r.receipts]).toEqual([9, 9, 9]);
        expect(r.parked.length).toBe(5);
      }
    }
    delete run.exercises.R07;
    expect(cli(1)).toContain("R07");
  });

  test("test_register", () => {
    const docs = resolve(import.meta.dir, "../../docs");
    const register = readFileSync(join(docs, "workflow-engine-issues.md"), "utf8");
    const p3 = readFileSync(join(docs, "core-tickets/p3.md"), "utf8");
    const matrix = readFileSync(join(docs, "core-reliability.md"), "utf8").split(
      "### P3 · Cluster qualification",
    )[1];
    const foundExercises = [...p3.matchAll(/^\| (R\d+) \|/gm)].map((m) => m[1]);
    expect(foundExercises).toEqual([...verifier.EXERCISES]);
    for (const [caseName, issue] of Object.entries(verifier.ISSUES)) {
      const url = `https://github.com/${issue.replace("#", "/issues/")}`;
      expect(register.split(`${url})`).length - 1).toBe(1);
      expect(matrix).toContain(url);
      const row = p3.split(/\r?\n/).find((line) => line.startsWith(`| ${caseName} |`));
      expect(row).toBeDefined();
      expect(row!).toContain(url);
    }
  });

  test("test_malformed", () => {
    expect(cli(1, '{"claims":[],"claims":[]}')).toContain("duplicate field");
    expect(cli(1, '{"claims":[NaN]}')).toContain("FL-40 rejected");
    expect(cli(1, "")).toContain("FL-40 rejected");
    reject(run.recovery_ms, "R02", 0.5, "R02");
    reject(run.recovery_ms, "R02", Number.NaN, "R02");
    reject(run.exercises.R01[0], "rate_per_s", false, "R01");
  });

  test("test_distinct_nodes_and_measurements", () => {
    const extra = claim();
    extra.topology.nodes = 3;
    const [p, e, pr] = bundle(claim(), extra);
    e.runs[e.runs.length - 1].recovery_ms.R02 = 500;
    e.runs[e.runs.length - 1].cases.C094.view = "refreshed";
    pr.ledgers.reverse();
    expect(verifier.check(p, e, pr).claims.length).toBe(2);
    const nodes = e.runs[e.runs.length - 1].databases;
    nodes[2] = nodes[0];
    expect(() => verifier.check(p, e, pr)).toThrow(/reused database/);
  });

  test("test_swapped_regions_and_roles", () => {
    const runs = evidence.runs;
    // These two reports share the same builds and workload. The ledger
    // must still tie each run to the region in which it was captured.
    [runs[1].claim, runs[3].claim] = [runs[3].claim, runs[1].claim];
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/ledger context/);
    [runs[1].claim, runs[3].claim] = [runs[3].claim, runs[1].claim];
    runs[runs.length - 2].role = "repeat";
    runs[runs.length - 1].role = "initial";
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/ledger context/);
  });

  test("test_copied_capture", () => {
    const earlier = provider.ledgers[provider.ledgers.length - 2];
    for (const key of ["requests", "effects", "receipts"] as const) {
      reject(ledger, key, earlier[key], key.slice(0, -1));
      reject(ledger[key], 0, earlier[key][0], key.slice(0, -1));
    }
    for (const key of ["journal", "parked"] as const) {
      const rows = evidence.runs[evidence.runs.length - 2][key];
      reject(run, key, rows, key);
      reject(run[key], 0, rows[0], key);
    }
  });

  test("test_late_request_time", () => {
    // A plausible post-expiry time in the report still has to match
    // the request observed by the synthetic provider.
    reject(run.exercises.R03, "arrived", 14, "request late");
  });

  test("test_ledger_order", () => {
    for (const key of ["requests", "effects", "receipts"] as const) {
      reject(ledger, key, [...ledger[key]].reverse(), `${key} order`);
    }
  });

  test("test_matrix", () => {
    const runs = evidence.runs;
    reject(plan, "claims", [], "empty");
    reject(plan, "claims", [claim(), claim()], "duplicate");
    reject(plan, "claims", plan.claims.slice(0, -1), "undeclared");
    reject(plan, "format", "hosted", "synthetic");
    reject(run, "role", "initial", "repeated");
    reject(run.claim, "seed", 41, "frozen");
    reject(run.claim.new, "blood", "0.0.29", "undeclared");
    reject(run.claim.old, "source", "d".repeat(64), "undeclared");
    reject(run.claim.topology, "region", "east", "undeclared");
    reject(run, "installation", runs[runs.length - 2].installation, "reused");
    reject(run.processes[0], "build", "e".repeat(64), "build");
    reject(run, "cached", 0, "cached");
    reject(run, "status", "timed-out", "incomplete");
    reject(evidence, "runs", [...runs, run], "duplicate");
    reject(provider, "ledgers", provider.ledgers.slice(0, -1), "provider runs");
    evidence.runs.pop();
    provider.ledgers.pop();
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/claim\[2\].*repeat/);
    evidence.runs.pop();
    provider.ledgers.pop();
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/claim\[2\].*initial.*repeat/);
  });

  test("test_all_omissions", () => {
    for (const name of ["exercises", "cases", "recovery_ms"] as const) {
      for (const key of Object.keys(run[name])) {
        const omitted: Record<string, any> = {};
        for (const [k, v] of Object.entries(run[name])) {
          if (k !== key) omitted[k] = v;
        }
        reject(run, name, omitted, key);
      }
    }
  });

  test("test_scale", () => {
    const stages = run.exercises.R01;
    reject(stages[2], "workers", 3, "R01");
    reject(stages[stages.length - 1], "abandoned_leases", 1, "R01");
    reject(stages[stages.length - 1].cold, "completed", 1, "R01");
    reject(stages[0], "workers", true, "R01");
    reject(stages[0], "connections", 21, "R01");
    reject(stages[0], "rate_per_s", 51, "R01");
    reject(stages[0], "concurrency", 13, "R01");
    reject(run.recovery_ms, "R04", 501, "R04");
  });

  test("test_same_workload", () => {
    const queue = run.exercises.R01[0].hot;
    Object.assign(queue, { offered: 7, committed: 7, completed: 7 });
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/R01/);
  });

  test("test_topology", () => {
    const targets = [
      plan.claims[plan.claims.length - 1],
      ...evidence.runs.slice(-2).map((r: Record<string, any>) => r.claim),
    ];
    for (const row of targets) {
      row.topology.nodes = 3;
    }
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/database/);
  });

  test("test_ownership_and_promotion", () => {
    const ex = run.exercises;
    reject(ex.R02, "cuts", ex.R02.cuts.slice(0, -1), "R02");
    reject(ex.R02.cuts[4], "stale_ack", "accepted", "R02");
    reject(ex.R02, "loser", "committed", "R02");
    reject(ex.R03, "arrived", 11, "R03");
    reject(ex.R03, "new_dispatches", 1, "R03");
    reject(ex.R04, "synchronous", [], "R04");
    reject(ex.R04, "committed", ["commit"], "R04");
    reject(ex.R04, "lookup", "acked", "R04");
    reject(ledger, "acknowledged", [], "R04");
    reject(ex.R05, "behind", 101, "R05");
    reject(ex.R05, "beyond", 120, "R05");
    reject(ex.R05, "stale", "accepted", "R05");
    reject(plan.claims[0].topology, "promotion", "any", "durability");
  });

  test("test_mixed_versions", () => {
    const ex = run.exercises;
    reject(ex.R06, "drain_claims", 1, "R06");
    reject(ex.R06.in_flight, "decision", "accepted", "R06");
    reject(ex.R06, "incompatible_acks", 1, "R06");
    reject(ex.R06, "rollback", "unchecked", "R06");
    reject(ex, "R07", ex.R07.slice(0, 1), "R07");
    const activation = ex.R07[1];
    reject(activation, "activated_at", 9, "R07");
    reject(activation, "promoted_at", null, "R07");
    reject(activation, "current_writer", 1, "R07");
    reject(activation, "paused_claim", "accepted", "R07");
    reject(activation, "promoted", run.databases[0], "R07");
    reject(activation.refused[0], "writes", 1, "R07");
    reject(activation.refused[1], "build", "unknown", "R07");
  });

  test("test_C093_deployment", () => {
    const row = run.cases.C093;
    reject(row, "issue", "temporalio/temporal#13833", "C093");
    reject(row, "claims", [], "C093");
    reject(row, "discrepancy", false, "C093");
    reject(row, "handler", "retired", "C093");
    reject(run.inventory.after_drain, "retained", ["run-1"], "C093");
  });

  test("test_C094_owner", () => {
    const row = run.cases.C094;
    reject(row, "owner", row.former, "C094");
    reject(row, "decision", "accepted", "C094");
    reject(row.locked, "attempt", 0, "C094");
    reject(row.after, "revision", 3, "C094");
    reject(row, "emitted", ["duplicate"], "C094");
    reject(row, "receipt", "receipt-late", "C094");
  });

  test("test_C095_timer", () => {
    const row = run.cases.C095;
    reject(row, "database", run.databases[0], "C095");
    reject(row.before, "due", null, "C095");
    reject(row.before, "outbox", ["timer@100"], "C095");
    reject(row.lost_reply, "due", 100, "C095");
    reject(row.lost_reply, "outbox", [], "C095");
    reject(row.lost_reply, "outbox", ["timer@100", "timer@100"], "C095");
  });

  test("test_ledger", () => {
    const targets: Array<[Record<string, any>, string]> = [
      [run, "journal"],
      [run, "parked"],
      [ledger, "requests"],
      [ledger, "effects"],
      [ledger, "receipts"],
    ];
    for (const [where, key] of targets) {
      const rows = where[key];
      reject(where, key, rows.slice(0, -1), key.replace(/s$/, ""));
      reject(where, key, [...rows, rows[0]], "duplicate");
      reject(where, key, [...rows, { ...rows[0], key: "ghost" }], "unaccounted");
    }
    reject(ledger.requests[0], "payload", "changed", "request");
    reject(ledger.effects[0], "payload", "changed", "effect");
    reject(ledger.receipts[0], "delivered", true, "receipt");
    // All exports agree on the omission. The schedule still requires the late request.
    for (const [where, key] of targets) {
      where[key] = (where[key] as Array<Record<string, any>>).filter((r) => r.key !== "late");
    }
    expect(() => verifier.check(plan, evidence, provider)).toThrow(/request late/);
  });

  test("test_uncertainty", () => {
    const items: Record<string, Record<string, any>> = {};
    for (const row of run.journal) {
      items[row.key] = row;
    }
    reject(items.late, "state", "Completed", "journal");
    reject(items.late, "attempt", 2, "journal");
    const reviewed = items["pause/after-effect"];
    reject(reviewed, "review", null, "journal");
    reject(reviewed.review, "reviewed_attempt", 2, "journal");
    reject(reviewed.review, "reference", "receipt-late", "journal");
    reject(reviewed, "history", ["InFlight", "Completed"], "journal");
    reject(
      items.late,
      "history",
      ["InFlight", "UnknownOutcome", "InFlight", "UnknownOutcome"],
      "journal",
    );
  });
});
