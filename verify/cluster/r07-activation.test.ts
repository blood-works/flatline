/** Replay the local R07 observations and reject one falsified observation at a time. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkBoundary, queryTime, ROOT, verify } from "./r07-activation.ts";

const EVIDENCE_PATH = resolve(ROOT, "verify/evidence/work/FL-39.jsonl");
const RECORDS: Array<Record<string, any>> = readFileSync(EVIDENCE_PATH, "utf8")
  .split(/\r?\n/)
  .filter((line) => line.length > 0)
  .map((line) => JSON.parse(line));
const REPORTS = RECORDS.filter((row) => "refusals" in row);
const CONTROLS = RECORDS.filter((row) => "mutation" in row);

/** Format a UTC nanosecond instant with a fixed hour offset, preserving microsecond digits. */
function formatIsoMicros(nsUtc: bigint, offsetHours: number): string {
  const offsetNs = BigInt(offsetHours) * 3600n * 1_000_000_000n;
  const localNs = nsUtc + offsetNs;
  const totalMicros = localNs / 1000n;
  const micros = ((totalMicros % 1_000_000n) + 1_000_000n) % 1_000_000n;
  const wholeSec = (totalMicros - micros) / 1_000_000n;
  const d = new Date(Number(wholeSec) * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const timePart = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${String(micros).padStart(6, "0")}`;
  const sign = offsetHours >= 0 ? "+" : "-";
  const tzPart = `${sign}${pad(Math.abs(offsetHours))}:00`;
  return `${datePart}T${timePart}${tzPart}`;
}

function stripTimezone(iso: string): string {
  return iso.replace(/(Z|[+-]\d{2}:\d{2}(?::\d{2})?)$/, "");
}

describe("ActivationEvidence (FL-39 / R07)", () => {
  function reject(change: (report: Record<string, any>) => void): void {
    for (const report of REPORTS) {
      const changed = structuredClone(report);
      change(changed);
      expect(() => verify(changed)).toThrow();
    }
  }

  test("local writer identities", () => {
    expect(RECORDS.length).toBe(8);
    const [base, ...writers] = RECORDS.slice(0, 4);
    expect(base.legacy).toBe(false);
    expect(writers.map((row) => row.build)).toEqual([
      "r07-v2",
      "r07-startup-only",
      "r07-synthetic",
    ]);
    for (const key of ["sha256", "evaluated"] as const) {
      const values = new Set(RECORDS.slice(0, 4).map((row) => row[key]));
      expect(values.size).toBe(4);
      for (const value of values) {
        expect(value).toMatch(/^[a-f0-9]{64}$/);
      }
    }
    for (const row of RECORDS.slice(1)) {
      expect(row.scope).toBe("synthetic-local-only");
    }
  });

  test("both stores and counterexamples", () => {
    for (const rows of [REPORTS, CONTROLS]) {
      expect(rows.map((row) => row.engine)).toEqual(["sqlite", "pg"]);
    }
    for (const control of CONTROLS) {
      expect(control.mutation).toBe("obsolete claim committed");
    }
    for (const report of REPORTS) {
      verify(report);
    }
  });

  test("stale or torn copy after acknowledgement", () => {
    // Artificial copies model evidence review only. No standby is promoted.
    reject((r) => { r.reopened = r.last_v2; });
    reject((r) => { r.reopened.events = []; });
    reject((r) => { r.active.meta.migration_state = "installing"; });
    reject((r) => { r.last_v2.meta.active_protocol = "3"; });
    reject((r) => { r.active.events.push(r.active.events[0]); });
    reject((r) => { r.reopened.journal = r.last_v2.journal; });
  });

  test("abort and reply loss are distinct", () => {
    for (const report of REPORTS) {
      const before = report.last_v2;
      const active = report.active;
      expect(checkBoundary(before, active, before, { outcome: "aborted" })).toBe("v2 intact");
      expect(checkBoundary(before, active, active)).toBe("activation retained");
      for (const copyAtCut of [before, active]) {
        expect(checkBoundary(before, active, copyAtCut, { outcome: "reply lost" })).toBe(
          "hold for reconciliation",
        );
      }
      const badCases: Array<[string, Record<string, any>]> = [
        ["aborted", active],
        ["reply lost", { ...active, events: [] }],
        ["reply lost", { ...before, events: active.events }],
        ["reply lost", { ...active, journal: before.journal }],
        ["", active],
      ];
      for (const [outcome, observed] of badCases) {
        expect(() => checkBoundary(before, active, observed, { outcome })).toThrow();
      }
    }
  });

  test("every refusal needs a version and unchanged journal", () => {
    for (let index = 0; index < 4; index++) {
      reject((r) => { r.refusals.splice(index, 1); });
      reject((r) => { r.refusals[index].detail = "INVALID blocked journal"; });
      reject((r) => { r.refusals[index].journal = r.last_v2.journal; });
      reject((r) => {
        r.refusals[index].detail = r.refusals[index].detail.replace(
          "writer_version: 2",
          "writer_version: 7",
        );
      });
    }
    reject((r) => { r.refusals[2].pid = r.refusals[0].pid; });
    reject((r) => { r.update_probe = "COMMIT"; });
  });

  test("old pool really used", () => {
    const pg = REPORTS.find((row) => row.engine === "pg")!;
    for (const field of ["resumed", "pid"] as const) {
      const changed = structuredClone(pg);
      const [left, right] = changed.refusals.slice(0, 2).map((row: Record<string, any>) => row.backend);
      right[field] = field === "resumed" ? right.opened : left.pid;
      expect(() => verify(changed)).toThrow();
    }
  });

  test("session order uses instants", () => {
    const pg = REPORTS.find((row) => row.engine === "pg")!;
    const [claim, settle] = pg.refusals.slice(0, 2).map((row: Record<string, any>) => row.backend);
    const resumedNs = queryTime(claim.resumed);
    const earlyNs = queryTime(settle.opened) - 1000n; // minus 1 microsecond
    const invalidCases = [
      "no evidence",
      stripTimezone(claim.resumed),
      formatIsoMicros(earlyNs, 0),
      formatIsoMicros(earlyNs, 1),
      settle.resumed,
    ];
    for (const invalid of invalidCases) {
      const changed = structuredClone(pg);
      changed.refusals[0].backend.resumed = invalid;
      expect(() => verify(changed)).toThrow();
    }
    const changed = structuredClone(pg);
    changed.refusals[0].backend.resumed = formatIsoMicros(resumedNs, 1);
    verify(changed);
    changed.update_probe = "COMMIT r07-write";
    expect(() => verify(changed)).toThrow();
  });

  test("progress and external effects", () => {
    reject((r) => { r.decisions[0][2] = "Pending"; });
    reject((r) => { r.decisions[1][1] = 2; });
    reject((r) => { r.audit.pop(); });
    reject((r) => { r.signals.shift(); });
    reject((r) => { r.ledger.requests.push(r.ledger.requests[0]); });
    reject((r) => { r.ledger.captures.pop(); });
    reject((r) => { r.ledger.replies.push([42]); });
    reject((r) => { r.scope = "qualified"; });
  });
});
