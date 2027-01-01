/** FL-36 counterexamples. Run with `bun test verify/cluster/r01.test.ts`. */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { fixture, verify } from "./r01.ts";

describe("Scaling (FL-36 / R01)", () => {
  test("minor stalls while busy advances", () => {
    const trace = fixture(true);
    // A broken process-wide progress check still sees work finishing.
    expect(
      trace.journal.some(
        (row: Record<string, any>) =>
          row.end >= 31 && row.end <= 34 && row.state === "Completed",
      ),
    ).toBe(true);
    expect(
      trace.admissions.filter((r: Record<string, any>) => r.key.startsWith("2/minor/")).length,
    ).toBe(3);
    expect(
      trace.provider.some((r: Record<string, any>) => r.key.startsWith("2/minor/")),
    ).toBe(false);
    expect(() => verify(trace)).toThrow(/stalled 2\/minor\/0 at 35/);
  });

  test("same demand distinct cohorts", () => {
    const trace = fixture();
    const report = verify(trace);
    expect(trace.replicas).toEqual([1, 3, 6, 1]);
    expect(trace.offers.length).toBe(48);
    expect(Object.keys(report.queues).length).toBe(8);
    let first: Array<[string, string, number]> | undefined;
    for (let phase = 0; phase < 4; phase++) {
      const cohort: Array<[string, string, number]> = trace.offers
        .filter((o: Record<string, any>) => o.offered === 14 * phase)
        .map((o: Record<string, any>) => [o.key.slice(2), o.kind, o.due - o.offered]);
      if (phase === 0) first = cohort;
      expect(cohort).toEqual(first!);
      expect(report.queues[`${phase}/busy`]).toEqual({
        offered: 9,
        committed: 9,
        parked: 1,
        completed: 8,
        attempts: 10,
        max_age: 6,
        drain: 16,
      });
      expect(report.queues[`${phase}/minor`]).toEqual({
        offered: 3,
        committed: 3,
        parked: 0,
        completed: 3,
        attempts: 4,
        max_age: 5,
        drain: 13,
      });
    }
    expect(report.parked).toEqual(["0/busy/8", "1/busy/8", "2/busy/8", "3/busy/8"]);
    expect([report.requests, report.effects, report.receipts]).toEqual([56, 48, 44]);
    expect(report.peaks).toEqual({
      leases: [3, 3, 3, 3],
      requests_per_4_ticks: [4, 4, 4, 4],
      connections: [1, 3, 6, 3],
    });
    expect(
      report.scale_in.map((r: Record<string, any>) => [
        r.owner,
        r.writer,
        r.state,
        r.ticks_after_cut,
      ]),
    ).toEqual([
      ["p2", "p2", "Completed", 1],
      ["p3", "p0", "UnknownOutcome", 2],
    ]);
  });

  test("concurrency across scale out", () => {
    const trace = fixture();
    // One pre-scale lease overlaps three new claims. No process exceeds three.
    Object.assign(trace.journal[13], { end: 17, expires: 18 });
    expect(() => verify(trace)).toThrow(/cluster leases at 16: 4 > 3/);
  });

  test("rolling rate across scale in", () => {
    const trace = fixture();
    // Shift a provider arrival only. The journal and each process remain within budget.
    trace.provider[39].tick = 40;
    expect(() => verify(trace)).toThrow(/cluster requests_per_4_ticks at 43: 5 > 4/);
  });

  test("transient connection", () => {
    const trace = fixture();
    trace.sessions.push({ id: "extra", process: "p4", opened: 41, closed: 42 });
    expect(() => verify(trace)).toThrow(/cluster connections at 41: 7 > 6/);
  });

  test("missing or misassigned evidence", () => {
    for (const [stream, reason] of [
      ["sessions", "session coverage"],
      ["offers", "manifest offers"],
      ["admissions", "admission coverage"],
      ["wakes", "wake"],
      ["journal", "stalled"],
      ["provider", "request authority"],
      ["inventory", "inventory coverage"],
    ] as const) {
      const trace = fixture();
      trace[stream].pop();
      expect(() => verify(trace)).toThrow(new RegExp(reason));
    }
    for (const stream of [
      "sessions",
      "admissions",
      "journal",
      "provider",
      "wakes",
      "inventory",
    ] as const) {
      const trace = fixture();
      trace[stream][trace[stream].length - 1] = { ...trace[stream][0] };
      expect(() => verify(trace)).toThrow(/duplicate/);
    }
  });

  test("bad observations", () => {
    const cases: Array<[string, number, Record<string, any>, string]> = [
      ["admissions", 0, { committed: 1 }, "commit time"],
      ["wakes", 0, { source: "signal" }, "wake"],
      ["wakes", 1, { tick: 1 }, "wake"],
      ["provider", 0, { response: "missing" }, "provider response"],
      ["provider", 1, { effect: "second" }, "provider effect"],
      ["provider", 3, { receipt: "ack/0/busy/1" }, "receipt"],
      ["provider", 41, { process: "p0" }, "request authority"],
      ["journal", 3, { attempt: true }, "integer attempt"],
      ["journal", 5, { writer: "p1" }, "stale settlement"],
      ["journal", 40, { expires: 43 }, "stale settlement"],
      ["journal", 41, { writer: "p3" }, "scale-in recovery"],
      ["journal", 41, { expires: 45 }, "scale-in recovery"],
      ["journal", 41, { state: "Retry" }, "disposition"],
      ["journal", 42, { owner: "p2" }, "ineligible owner"],
      ["inventory", 32, { owner: "p3" }, "inventory mismatch"],
      ["inventory", 32, { state: "Pending" }, "inventory mismatch"],
      ["inventory", 32, { attempt: 2 }, "inventory mismatch"],
    ];
    for (const [stream, offset, change, reason] of cases) {
      const trace = fixture();
      Object.assign(trace[stream][offset], change);
      expect(() => verify(trace)).toThrow(new RegExp(reason));
    }
  });

  test("settlement deadlines under light load", () => {
    for (const [boundary, reason] of [
      [14, "drain 0/busy/8"],
      [42, "scale-in recovery 2/busy/8"],
    ] as const) {
      const trace = fixture();
      for (let i = boundary; i < boundary + 3; i++) {
        trace.journal[i].end = i + 1;
      }
      const row = trace.journal[boundary - 1];
      row.end = boundary + 4;
      if (boundary === 14) {
        row.expires = row.end + 1;
      }
      expect(() => verify(trace)).toThrow(new RegExp(reason));
    }
  });

  test("idle replica hidden by queue totals", () => {
    const trace = fixture();
    for (const [stream, field] of [
      ["journal", "owner"],
      ["journal", "writer"],
      ["provider", "process"],
      ["wakes", "process"],
    ] as const) {
      for (const row of trace[stream]) {
        if (row[field] === "p5") {
          row[field] = "p0";
        }
      }
    }
    expect(() => verify(trace)).toThrow(/unused replica phase 2/);
  });

  test("scale in cannot rewrite outstanding leases", () => {
    // Each altered settlement still satisfies its own reported deadline.
    for (const [offset, change] of [
      [41, { expires: 43, end: 43 }],
      [40, { expires: 1000 }],
    ] as const) {
      const trace = fixture();
      Object.assign(trace.journal[offset], change);
      expect(() => verify(trace)).toThrow(/scale-in ownership coverage/);
    }
  });

  test("scale in is independent of export order", () => {
    const trace = fixture();
    const expected = verify(trace);
    for (const stream of [
      "admissions",
      "inventory",
      "sessions",
      "journal",
      "provider",
      "wakes",
    ] as const) {
      trace[stream].reverse();
    }
    expect(verify(trace).scale_in).toEqual(expected.scale_in);
  });

  test("no silent redispatch even with matching receipt counts", () => {
    const trace = fixture();
    // Add a later attempt after the last scheduled request where rate and concurrency checks alone pass.
    trace.journal.push({
      ...trace.journal[41],
      attempt: 2,
      owner: "p0",
      claim: 56,
      expires: 59,
      end: 58,
    });
    trace.provider.push({
      ...trace.provider[41],
      attempt: 2,
      process: "p0",
      tick: 56,
    });
    expect(() => verify(trace)).toThrow(/extra attempt or provider request/);
  });

  test("early retry with spare capacity", () => {
    const trace = fixture();
    // Swap the first retry with an ordinary start, retaining all original totals.
    for (const [stream, field] of [
      ["journal", "key"],
      ["journal", "attempt"],
      ["journal", "receipt"],
      ["provider", "key"],
      ["provider", "attempt"],
      ["provider", "receipt"],
      ["provider", "effect"],
    ] as const) {
      const a = trace[stream][4];
      const b = trace[stream][7];
      const tmp = a[field];
      a[field] = b[field];
      b[field] = tmp;
    }
    trace.wakes[2].tick = 7;
    expect(() => verify(trace)).toThrow(/early claim 0\/busy\/0/);
  });

  test("late catchup does not clear stall", () => {
    const trace = fixture();
    // Delay the final minor signal. The queue still drains inside the overall deadline.
    Object.assign(trace.journal[52], { claim: 56, end: 58, expires: 59 });
    trace.provider[52].tick = 56;
    trace.wakes[trace.wakes.length - 3].tick = 56;
    expect(() => verify(trace)).toThrow(/stalled 3\/minor\/2 at 54/);
  });

  test("manifest and schema", () => {
    const changes: Array<Record<string, any>> = [
      { replicas: [1, 6, 3, 1] },
      { seed: 37 },
      { mode: "hosted" },
      { limits: { leases: 12 } },
      { processes: [] },
      { worker_totals: {} },
    ];
    for (const change of changes) {
      const trace = fixture();
      Object.assign(trace, change);
      expect(() => verify(trace)).toThrow(/manifest|incomplete trace/);
    }
  });

  test("cli round trip and nonzero controls", () => {
    const script = resolve(import.meta.dir, "r01.ts");
    for (const stall of [false, true]) {
      const emitted = Bun.spawnSync(
        ["bun", script, "--emit", ...(stall ? ["--stall"] : [])],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(emitted.exitCode).toBe(0);
      const checked = Bun.spawnSync(["bun", script, "--check"], {
        stdin: emitted.stdout,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (stall) {
        expect(checked.exitCode).toBe(1);
        expect(checked.stderr.toString("utf8")).toContain("stalled 2/minor/0 at 35");
      } else {
        expect(checked.exitCode).toBe(0);
        expect(JSON.parse(checked.stdout.toString("utf8"))).toEqual(verify(fixture()));
      }
    }
    const bad = Bun.spawnSync(["bun", script, "--check"], {
      stdin: Buffer.from('{"seed":0,"seed":36}', "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString("utf8")).toContain("duplicate field");
  });
});
