import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { DOC_PAGES, buildLlmsTxt, guides } from "../src/content/docs.ts";
import { loadWasmBridge } from "../src/engine/wasmBridge.ts";

// npm puts the locked Vessel CLI on PATH. Check the public CLI report, not private build files.
function explain(path) {
  const output = execFileSync("vessel", ["explain", path, "--json"], { encoding: "utf8" });
  return JSON.parse(output).build;
}

const home = explain("/");
assert.equal(home.mode, "production");
const consolePage = explain("/console");
assert.ok(consolePage.serverOnly.includes("src/server/hub.server.ts"));
for (const page of [home, explain("/statecharts"), explain("/sponsor"), explain("/reliability")]) {
  assert.ok(page.prerender.eligible);
  assert.ok(!page.serverOnly.includes("src/server/hub.server.ts"));
  assert.ok(!page.browser.contributors.some(({ file }) => file === "three"));
}
for (const path of ["/why", "/docs", "/docs/api-reference", "/performance"]) {
  const { browser, prerender } = explain(path);
  assert.equal(browser.mode, "html");
  assert.equal(browser.wireBytesWithGzip, 0);
  assert.ok(prerender.eligible);
}

// Hold the probe open until the page starts arriving. No latency threshold is needed.
let releaseProbe;
const gate = new Promise((resolve) => {
  releaseProbe = resolve;
});
const hub = createServer(async (req, res) => {
  if (req.url === "/health") {
    await gate;
    res.end("ok");
  } else if (req.url === "/live/frame?since_seq=7") {
    res.end(JSON.stringify({ seq: 8 }));
  } else {
    res.writeHead(404).end();
  }
});
hub.listen(0, "127.0.0.1");
await once(hub, "listening");
const backend = `http://127.0.0.1:${hub.address().port}`;
const server = spawn("vessel", ["start", "--host", "127.0.0.1", "--port", "0"], {
  env: { ...process.env, FLATLINE_BACKEND_URL: backend, FLATLINE_ERP_URL: "" },
  stdio: ["ignore", "pipe", "inherit"],
});
const exited = once(server, "exit");
try {
  const lines = createInterface({ input: server.stdout, signal: AbortSignal.timeout(15_000) });
  let origin;
  for await (const line of lines) {
    origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  assert.ok(origin, "Vessel did not announce its production listener");
  const get = (path) => fetch(origin + path, { signal: AbortSignal.timeout(10_000) });
  async function prerendered(path) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("x-bless-cache"), "prerender", path);
    const text = await res.text();
    assert.ok(!text.includes(backend), path);
    return text;
  }
  const landing = await prerendered("/");
  const hero = landing.match(/<div class="headline">([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(hero.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), /State machines and durable workflows for Blood/);
  assert.match(hero, /href="\/why"/);
  const payment = landing.match(/<section[^>]*id="payment"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(payment, /href="\/docs#demo"/);
  assert.match(payment, /href="\/docs\/agents#inspect"/);
  // A static visit should still explain the verified result of the demo.
  assert.match(payment, /data-phase="confirmed"/);
  assert.match(payment, /demo-crash-1/);
  assert.match(payment, /UnknownOutcome/);
  assert.match(payment, /ActivityReconciled/);
  assert.match(payment, /Charge attempts<\/dt><dd>1<\/dd>/);
  assert.match(payment, /Retries<\/dt><dd>0<\/dd>/);
  assert.match(landing, /data-art="river"/);
  assert.match(landing, /data-flow="supply"/);
  assert.match(landing, /href="\/reliability">Live simulations<\/a>/);
  const strip = landing.match(/<section class="demoSummary"([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(strip, /ERP uptime/);
  assert.match(strip, /Orders completed/);
  assert.equal((strip.match(/<dt>/g) ?? []).length, 10);
  const stats = strip.split('<div class="demoBrands"')[0];
  assert.equal((stats.match(/class="reading digitRoll"/g) ?? []).length, 10);
  assert.doesNotMatch(stats, /demoTrack|railBadge/);
  assert.equal((strip.match(/class="demoTrack"/g) ?? []).length, 1);
  assert.match(strip, /aria-label="MOTERV"/);
  assert.match(strip, /aria-label="TEC 2000"/);
  assert.doesNotMatch(strip, /Live on Railway/);
  const graph = landing.match(/<div class="homeRun">([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(graph, /<h3>European order flow<\/h3>/);
  const badge = graph.match(/<a [^>]*class="railBadge"[^>]*>/)?.[0] ?? "";
  assert.match(badge, /href="\/reliability"/);
  assert.match(badge, /data-live="false"/); // Never claim live status in prerendered HTML.
  const network = await prerendered("/reliability");
  assert.match(network, /European order flow/);
  assert.match(network, /Global stock/);
  assert.match(network, /Manchester/);
  assert.match(network, /Rotterdam/);
  assert.match(network, /Leipzig/);
  assert.match(network, /class="fittedCount"/);
  assert.match(network, /class="reading digitRoll"/);
  assert.match(landing, /href="\/reliability"/);
  assert.equal((await get("/api/reliability")).status, 503);
  assert.match(landing, /data-art="stack"/);
  const examples = await prerendered("/statecharts");
  assert.match(examples, /<h1>Statecharts<\/h1>/);
  assert.match(landing, /href="\/statecharts"/);
  assert.match(landing, /href="\/why"/);
  assert.doesNotMatch(landing + examples, /flowTrace|integrationNote/);
  assert.equal((examples.match(/class="size flowResult"/g) || []).length, 7);
  assert.equal((examples.match(/class="reading digitRoll"/g) ?? []).length, 21);
  for (const path of ["/simulation", "/examples"]) {
    const res = await fetch(origin + path, { redirect: "manual" });
    assert.equal(res.status, 308);
    assert.equal(res.headers.get("location"), "/statecharts");
  }
  assert.doesNotMatch(examples, /<(button|video|iframe)\b/i);
  assert.doesNotMatch(examples + landing, /battalion|depot 2|on hold/i);
  for (const name of ["stock", "enrichment", "supply", "trade", "shop", "document", "batch"]) {
    assert.ok(examples.includes('data-flow="' + name + '"'));
    assert.ok(examples.includes('href="#' + name + '"'));
  }
  const sponsor = await prerendered("/sponsor");
  assert.match(sponsor, /href="\/maintenance.txt"/);
  for (const path of [
    "/maintenance.txt",
    "/fonts/public-sans.woff2",
    "/pulse.svg",
    "/why.svg",
    "/evidence/cases.json",
    "/evidence/traffic.json",
    "/evidence/extra.json",
    "/evidence/native.txt",
    "/evidence/storage.txt",
    "/evidence/storage.sh.txt",
    "/evidence/benches.blood.txt",
  ]) {
    const asset = await get(path);
    assert.equal(asset.status, 200, path);
    assert.ok((await asset.arrayBuffer()).byteLength > 0, path);
  }
  const bookmark = await fetch(origin + "/battlefield", {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(bookmark.status, 308);
  assert.equal(bookmark.headers.get("location"), "/console");
  const page = await get("/console");
  assert.equal(page.status, 200);
  const reader = page.body.pipeThrough(new TextDecoderStream()).getReader();
  let html = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    html += value;
    if (html.includes("Checking live cluster")) releaseProbe();
  }
  assert.match(html, /Live Cluster Online/);
  assert.match(html, /Workflow console \| Flatline/);
  assert.ok(!html.includes(backend));
  assert.deepEqual(await (await get("/api/live/live/frame?since_seq=7")).json(), { seq: 8 });
  assert.equal((await get("/api/live/frame")).status, 403);

  hub.close();
  hub.closeAllConnections();
  assert.match(await (await get("/console")).text(), /Private WASM Sandbox Ready/);
  assert.equal((await get("/api/live/health")).status, 503);
  assert.equal(await (await get("/api/health")).text(), "ok");

  for (const path of ["/why", "/performance", "/docs", ...DOC_PAGES.map(({ slug }) => `/docs/${slug}`)]) {
    const content = await prerendered(path);
    assert.doesNotMatch(content, /<script\b/i, path);
    if (path === "/why") assert.match(content, /href="\/statecharts#enrichment"/);
    if (path === "/why" || path === "/docs") assert.match(content, /href="\/docs\/agents#inspect"/, path);
    if (path === "/docs") assert.match(content, /id="demo"/);
    if (path === "/docs/agents") {
      assert.match(content, /id="inspect"/);
      assert.match(content, /show --callers flatline\.workflow\.reconcile_intent/);
    }
    if (path.startsWith("/docs/")) assert.match(content, /href="\/console"/, path);
  }
  const missing = await get("/docs/unknown-page");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /href="\/docs"/);
  assert.equal(await (await get("/llms.txt")).text(), buildLlmsTxt());
  const handbook = await (await get("/llms-full.txt")).text();
  const normalise = (s) => s.trim().replace(/\s+/g, " ");
  for (const guide of guides) {
    const path = guide.slug ? "/docs/" + guide.slug : "/docs";
    const response = await get("/markdown" + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /^text\/markdown/);
    const markdown = await response.text();
    assert.ok(markdown.startsWith("# " + guide.title + "\n"), path);
    assert.ok(handbook.includes(markdown), path);
    for (const section of guide.sections) {
      for (const sample of [...(section.code ? [section.code] : []), ...(section.examples ?? [])]) {
        assert.ok(markdown.includes(sample.code), sample.label);
        if (!sample.source) continue;
        const source = readFileSync(new URL("../../" + sample.source, import.meta.url), "utf8");
        assert.ok(normalise(source).includes(normalise(sample.code)), sample.label);
      }
    }
  }
  assert.equal((await get("/markdown/docs/unknown-page")).status, 404);
  const wasmUrl = origin + "/flatline_sim.wasm";
  assert.equal(
    (await fetch(wasmUrl, { method: "HEAD" })).headers.get("content-type"),
    "application/wasm",
  );
  const bridge = await loadWasmBridge({ wasmUrl });
  bridge.dispose();
  console.log(
    `PASS Vessel production routes, streaming, proxy and WASM (${home.browser.wireBytesWithGzip} B initial JS)`,
  );
} finally {
  releaseProbe();
  if (hub.listening) {
    hub.close();
    hub.closeAllConnections();
  }
  server.kill("SIGTERM");
  await exited;
}
