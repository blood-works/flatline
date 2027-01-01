/** Regression checks for the release gate, independent of the Blood compiler. */
import { describe, expect, test } from "bun:test";

import {
  type Backend,
  check,
  ENGINE_PROBE,
  mergeReports,
  REQUIRED,
  SEEDED,
  STORE_CASES,
} from "./check-core-verdict.ts";

function verdict(backend: Backend, release = true): Record<string, any> {
  const names =
    backend === "sqlite" && !release ? new Set([...REQUIRED.sqlite, ...SEEDED]) : REQUIRED[backend];
  const tests = [...names].sort().map((name) => {
    const engine = release ? "release" : SEEDED.has(name) ? "vm" : "native";
    return {
      name,
      engine,
      cached: false,
      cases: 1,
      first: 0,
      observation: { stop: "Complete", ran: 1, engine, budget_reached: false },
    };
  });
  return {
    ok: true,
    head: "a".repeat(64),
    evaluated: "a".repeat(64),
    listing: false,
    release,
    guard: release ? "underflow" : "off",
    choices: tests,
    requested_engine: release ? "release" : "auto",
    picked: tests.length,
    executed: tests.length,
    passed: tests.length,
    failed: 0,
    skipped: 0,
    refused: 0,
    omitted: 0,
    cached: 0,
    refusals: [],
  };
}

const HASH = "a".repeat(64);
const QUIET = { quiet: true };

describe("core safety verdict", () => {
  test("rejects stale or missing source even with complete observations", () => {
    for (const backend of ["sqlite", "pg"] as const) {
      for (const release of [false, true]) {
        const good = verdict(backend, release);
        for (const changes of [
          { head: "b".repeat(64) },
          { evaluated: "b".repeat(64) },
          { head: "b".repeat(64), evaluated: "b".repeat(64) },
          { head: null, evaluated: null },
          { head: "x", evaluated: "x" },
        ]) {
          expect(() => check({ ...good, ...changes }, backend, release, HASH, QUIET)).toThrow(/source/);
        }
      }
    }
  });

  test("vm preference cannot be satisfied by a second native verdict", () => {
    const native = verdict("sqlite", false);
    expect(() => check(native, "sqlite", false, HASH, { vmPreferred: true, quiet: true })).toThrow(
      /engine/,
    );
    const mixed = verdict("sqlite", false);
    const probe = mixed.choices.find((t: any) => t.name === ENGINE_PROBE);
    probe.engine = "vm";
    expect(() => check(mixed, "sqlite", false, HASH, { vmPreferred: true, quiet: true })).toThrow(
      /engine/,
    );
    probe.observation.engine = "vm";
    check(mixed, "sqlite", false, HASH, { vmPreferred: true, quiet: true });
    expect(() => check(mixed, "sqlite", false, HASH, QUIET)).toThrow(/engine/);
    for (const backend of ["sqlite", "pg"] as const) {
      const guarded = verdict(backend, true);
      for (const wrong of ["native", "vm", null]) {
        guarded.choices[0].engine = wrong;
        expect(() => check(guarded, backend, true, HASH, QUIET)).toThrow(/engine/);
      }
    }
  });

  test("rejects truncated runs and wrong observed engine", () => {
    for (const release of [false, true]) {
      for (const changes of [{ budget_reached: true }, { engine: "other" }, { ran: 2 }]) {
        const report = verdict("sqlite", release);
        Object.assign(report.choices[0].observation, changes);
        expect(() => check(report, "sqlite", release, HASH, QUIET)).toThrow();
      }
    }
  });

  test("explicit vm rejects short execution, wrong seed and missing tests", () => {
    for (const [backend, width] of [
      ["state", 1],
      ["seeds", 100],
    ] as const) {
      const report = verdict(backend, false);
      report.requested_engine = "vm";
      report.exclusions = [];
      for (const item of report.choices) {
        item.first = 0;
        item.cases = width;
        item.engine = "vm";
        item.observation.engine = "vm";
        item.observation.ran = width;
      }
      check(report, backend, false, HASH, QUIET);
      const first = report.choices[0];
      for (const changes of [
        { first: 1 },
        { engine: "native" },
        { observation: { ...first.observation, ran: width - 1 } },
      ]) {
        expect(() =>
          check(
            { ...report, choices: [{ ...first, ...changes }, ...report.choices.slice(1)] },
            backend,
            false,
            HASH,
            QUIET,
          ),
        ).toThrow();
      }
      expect(() =>
        check({ ...report, choices: report.choices.slice(1) }, backend, false, HASH, QUIET),
      ).toThrow();
      expect(() =>
        check({ ...report, skipped: 1, exclusions: [{ why: "timed out" }] }, backend, false, HASH, QUIET),
      ).toThrow();
    }
  });

  test("requires both complete selections", () => {
    for (const backend of ["sqlite", "pg"] as const) {
      const good = verdict(backend);
      check(good, backend, true, HASH, QUIET);
      for (const field of ["skipped", "refused", "omitted", "cached", "failed"] as const) {
        expect(() => check({ ...good, [field]: 1 }, backend, true, HASH, QUIET)).toThrow();
      }
      for (const change of [
        { ok: false },
        { refusals: ["not run"] },
        { guard: "off" },
        { release: false },
        { listing: true },
        { choices: [], picked: 0, passed: 0, executed: 0 },
      ]) {
        expect(() => check({ ...good, ...change }, backend, true, HASH, QUIET)).toThrow();
      }
      for (const change of [
        { name: "unrelated" },
        { cached: true },
        { observation: { stop: "Complete", ran: 0 } },
        { observation: { stop: "Timeout", ran: 1 } },
      ]) {
        const bad = verdict(backend);
        Object.assign(bad.choices[0], change);
        expect(() => check(bad, backend, true, HASH, QUIET)).toThrow();
      }
    }
  });

  test("removing any required regression fails even with matching totals", () => {
    for (const backend of ["sqlite", "pg"] as const) {
      for (const release of [false, true]) {
        const full = verdict(backend, release);
        check(full, backend, release, HASH, QUIET);
        for (let i = 0; i < full.choices.length; i++) {
          const remaining = [...full.choices.slice(0, i), ...full.choices.slice(i + 1)];
          const n = remaining.length;
          expect(() =>
            check(
              { ...full, choices: remaining, picked: n, executed: n, passed: n },
              backend,
              release,
              HASH,
              QUIET,
            ),
          ).toThrow(/Required tests/);
        }
      }
    }
  });

  test("extra incomplete or duplicate observations cannot hide behind totals", () => {
    for (const backend of ["sqlite", "pg"] as const) {
      const full = verdict(backend);
      const item = full.choices[0];
      for (const extra of [item, { ...item, cached: true }, { ...item, observation: null }]) {
        expect(() =>
          check({ ...full, choices: [...full.choices, extra] }, backend, true, HASH, QUIET),
        ).toThrow();
      }
    }
  });

  test("store cases have a named regression on both adapters", () => {
    for (const backend of ["sqlite", "pg"] as const) {
      for (const scenario of STORE_CASES) {
        expect(REQUIRED[backend].has(`flatline.store.${backend}.${backend} ${scenario}`)).toBe(true);
      }
    }
  });

  test("mergeReports combines disjoint release shards and rejects omissions, duplicates, and hash drift", () => {
    const full = verdict("sqlite", true);
    const mid = Math.floor(full.choices.length / 2);
    const mkShard = (choices: any[]) => ({
      ...full,
      choices,
      picked: choices.length,
      executed: choices.length,
      passed: choices.length,
    });
    const left = mkShard(full.choices.slice(0, mid));
    const right = mkShard(full.choices.slice(mid));
    const expectedList = {
      ok: true,
      listing: true,
      head: HASH,
      evaluated: HASH,
      choices: full.choices.map((c: any) => ({ name: c.name })),
    };

    const merged = mergeReports([left, right], HASH, expectedList);
    check(merged, "sqlite", true, HASH, QUIET);

    // Duplicate across shards fails.
    expect(() =>
      mergeReports([left, mkShard([left.choices[0], ...right.choices])], HASH, expectedList),
    ).toThrow(/Duplicate/);

    // Missing test from expectedList fails.
    expect(() =>
      mergeReports([left, mkShard(right.choices.slice(1))], HASH, expectedList),
    ).toThrow(/coverage mismatch/);

    // Stale shard source hash fails.
    expect(() =>
      mergeReports([{ ...left, evaluated: "b".repeat(64) }, right], HASH, expectedList),
    ).toThrow(/source/);
  });
});
