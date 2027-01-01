/** Challenge the saved local operations evidence independently of the live trials. */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { verify as verifyCalibration } from "./check-calibration.ts";
import { verify as verifyRestart } from "./check-restart.ts";
import {
  canonical,
  compareTexts,
  parseJsonStrict,
  record,
  toBigInt,
  verify as verifyHistory,
} from "./history-verdict.ts";

const REPORTS = resolve(import.meta.dir, "../evidence");
const TICK = 60_000_000_000;
const ROLES = ["expected", "historical", "candidate"] as const;
const APPLICATIONS: Readonly<Record<string, readonly [number, string]>> = {
  fulfil: [1200, "ship"],
  publish: [7, "notify"],
};

function readJsonl(name: string): Array<Record<string, any>> {
  return readFileSync(join(REPORTS, name), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((line) => parseJsonStrict(line) as Record<string, any>);
}

function sha256Bytes(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function tickNs(step: string): number | null {
  if (step === "timers" || step === "catchup") return 3 * TICK;
  if (["partial", "duplicate", "conflict", "complete", "converge"].includes(step)) return 5;
  if (["schedule", "migrate", "upgrade"].includes(step)) return null;
  if (step === "resend") return 0;
  if (
    "create send claim advance take-charge take-ship paid dead sent stale ack replay"
      .split(" ")
      .includes(step)
  ) {
    return 1;
  }
  throw new Error(`no fixture clock for ${step}`);
}

function intentKey(name: string, revision = 1, position = 0): string {
  return `5:batch/${revision}/${position}/${name.length}:${name}`;
}

function trace(header: Record<string, any>, records: Array<Record<string, any>>): string {
  return [header, ...records].map((row) => `${canonical(row)}\n`).join("");
}

function* mutations(
  kind: string,
  history: Array<Record<string, any>>,
): Generator<[number, string, Record<string, any>]> {
  const [, child] = APPLICATIONS[kind];
  const local = intentKey("index", 3, 1);
  const targets: Array<[string, string]> = [
    [kind, "payloads"],
    [child, "commands"],
    [child, "state"],
    ["timers", "signals"],
    ["catchup", "timers"],
    ["retry", "attempts"],
    ["exhaust", "attempts"],
    ["finish", "effects"],
  ];
  for (const [step, field] of targets) {
    const index = history.findIndex((r) => r.input.step === step);
    if (index === -1) throw new Error(`Missing step ${step}`);
    const changed = structuredClone(history[index]);
    if (field === "payloads") {
      changed[field][0] = kind === "fulfil" ? 12 : 8;
    } else if (field === "commands") {
      changed[field].reverse();
    } else if (field === "state") {
      changed[field] = 1;
    } else if (field === "signals") {
      changed[field][`timer:4:cron/${TICK}`][0] = "Processed";
    } else if (field === "timers") {
      changed[field].cron[1] = 4 * TICK;
    } else if (field === "attempts") {
      changed[field][local][0] = step === "retry" ? "DeadLetter" : "Pending";
    } else {
      changed[field] = [];
    }
    yield [index, field, changed];
  }
}

function challenge(
  folder: string,
  kind: string,
  headers: Record<string, Record<string, any>>,
  histories: Record<string, Array<Record<string, any>>>,
): Array<Record<string, any>> {
  const sources: Record<string, string> = {};
  for (const role of ROLES) {
    sources[role] = readFileSync(join(folder, `${role}.jsonl`), "utf8");
  }
  const check = (altered: Partial<Record<(typeof ROLES)[number], string>>) =>
    compareTexts([
      altered.expected ?? sources.expected,
      altered.historical ?? sources.historical,
      altered.candidate ?? sources.candidate,
    ]);
  const control = check({});
  writeFileSync(join(folder, "comparison.json"), canonical(control), "utf8");
  if (!control.match) throw new Error(`Control mismatch: ${canonical(control)}`);

  const results: Array<Record<string, any>> = [];
  for (const role of ROLES.slice(1)) {
    const original = histories[role];
    for (const [index, field, changed] of mutations(kind, original)) {
      const altered = [...original];
      altered[index] = changed;
      if (!(index < original.length - 1 && canonical(altered[altered.length - 1]) === canonical(original[original.length - 1]))) {
        throw new Error("changed final record");
      }
      const report = check({ [role]: trace(headers[role], altered) });
      const first = report.first;
      const wanted = original[index];
      const expectedFirst = {
        index,
        field,
        input: wanted.input,
        tick_ns: wanted.tick_ns,
        prior_receipts: index ? original[index - 1].receipts : {},
        expected: wanted[field],
        actual: changed[field],
      };
      if (
        report.source !== role ||
        canonical(first) !== canonical(expectedFirst) ||
        canonical(report.decisions) !== canonical({ expected: wanted, [role]: changed })
      ) {
        throw new Error(`Unexpected mutation comparison report: ${canonical(report)}`);
      }
      results.push({ source: role, ...first });
    }
  }
  if (results.length !== 16) throw new Error("incomplete mutation suite");
  return results;
}

function checkPressure(rows: Array<Record<string, any>>, combined = false): void {
  const [meta, ...cases] = rows;
  const reference = readJsonl("restart-diagnostic-256.jsonl")[0];
  for (const field of ["limits", "evaluated", "sha256"] as const) {
    expect(canonical(meta[field])).toBe(canonical(reference[field]));
  }
  expect([meta.hold_s, meta.cpu_tasks]).toEqual([1, 2]);
  const modes = combined ? ["combined"] : ["before", "lock", "cpu", "writes", "after"];
  const expected: Array<[string, number, number, string]> = [];
  for (const [store, workers, size] of [
    ["sqlite", 8, 128],
    ["pg", 1, 256],
    ["sqlite", 32, 256],
  ] as const) {
    for (const mode of modes) {
      expected.push([store, workers, size, mode]);
    }
  }
  expect(cases.map((r) => [r.store, r.workers, r.size, r.mode])).toEqual(expected);
  for (const row of cases) {
    expect(Object.prototype.hasOwnProperty.call(row, "failure")).toBe(false);
    const pg = row.store === "pg";
    expect(row.version.startsWith(pg ? "16." : "bsqlite 0.1.0 ")).toBe(true);
    const observations = row.observed;
    expect(observations.samples > 0).toBe(pg);
    expect(observations.lock_samples + observations.wal_samples).toBeLessThanOrEqual(
      observations.samples,
    );
    if (combined || row.mode === "lock") {
      expect(observations.held_ms).toBeGreaterThanOrEqual(1000);
      expect(row.active.drain_ms).toBeGreaterThanOrEqual(1000);
      if (pg) expect(observations.lock_samples).toBeGreaterThan(0);
    }
    if (combined || row.mode === "cpu") {
      expect(observations.cpu_s.length).toBe(2);
      expect(Math.min(...observations.cpu_s)).toBeGreaterThan(0);
    }
    if (combined || row.mode === "writes") {
      expect(observations.commits).toBeGreaterThan(1);
    }
    for (const phase of ["active", "idle"] as const) {
      const stats = row[phase];
      expect(stats.peak_pg_connections).toBe(pg ? row.workers : 0);
      expect(
        stats.ready_worker_rss_kib > 0 &&
          stats.ready_worker_rss_kib <= stats.sampled_worker_rss_kib &&
          stats.sampled_worker_rss_kib <= 131072 * row.workers,
      ).toBe(true);
      expect(
        stats.drain_ms > 0 &&
          stats.drain_ms < 45000 &&
          stats.startup_ms >= 0 &&
          stats.startup_ms < 30000,
      ).toBe(true);
    }
    for (const [name, weight] of [
      ["minor", 1],
      ["busy", 5],
    ] as const) {
      const queue = row.progress[name];
      expect(queue.count).toBe(Math.floor((weight * row.size) / 8));
      expect(queue.first_ms > 0 && queue.first_ms < 15000).toBe(true);
    }
  }
}

function sortedJson<T>(items: T[]): string[] {
  return items.map((x) => canonical(x)).sort();
}

describe("qualification evidence", () => {
  test("restart repeats", () => {
    const review = parseJsonStrict(
      readFileSync(join(REPORTS, "restart-contention-2027-01-01.json"), "utf8"),
    ) as Record<string, any>;
    expect(
      review.original_attempts.map((r: any) => [r.stop.store, r.stop.size, r.stop.workers]),
    ).toEqual([
      ["sqlite", 128, 8],
      ["pg", 256, 1],
    ]);
    expect(review.original_attempts.every((r: any) => Boolean(r.stop.error) && !r.complete)).toBe(
      true,
    );
    for (const [label, worker] of [
      ["original", review.workload.evaluated],
      ["diagnostic", review.final_fixture.writer],
    ] as const) {
      const entries = review.sequential_repeats[label];
      expect(entries.map((e: any) => e.size)).toEqual([128, 256]);
      for (const entry of entries) {
        const name: string = entry.schedules;
        expect(sha256Bytes(readFileSync(join(REPORTS, name)))).toBe(entry.sha256);
        const rows = readJsonl(name);
        verifyRestart(rows);
        expect(rows[0].evaluated).toBe(worker);
        expect(rows[0].sha256).toBe(entry.binary_sha256);
        expect([...new Set(rows.slice(1).map((r) => r.size))]).toEqual([entry.size]);
      }
    }
  });

  test("restart pressure", () => {
    const rows = readJsonl("restart-pressure-2027-01-01.jsonl");
    checkPressure(rows);
    for (const bad of [
      rows.slice(0, -1),
      [...rows, rows[rows.length - 1]],
      [...rows.slice(0, -1), { ...rows[rows.length - 1], failure: "deadline" }],
    ]) {
      expect(() => checkPressure(bad)).toThrow();
    }
    for (const field of ["cpu_s", "commits", "lock_samples"] as const) {
      const bad = rows.map((row) =>
        Object.prototype.hasOwnProperty.call(row, "observed")
          ? { ...row, observed: { ...row.observed, [field]: field === "cpu_s" ? [0, 0] : 0 } }
          : row,
      );
      expect(() => checkPressure(bad)).toThrow();
    }
  });

  test("combined pressure", () => {
    const rows = readJsonl("restart-combined-2027-01-01.jsonl");
    checkPressure(rows, true);
    for (const [field, lost] of [
      ["held_ms", 0],
      ["commits", 1],
      ["cpu_s", [0, 1]],
    ] as const) {
      const bad = {
        ...rows[rows.length - 1],
        observed: { ...rows[rows.length - 1].observed, [field]: lost },
      };
      expect(() => checkPressure([...rows.slice(0, -1), bad], true)).toThrow();
    }
  });

  test("restored journals", () => {
    const rows = readJsonl("retention-2027-01-01.jsonl");
    expect(sortedJson(rows.map((r) => [r.store, r.workflows]))).toEqual(
      sortedJson(
        (["sqlite", "pg"] as const).flatMap((s) => ([8, 64] as const).map((n) => [s, n])),
      ),
    );
    expect([...new Set(rows.map((r) => r.evaluated))]).toEqual([
      readJsonl("restart-256.jsonl")[0].evaluated,
    ]);
    for (const row of rows) {
      const n: number = row.workflows;
      expect(Boolean(row.restored && row.inverted && row.failed_read_rejected)).toBe(true);
      expect(row.signals).toBe(3 * n + 1);
      expect(row.cancelled_reopens).toBe(2);
      expect(row.repeated_ids).toBe(128);
      expect(row.checked_boundaries).toBe(3);
      expect(row.second_page_failure).toBe(n > 8);
      const scan = row.protection;
      expect(scan.finished).toBe(true);
      expect([scan.examined, scan.protected, scan.references]).toEqual([n, n, 3 * n]);
      expect(scan.ms > 0 && scan.ms < 10000).toBe(true);
      expect(scan.peak_client_bytes > 0 && scan.peak_client_bytes < 8 * 1024 * 1024).toBe(true);
      for (const phase of ["pending", "settled"] as const) {
        const report = row[phase];
        const queues = report.queues;
        expect([...queues.map((q: any) => q.queue)].sort()).toEqual(["busy", "minor"]);
        for (const q of queues) {
          const active = q.queue === "busy" ? Math.floor(n / 4) : 0;
          const due = q.queue === "busy" ? Math.floor((5 * n) / 8) : Math.floor(n / 8);
          expect(q.total).toBe(active + due);
          expect(q.dead).toBe(0);
          expect(q.active).toBe(q.expired);
          expect(q.pending).toBe(q.due);
          expect(q.unresolved).toBe(q.lease_recoveries);
          const counts = [q.pending, q.expired, q.unresolved, q.older + q.recent];
          expect(counts).toEqual(phase === "pending" ? [due, active, 0, 0] : [0, 0, active, due]);
          for (const [label, count] of [
            ["oldest_unknown", q.unresolved],
            ["oldest_pending", q.pending],
          ] as const) {
            const stamp = q[`${label}_at_ns`];
            expect(stamp !== null).toBe(count > 0);
            const expectedAge =
              count > 0 ? toBigInt(report.at_ns) - toBigInt(stamp) : null;
            const actualAge = q[`${label}_age_ns`];
            if (expectedAge === null) {
              expect(actualAge).toBeNull();
            } else {
              expect(toBigInt(actualAge)).toBe(expectedAge);
            }
          }
        }
      }
    }
  });

  test("historical checkpoints", () => {
    const rows = readJsonl("history-27.jsonl");
    expect(rows.length).toBe(6);
    const batches = rows.filter((r) => Object.prototype.hasOwnProperty.call(r, "steps"));
    expect([...batches.map((r) => r.store)].sort()).toEqual(["pg", "sqlite"]);
    expect(batches[0].digest).toBe(batches[1].digest);
    expect(canonical(batches[0].differences)).toBe(canonical(batches[1].differences));
    expect(batches.map((r) => r.steps)).toEqual([27, 27]);
    const changes = batches[0].differences;
    expect(sortedJson(changes.map((c: any) => [c.index, c.field]))).toEqual(
      sortedJson([
        [4, "commands"],
        [4, "payloads"],
        [9, "children"],
        [11, "attempts"],
        [16, "signals"],
        [18, "timers"],
      ]),
    );
    for (const c of changes) {
      expect(canonical(c.expected)).not.toBe(canonical(c.actual));
      expect(c.prior_receipts).toEqual(
        c.index === 4 ? {} : { "5:batch/1/0/6:charge": "42" },
      );
    }
    const journals = rows.filter((r) => Object.prototype.hasOwnProperty.call(r, "checkpoints"));
    expect(sortedJson(journals.map((r) => [r.store, r.legacy]))).toEqual(
      sortedJson(
        (["sqlite", "pg"] as const).flatMap((s) => ([false, true] as const).map((old) => [s, old])),
      ),
    );
    for (const row of journals) {
      expect(row.checkpoints.map((p: any) => p[0])).toEqual(["park", "recover", "review"]);
      for (const [step, commands] of row.checkpoints) {
        const booking = step === "review" ? ["Succeeded", 1, "42"] : ["UnknownOutcome", 1, ""];
        expect(commands).toEqual({
          book: booking,
          enter: ["Pending", 0, ""],
          exit: ["Pending", 0, ""],
        });
      }
    }
  });

  test("live history gate", () => {
    const builds = [
      { legacy: false, wait_cut: false, boundary_clock: false, evaluated: "a".repeat(64), sha256: "a".repeat(64) },
      { legacy: true, wait_cut: false, boundary_clock: false, evaluated: "b".repeat(64), sha256: "b".repeat(64) },
    ];
    const rows = [...builds, ...readJsonl("history-fork.jsonl")];
    verifyHistory(rows);
    for (let index = 0; index < rows.length; index++) {
      expect(() => verifyHistory([...rows.slice(0, index), ...rows.slice(index + 1)])).toThrow();
    }
    for (const changed of [
      [...rows, rows[rows.length - 1]],
      [...rows.slice(0, -1), rows[rows.length - 2]],
      [rows[0], { ...rows[1], sha256: "a".repeat(64) }, ...rows.slice(2)],
    ]) {
      expect(() => verifyHistory(changed)).toThrow();
    }
    rows[2].clocks[1].migration = toBigInt(rows[2].clocks[1].migration) + 1n;
    verifyHistory(rows);
    for (const bad of [false, 0]) {
      rows[2].clocks[1].migration = bad;
      expect(() => verifyHistory(rows)).toThrow();
    }
    rows[2].clocks[1].migration = 100;
    rows[3].differences.pop();
    expect(() => verifyHistory(rows)).toThrow();
  });

  test("clock inputs", () => {
    for (const step of ["schedule", "upgrade", "migrate"]) {
      expect(tickNs(step)).toBeNull();
    }
    expect(tickNs("resend")).toBe(0);
    expect(tickNs("paid")).toBe(1);
    for (const step of ["complete", "partial", "conflict", "duplicate", "converge"]) {
      expect(tickNs(step)).toBe(5);
    }
    for (const step of ["timers", "catchup"]) {
      expect(tickNs(step)).toBe(180_000_000_000);
    }
    expect(() => tickNs("new-step")).toThrow();
  });

  test("same backup and corrected clocks", () => {
    const rows = readJsonl("history-fork.jsonl");
    expect(rows.length).toBe(8);
    const forks = rows.filter((r) => Object.prototype.hasOwnProperty.call(r, "provider"));
    expect([...forks.map((r) => r.store)].sort()).toEqual(["pg", "sqlite"]);
    expect(forks[0].digest).toBe(forks[1].digest);
    const key = "5:batch/1/0/6:charge";
    for (const r of forks) {
      expect(r.steps).toEqual(
        "timers catchup take-charge paid partial duplicate conflict take-ship dead complete".split(
          " ",
        ),
      );
      expect(r.receipts).toEqual({ [key]: "42" });
      expect(r.provider).toEqual({
        reviews: [["shop", "order-1", "branch", key, 1, "send"]],
        requests: [["shop", "order-1", 1]],
        captures: [["shop", "order-1", 1, 12, 42]],
        replies: [[42]],
      });
      const [oldClocks, newClocks] = r.clocks;
      expect(toBigInt(oldClocks[key][0])).toBe(1n);
      expect(toBigInt(newClocks.migration) > 0n).toBe(true);
      for (const clock of [oldClocks, newClocks]) {
        for (const command of [key, "5:batch/1/1/4:ship"]) {
          const first = toBigInt(clock[command][0]);
          const last = toBigInt(clock[command][1]);
          const settle = toBigInt(clock[`${command}/settle`]);
          if (clock === oldClocks) {
            expect(first).toBe(1n);
          } else {
            expect(first > 1n).toBe(true);
          }
          expect(last - first).toBe(3_600_000_000_000n);
          expect(first <= settle && settle < last).toBe(true);
        }
      }
    }
    const before = readJsonl("history-27.jsonl");
    expect(
      canonical(rows.filter((r) => Object.prototype.hasOwnProperty.call(r, "checkpoints"))),
    ).toBe(
      canonical(before.filter((r) => Object.prototype.hasOwnProperty.call(r, "checkpoints"))),
    );
    const batches = rows.filter((r) => r.steps === 27);
    expect([...batches.map((r) => r.store)].sort()).toEqual(["pg", "sqlite"]);
    expect(batches[0].digest).toBe(batches[1].digest);
    for (const batch of batches) {
      const previous = before.find(
        (r) => r.store === batch.store && Object.prototype.hasOwnProperty.call(r, "differences"),
      )!;
      for (const change of previous.differences) {
        if (change.input === "partial") {
          change.tick_ns = 5;
        }
      }
      expect(canonical(batch.differences.slice(0, -1))).toBe(canonical(previous.differences));
      expect(batch.differences[batch.differences.length - 1]).toEqual({
        index: 8,
        input: "paid",
        tick_ns: 1,
        field: "state",
        prior_receipts: {},
        expected: "1",
        actual: "2",
      });
    }
  });

  test("fl32 application histories", () => {
    function saved(name: string): Array<Record<string, any>> {
      return readFileSync(join(REPORTS, "work", name), "utf8")
        .split(/\r?\n/)
        .filter((l) => l.length > 0)
        .map((line) => record(line));
    }

    const [oldBuild, newBuild, ...reports] = saved("FL-32.jsonl");
    expect(oldBuild.legacy).toBe(true);
    expect(newBuild.legacy).toBe(false);
    expect(oldBuild.sha256).not.toBe(newBuild.sha256);

    const captures = saved("FL-32-captures.jsonl");
    const cases = (["fulfil", "publish"] as const).flatMap((kind) =>
      (["clean", "lost-reply"] as const).map((scenario) => [kind, scenario]),
    );
    expect(sortedJson(captures.map((r) => [r.application, r.scenario]))).toEqual(sortedJson(cases));
    expect(reports.length).toBe(8);

    for (const capture of captures) {
      const kind: string = capture.application;
      const scenario: string = capture.scenario;
      const rows: Array<Record<string, any>> = capture.decisions;
      expect(rows.length).toBe(scenario === "clean" ? 13 : 16);
      expect(Object.keys(capture.files).sort()).toEqual(["pg", "sqlite"]);
      for (const [store, files] of Object.entries<any>(capture.files)) {
        const matched = reports.filter(
          (r) => r.application === kind && r.scenario === scenario && r.store === store,
        );
        expect(matched.length).toBe(1);
        const report = matched[0];
        expect(report.steps).toBe(rows.length);
        expect(Object.keys(files).sort()).toEqual([...ROLES].sort());
        const heads: Record<string, Record<string, any>> = {};
        for (const role of ROLES) heads[role] = files[role].manifest;

        const folder = mkdtempSync(join(tmpdir(), "flatline-fl32-"));
        try {
          for (const role of ROLES) {
            const head = heads[role];
            expect([head.application, head.scenario, head.store, head.seed]).toEqual([
              `maintainer-${kind}`,
              scenario,
              store,
              31,
            ]);
            if (role !== "expected") {
              const build = role === "historical" ? oldBuild : newBuild;
              expect(head.revision).toBe(build.sha256);
              const clock = report.clocks[role];
              expect(toBigInt(clock.deadline_ns)).toBe(toBigInt(clock.retry_ns) + 1n);
              expect(toBigInt(clock.exhaust_ns) >= toBigInt(clock.deadline_ns)).toBe(true);
            }
            const data = Buffer.from(trace(head, rows), "utf8");
            expect(sha256Bytes(data)).toBe(files[role].sha256);
            const firstNewline = data.indexOf(0x0a);
            expect(sha256Bytes(data.subarray(firstNewline + 1))).toBe(report.digest);
            writeFileSync(join(folder, `${role}.jsonl`), data);
          }
          const found = challenge(folder, kind, heads, {
            expected: rows,
            historical: rows,
            candidate: rows,
          });
          expect(canonical(found)).toBe(canonical(report.differences));
        } finally {
          rmSync(folder, { recursive: true, force: true });
        }
      }
    }
  });

  test("replay and negative controls", () => {
    const rows = readJsonl("simfs-calibration.jsonl");
    verifyCalibration(rows);
    for (const bad of [
      rows.slice(0, -1),
      [...rows, rows[rows.length - 1]],
      [...rows.slice(0, -1), { ...rows[rows.length - 1], sha256: "0".repeat(64) }],
      [...rows.slice(0, -1), { ...rows[rows.length - 1], total_double_executions: 1 }],
    ]) {
      expect(() => verifyCalibration(bad)).toThrow();
    }
  });
});
