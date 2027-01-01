import assert from "node:assert/strict";
import test from "node:test";
import { GET as deployment } from "../../../app/api/deployment/route.ts";
import { GET as history } from "../../../app/api/history/route.ts";
import { GET as reliability } from "../../../app/api/reliability/route.ts";

const now = Date.now();
const portal = {
  project: "10000000-0000-4000-8000-000000000001",
  environment: "20000000-0000-4000-8000-000000000002",
  id: "30000000-0000-4000-8000-000000000003",
  region: "eu-west-1", uptime: 987, memoryMiB: 30,
};
const relay = { ...portal, id: "40000000-0000-4000-8000-000000000004" };
const info = { portal, relay, at: now, checks: null, nodes: [] };
const stage = { sent: 0, replies: 0, queued: 0, waiting: 0, down: false };
const depot = { available: 1, reserved: 0, shipped: 0, inbound: 1, orders: 0, rerouted: 0 };
const frame = {
  started_ms: now - 1000, sampled_ms: now, received: 0, completed: 0, authorised: 0,
  audit_failures: 0, open: 0, missing: 0, duplicates: 0, overdue: 0, retries: 0,
  reconciled: 0, recovered: 0, outages: 0, transitions: 0, web: 0, marketplace: 0, trade: 0,
  stock: stage, payment: stage, shipping: stage, manchester: depot, rotterdam: depot, leipzig: depot,
};
const audit = {
  started_ms: now - 2000, audit_started_ms: now - 1000, sampled_ms: now,
  reporting: 11, gaps: 0, pending: 0, overdue: 0, releases: [], more: false,
  lifetime: { received: 0, completed: 0, recovered: 0, transitions: 0, verified: 0, unverified: 0, mismatches: 0 },
};

function setup(t, reply) {
  const original = process.env;
  process.env = { NODE_ENV: "development" };
  t.after(() => { process.env = original; });
  t.mock.method(Date, "now", () => now);
  return t.mock.method(globalThis, "fetch", reply);
}

const request = path => new Request("https://untrusted.invalid/api/" + path, {
  headers: { cookie: "private", authorization: "Bearer private", "x-extra": "private" },
});

test("local development reads only fixed public Railway paths and revalidates all three feeds", async t => {
  const feeds = [
    [deployment, "deployment?url=https://untrusted.invalid", "deployment", info],
    [history, "history?before=1234", "history?before=1234", audit],
    [reliability, "reliability?since=0012&debug=1", "reliability?since=12", { frames: [frame] }],
  ];
  let payload;
  const upstream = setup(t, () => Response.json(payload));
  for (const [handler, path, expected, body] of feeds) {
    payload = { ...body, private: "hidden" };
    const result = await handler(request(path));
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), body);
    const [url, opts] = upstream.mock.calls.at(-1).arguments;
    assert.equal(url.href, "https://flatline-erp.up.railway.app/api/" + expected);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.method ?? "GET", "GET");
    assert.equal(new Headers(opts.headers).keys().next().done, true);
    assert.ok(opts.signal instanceof AbortSignal);
  }
  assert.equal((await history(request("history?before=bad"))).status, 400);
  assert.equal((await reliability(request("reliability?since=bad"))).status, 400);
  assert.equal(upstream.mock.callCount(), 3);
});

test("production, explicit opt-out and Railway containers never default to the public demo", async t => {
  const upstream = setup(t, () => Response.error());
  for (const env of [
    {}, { NODE_ENV: "production" },
    { NODE_ENV: "development", FLATLINE_ERP_URL: "" },
    { NODE_ENV: "development", FLATLINE_AUDITOR_URL: "" },
    { NODE_ENV: "development", RAILWAY_PROJECT_ID: portal.project },
  ]) {
    process.env = env;
    assert.equal(await (await deployment(request("deployment"))).json(), null);
    assert.equal(await (await history(request("history"))).json(), null);
    assert.equal((await reliability(request("reliability"))).status, 503);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("a configured ERP or auditor never mixes local results with the public demo", async t => {
  const upstream = setup(t, () => Response.json(audit));
  process.env.FLATLINE_AUDITOR_URL = "http://127.0.0.1:8080";
  assert.equal((await reliability(request("reliability"))).status, 503);
  assert.equal((await history(request("history"))).status, 200);
  process.env = { NODE_ENV: "development", FLATLINE_ERP_URL: "http://localhost:4336" };
  assert.equal(await (await history(request("history"))).json(), null);
  await reliability(request("reliability"));
  assert.deepEqual(upstream.mock.calls.map(c => c.arguments[0].href),
    ["http://127.0.0.1:8080/history", "http://localhost:4336/snapshot"]);
});

test("stale, mismatched or oversized deployment previews fail closed", async t => {
  let payload;
  setup(t, () => Response.json(payload));
  for (payload of [
    { ...info, at: now - 70_000 },
    { ...info, relay: { ...relay, environment: portal.id } },
    { ...info, portal: { ...portal, project: "invalid" } },
    { ...info, extra: "x".repeat(8192) },
    null,
  ]) {
    const result = await deployment(request("deployment"));
    assert.equal(result.status, 503);
    assert.deepEqual(await result.json(), { error: "deployment_unavailable" });
  }
});
