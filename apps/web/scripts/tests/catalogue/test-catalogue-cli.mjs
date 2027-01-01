// Run after building flatline.cli.main. Only the binary is available at runtime.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmdirSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { search } from "../../../src/catalogue/search.ts";
import { bundle, entry, index, markdown } from "../../../src/catalogue/library.ts";

assert.ok(process.argv[2], "Usage: bun apps/web/scripts/tests/catalogue/test-catalogue-cli.mjs PATH_TO_FLATLINE");
const binary = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), "flatline-catalogue-"));
function invoke(args, json = true, expected = 0) {
  const command = [...(json ? ["--json"] : []), "catalogue", ...args];
  const result = spawnSync(binary, command, {
    cwd, encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 + 1,
    // Both settings are deliberately invalid together. No backend should be opened.
    env: { FLATLINE_SQLITE_PATH: "must-not-open.db", FLATLINE_PG_URL: "invalid" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, command.join(" ") + "\n" + result.stderr);
  if (expected !== 0) {
    assert.equal(result.stdout, "");
    return JSON.parse(result.stderr);
  }
  assert.equal(result.stderr, "");
  return json ? JSON.parse(result.stdout) : result.stdout;
}

function hit({ id, title, industry, pattern, summary, evidence, level }) {
  return { id, title, industry, pattern, summary, evidence, level };
}

try {
  assert.ok(index.length);
  for (let offset = 0; offset < index.length; offset += 100) {
    const page = invoke(["search", "", "--offset", String(offset), "--limit", "100"]);
    assert.deepEqual(page, {
      offset, total: index.length, limit: 100, results: index.slice(offset, offset + 100).map(hit),
    });
  }
  // build-catalogue-cli.mjs --check validates every byte. Exercise the native
  // reader at every block boundary, every pattern and the largest document.
  const pack = readFileSync(new URL("../../../../../apps/cli/catalogue_pack.blood", import.meta.url), "utf8");
  const locator = pack.match(/^        1 => "(.+)"$/m);
  assert.ok(locator, "missing catalogue locator");
  const positions = JSON.parse(zstdDecompressSync(Buffer.from(locator[1], "base64")));
  const samples = new Set();
  // Exercise source aliases, open-ended charts, the Plone restart fixture
  // and one system per new sector even when the pack boundaries move.
  const textSamples = new Set([
    "sylius.order", "sylius.promotion", "plone.publication", "helix.role", "ros.goal",
    "lending.recovery-desk", "cloud.workload-continuity", "imaging.ups-archive",
    "finance.supplier-settlement", "fx.correspondent-settlement", "banking.feed-reconciliation",
    "accounting.payment-register", "fx.wallet-exchange", "fx.payout-terms",
    "airwallex.batch-payments", "xero.batch-register", "xero.contact-sync", "finance.batch-reconciliation", "fx.postfunded-settlement",
    "wise.multi-currency-transfer", "banking.stripe-reconciliation", "erp.business-central-sync", "erpnext.receivable-sync",
    "tigerbeetle.journal-system", "tigerbeetle.fee-correction", "camt.statement-control", "fedwire.customer-settlement", "fedwire.return-case", "banking.interbank-close",
    "tigerbeetle.card-authorisation", "tigerbeetle.fx-settlement", "tigerbeetle.liquidity-sweep", "tigerbeetle.transfer-recovery",
    "db.pg-write-verdict", "db.pg-write-service", "db.pg-commit-reply",
    "freight.archive", "repository.withdrawal-register", "printing.delivery-desk",
  ]);
  const patterns = new Set();
  const evidenceTypes = new Set();
  const blocks = new Map();
  let largest = 0;
  let longest;
  assert.equal(Object.keys(positions).length, index.length);
  for (const { id, pattern, evidence } of index) {
    const pos = positions[id];
    assert.ok(pos && pos.end > pos.start, id);
    const bounds = blocks.get(pos.block);
    if (!bounds) blocks.set(pos.block, { first: id, last: id });
    else {
      if (pos.start < positions[bounds.first].start) bounds.first = id;
      if (pos.end > positions[bounds.last].end) bounds.last = id;
    }
    if (pos.end - pos.start > largest) {
      longest = id;
      largest = pos.end - pos.start;
    }
    if (!patterns.has(pattern) || !evidenceTypes.has(evidence)) textSamples.add(id);
    patterns.add(pattern);
    evidenceTypes.add(evidence);
  }
  for (const { first, last } of blocks.values()) {
    samples.add(first);
    samples.add(last);
  }
  textSamples.add(longest);
  for (const id of textSamples) samples.add(id);
  for (const id of samples) {
    assert.deepEqual(invoke(["show", id]), JSON.parse(JSON.stringify(entry(id))), id);
  }
  for (const id of textSamples) {
    const md = markdown(id);
    assert.equal(invoke(["show", id], false), md.endsWith("\n") ? md : md + "\n", id);
    assert.equal(invoke(["show", id, "--format", "mermaid"], false), entry(id).mermaid + "\n", id);
  }

  for (const q of ["stock arrives twice", "duplicate payment", "reconcile_intent",
    "worker died after debit", "WHEN the worker", "pledge", "out-of-order", "payment.timeout",
    "checkout", "Shopify", "capture", "Stripe", "API", "WebDAV", "DynamoDB", "missed payment",
    "Airwallex FX settlement", "Xero bank reconciliation", "multi currency batch payments", "bidirectional ERP sync", "TrueLayer",
    "Fedwire", "camt.053", "pacs.004", "interbank settlement", "double entry accounting", "fee correction",
    "TigerBeetle", "tiger beetle patterns", "banking patterns", "balancing_debit", "double entry ledger",
    "treasury", "multi currency payments", "bank reconciliation", "ERP sync", "ERPNext", "Stripe payout", "Business Central", "Wise", "accounting integrations", "FX settlement", "Xero", "Plaid", "Airwallex",
    "ERP workflows", "40001", "database operations", "postgresql", "sqlite", "redis", "SKIP LOCKED",
    "banking", "defense", "OPC", "FHIR", "pagination", "claim dossier",
    "sylius_order_order", "simple_publication_workflow", "LeaderStandby", "ros.goal",
    "Fineract", "Ironic", "DICOM", "DCSA", "Dataverse", "printing.queue-desk",
    "OFBiz", "CRQ_REOPENED", "updateRequirement", "PROJECT_TASK_STATUS", "MQTT", "pending cancel", "grade exchange", "Peppol", "subscription access",
    "healthcare systems", "defense communication systems", "webdav state machines", "api sync systems"]) {
    assert.deepEqual(invoke(["search", q]), search({ q }));
  }
  for (const evidence of new Set(index.map(row => row.evidence))) {
    assert.deepEqual(invoke(["search", "", "--evidence", evidence]), search({ q: "", evidence }));
  }
  for (const level of ["Machine", "Workflow", "System", "Contract", "Design"]) {
    const page = invoke(["search", "", "--level", level.toLowerCase()]);
    assert.deepEqual(page, search({ q: "", level }));
    assert.ok(page.total > 0 && page.results.every(hit => hit.level === level));
    const top = page.results[0];
    assert.ok(invoke(["search", top.id, "--level", level, "--limit", "1"], false).includes(" / " + level + " / "));
    assert.deepEqual(invoke(["search", top.id, "--level", level, "--evidence", top.evidence]),
      search({ q: top.id, level, evidence: top.evidence }));
  }
  for (const {id, evidence} of index) {
    if (evidence === "Composition") {
      assert.equal(invoke(["show", id, "--format", "architecture"], false), entry(id).architecture.mermaid + "\n");
      assert.deepEqual(invoke(["show", id, "--format", "bundle"]),bundle(id));
    }
  }
  invoke(["show", "resilience.backoff", "--format", "architecture"], true, 1);
  invoke(["show", "resilience.backoff", "--format", "bundle"], true, 1);
  const first = index[0];
  const { industry, pattern, id } = first;
  assert.equal(invoke(["search", id.toUpperCase(), "--limit", "1"]).results[0].id, id);
  assert.ok(invoke(["search", id], false).includes(id));
  assert.deepEqual(JSON.parse(invoke(["show", id, "--format", "json"], false)), JSON.parse(JSON.stringify(entry(id))));
  const filtered = invoke(["search", "", "--industry", industry.toLowerCase(), "--pattern", pattern.toUpperCase()]);
  const same = index.filter((row) => row.industry === industry && row.pattern === pattern);
  assert.equal(filtered.total, same.length);
  assert.deepEqual(filtered.results, same.slice(0, 25).map(hit));
  assert.deepEqual(invoke(["search", "", "--offset", "1", "--limit", "1"]).results, index.slice(1, 2).map(hit));
  assert.deepEqual(invoke(["search", "", "--offset", "18446744073709551615"]).results, []);
  assert.equal(invoke(["search", "notacataloguetermzzzz"]).total, 0);
  for (const args of [
    ["show", id, "--level", "Machine"], ["search", "", "--level", "unknown-level"],
    ["show", "invalid.unknown"], ["show", id, "--limit", "1"], ["show", id, "--format", "exe"],
    ["search", "", "--limit", "0"], ["search", "", "--limit", "101"],
    ["search", "x".repeat(257)], ["search", "", "--industry", "unknown-industry"],
    ["search", "", "--pattern", "unknown-pattern"], ["search", "", "--evidence", "invalid"], ["run", id],
  ]) assert.ok(invoke(args, true, 1));
  assert.deepEqual(readdirSync(cwd), []);
  console.log(`Offline CLI matched ${index.length} index rows and ${samples.size} JSON documents ` +
    `across ${blocks.size} blocks. Checked Markdown and Mermaid for ${textSamples.size} entries ` +
    `covering ${patterns.size} patterns and ${evidenceTypes.size} evidence types.`);
} finally {
  rmdirSync(cwd);
}
