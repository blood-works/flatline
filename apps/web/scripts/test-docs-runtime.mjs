// Usage: node apps/web/scripts/test-docs-runtime.mjs DIR_WITH_BUILT_BINARIES
// Use synthetic data, ephemeral ports and local processes only.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { guides } from "../src/content/docs.ts";
import { CLI_SNIPPET, HTTP_SNIPPET, inspectorExamples } from "../src/content/consoleExamples.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const web = resolve(root, "apps/web");
const bin = resolve(process.argv[2]);
const env = { ...process.env, FLATLINE_AUDITOR_URL: "", FLATLINE_PROBE_HOST: "", HOST: "127.0.0.1", PORT: "0" };
for (const key of ["FLATLINE_PG_URL", "DATABASE_URL", "FLATLINE_SQLITE_PATH"]) delete env[key];
const children = [];
const commands = new Map();
for (const page of guides) {
  for (const section of page.sections) {
    for (const sample of [section.code, ...section.examples ?? []]) {
      if (sample?.language !== "sh") continue;
      // A new shell example requires an explicit test here or in test-docs-blood.
      execFileSync("bash", ["-n"], { input: sample.code });
      if (sample.code.split("\n").every((line) =>
        /^(?:BLOOD_NO_VERDICT_CACHE=1 blood --frozen test (?!.*--skip-tag pg)|blood (?:--frozen )?--json )/.test(line))) continue;
      assert.ok(!commands.has(sample.label), sample.label);
      commands.set(sample.label, sample.code);
    }
  }
}
function take(label) {
  assert.ok(commands.has(label), label);
  const value = commands.get(label);
  commands.delete(label);
  return value;
}
function run(file, args) {
  return execFileSync(file, args, { cwd: root, env, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
}
async function listen(file, args, overrides = {}) {
  const child = spawn(file, args, { cwd: web, env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  const timeout = setTimeout(() => child.kill(), 30000);
  try {
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      const port = chunk.toString().match(/(?:127\.0\.0\.1:|listening on port )(\d+)/)?.[1];
      if (port) {
        child.stdout.resume();
        return "http://127.0.0.1:" + port;
      }
    }
    throw Error("No port from " + file);
  } finally {
    clearTimeout(timeout);
  }
}
async function waitFor(url, predicate) {
  for (let n = 0; n < 100; n++) {
    const response = await fetch(url, {signal: AbortSignal.timeout(5000)});
    if (response.ok && predicate(await response.json())) return;
    await delay(100);
  }
  throw Error("Expected state missing at " + url);
}
// Only invoke the reviewed local examples. Replace the sample ports, preserving
// the paths, query strings, request bodies and shell quoting shown to readers.
function local(label, origin) {
  return runExample(take(label), origin);
}
function runExample(code, origin) {
  const script = code.replaceAll(/http:\/\/127\.0\.0\.1:(8080|3000)/g, origin);
  return run("bash", ["-euo", "pipefail", "-c", script]);
}

const sim = resolve(bin, "flatline-sim");
const demo = resolve(bin, "flatline-demo");
const erp = resolve(bin, "flatline-erp");
assert.match(run("blood", ["--version"]), /^blood 0\.0\.28 /);
assert.match(run("clang", ["--version"]), /clang version/);
assert.match(run(demo, ["--version"]), /0\.1\.1/);
assert.match(run(sim, ["--version"]), /0\.1\.1/);
assert.deepEqual(CLI_SNIPPET.split("\n").filter((s) => s && !s.startsWith("#")), [
  "blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081",
  commands.get("Run five seeds on simulated storage"),
  commands.get("Print the native statecharts as JSON"),
]);
const cli = resolve(bin, "flatline");
const financeCommand = take("Read the full integration offline");
assert.equal(financeCommand, "flatline catalogue show finance.supplier-settlement --format bundle");
const supplier = JSON.parse(run(cli, financeCommand.split(" ").slice(1)));
assert.equal(supplier.root, "finance.supplier-settlement");
assert.equal(supplier.records.filter(r => r.level === "Workflow").length, 4);
const catalogueCommands = take("Find the order design and its source").split("\n");
assert.equal(catalogueCommands.length, 2);
const [orders, design] = catalogueCommands.map(command => {
  assert.match(command, /^blood --frozen run flatline\.cli\.main -- (?:--json catalogue search order --level System|catalogue show retail\.order-system --format bundle)$/);
  return JSON.parse(run(cli, command.split(" -- ")[1].split(" ")));
});
assert.ok(orders.results.some(r => r.id === "retail.order-system" && r.level === "System"));
assert.equal(design.root, "retail.order-system");
assert.equal(design.blood, "0.0.28");
assert.ok(design.architecture.links.some(l => l.child === "retail.carrier-handover"));
for (const record of design.records) assert.ok(design.sources[record.sourceIndex].code);
const simulate = (label) => {
  const command = take(label);
  assert.match(command, /^blood --frozen run flatline\.sim\.main -- (?:statecharts|run --profile combined --seeds 0:5 --store simfs) --json$/);
  return JSON.parse(run(sim, command.split(" -- ")[1].split(" ")));
};
assert.equal(Object.keys(simulate("Print the native statecharts as JSON")).length, 4);
const result = simulate("Run five seeds on simulated storage");
assert.equal(result.seeds_run, 5);
assert.equal(result.all_drained, true);
assert.equal(result.total_double_executions, 0);
assert.equal(result.total_violations, 0);
assert.ok(result.disk_crashes_survived > 0);

assert.match(local("Run one tick without a server", ""), /Sandbox \d+ 0/);
assert.match(local("Read one guide locally from the repository root", ""), /^# Develop with a coding agent/);
local("Review the scope", "");
local("Check the HTML delivery budget after building", "");

// Setup and full check commands run in separate CI steps. Avoid reinstalling
// dependencies or recursively starting the build during a production test.
for (const label of ["Install the developer CLI", "Install the signed CLI on macOS or Linux"]) {
  assert.equal(take(label), "curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh");
}
assert.equal(take("Check the toolchain and first decision"), `git clone https://github.com/blood-works/flatline.git
cd flatline
blood --version
clang --version
blood pkg fetch
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/state/state_tests.blood -k 'prevents duplicate start'`);
assert.equal(take("Compile flatline_sim.wasm and run ABI smoke suite"), "bash apps/web/scripts/build-wasm.sh\nnode apps/web/scripts/test-wasm-abi.mjs");
assert.equal(take("Agent verification checklist"), `blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
(cd apps/web && npm run check && npm run build && npm run test:wasm && npm run test:flows && npm run test:portal && npm run test:proxy)`);
assert.equal(take("Start the demo on loopback"), `unset FLATLINE_PG_URL FLATLINE_SQLITE_PATH
blood pkg fetch
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo`);
assert.equal(take("Run the SQLite cluster and the Vessel site"), `# Terminal 1 runs the SQLite cluster
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081

# Terminal 2 connects the site to the cluster
cd apps/web
npm ci
npm run build
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" npm start -- --host 127.0.0.1 --port 3000`);

try {
  const origin = await listen(demo, ["--port", "0", "--seed-demo"]);
  const admin = origin + "/admin/v1";
  const path = admin + "/workflows/order%3Ademo-crash-1";
  await waitFor(path, (w) => !!JSON.parse(w.envelope.state_json).unknown_charge_key);
  await waitFor(admin + "/workflows/order%3Ademo-ok-1", (w) => w.envelope.status_tag === "Completed");
  assert.match(local("Read the parked intent and its workflow", origin), /UnknownOutcome/);
  assert.match(local("Inspect the local worker and queues", origin), /charge_payment/);
  // Exercise the exact portable JS on CI and on Bun when available.
  // Use a separate order from the curl example and only the ephemeral demo.
  const checkout = guides.find(g => g.slug === "quickstart").sections.find(s => s.id === "bun");
  assert.equal(checkout.code.language, "js");
  const script = checkout.code.code.replace("http://127.0.0.1:8080", origin);
  const bun = spawnSync("bun", ["--version"], { encoding: "utf8", timeout: 5000 });
  const useNode = bun.error?.code === "ENOENT";
  const submittedOrders = JSON.parse(useNode
    ? run(process.execPath, ["--input-type=module", "--eval", script])
    : run("bun", ["--eval", script]));
  assert.deepEqual(submittedOrders.map(o => [o.workflow_id, o.deduplicated]),
    [["order:bun-42", false], ["order:bun-42", true]]);
  console.log("PASS checkout client", useNode ? process.version : "Bun " + bun.stdout.trim());
  const orders = local("Send two identical local requests", origin).trim().split("\n").map((s) => JSON.parse(s));
  assert.deepEqual(orders.map((o) => o.deduplicated), [false, true]);
  assert.ok(orders.every((o) => o.workflow_id === "order:agent-42"));
  assert.equal(JSON.parse(local("Inspect the resulting workflow", origin)).envelope.workflow_id, "order:agent-42");

  const { items: [intent] } = await (await fetch(admin + "/intents/unknown-outcomes")).json();
  assert.equal(intent.workflow_id, "order:demo-crash-1");
  assert.equal(intent.attempt, 1);
  const payment_id = "pay-reconciled-demo-crash-1";
  const receipt = await fetch(admin + "/intents/reconcile", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotency_key: intent.idempotency_key, expected_attempt: intent.attempt,
      evidence: { actor: "docs-demo", reference: payment_id, late_effect_excluded: false },
      outcome: { ConfirmedSucceeded: { output_json: JSON.stringify({ payment_id }) } } }),
  });
  assert.equal((await receipt.json()).status, "Succeeded");
  await waitFor(path, (w) => w.envelope.status_tag === "Completed" && JSON.parse(w.envelope.state_json).payment_id === payment_id);
  const settled = (await (await fetch(path)).json()).intents.find((i) => i.idempotency_key === intent.idempotency_key);
  assert.deepEqual([settled.attempt, settled.retry_attempt, settled.status], [1, 0, "Succeeded"]);
  const audit = JSON.parse(local("Read the ordered audit entries before shutdown", origin));
  assert.ok(audit.some((a) => a.kind === "ActivityReconciled" && a.idempotency_key === intent.idempotency_key));

  const hub = await listen(sim, ["serve", "--host", "127.0.0.1", "--sqlite", ":memory:", "--port", "0"]);
  const relay = await listen(process.execPath, ["scripts/erp-stream.mjs"], { FLATLINE_ERP_BIN: erp });
  // Vessel's startup banner varies by runner. Check the HTTP service directly.
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const portal = "http://127.0.0.1:" + port;
  const server = spawn(resolve(web, "node_modules/.bin/vessel"),
    ["start", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: web, stdio: "inherit",
      env: { ...env, PORT: String(port), FLATLINE_BACKEND_URL: hub, FLATLINE_ERP_URL: relay },
    });
  children.push(server);
  const deadline = Date.now() + 30000;
  while (true) {
    assert.equal(server.exitCode, null, "Vessel exited during startup");
    const health = await fetch(portal + "/api/health", { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (health?.ok) break;
    assert.ok(Date.now() < deadline, "Vessel health check failed at " + portal);
    await delay(150);
  }
  await waitFor(portal + "/api/reliability", (data) => data.frames.length > 0);
  const brief = JSON.parse(local("Fetch one scenario from the local portal", portal));
  assert.equal(brief.scenario.name, "Missing scan");
  assert.equal(brief.reference.symbol, "ParcelDispatchMachine");
  assert.deepEqual(JSON.parse(local("Read the same trace offline from the checkout root", "")), brief);
  const aggregates = local("Read aggregate data from the local portal", portal).trim().split(/\n+/).map((line) => JSON.parse(line));
  assert.equal(aggregates.length, 2);
  assert.ok(aggregates[0].frames.length > 0 && aggregates[0].frames.at(-1).sampled_ms > 0);
  assert.equal(aggregates[1], null, "No auditor is configured in this exercise");
  assert.match(local("Read a frame and inspect parked work", portal), /cursor_seq/);
  const [submitted, stats, ...metrics] = runExample(HTTP_SNIPPET, portal).trim().split(/\n+/);
  const { workflow_id } = JSON.parse(submitted);
  assert.ok(workflow_id, submitted);
  const cluster = JSON.parse(stats);
  assert.equal(cluster.store_backend, "sqlite-memory");
  assert.equal(cluster.double_executions, 0);
  assert.match(metrics.join("\n"), /# (HELP|TYPE)/);
  const { curlSnippet, tsSnippet } = inspectorExamples(workflow_id);
  const [detail, parked] = runExample(curlSnippet, portal).trim().split(/\n+/).map((line) => JSON.parse(line));
  assert.equal(detail.envelope.workflow_id, workflow_id);
  assert.ok(Array.isArray(parked.items));
  assert.equal(typeof parked.truncated, "boolean");
  if (parked.truncated) {
    assert.equal(typeof parked.next_cursor, "string");
    assert.ok(parked.next_cursor.length > 0);
  } else {
    assert.equal(parked.next_cursor ?? null, null);
  }
  for (const item of parked.items) {
    assert.equal(item.workflow_id, workflow_id);
    assert.equal(item.status, "UnknownOutcome");
    assert.ok(item.idempotency_key && item.attempt > 0);
  }
  // Resolve browser-relative URLs against the same local portal under Node.
  run(process.execPath, ["--input-type=module-typescript", "-e",
    `const fetch = (path: string) => globalThis.fetch(new URL(path, "${portal}"));\n` + tsSnippet]);
  assert.deepEqual([...commands.keys()], []);
  console.log("PASS handbook shell examples, demo, WASM, native simulation, ERP and portal");
} finally {
  await Promise.all(children.reverse().map(async (child) => {
    if (child.exitCode !== null || child.signalCode) return;
    const done = once(child, "exit");
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await done;
    clearTimeout(timer);
  }));
}
