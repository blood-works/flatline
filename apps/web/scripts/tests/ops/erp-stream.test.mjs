import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GET } from "../../../app/api/reliability/route.ts";
import { mergeFrames, summarise } from "../../../src/features/reliability/metrics.ts";
import { createRelay } from "../../tools/erp-stream.mjs";

function sample(started_ms, second) {
  const n = second * 100;
  const stage = { sent: n, replies: n, waiting: 0, queued: 0, down: false };
  const depot = { available: 100, reserved: 0, shipped: 0, inbound: 100, orders: 0, rerouted: 0 };
  return {
    started_ms,
    sampled_ms: started_ms + second * 1000,
    web: n,
    marketplace: 0,
    trade: 0,
    received: n,
    completed: n,
    authorised: n,
    audit_failures: 0,
    open: 0,
    missing: 0,
    duplicates: 0,
    overdue: 0,
    retries: 0,
    reconciled: 0,
    recovered: 0,
    outages: 0,
    transitions: n * 6,
    stock: stage,
    payment: stage,
    shipping: stage,
    manchester: { ...depot, inbound: n + 100, shipped: n, orders: n },
    rotterdam: depot,
    leipzig: depot,
    trace: {
      id: n,
      channel: "Web",
      warehouse: "Manchester",
      sku: "PN-100",
      quantity: 1,
      cents: 9900,
      events: ["150 ms · Label created"],
    },
  };
}

const request = (query = "") =>
  GET(new Request("http://localhost/api/reliability" + query, { headers: { cookie: "private" } }));

async function useUpstream(t, server) {
  const prior = process.env.FLATLINE_ERP_URL;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (prior === undefined) delete process.env.FLATLINE_ERP_URL;
    else process.env.FLATLINE_ERP_URL = prior;
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  process.env.FLATLINE_ERP_URL = origin;
  return origin;
}

test("one bounded run, incremental reads and fresh-only health", async (t) => {
  const start = Date.now() - 65_000;
  let now = start;
  const { server, record } = createRelay(() => now);
  const url = await useUpstream(t, server);
  assert.equal((await request()).status, 503);
  assert.equal((await fetch(url + "/health")).status, 503);
  assert.equal((await fetch(url + "/snapshot", { method: "POST" })).status, 405);
  assert.equal((await fetch(url + "/live/chaos")).status, 404);
  for (let second = 1; second <= 65; second++) {
    now += 1000;
    record(JSON.stringify(sample(start, second)));
  }
  assert.equal((await fetch(url + "/health")).status, 200);
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { frames } = await response.json();
  assert.equal(frames.length, 61);
  assert.equal(frames[0].received, 500);
  assert.equal(frames[0].trace, undefined);
  assert.deepEqual(frames.at(-1), sample(start, 65));
  const since = async (at) => (await (await request("?since=" + at)).json()).frames;
  assert.deepEqual(await since(now - 2000), frames.slice(-2));
  assert.deepEqual(await since(now), frames.slice(-1));
  assert.deepEqual(await since(start), frames);
  assert.throws(() => record(JSON.stringify(sample(start, 65))));
  assert.throws(() => record(JSON.stringify(sample(start + 1, 65))));
  assert.throws(() => record(JSON.stringify({ ...sample(start, 66), received: 5 })));
  now += 5001;
  assert.equal((await fetch(url + "/health")).status, 503);
  assert.equal((await request()).status, 503);
});

// Set FLATLINE_ERP_BIN to the built flatline.sim.erp.main binary to test the full path.
if (process.env.FLATLINE_ERP_BIN) {
  test("native orders continue between visits through the live relay", { timeout: 15_000 }, async () => {
    const previous = process.env.FLATLINE_ERP_URL;
    const relay = spawn(
      process.execPath,
      [fileURLToPath(new URL("../../tools/erp-stream.mjs", import.meta.url))],
      {
        env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const exited = once(relay, "exit");
    try {
      const [line] = await once(relay.stdout, "data", { signal: AbortSignal.timeout(5000) });
      const port = line.toString().match(/port (\d+)/)?.[1];
      assert.ok(port);
      process.env.FLATLINE_ERP_URL = "http://127.0.0.1:" + port;
      // No reader is attached while the orders are processed.
      await wait(3500);
      const response = await request();
      assert.equal(response.status, 200);
      const { frames } = await response.json();
      assert.ok(frames.length >= 2);
      const last = frames.at(-1);
      assert.ok(last.received > frames[0].received);
      assert.ok(last.completed > 0 && last.transitions > last.completed);
      assert.equal(last.received, last.completed + last.open);
      assert.equal(last.missing + last.duplicates + last.audit_failures, 0);
      assert.ok(last.authorised >= last.completed);
      assert.equal(last.products.length, 6);
      assert.ok(!frames[0].products);
      for (const site of ["manchester", "rotterdam", "leipzig"]) {
        for (const key of Object.keys(last[site])) {
          assert.equal(
            last[site][key],
            last.products.reduce((sum, item) => sum + item[site][key], 0),
          );
        }
      }
      for (const depot of [last.manchester, last.rotterdam, last.leipzig]) {
        assert.equal(depot.inbound, depot.available + depot.reserved + depot.shipped);
      }
    } finally {
      relay.kill();
      await exited;
      if (previous === undefined) delete process.env.FLATLINE_ERP_URL;
      else process.env.FLATLINE_ERP_URL = previous;
    }
  });
}

test("only the cursor and declared public fields cross the Vessel boundary", async (t) => {
  const frame = sample(Date.now() - 1000, 1);
  const server = createServer((req, res) => {
    assert.equal(req.url, "/snapshot?since=7");
    assert.equal(req.headers.cookie, undefined);
    res.end(
      JSON.stringify({
        secret: "secret",
        frames: [{ ...frame, secret: "secret", trace: { ...frame.trace, raw: "secret" } }],
      }),
    );
  });
  await useUpstream(t, server);
  const result = await request("?since=7&token=private");
  assert.deepEqual(await result.json(), { frames: [frame] });
  assert.equal((await request("?since=../health")).status, 400);
});

test("missing origin, stale or malformed samples and oversized snapshots fail closed", async (t) => {
  let body;
  await useUpstream(
    t,
    createServer((req, res) => {
      res.write(" ");
      res.end(body);
    }),
  );
  const start = Date.now() - 2000;
  for (const frames of [
    [],
    [sample(start - 20_000, 1)],
    [sample(start + 30_000, 1)],
    [sample(start, 2), sample(start, 1)],
    [sample(start, 1), sample(start + 1, 2)],
    [{ ...sample(start, 2), payment: { down: 42 } }],
    [{ ...sample(start, 2), open: -1 }],
    [{ ...sample(start, 2), extra: "x".repeat(131072) }],
  ]) {
    body = JSON.stringify({ frames });
    assert.equal((await request()).status, 503);
  }
  delete process.env.FLATLINE_ERP_URL;
  assert.equal((await request()).status, 503);
});

test("upstream redirects and responses that never finish stay private", async (t) => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    if (calls === 1) res.writeHead(302, { location: "/other" }).end();
    else res.write('{"frames":[');
  });
  await useUpstream(t, server);
  assert.equal((await request()).status, 503);
  assert.equal(calls, 1);
  assert.equal((await request()).status, 503);
  assert.equal(calls, 2);
});

test("the portal measures elapsed throughput and keeps one run across incremental polls", () => {
  const a = sample(1000, 1);
  const b = { ...sample(1000, 2), sampled_ms: 3250 };
  const joined = mergeFrames([a, b], [b]);
  assert.equal(joined.length, 2);
  assert.equal(
    summarise(joined).rate((f) => f.received),
    80,
  );
  const gap = mergeFrames(joined, [sample(1000, 5)]);
  assert.equal(
    summarise(gap).rate((f) => f.received),
    undefined,
  );
  const next = mergeFrames(gap, [sample(7000, 1)]);
  assert.equal(next.length, 1);
  assert.equal(
    summarise(next).rate((f) => f.received),
    undefined,
  );
});

test("an open order needs a queue or a pending reply, and each warehouse balances independently", () => {
  const frame = sample(1000, 1);
  assert.equal(summarise([frame]).accounted, true);
  assert.equal(summarise([frame]).unbalanced, false);
  frame.completed--;
  frame.open++;
  assert.equal(summarise([frame]).accounted, false);
  frame.payment = { ...frame.payment, waiting: 1 };
  assert.equal(summarise([frame]).accounted, true);
  frame.manchester.available--;
  frame.rotterdam.available++;
  assert.equal(summarise([frame]).unbalanced, true);
  frame.duplicates = 1;
  assert.equal(summarise([frame]).accounted, false);
});
