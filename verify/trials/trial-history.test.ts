/** Control and counterexamples for the streaming comparison. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compare, difference } from "./trial-history.ts";

const HISTORY_SCRIPT = join(import.meta.dir, "trial-history.ts");

const OLD: Record<string, any> = {
  input: "approve",
  tick_ns: 1,
  state: "ready",
  revision: 1,
  commands: ["charge"],
  payloads: [{ amount: 1 }],
  attempts: { charge: 1 },
  timers: {},
  signals: {},
  children: {},
  receipts: { reserve: 42 },
  outcome: "accepted",
  audit: ["approved"],
  requests: [],
  effects: [],
  operator: null,
  schedule: ["worker"],
  entropy: [31],
};

function streamText(
  role: string,
  decisions: Array<Record<string, any>>,
  changes: Record<string, any> = {},
): string {
  const head: Record<string, any> = {
    role,
    steps: decisions.length,
    application: "order",
    scenario: "interrupted",
    revision: `${role}-build`,
    store: "sqlite",
    flatline: "0.1.1",
    blood: "0.0.28",
    seed: 31,
    lock_sha256: "a".repeat(64),
    ...changes,
  };
  return [head, ...decisions].map((r) => `${JSON.stringify(r)}\n`).join("");
}

function check(
  expected: Array<Record<string, any>>,
  oldRows: Array<Record<string, any>>,
  newRows: Array<Record<string, any>>,
  changes: Record<string, any> = {},
): Record<string, any> {
  return compare([
    streamText("expected", expected),
    streamText("historical", oldRows),
    streamText("candidate", newRows, changes),
  ]);
}

describe("TrialComparison", () => {
  test("boolean unit change with identical final state", () => {
    const altered = { ...OLD, payloads: [{ amount: true }] };
    const final = { ...OLD, state: "complete" };
    const base = [OLD, OLD, final];
    const first = check(base, base, [OLD, altered, final]).first;
    expect(first.index).toBe(1);
    expect(first.prior_receipts).toEqual({ reserve: 42 });
    expect(first.field).toBe("payloads");
  });

  test("earlier difference beats truncated tail", () => {
    const base = [OLD, OLD, OLD];
    const result = check(base, base, [{ ...OLD, commands: ["ship"] }]);
    expect(result.first.field).toBe("commands");
    expect(result.first.index).toBe(0);
    for (const length of [0, 1, 4]) {
      const first = check(base, base, Array(length).fill(OLD), { steps: 3 }).first;
      expect([first.index, first.field]).toEqual([Math.min(3, length), "decision"]);
    }
  });

  test("wrong historical baseline", () => {
    const bad = { ...OLD, operator: "ignored" };
    let result = check([OLD], [bad], [bad]);
    expect(result.match).toBe(false);
    expect(result.source).toBe("historical");

    // FL-32. A changed input can also change the clock on the same row.
    // Preserve both decisions, even when the other writer diverges later.
    const changed = { ...OLD, input: "replay", tick_ns: 777 };
    const final = { ...OLD, state: "complete" };
    for (const role of ["historical", "candidate"] as const) {
      const early = [OLD, changed, OLD, final];
      const late = [OLD, OLD, bad, final];
      const [hist, cand] = role === "historical" ? [early, late] : [late, early];
      result = check([OLD, OLD, OLD, final], hist, cand);
      expect(result.source).toBe(role);
      expect(result.first.index).toBe(1);
      expect(result.decisions).toEqual({ expected: OLD, [role]: changed });
    }
  });

  test("optional fields and order", () => {
    const x = { ...OLD, annotation: null };
    expect(difference([OLD], [x])?.missing_from).toBe("expected");
    expect(difference([x], [OLD])?.missing_from).toBe("actual");
    const reversedOld = Object.fromEntries(Object.entries(OLD).reverse());
    expect(difference([OLD], [reversedOld])).toBeNull();
    const a = { ...OLD, commands: ["exit", "enter"] };
    const b = { ...OLD, commands: ["enter", "exit"] };
    expect(difference([a], [b])?.field).toBe("commands");
  });

  test("manifest and record refusals", () => {
    for (const bad of [
      { steps: 2 },
      { seed: true },
      { store: "pg" },
      { scenario: "clean" },
      { revision: "" },
      { lock_sha256: "" },
      { role: "expected" },
    ]) {
      expect(() => check([OLD], [OLD], [OLD], bad)).toThrow();
    }
    for (const row of [
      { ...OLD, tick_ns: true },
      { ...OLD, attempts: [] },
      { ...OLD, commands: [] },
      { input: "corrupt" },
    ]) {
      expect(() => check([OLD], [OLD], [row])).toThrow();
    }
    // Non-finite JSON literal (NaN) must be rejected.
    {
      const traces: [string, string, string] = [
        streamText("expected", [OLD]),
        streamText("historical", [OLD]),
        streamText("candidate", [{ ...OLD, entropy: ["__NAN__"] }]).replace('"__NAN__"', "NaN"),
      ];
      expect(() => compare(traces)).toThrow();
    }
    expect(() => check([], [], [])).toThrow();

    const traces: [string, string, string] = [
      streamText("expected", [OLD]),
      streamText("historical", [OLD]),
      streamText("candidate", [OLD]).replace('"tick_ns":1', '"tick_ns":2,"tick_ns":1'),
    ];
    expect(() => compare(traces)).toThrow(/duplicate field/);

    // A command value must not silently become equal through float rounding.
    for (const [amount, rounded] of [
      ["1.0000000000000001", 1.0],
      ["1e-999", 0.0],
    ] as const) {
      const pair: [string, string, string] = [
        streamText("expected", [{ ...OLD, payloads: [rounded] }]),
        streamText("historical", [{ ...OLD, payloads: [rounded] }]),
        streamText("candidate", [{ ...OLD, payloads: ["amount"] }]).replace('"amount"', amount),
      ];
      expect(() => compare(pair)).toThrow(/precision/);
    }
  });

  test("CLI detects extra effect without state change", () => {
    const folder = mkdtempSync(join(tmpdir(), "flatline-history-cli-"));
    try {
      const roles = ["expected", "historical", "candidate"] as const;
      const paths = roles.map((role) => join(folder, role));

      const run = (expectedCode: number): any => {
        const proc = Bun.spawnSync([process.execPath, HISTORY_SCRIPT, ...paths], {
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10_000,
        });
        const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
        const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
        expect(proc.exitCode, stderr).toBe(expectedCode);
        return expectedCode !== 2 ? JSON.parse(stdout) : stderr;
      };

      for (let i = 0; i < roles.length; i++) {
        writeFileSync(paths[i]!, streamText(roles[i]!, [OLD, OLD, OLD]), "utf8");
      }
      expect(run(0).match).toBe(true);

      const effect = { ...OLD, effects: [{ operation: "order-31", amount: 1200 }] };
      writeFileSync(paths[2]!, streamText("candidate", [OLD, effect, OLD]), "utf8");
      const found = run(1).first;
      expect([found.index, found.field, found.prior_receipts]).toEqual([
        1,
        "effects",
        OLD.receipts,
      ]);

      writeFileSync(paths[2]!, streamText("candidate", [OLD, OLD, OLD], { steps: 4 }), "utf8");
      expect(run(2)).toContain("incomplete capture");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("long reconverging history", () => {
    // FL-32. Keep a three-decision counterexample after a long prefix.
    // The first row establishes a receipt, the second diverges and the last agrees.
    const primary = "5:batch/1/0/7:publish";
    const follow = "5:batch/3/0/6:notify";
    const local = "5:batch/3/1/5:index";
    const receipt = { [primary]: 1 };
    const common = { ...OLD, commands: [], payloads: [], attempts: {}, receipts: receipt };
    const prefix = Array.from({ length: 4093 }, (_, i) => ({
      ...common,
      input: "wait",
      tick_ns: i,
      receipts: {},
    }));
    const before = { ...common, input: "confirmed", tick_ns: 4093 };
    const final = { ...common, input: "restart", state: "complete", tick_ns: 4095 };

    const cases: Array<[string, string, unknown, unknown]> = [
      ["notify", "commands", [follow, local], [local, follow]],
      ["exhaust", "attempts", { [local]: ["DeadLetter", 2, 1] }, { [local]: ["Pending", 2, 1] }],
      ["catchup", "timers", { cron: 180_000_000_000 }, { cron: 240_000_000_000 }],
    ];

    for (const [step, field, correct, altered] of cases) {
      const row: Record<string, any> = { ...common, input: step, tick_ns: 4094 };
      if (field === "commands") {
        row.payloads = [1, 1];
      }
      row[field] = correct;
      const changed = { ...row, [field]: altered };
      for (const start of [[], prefix]) {
        const base = [...start, before, row, final];
        const bad = [...start, before, changed, final];
        if (step === "notify") {
          expect(check(base, base, base).match).toBe(true);
        }
        const result = check(base, base, bad);
        expect(result.match).toBe(false);
        expect(result.source).toBe("candidate");
        expect(result.first).toEqual({
          index: start.length + 1,
          input: step,
          tick_ns: 4094,
          prior_receipts: receipt,
          field,
          expected: correct,
          actual: altered,
        });
      }
    }
  });
});
