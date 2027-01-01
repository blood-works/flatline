import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { guides } from "../../../src/content/docs.ts";
import { flowLinks, paymentBrief } from "../../../src/content/flowLinks.ts";
import { handbook as generated } from "../../../src/content/generated.ts";
import { validateProxyTarget } from "../../../src/server/liveProxy.server.ts";
import { verifyDocsAcademyAndWasm } from "./portal-assertions.mjs";

const reference = guides.find((guide) => guide.slug === "api-reference");
const rows = (id) => reference.sections.find((section) => section.id === id).table.rows;
assert.equal(new Set(guides.map((guide) => guide.slug)).size, guides.length);
const layers = guides.find((g) => g.slug === "architecture").sections.find((s) => s.id === "layers");
for (const [name, caps] of layers.table.rows) {
  assert.equal(generated.api.find((pkg) => pkg.name === name)?.caps, caps, name);
}
const workflow = generated.api.find((pkg) => pkg.name === "flatline.workflow");
for (const [, functions] of rows("native")) {
  for (const fn of functions.split(", ")) {
    assert.ok(workflow.entries.some((entry) => entry.name === workflow.name + "." + fn), fn);
  }
}
for (const [method, path, target] of rows("http-proxy")) {
  assert.ok(path.startsWith("/api/live/"), path);
  const upstream = path.slice("/api/live".length).split("?")[0];
  assert.equal(target.split(" (")[0], method + " " + upstream);
  const example = upstream.replace(/:\w+/g, "example-1");
  const result = validateProxyTarget(method, example.slice(1).split("/"));
  assert.ok(result.ok, path);
  assert.equal(result.upstreamPath, example, path);
}

// Invoke the locked Vessel CLI directly through the current Bun runtime.
const vesselBin = fileURLToPath(new URL("../../../node_modules/.bin/vessel", import.meta.url));
function explain(path) {
  const output = execFileSync(process.execPath, [vesselBin, "explain", path, "--json"], { encoding: "utf8" });
  return JSON.parse(output).build;
}

const home = explain("/");
assert.equal(home.mode, "production");
const statecharts = explain("/statecharts");
const live = explain("/reliability");
for (const page of [home, statecharts, explain("/sponsor"), live]) {
  assert.ok(page.prerender.eligible);
  assert.ok(!page.serverOnly.includes("src/server/hub.server.ts"));
  for (const { file } of page.browser.contributors) {
    assert.doesNotMatch(file, /^(?:three$|src\/(?:server|engine)\/)/, page.route);
    assert.doesNotMatch(file, /reliability\/(?:components\/)?(?:AuditHistory|Throughput|ServiceMap|DeploymentBadge)\.tsx$/, page.route);
  }
}
// A route can stay under its size budget while accidentally importing a
// whole neighbouring feature. Verify the production entry points as well.
for (const { file } of live.browser.contributors) assert.doesNotMatch(file, /features\/flows\//);
for (const { file } of statecharts.browser.contributors) assert.doesNotMatch(file, /features\/reliability\//);
for (const path of ["/why", "/docs", "/docs/api-reference", "/performance", "/academy", "/academy/history"]) {
  const { browser, prerender } = explain(path);
  assert.equal(browser.mode, "html");
  assert.equal(browser.wireBytesWithGzip, 0);
  assert.ok(prerender.eligible);
}

const interactiveLesson = explain("/academy/lost-reply");
assert.ok(interactiveLesson.prerender.eligible);
assert.ok(interactiveLesson.browser.wireBytesWithGzip > 0 && interactiveLesson.browser.wireBytesWithGzip <= 100000);
assert.ok(!interactiveLesson.browser.contributors.some(({file}) => file.includes("catalogue/library")));

const hub = createServer((req, res) => {
  if (req.url === "/health") {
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
const server = spawn(process.execPath, [vesselBin, "start", "--host", "127.0.0.1", "--port", "0"], {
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
  assert.match(landing, /rel="manifest" href="\/manifest.webmanifest"/);
  const manifest = await get("/manifest.webmanifest");
  assert.match(manifest.headers.get("content-type"), /^application\/manifest\+json/);
  const app = await manifest.json();
  assert.equal(app.start_url, "/");
  assert.equal(app.display, "standalone");
  for (const size of [192, 512]) {
    const icon = app.icons.find((i) => i.sizes === size + "x" + size);
    const png = Buffer.from(await (await get(icon.src)).arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size]);
  }
  assert.match((await get("/sw.js")).headers.get("content-type"), /javascript/);
  for (const path of ["/offline.html", "/reading/docs", "/reading/docs/payment-recovery", "/reading/docs/agents"]) {
    const page = await get(path);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get("cache-control"), /public/, path);
    assert.match(page.headers.get("content-type"), /text\/html/, path);
    const body = await page.text();
    assert.match(body, /<title>[^<]+Flatline<\/title>/);
    assert.doesNotMatch(body, /<script\b|<iframe\b|<img\b/);
    if (path.startsWith("/reading/")) assert.match(body, /Offline copy/);
  }
  for (const path of ["/reading/reliability", "/reading/docs/not-a-guide", "/reading/docs?x=1"]) {
    assert.equal((await get(path)).status, 404, path);
  }
  const hero = landing.match(/<div class="headline">([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(hero.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), /State machines and durable workflows for Blood/);
  assert.match(hero, /href="\/why"/);
  const payment = landing.match(/<section[^>]*id="payment"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(payment, /href="\/docs\/payment-recovery#demo"/);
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
  assert.match(strip, /Elapsed · all releases/);
  assert.doesNotMatch(strip, /ERP uptime/);
  assert.match(strip, /Orders completed/);
  assert.match(strip, /href="\/reliability#order-totals"[^>]*>Unaccounted orders/);
  assert.match(strip, /href="\/reliability#history"[^>]*>Failed audit checks/);
  assert.equal((strip.match(/<dt>/g) ?? []).length, 12);
  const stats = strip.split('<div class="demoBrands"')[0];
  assert.equal((stats.match(/class="reading digitRoll"/g) ?? []).length, 12);
  assert.doesNotMatch(stats, />0</);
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
  assert.match(network, /id="order-totals"/);
  assert.match(network, /id="history"/);
  assert.match(network, /<h1>Live simulations<\/h1>/);
  assert.match(network, /Every 20 seconds, we pause a service on Railway/);
  assert.match(network, /Open orders/);
  assert.match(network, /Last 60 seconds/);
  assert.ok(network.indexOf("rateFigures") < network.indexOf('role="tablist"'));
  assert.match(network, /Includes interruptions/);
  assert.match(network, /role="tablist" aria-label="Simulation views"/);
  for (const id of ["orders","deployment","method"]) {
    assert.ok(network.includes('aria-controls="' + id + '"'));
    assert.ok(network.includes('role="tabpanel" aria-labelledby="view-' + id + '"'));
  }
  assert.doesNotMatch(network, /Live on Railway/);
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
  const catalogue = "/statecharts/catalogue";
  for (const { id, guide } of Object.values(flowLinks)) {
    assert.ok(examples.includes('href="' + catalogue + '/' + id + '"'), id);
    assert.ok(examples.includes('href="' + guide + '"'), guide);
    assert.equal((await get("/catalogue/v1/" + id + ".md")).status, 200);
    const [page, anchor] = guide.split("#");
    assert.ok((await (await get(page)).text()).includes('id="' + anchor + '"'), guide);
  }
  assert.ok(examples.includes('href="' + catalogue + '"'));
  const ofbiz = catalogue + "/ofbiz";
  assert.match(await (await get(ofbiz + "?kind=services&q=updateRequirement")).text(), /secas\.xml:3/);
  assert.match(await (await get(ofbiz + "?kind=moves&scope=plugin&q=CRQ_REOPENED")).text(), /CRQ_COMPLETED/);
  assert.equal((await get(ofbiz + "?scope=unrecognised")).status,400);
  assert.equal((await (await get("/catalogue/v1/ofbiz.json")).json()).counts.changes,360);
  for (const path of [catalogue, catalogue + "/payments.account-transfer", catalogue + "/sync", ofbiz]) {
    const browser = explain(path).browser;
    assert.equal(browser.wireBytesWithGzip, 0);
    const result = await get(path);
    assert.equal(result.status, 200, path);
    assert.doesNotMatch(await result.text(), /<script\b/i);
  }
  const hits = await (await get(catalogue + "?q=lost+debit&industry=Payments")).text();
  const composition = "/catalogue/v1/sync-stack.drawing-release.architecture.mmd";
  const diagram = await (await get(composition)).text();
  assert.match(diagram,/^flowchart TD/);
  assert.match(diagram,/resilience\.backoff/);
  const bundle = await (await get("/catalogue/v1/sync-stack.drawing-release.bundle.json")).json();
  assert.ok(bundle.records.some(record=>record.id === "resilience.backoff"));
  assert.ok((await (await get(catalogue + "/sync-stack.drawing-release")).text()).includes('href="' + composition + '"'));
  assert.match(await (await get(catalogue + "/sync")).text(), /sync\.microsoft-graph-delta/);
  const machines = await (await get(catalogue + "?level=Machine")).text();
  assert.match(machines, /Machine evidence/);
  assert.match(machines, /Pagination profiles/);
  assert.match(await (await get(catalogue + "/pages.aws-dynamodb-list-tables")).text(), /ExclusiveStartTableName/);
  const inventory = await (await get("/catalogue/v1/mirror.analytics-inventory.bundle.json")).json();
  assert.equal(inventory.records.find(item=>item.id === "pages.google-bigquery-v2-tables-list").pagination.items,"tables");
  assert.ok(inventory.sources.some(({code})=>code.includes("InventoryPageReader")));
  assert.match(await (await get("/catalogue/v1/sync.md")).text(), /DriveChangeMachine/);
  // Growing catalogues move the original sync example beyond page one.
  const systemPage = await (await get(catalogue + "?level=System")).text();
  const firstSystem = (await (await get("/catalogue/v1/search?level=System")).json()).results[0];
  assert.ok(systemPage.includes('href="'+catalogue+'/'+firstSystem.id));
  assert.ok(systemPage.includes("/catalogue/v1/databases.json"));
  const treasury = await (await get("/catalogue/v1/finance.json")).json();
  const collection = await (await get(catalogue + "?q=treasury&level=System")).text();
  assert.match(collection, /<h1>FX, banking and ERP<\/h1>/);
  for (const system of treasury.systems) assert.ok(collection.includes(system.id),system.id);
  assert.ok(collection.includes("/docs/catalogue#payment-runs"));
  assert.ok(collection.includes("?q=TigerBeetle"));
  const ledger = await (await get(catalogue + "?q=TigerBeetle&level=System")).text();
  assert.match(ledger, /<h1>TigerBeetle banking patterns<\/h1>/);
  assert.ok(ledger.includes("/docs/catalogue#ledger"));
  const banking = await (await get(catalogue + "?industry=Banking&level=System")).text();
  assert.match(banking, /<h1>Banking patterns<\/h1>/);
  assert.ok(banking.includes("/docs/catalogue#interbank"));
  const bankGuide = await (await get("/docs/catalogue")).text();
  for (const id of ["banking.interbank-close","tigerbeetle.journal-system","tigerbeetle.fee-correction",
    "fedwire.customer-settlement","fedwire.return-case","camt.statement-control"]) {
    assert.ok(banking.includes(id) && bankGuide.includes(id),id);
  }
  const reversal = await (await get("/catalogue/v1/banking.interbank-close.brief.json?scenario=Late%20statement%20reversal")).json();
  assert.deepEqual(reversal.scenario.steps.slice(-2).map(s=>s.to),["Reconciled","Review"]);
  const bankClose = await (await get("/catalogue/v1/banking.interbank-close.bundle.json")).json();
  assert.match(bankClose.records[0].durability.excerpt,/InterbankRestart/);
  assert.ok((await (await get("/llms.txt")).text()).includes("banking.interbank-close.bundle.json"));
  const provider = treasury.providers.find(p=>p.publisher==="TigerBeetle");
  assert.ok(provider.systems.length >= 4);
  for (const id of provider.systems) assert.ok(ledger.includes(id), id);
  const transfer = await (await get("/catalogue/v1/tigerbeetle.transfer-recovery.bundle.json")).json();
  assert.match(transfer.records[0].durability.excerpt,/TigerRecovery/);
  const lostReply = await (await get("/catalogue/v1/tigerbeetle.transfer-recovery.brief.json?scenario=Lost%20reply%20after%20dispatch")).json();
  assert.deepEqual(lostReply.scenario.steps.map(s=>s.to),["Issued","Parked","Parked","Recorded"]);
  const run = await (await get("/catalogue/v1/finance.batch-reconciliation.bundle.json")).json();
  assert.match(run.records[0].durability.excerpt,/BatchRecovery/);
  const returnCase = await (await get("/catalogue/v1/finance.batch-reconciliation.brief.json?scenario=Late%20payout%20return")).json();
  assert.equal(returnCase.scenario.steps.at(-1).to,"Review");
  const receipt = await (await get("/catalogue/v1/erpnext.receivable-sync.bundle.json")).json();
  assert.match(receipt.records[0].durability.excerpt,/ReceiptRecovery/);
  const receiptGuide = await (await get("/docs/catalogue")).text();
  for (const id of ["airwallex.batch-payments","fx.postfunded-settlement","finance.batch-reconciliation","xero.contact-sync","xero.batch-register",
    "erpnext.receivable-sync","erp.business-central-sync","banking.stripe-reconciliation","wise.multi-currency-transfer"]) {
    assert.ok(receiptGuide.includes(id),id);
  }
  const supplier = await (await get(treasury.example)).json();
  assert.equal(supplier.root, "finance.supplier-settlement");
  assert.equal(supplier.records.filter(r=>r.level==="Workflow").length,4);
  assert.match(supplier.records[0].durability.excerpt,/SupplierRecovery/);
  const failed = await (await get("/catalogue/v1/finance.supplier-settlement.brief.json?scenario=Late%20payout%20failure")).json();
  assert.equal(failed.scenario.steps.at(-1).to,"Review");
  assert.ok((await (await get("/docs/catalogue")).text()).includes("finance.supplier-settlement"));
  const db = await (await get("/catalogue/v1/databases.json")).json();
  assert.ok(db.counts.systems >= 30);
  const dbPage=await (await get(catalogue + "?industry=Database+operations&level=System")).text();
  assert.match(dbPage, /<title>Database operations \| Flatline<\/title>/);
  assert.match(dbPage, /<h1>Database operations<\/h1>/);
  assert.match(dbPage, /<span>Engine<\/span><span>Edition<\/span>/);
  assert.match(dbPage, /db\.pg-write-service --format bundle/);
  const commitBundle = await (await get(db.example)).json();
  assert.match(commitBundle.support.code,/db_guard/);
  assert.ok(commitBundle.records.some(r=>r.id==="db.pg-commit-reply"));
  for (const [from,to] of [["?level=System&q=sync-stack.drawing-release","sync-stack.drawing-release"],
    ["?level=System&industry=Database+operations&q=serializable","db.pg-write-service"],
    ["?q=treasury&level=System","finance.supplier-settlement"],
    ["/finance.supplier-settlement","accounting.payment-readback"],
    ["/finance.supplier-settlement","banking.posted-entry"],
    ["/finance.supplier-settlement","fx.payout-evidence"],
    ["/finance.supplier-settlement","fx.conversion-settlement"],
    ["/db.pg-write-service","db.pg-write-verdict"],
    ["/db.pg-write-verdict","db.pg-commit-reply"],
    ["/db.pg-commit-reply","db.pg-write-verdict"],
    ["/sync-stack.drawing-release","sync-stack.drawing-intake"],
    ["/sync-stack.drawing-intake","resilience.backoff"],
    ["/resilience.backoff","sync-stack.drawing-intake"]]) {
    assert.ok((await (await get(catalogue+from)).text()).includes('href="'+catalogue+'/'+to), from);
  }
  assert.ok(hits.includes("payments.account-transfer?q=lost+debit&amp;industry=Payments"));
  assert.ok(!hits.includes("logistics.parcel-label-purchase"));
  assert.equal((await get(catalogue + "/no.such-workflow")).status,404);
  const formats = "/catalogue/v1/payments.account-transfer";
  assert.equal((await (await get(formats + ".json")).json()).reference.symbol, "PaymentSagaMachine");
  assert.match(await (await get(formats + ".md")).text(), /DebitOutcomeUnknown/);
  assert.match(await (await get(formats + ".mmd")).text(), /^stateDiagram-v2/);
  assert.equal((await (await get("/catalogue/v1/search?q=lost+debit")).json()).results[0].id, "payments.account-transfer");
  const heading = examples.match(/<h1>(.*?)<\/h1>/s)?.[1];
  assert.match(heading, /AI agents.*context.*fault-tolerant(?:<\/span>)? systems/is);
  assert.match(examples, /href="\/academy"/);
  assert.ok(examples.includes('href="' + paymentBrief + '"'));
  assert.match(examples, /download="payment-recovery\.brief\.json"/);
  assert.ok((await (await get("/markdown/statecharts")).text()).includes(paymentBrief));
  const sample = await (await get(paymentBrief)).json();
  assert.equal(sample.id, "payments.account-transfer");
  assert.equal(sample.scenario.steps[1].event, "DebitOutcomeUnknown");
  assert.match(sample.scenario.steps[1].action, /issue no command/);
  assert.equal(sample.scenario.end, "Settled");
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
    "/statecharts.svg",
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
  for (const [from, to] of [["/console", "/reliability"], ["/battlefield", "/reliability"], ["/markdown/console", "/markdown/reliability"]]) {
    const bookmark = await fetch(origin + from, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(bookmark.status, 308, from);
    assert.equal(bookmark.headers.get("location"), to, from);
  }
  assert.equal(await (await get("/api/live/health")).text(), "ok");
  assert.deepEqual(await (await get("/api/live/live/frame?since_seq=7")).json(), { seq: 8 });
  assert.equal((await get("/api/live/frame")).status, 403);

  hub.close();
  hub.closeAllConnections();
  assert.equal((await get("/api/live/health")).status, 503);
  assert.equal(await (await get("/api/health")).text(), "ok");

  await verifyDocsAcademyAndWasm({ origin, get, prerendered, rows, sample });

  console.log(
    `PASS Vessel production routes, redirects, proxy and WASM (${home.browser.wireBytesWithGzip} B initial JS)`,
  );
} finally {
  if (hub.listening) {
    hub.close();
    hub.closeAllConnections();
  }
  server.kill("SIGTERM");
  await exited;
}
