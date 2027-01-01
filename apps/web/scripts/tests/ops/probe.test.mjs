import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { createProbe } from "../../tools/probe.mjs";
import { createRelay } from "../../tools/erp-stream.mjs";

const host = "orders-demo.up.railway.app";

function frame(started_ms, sampled_ms = started_ms) {
  const service = { sent: 20, replies: 20, waiting: 0, queued: 0, down: false };
  const depot = { available: 100, reserved: 0, shipped: 20, inbound: 120, orders: 20, rerouted: 0 };
  return {
    started_ms,
    sampled_ms,
    received: 60,
    completed: 60,
    authorised: 60,
    audit_failures: 0,
    open: 0,
    missing: 0,
    duplicates: 0,
    overdue: 0,
    retries: 0,
    reconciled: 0,
    recovered: 0,
    outages: 0,
    transitions: 240,
    web: 20,
    marketplace: 20,
    trade: 20,
    stock: service,
    payment: service,
    shipping: service,
    manchester: depot,
    rotterdam: depot,
    leipzig: depot,
  };
}

test("the probe accepts a single Railway hostname and never a URL, port, path or credential", () => {
  for (const invalid of [
    undefined,
    "",
    "up.railway.app",
    "localhost",
    "127.0.0.1",
    "https://" + host,
    host + ":443",
    "demo@" + host,
    "x." + host,
    host + "/path",
    host + ".invalid",
    host + "?test",
    host + "\n",
    "-" + host,
    "bad-.up.railway.app",
    "x".repeat(64) + ".up.railway.app",
  ])
    assert.equal(createProbe(invalid, []), null);
});

test("first frame starts one fixed cadence independent of viewers, missed slots are counted once", async (t) => {
  const started = Date.now();
  let clock = started;
  t.mock.method(Date, "now", () => clock);
  const frames = [];
  let scheduled;
  const calls = [];
  const probe = createProbe(host, frames, {
    schedule(fn, delay) {
      scheduled = { fn, delay };
      return scheduled;
    },
    async fetchImpl(url, options) {
      calls.push({ url, options });
      clock += 200;
      if (calls.length === 2) return new Response(null, { status: 503 });
      // A concurrent sample may supersede the requested cursor.
      frames.push(frame(started, clock));
      return Response.json({ frames: frames.slice(-1) });
    },
  });
  t.after(() => probe.stop());
  await probe.start();
  assert.equal(calls.length, 0);
  frames.push(frame(started));
  await probe.start();
  await probe.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://" + host + "/api/reliability?since=" + started);
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(scheduled.delay, 29_800);
  assert.equal(probe.status().successes, 1);
  assert.equal(probe.status().skipped, 0);
  assert.equal(probe.status().since, started);
  assert.equal(probe.status().at, started + 200);

  clock = started + 90_000;
  frames.push(frame(started, clock));
  await scheduled.fn();
  assert.equal(calls.length, 2);
  assert.equal(probe.status().ok, false);
  assert.equal(probe.status().skipped, 2);
  assert.equal(probe.status().failures, 1);
  assert.equal(probe.status().at, clock);
  assert.equal(scheduled.delay, 29_800);
  clock = started + 120_000;
  frames.push(frame(started, clock));
  await scheduled.fn();
  const stats = probe.status();
  assert.equal(stats.ok, true);
  assert.equal(stats.skipped, 2);
  assert.equal(stats.failures, 1);
  assert.equal(stats.successes, 2);
  assert.equal(stats.since, started);
  assert.ok(Number.isInteger(stats.latencyMs) && stats.latencyMs >= 0);
});

test("a stale, earlier, cross-run or fabricated sample never passes a check", async () => {
  const now = Date.now();
  const current = frame(now - 20_000, now);
  for (const invalid of [
    frame(current.started_ms, now - 8000),
    frame(current.started_ms, now - 1),
    frame(now - 10_000, now),
    { ...current, transitions: 999 },
    { sampled_ms: now },
  ]) {
    const probe = createProbe(host, [current], {
      fetchImpl: async () => Response.json({ frames: [invalid] }),
    });
    await probe.start();
    probe.stop();
    assert.equal(probe.status().failures, 1);
    assert.equal(probe.status().successes, 0);
  }
});

test("a five-second timeout counts as a failure and intentional shutdown does not", async (t) => {
  const deadline = new AbortController();
  let timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    timeout = ms;
    return deadline.signal;
  });
  const pending = () =>
    createProbe(host, [frame(Date.now())], {
      fetchImpl: (_url, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    });
  const closing = pending();
  const stopped = closing.start();
  closing.stop();
  await stopped;
  assert.equal(closing.status(), null);
  const probe = pending();
  const check = probe.start();
  deadline.abort();
  await check;
  probe.stop();
  assert.equal(timeout, 5000);
  assert.equal(probe.status().failures, 1);
});

function deployment(server) {
  const result = { status: 200 };
  server.emit(
    "request",
    { url: "/deployment", method: "GET" },
    {
      setHeader(key, value) {
        result[key] = value;
      },
      writeHead(status) {
        result.status = status;
        return this;
      },
      end(value) {
        result.body = value && JSON.parse(value);
      },
    },
  );
  return result;
}

test("deployment metadata requires service identity and viewing it cannot trigger another check", async () => {
  const data = frame(Date.now());
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({ frames: [data] });
  };
  const identity = () => ({
    project: "test",
    environment: "test",
    id: "demo",
    region: "test",
    uptime: 0,
    memoryMiB: null,
  });
  const local = createRelay(Date.now, { identity: () => null, host, fetchImpl });
  local.record(JSON.stringify(data));
  assert.equal(deployment(local.server).status, 404);
  const disabled = createRelay(Date.now, { identity, host: "localhost", fetchImpl });
  disabled.record(JSON.stringify(data));
  assert.deepEqual(deployment(disabled.server).body, { service: identity(), checks: null });
  const service = createRelay(Date.now, { identity, host, fetchImpl });
  assert.equal(deployment(service.server).body.checks, null);
  assert.equal(calls, 0);
  service.record(JSON.stringify(data));
  await settle();
  const response = deployment(service.server);
  assert.equal(response["cache-control"], "no-store");
  assert.equal(response["content-length"], Buffer.byteLength(JSON.stringify(response.body)));
  assert.deepEqual(response.body.service, identity());
  assert.equal(response.body.checks.successes, 1);
  assert.deepEqual(deployment(service.server).body, response.body);
  assert.equal(calls, 1);
  service.server.emit("close");
});
