/** Per-run and full-matrix consistency verification for FL-40 synthetic cluster reviews. */
import { canonical, toBigInt } from "../../verdicts/history-verdict.ts";
import {
  CUTS,
  EXERCISES,
  fields,
  identity,
  index,
  isPlainObject,
  ISSUES,
  number,
  requireCondition,
  same,
} from "../review-cluster.ts";
import {
  checkCases,
  checkProtocol,
  checkScale,
  reconcile,
  validatePlan,
} from "./validators.ts";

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
