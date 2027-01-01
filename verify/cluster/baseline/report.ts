/** End-to-end FL-35 baseline capture verification and gzip/JSON capture loader. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { isJsonInt, parseJsonStrict, toBigInt } from "../../verdicts/history-verdict.ts";
import { deepEqual } from "../cluster-harness.ts";
import { checkJournal, countStrings, indexTable, verifyOperations } from "./journal.ts";
import {
  checkPlan,
  COUNT,
  digest,
  LIMIT,
  NS,
  PLAN,
  requireCondition,
  round2,
  UUID_V4_RE,
} from "./queries.ts";

export function verify(evidence: Record<string, any>): Record<string, any> {
  checkPlan(PLAN);
  requireCondition(evidence.manifest === digest(PLAN), "manifest drift");
  const info = evidence.build as Record<string, any>;
  requireCondition(
    typeof info.blood === "string" &&
      info.blood.startsWith("blood 0.0.28 ") &&
      Boolean(info.python || info.bun) &&
      Boolean(info.sqlite_reader) &&
      Boolean(info.platform) &&
      typeof info.evaluated === "string" &&
      /^[0-9a-f]{64}$/.test(info.evaluated) &&
      typeof info.binary_sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(info.binary_sha256),
    "build identity",
  );
  const runs = evidence.runs as Array<Record<string, any>>;
  requireCondition(
    deepEqual(
      runs.map((r) => r.phase),
      ["seed", "drain", "reopen-1", "reopen-2"],
    ),
    "phase order",
  );
  const owners = new Set(runs.map((r) => String(r.owner).toLowerCase()));
  requireCondition(
    owners.size === runs.length && [...owners].every((o) => UUID_V4_RE.test(o)),
    "reused process identity",
  );
  const [seed, drain, ...reopens] = runs;
  const { before, after } = evidence;
  let end = 0n;
  const initial = digest(before);
  const settled = digest(after);
  for (const run of runs) {
    const timeout = toBigInt(LIMIT[run === seed ? "seed_timeout_s" : "worker_timeout_s"]);
    const startNs = toBigInt(run.start_ns);
    const elapsedNs = toBigInt(run.elapsed_ns);
    requireCondition(startNs >= end, "overlapping workers");
    requireCondition(0n < elapsedNs && elapsedNs < timeout * NS, `${run.phase}: deadline`);
    end = startNs + elapsedNs;
    requireCondition(
      0n < toBigInt(run.bytes) && toBigInt(run.bytes) <= toBigInt(LIMIT.journal_limit_bytes),
      `${run.phase}: journal size`,
    );
    requireCondition(
      run.journal === (run === seed ? initial : settled),
      `${run.phase}: journal changed`,
    );
  }
  requireCondition(
    end - toBigInt(drain.start_ns) < toBigInt(PLAN.lease_ns),
    "reopen outside malformed input lease",
  );
  requireCondition((seed.samples as unknown[]).length === 0, "seed output");
  checkJournal(before);
  const [totals, parked] = checkJournal(after, drain.owner);
  requireCondition(deepEqual(totals, PLAN.queues), "queue accounting");
  requireCondition(deepEqual(before.workflows, after.workflows), "changed workflow");
  for (const [table, key] of [
    ["intents", "idempotency_key"],
    ["signals", "signal_id"],
    ["timers", "timer_id"],
  ] as const) {
    const current = indexTable(after, table, key);
    for (const [identity, row] of indexTable(before, table, key).entries()) {
      requireCondition(
        current.has(identity) &&
          toBigInt(row.created_at_ns) === toBigInt(current.get(identity)!.created_at_ns),
        `${identity}: replaced`,
      );
      if (table === "intents" && row.status === "InFlight") {
        requireCondition(
          toBigInt(current.get(identity)!.updated_at_ns) >= toBigInt(row.lease_expires_at_ns),
          `${identity}: recovery before expiry`,
        );
      }
    }
  }
  requireCondition(
    deepEqual(after.audit_log.slice(0, before.audit_log.length), before.audit_log),
    "prior audit changed",
  );
  for (const run of [drain, ...reopens]) {
    const polls = run.samples as Array<Record<string, any>>;
    requireCondition(
      polls.length >= 2 && (run === drain || polls.length === 2),
      "idle poll count",
    );
    for (let turn = 0; turn < polls.length; turn++) {
      const s = polls[turn];
      requireCondition(s.queue === (turn % 2 ? "minor" : "busy"), "poll order");
      for (const k of ["recovered", "fired", "delivered", "finished_ns", "oldest_ns"] as const) {
        requireCondition(isJsonInt(s[k]) && toBigInt(s[k]) >= 0n, "poll values");
      }
      if (turn >= polls.length - 2) {
        requireCondition(
          !s.key && !s.recovered && !s.fired && !s.delivered && !s.malformed,
          "unexpected idle work",
        );
      }
    }
  }
  const samples = drain.samples as Array<Record<string, any>>;
  const progress = verifyOperations(after, samples, COUNT);
  for (const [queue, metrics] of Object.entries(progress)) {
    const times = samples
      .filter((s) => s.queue === queue && s.key)
      .map((s) => toBigInt(s.finished_ns));
    requireCondition(
      0n < times[0] && times[0] < toBigInt(LIMIT.first_progress_s) * NS,
      `${queue}: first progress`,
    );
    const gaps: bigint[] = [];
    for (let i = 1; i < times.length; i++) {
      gaps.push(times[i] - times[i - 1]);
    }
    const maxGapLimit = toBigInt(LIMIT.max_progress_gap_s) * NS;
    requireCondition(
      gaps.every((g) => 0n <= g && g < maxGapLimit) &&
        times[times.length - 1] <= toBigInt(drain.elapsed_ns),
      `${queue}: progress gap`,
    );
    let maxGap = 0n;
    for (const g of gaps) {
      if (g > maxGap) maxGap = g;
    }
    metrics.max_gap_ms = round2(Number(maxGap) / 1e6);
    metrics.last_ms = round2(Number(times[times.length - 1]) / 1e6);
  }
  // A single worker's monotonic clock spans both queues. Audit wall times
  // have different sampling points and cannot substitute for these readings.
  const finishes = samples.filter((s) => s.key).map((s) => toBigInt(s.finished_ns));
  for (let i = 1; i < finishes.length; i++) {
    requireCondition(finishes[i - 1] <= finishes[i], "completion clock regressed");
  }
  return {
    scope: "offline file SQLite only",
    manifest: evidence.manifest,
    build: evidence.build,
    phases: runs.map((r) => {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(r)) {
        if (k !== "samples") out[k] = v;
      }
      return out;
    }),
    queues: totals,
    progress,
    unknown_outcome: parked,
    signals: countStrings(after.signals.map((s: Record<string, any>) => String(s.status))),
    timers: after.timers.length,
    audit_rows: after.audit_log.length,
    evidence_sha256: digest(evidence),
  };
}

export function loadCaptureFile(filePath: string): Record<string, any> {
  const bytes = readFileSync(filePath);
  const text = filePath.endsWith(".gz")
    ? gunzipSync(bytes).toString("utf8")
    : bytes.toString("utf8");
  return parseJsonStrict(text) as Record<string, any>;
}
