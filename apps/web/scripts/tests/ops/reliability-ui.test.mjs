import { sample } from "../../fixtures/sample.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { compactCount, rollDirection } from "../../../src/utils/counts.ts";
import { drill, flowAlert, summarise } from "../../../src/features/reliability/metrics.ts";
import { storyCaption } from "../../../src/features/reliability/story.ts";
import { readFrame } from "../../../src/features/reliability/types.ts";
import { orderTrend, testPauses } from "../../../src/features/reliability/services/soakReadings.ts";

test("the shared simulation clock keeps complete days and stops at the last reading", () => {
  assert.equal(summarise([]).elapsed, undefined);
  assert.equal(summarise([sample(0)]).elapsed, "00:00:00");
  assert.equal(summarise([sample(86_399_999)]).elapsed, "23:59:59");
  assert.equal(summarise([sample(86_400_000)]).elapsed, "1d 00:00:00");
  assert.equal(summarise([sample(365 * 86_400_000 + 3_661_741)]).elapsed, "365d 01:01:01");
});

test("a deployment gap keeps the ledger clock and totals, a fresh journal resets both", () => {
  const start = 1_798_680_936_975;
  const reading = (ms, completed) => ({
    ...sample(ms, 8, completed), durable: true, started_ms: start, sampled_ms: start + ms,
  });
  const previous = reading(50_400_000, 17_500_000);
  const resumed = reading(50_490_000, 17_500_009);
  const run = summarise([previous, resumed]);
  assert.equal(run.elapsed, "14:01:30");
  assert.equal(run.frame.completed, 17_500_009);
  assert.equal(run.rate(f => f.completed), undefined);
  assert.equal(summarise([resumed]).elapsed, run.elapsed);
  const fresh = summarise([resumed, { ...reading(50_491_000, 0), started_ms: resumed.sampled_ms }]);
  assert.equal(fresh.elapsed, "00:00:01");
  assert.equal(fresh.frame.completed, 0);
});

test("the open order trace leaves gaps, drops previous runs and distinguishes zero from no samples", () => {
  assert.equal(orderTrend([]), undefined);
  assert.equal(orderTrend([sample(0), sample(3_000)]), undefined);
  const calm = orderTrend([sample(0, 0), sample(1_000, 0)]);
  assert.equal(calm.peak, 0);
  assert.equal(calm.path, "M590.0 70.0L600.0 70.0");
  const interrupted = orderTrend([
    sample(0, 900), sample(2_000, 2), sample(3_000, 4),
    {...sample(59_000, 100), started_ms: 2}, sample(60_000, 8), sample(61_000, 0),
  ]);
  assert.equal(interrupted.peak, 8);
  assert.equal(interrupted.area, "M10.0 54.0L20.0 38.0V70H10.0ZM590.0 6.0L600.0 70.0V70H590.0Z");
  assert.equal(interrupted.path, "M10.0 54.0L20.0 38.0M590.0 6.0L600.0 70.0");
});

test("the trace marks measured service pauses once and never guesses from the schedule", () => {
  const frame = (ms, down) => {
    const data = { ...sample(ms), durable: true };
    if (down) data[down].down = true;
    return data;
  };
  const frames = [frame(79000), frame(80000,"payment"), frame(81000,"payment"), frame(84000)];
  assert.deepEqual(testPauses(frames), [{ time: 80001, label: "Bank" }]);
  assert.deepEqual(testPauses(frames.slice(1)), []);
  assert.deepEqual(testPauses([frame(79000), frame(80000)]), []);
  assert.deepEqual(testPauses([frame(79000), frame(80000,"shipping")]), []);
  assert.deepEqual(testPauses([...frames, {...frame(85000), started_ms: 85000}]), []);
});

test("compact counts never round up to a milestone or roll for hidden increments", () => {
  assert.equal(compactCount(999_999), "999,999");
  assert.equal(compactCount(1_000_000), "1.000M");
  assert.equal(compactCount(10_074_999), "10.074M");
  assert.equal(compactCount(10_074_999), compactCount(10_074_000));
  assert.equal(compactCount(999_999_999), "999.999M");
  assert.equal(compactCount(1_000_000_000), "1.000B");
  assert.equal(compactCount(1_123_999_999), "1.123B");
});

test("rolling counters follow magnitude across separators and unit changes", () => {
  for (const [lower, higher, aligned] of [
    ["999", "1,000", false],
    ["999,999", "1.000M", false],
    ["9.999M", "10.000M", false],
    ["10.074M", "10.075M", true],
    ["999.999M", "1.000B", false],
    ["1.002B", "1.003B", true],
    ["00:59:59", "01:00:00", true],
  ]) {
    assert.deepEqual(rollDirection(lower, higher), { aligned, falling: false });
    assert.deepEqual(rollDirection(higher, lower), { aligned, falling: true });
  }
});

test("caption transitions follow the outage and recovery, not each recovered order reading", () => {
  const frames = [];
  function next(ms, down, recovered) {
    const frame = { ...sample(ms), durable: true, recovered };
    frame.payment.down = down;
    frames.push(frame);
    return storyCaption({ frames, live: true, ...summarise(frames) });
  }
  const healthy = next(79000, false, 0);
  const paused = next(80000, true, 0);
  assert.match(healthy.lead, /Orders stay open/);
  assert.match(paused.lead, /pause the bank/);
  assert.notEqual(healthy.key, paused.key);
  assert.equal(next(81000, true, 0).key, paused.key);
  const restored = next(82000, false, 17);
  assert.notEqual(restored.key, paused.key);
  assert.equal(restored.value, 17);
  const draining = next(83000, false, 22);
  assert.equal(draining.key, restored.key);
  assert.equal(draining.value, 5);
  const recovered = next(86000, false, 22);
  assert.equal(recovered.value, 22);
  assert.match(recovered.lead, /Flatline has recovered/);
  assert.equal(recovered.key, next(87000, false, 24).key);
  const stale = storyCaption({ frames, live: false, ...summarise(frames) });
  assert.match(stale.lead, /Waiting for a fresh reading/);
});

test("fresh samples can report stalled work independently of intake capacity", () => {
  const start = sample(0);
  const full = sample(10000, 50000);
  assert.equal(flowAlert([start, sample(9999)], true), undefined);
  assert.equal(flowAlert([start, sample(10000)], true), "Order flow stalled");
  assert.equal(flowAlert([start, full], true), "Order flow stalled");
  assert.equal(flowAlert([start, full], false), undefined);
  assert.equal(flowAlert([start, full, sample(11000, 50000, 13)], true), "Intake paused");
  assert.equal(flowAlert([sample(1, 49999)], true), undefined);
  assert.equal(flowAlert([full], false), undefined);
  assert.equal(flowAlert([start, sample(11000, 0)], true), undefined);
  assert.equal(flowAlert([sample(0, 0), sample(11000)], true), undefined);
  assert.equal(flowAlert([start, { ...sample(11000), started_ms: 4000 }], true), undefined);
});

test("partner rates use native receipts and never animate failed ERP attempts", () => {
  const first = sample(1000),
    second = sample(2000);
  for (const frame of [first, second]) {
    frame.payment.partnerReceived = 0;
    frame.payment.partnerReplied = 0;
    frame.shipping.partnerReceived = 12;
    frame.shipping.partnerReplied = 10;
  }
  second.shipping.partnerReceived += 5;
  second.shipping.partnerReplied += 3;
  const { partners } = summarise([readFrame(first), readFrame(second)]);
  assert.deepEqual(partners.payment, {
    measured: true,
    requests: 0,
    replies: 0,
    incoming: 0,
    outgoing: 0,
  });
  assert.deepEqual(partners.shipping, {
    measured: true,
    requests: 17,
    replies: 13,
    incoming: 5,
    outgoing: 3,
  });
  assert.equal(partners.stock.incoming, 1000);
});

test("legacy measurements remain readable without producing a spike during a rollout", () => {
  const old = readFrame(sample(1000));
  const next = sample(2000);
  assert.equal(summarise([old, readFrame(next)]).partners.payment.outgoing, 1000);
  next.payment.partnerReceived = 31000;
  next.payment.partnerReplied = 30000;
  const partner = readFrame(next);
  assert.equal(summarise([old, partner]).partners.payment.incoming, undefined);
  assert.equal(summarise([partner, readFrame(sample(3000))]).partners.payment.outgoing, undefined);
  const reset = sample(3000);
  reset.payment.partnerReceived = 1;
  reset.payment.partnerReplied = 0;
  assert.equal(summarise([partner, readFrame(reset)]).partners.payment.incoming, undefined);
});

test("each partner counter pair must contain valid integer observations", () => {
  for (const invalid of [-1, "2", 1.5, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    const bad = sample(1000);
    bad.payment.partnerReceived = 10;
    bad.payment.partnerReplied = invalid;
    assert.throws(() => readFrame(bad), /Invalid count/);
  }
});

test("durable runs retain the execution mode while rejecting malformed mode flags", () => {
  const frame = sample(1000);
  assert.equal(readFrame(frame).durable, undefined);
  assert.equal(readFrame({ ...frame, durable: true }).durable, true);
  for (const durable of [0, 1, "true", null]) {
    assert.throws(() => readFrame({ ...frame, durable }), /Invalid execution mode/);
  }
});

test("planned outages require matching telemetry and never mask existing stalls", () => {
  for (const [i, name] of ["stock", "payment", "shipping"].entries()) {
    const time = 60_000 + i * 20_000;
    const before = { ...sample(time - 500), durable: true };
    const at = { ...sample(time + 500), durable: true };
    assert.equal(drill([before, at]), undefined);
    at[name].down = true;
    assert.equal(drill([before, at]), name);
    assert.equal(drill([at]), undefined);
    assert.equal(drill([before, { ...at, overdue: 1 }]), undefined);
    assert.equal(drill([before, { ...at, durable: false }]), undefined);
    assert.equal(drill([before, { ...at, sampled_ms: time + 5000 }]), undefined);
    before[name].down = true;
    assert.equal(drill([before, at]), undefined);
  }
});
