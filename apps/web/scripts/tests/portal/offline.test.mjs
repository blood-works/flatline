import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8");
const origin = "https://flatline.test";
const payment = "/docs/payment-recovery";

function installWorker() {
  const listeners = {};
  const copies = new Map();
  const otherCaches = new Set(["another-app", "flatline-reading-old"]);
  const cache = {
    put: (key, response) => copies.set(key, response),
    match: (key) => copies.get(key),
    keys: () => [...copies.keys()].map((key) => new Request(origin + key)),
    delete: (req) => copies.delete(new URL(req.url).pathname),
  };
  const state = {
    online: true,
    respond: (path) => new Response(path, { headers: { "cache-control": "public", "content-type": "text/html" } }),
  };
  runInNewContext(source, {
    self: {
      location: { origin },
      clients: { claim() {} },
      addEventListener(key, listener) { listeners[key] = listener; },
    },
    caches: { open: () => cache, keys: () => [...otherCaches], delete: (key) => otherCaches.delete(key) },
    URL,
    async fetch(request, options) {
      if (!state.online) throw Error("No connection");
      if (typeof request !== "string") return new Response("online", { headers: { "cache-control": "private, no-store" } });
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      return state.respond(request);
    },
  });
  async function dispatch(name, path = "/", overrides = {}) {
    const pending = [];
    let result;
    listeners[name]({
      request: { url: new URL(path, origin).href, method: "GET", mode: "navigate", headers: new Headers(), ...overrides },
      waitUntil(value) { pending.push(value); },
      respondWith(value) { result = value; },
    });
    await Promise.all(pending);
    return (await result)?.clone().text();
  }
  return { state, dispatch, copies, otherCaches };
}

test("failed setup cannot replace a working offline installation", async () => {
  for (const url of ["/offline.html", "/reading" + payment]) {
    for (const response of [
      new Response(null, { status: 503 }),
      new Response("html", { headers: { "cache-control": "private, no-store", "content-type": "text/html" } }),
      Response.json({ live: true }, { headers: { "cache-control": "public" } }),
      Response.redirect(origin + "/login"),
    ]) {
      const { state, dispatch, copies } = installWorker();
      const normal = state.respond;
      state.respond = (path) => path === url ? response : normal(path);
      await assert.rejects(dispatch("install"), /Offline copy unavailable/);
      assert.equal(copies.size, 0);
    }
  }
});

test("offline reading uses only dedicated guide copies and preserves unrelated caches", async () => {
  const { state, dispatch, copies, otherCaches } = installWorker();
  await dispatch("install");
  await dispatch("activate");
  assert.deepEqual([...otherCaches], ["another-app"]);
  assert.equal(await dispatch("fetch", "/docs/agents"), "online");
  assert.equal(await dispatch("fetch", "/reliability"), "online");
  assert.deepEqual([...copies.keys()], ["/offline.html", payment, "/docs/agents"]);
  state.online = false;
  assert.equal(await dispatch("fetch", payment), "/reading" + payment);
  assert.equal(await dispatch("fetch", "/docs/agents"), "/reading/docs/agents");
  for (const path of ["/", "/reliability", "/docs/agents?private=1", "/search?q=orders", "/lab/test"]) {
    assert.equal(await dispatch("fetch", path), "/offline.html");
  }
  state.online = true;
  assert.equal(await dispatch("fetch", "/docs/agents"), "online");
});

test("API, data, cross-origin, partial and non-GET requests bypass the worker", async () => {
  const { dispatch } = installWorker();
  for (const path of ["/api/reliability", "/api/history", "/api/deployment", "/api/live/metrics",
    "/_bless/data.json", "/flatline_sim.wasm", "/catalogue/v1/search", "https://example.com/docs"]) {
    assert.equal(await dispatch("fetch", path), undefined, path);
  }
  for (const options of [{ method: "POST" }, { mode: "cors" }, { headers: new Headers({ range: "bytes=0-4" }) }]) {
    assert.equal(await dispatch("fetch", "/docs", options), undefined);
  }
});

test("a long reading history stays bounded without evicting the recovery guide", async () => {
  const { dispatch, copies } = installWorker();
  await dispatch("install");
  for (let i = 0; i < 40; i++) await dispatch("fetch", "/docs/chapter-" + i);
  assert.equal(copies.size, 34);
  assert.ok(copies.has(payment) && copies.has("/offline.html") && copies.has("/docs/chapter-39"));
  assert.ok(!copies.has("/docs/chapter-0"));
});
