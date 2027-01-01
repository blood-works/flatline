import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createChartLoader } from "../../../src/features/flows/chartLoader.ts";
import { whenNear } from "../../../src/utils/whenNear.ts";

function observeAssets(t, signal, missing = []) {
  const paths = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.signal, signal);
    paths.push(path);
    if (missing.includes(path)) return new Response(null, { status: 404 });
    const bytes = readFileSync(new URL("../../../public" + path, import.meta.url));
    return new Response(bytes, {
      headers: { "Content-Type": path.endsWith(".wasm") ? "application/wasm" : "application/json" },
    });
  });
  return paths;
}

test("inline examples load independently and share traffic and a single native engine", async (t) => {
  const request = new AbortController();
  const paths = observeAssets(t, request.signal);
  const load = createChartLoader(["stock", "enrichment", "supply", "trade"], request.signal);
  assert.deepEqual(paths, []);
  const local = await Promise.all([load("stock"), load("enrichment")]);
  assert.deepEqual(local.map((chart) => chart.source), ["illustrative", "illustrative"]);
  assert.deepEqual(paths, ["/evidence/traffic.json"]);
  const native = await Promise.all([load("trade"), load("supply")]);
  assert.deepEqual(native.map((chart) => chart.source), ["wasm", "wasm"]);
  assert.equal(await load("trade"), native[0]);
  assert.deepEqual(paths, ["/evidence/traffic.json", "/flatline_sim.wasm"]);
  request.abort();
});

test("recorded fallback follows a deep link without fetching unvisited scenarios", async (t) => {
  const request = new AbortController();
  const paths = observeAssets(t, request.signal, ["/flatline_sim.wasm"]);
  const load = createChartLoader(["document", "batch", "supply"], request.signal);
  const charts = await Promise.all([load("document"), load("batch")]);
  assert.deepEqual(charts.map((chart) => chart.source), ["recorded", "recorded"]);
  request.abort();
  await assert.rejects(load("supply"), { name: "AbortError" });
  assert.deepEqual(paths, ["/evidence/traffic.json", "/flatline_sim.wasm", "/evidence/extra.json"]);
});

test("a missing capture does not disable unrelated charts", async (t) => {
  const request = new AbortController();
  observeAssets(t, request.signal, ["/flatline_sim.wasm", "/evidence/cases.json"]);
  const load = createChartLoader(["stock", "trade", "batch"], request.signal);
  await assert.rejects(load("trade"), /Cannot load cases/);
  assert.equal((await load("stock")).source, "illustrative");
  assert.equal((await load("batch")).source, "recorded");
  request.abort();
});

test("viewport preloading starts once and ignores queued notifications after unmount", () => {
  let notify;
  const element = {};
  let starts = 0;
  const start = () => starts++;
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(callback) { notify = callback; }
    observe(target) { assert.equal(target, element); }
    disconnect() {}
  };
  try {
    const stop = whenNear(element, start);
    notify([{ isIntersecting: true }, { isIntersecting: false }]);
    assert.equal(starts, 0);
    notify([{ isIntersecting: false }, { isIntersecting: true }]);
    notify([{ isIntersecting: true }]);
    stop();
    assert.equal(starts, 1);
    whenNear(element, start)();
    notify([{ isIntersecting: true }]);
    assert.equal(starts, 1);
  } finally {
    if (previous) globalThis.IntersectionObserver = previous;
    else delete globalThis.IntersectionObserver;
  }
});

test("leaving during native loading cannot fall back to a recorded result", async (t) => {
  const request = new AbortController();
  const paths = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    paths.push(path);
    if (path === "/flatline_sim.wasm") request.abort();
    return new Response("{}");
  });
  const load = createChartLoader(["supply"], request.signal);
  await assert.rejects(load("supply"), { name: "AbortError" });
  assert.deepEqual(paths, ["/evidence/traffic.json", "/flatline_sim.wasm"]);
});
