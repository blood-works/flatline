import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "../../../app/api/deployment/route.ts";

const now = 1_790_000_000_000;
const project = "10000000-0000-4000-8000-000000000001";
const environment = "20000000-0000-4000-8000-000000000002";
const portal = { project, environment, id: "30000000-0000-4000-8000-000000000003", region: "eu-west-1" };
const service = {
  project,
  environment,
  id: "40000000-0000-4000-8000-000000000004",
  region: "eu-central-1",
  uptime: 175,
  memoryMiB: 42,
};
const checks = {
  since: now - 160_000,
  at: now - 10_000,
  ok: false,
  successes: 4,
  failures: 1,
  skipped: 1,
  latencyMs: 42,
};
const config = {
  RAILWAY_PROJECT_ID: project,
  RAILWAY_ENVIRONMENT_ID: environment,
  RAILWAY_DEPLOYMENT_ID: portal.id,
  RAILWAY_REPLICA_REGION: portal.region,
  FLATLINE_PUBLIC_RAILWAY_PROJECT_ID: project,
  FLATLINE_ERP_URL: "http://erp.railway.internal:4336",
};

function reply(payload) {
  const body = JSON.stringify(payload);
  return new Response(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
}

// Always replace the whole environment and transport before calling the handler.
function setup(t, upstream = () => reply({ service, checks })) {
  const prior = process.env;
  process.env = { ...config };
  t.after(() => {
    process.env = prior;
  });
  t.mock.method(Date, "now", () => now);
  return t.mock.method(globalThis, "fetch", upstream);
}

async function read(status = 200) {
  const response = await GET(
    new Request("https://example.invalid/api/deployment?debug=true", {
      headers: { cookie: "private", "x-extra": "private" },
    }),
  );
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

async function unavailable() {
  assert.deepEqual(await read(503), { error: "deployment_unavailable" });
}

test("local and non-opted-in projects return null without contacting any relay", async (t) => {
  const fetch = setup(t);
  for (const env of [
    {},
    { ...config, FLATLINE_PUBLIC_RAILWAY_PROJECT_ID: "" },
    { ...config, FLATLINE_PUBLIC_RAILWAY_PROJECT_ID: service.id },
  ]) {
    process.env = env;
    assert.equal(await read(), null);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("malformed service identity cannot opt a project in", async (t) => {
  const fetch = setup(t);
  for (const bad of [
    { RAILWAY_PROJECT_ID: "wrong", FLATLINE_PUBLIC_RAILWAY_PROJECT_ID: "wrong" },
    { RAILWAY_ENVIRONMENT_ID: "" },
    { RAILWAY_DEPLOYMENT_ID: "invalid" },
    { RAILWAY_REPLICA_REGION: "eu/west" },
  ]) {
    process.env = { ...config, ...bad };
    assert.equal(await read(), null);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("only a private Railway origin is eligible for the deployment lookup", async (t) => {
  const fetch = setup(t);
  for (const origin of [
    "",
    "http://127.0.0.1",
    "https://erp.up.railway.app",
    "http://erp.railway.internal.example.invalid",
    "http://user@erp.railway.internal",
    "https://erp.railway.internal",
    "http://erp.railway.internal/path",
    "http://erp.railway.internal?path=private",
    "http://erp.railway.internal#anchor",
  ]) {
    process.env.FLATLINE_ERP_URL = origin;
    await unavailable();
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("mismatched project, environment, deployment or invalid service metrics fail closed", async (t) => {
  let invalid;
  setup(t, () => reply({ service: { ...service, ...invalid }, checks }));
  for (invalid of [
    { project: portal.id },
    { environment: portal.id },
    { id: portal.id },
    { id: "unknown" },
    { region: "eu/west" },
    { uptime: -1 },
    { memoryMiB: "42" },
  ])
    await unavailable();
});

test("the endpoint projects only public readings and keeps the latest failed check visible", async (t) => {
  const fetch = setup(t, () =>
    reply({
      service: { ...service, internal: "private" },
      checks: { ...checks, origin: "private" },
      debug: "private",
    }),
  );
  process.env.INTERNAL_ONLY = "private";
  const info = await read();
  assert.ok(Number.isSafeInteger(info.portal.uptime) && info.portal.uptime >= 0);
  const memory = info.portal.memoryMiB;
  assert.ok(memory === null || (Number.isSafeInteger(memory) && memory >= 0));
  assert.deepEqual(info, {
    portal: { ...portal, uptime: info.portal.uptime, memoryMiB: memory },
    relay: service,
    checks,
    at: now,
  });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(String(url), config.FLATLINE_ERP_URL + "/deployment");
  assert.equal(init.headers, undefined);
  assert.equal(init.cache, "no-store");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
});

test("absent, stale or inconsistent checks leave valid service readings available", async (t) => {
  let probe;
  const relay = { ...service, memoryMiB: null };
  setup(t, () => reply({ service: relay, checks: probe }));
  for (const changes of [
    null,
    { at: now - 65_001 },
    { at: now + 2001 },
    { since: now },
    { successes: 0, failures: 0 },
    { latencyMs: -1 },
    { skipped: 1.2 },
    { ok: "yes" },
  ]) {
    probe = changes && { ...checks, ...changes };
    const info = await read();
    assert.deepEqual(info.relay, relay);
    assert.equal(info.checks, null);
  }
  probe = { ...checks, ok: true, at: now - 65_000 };
  assert.deepEqual((await read()).checks, probe);
});

test("upstream errors, invalid bodies and unbounded responses disclose no private details", async (t) => {
  let result;
  setup(t, () => result());
  for (result of [
    () => {
      throw Error("private diagnostic");
    },
    () => new Response("private diagnostic", { status: 503 }),
    () => new Response("invalid", { headers: { "content-length": "7" } }),
    () => Response.json({ service, checks }),
    () => reply({ service, checks, debug: "x".repeat(8193) }),
    () =>
      new Response(JSON.stringify({ service, checks, debug: "x".repeat(8193) }), {
        headers: { "content-length": "400" },
      }),
  ])
    await unavailable();
});

const fleet = [
  "web-store",
  "marketplace",
  "trade",
  "flatline-erp",
  "manchester",
  "rotterdam",
  "leipzig",
  "payments",
  "dispatch",
  "bank-api",
  "carrier-api",
].map((name, index) => ({
  ...service,
  name,
  id: name === "flatline-erp" ? service.id : "abcdefab-0000-4000-8000-" + String(index).padStart(12, "0"),
  requests: index === 0 ? 0 : 123456789 + index,
}));

test("all eleven verified services fit the 8 KiB limit and only declared fields are returned", async (t) => {
  const nodes = fleet.map((node) => ({ ...node, internal: "private" }));
  const payload = { service, checks, nodes };
  const bytes = Buffer.byteLength(JSON.stringify({ service, checks, nodes: fleet }));
  t.diagnostic("Projected upstream fixture size " + bytes + " bytes");
  assert.ok(bytes <= 8192);
  setup(t, () => reply(payload));
  assert.deepEqual((await read()).nodes, fleet);
  payload.nodes = nodes.slice(0, 2);
  assert.deepEqual((await read()).nodes, fleet.slice(0, 2));
  payload.nodes = [];
  assert.deepEqual((await read()).nodes, []);
});

test("an invalid node, reused deployment or disguised relay rejects the entire reading", async (t) => {
  let nodes;
  setup(t, () => reply({ service, checks, nodes }));
  const [web, market, , central] = fleet;
  for (nodes of [
    null,
    {},
    [null],
    [...fleet, web],
    [web, { ...market, name: web.name }],
    [web, { ...market, id: web.id.toUpperCase() }],
    [{ ...central, id: market.id }],
    [{ ...web, id: service.id }],
    [{ ...web, id: portal.id }],
    [{ ...web, name: "unknown" }],
    [{ ...web, name: ["web-store"] }],
    [{ ...web, project: portal.id }],
    [{ ...web, environment: service.id }],
    [{ ...web, region: "/private" }],
    [{ ...web, uptime: -1 }],
    [{ ...web, memoryMiB: -1 }],
    [{ ...web, requests: -1 }],
    [{ ...web, requests: 1.5 }],
    [{ ...web, requests: "1" }],
    [{ ...web, requests: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...web, requests: undefined }],
    [{ ...web, transitions: -1 }],
    [{ ...web, transitions: 1.2 }],
    [{ ...web, transitions: "12" }],
    [{ ...web, transitions: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...web, ingress: 0 }],
    [{ ...web, egress: 0 }],
    [{ ...web, ingress: null, egress: null }],
    [{ ...web, ingress: -1, egress: 0 }],
    [{ ...web, ingress: 1, egress: 1.2 }],
    [{ ...web, ingress: "1", egress: 2 }],
    [{ ...web, ingress: 1, egress: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...web, event: null }],
    [{ ...web, event: ["Stock reserved"] }],
    [{ ...web, event: "x".repeat(65) }],
    [{ ...web, event: "Unexpected\nline" }],
    [{ ...web, event: "<script>" }],
  ])
    await unavailable();
});

test("eleven native processes can report transition totals and their latest accepted events", async (t) => {
  const nodes = fleet.map((item, index) => ({
    ...item,
    uptime: 17_000_000,
    requests: Number.MAX_SAFE_INTEGER,
    transitions: index === 0 ? 0 : Number.MAX_SAFE_INTEGER,
    ingress: index === 0 ? 0 : Number.MAX_SAFE_INTEGER,
    egress: Number.MAX_SAFE_INTEGER,
    event: index === 0 ? "" : "Stock reserved".padEnd(64, "a"),
  }));
  const payload = { service, checks, nodes };
  const size = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(size > 4096 && size <= 8192);
  setup(t, () => reply(payload));
  const info = await read();
  assert.equal(info.nodes[0].transitions, 0);
  assert.equal(info.nodes[0].ingress, 0);
  assert.equal(info.nodes[0].egress, Number.MAX_SAFE_INTEGER);
  assert.equal(info.nodes[0].event, undefined);
  assert.deepEqual(info.nodes.slice(1), nodes.slice(1));
  payload.nodes = [fleet[0], { ...fleet[1], transitions: 123, event: "Marketplace order imported" }];
  assert.deepEqual((await read()).nodes, payload.nodes);
});
