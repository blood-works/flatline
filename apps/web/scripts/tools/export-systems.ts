/**
 * Build a portable reading pack from the same offline CLI used by agents.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { databaseIndex } from "../../src/catalogue/databases/dbCatalogue.ts";
import { financeIndex } from "../../src/catalogue/domains/finance.ts";
import { lifecycleIndex } from "../../src/catalogue/stacks/lifecycleStack.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Write a deterministic ZIP_DEFLATED archive (DOS timestamp 1980-01-01 00:00:00,
 * matching Python's `ZipInfo(name)`).
 */
export function writeZip(destination: string, entries: [string, Buffer][]): void {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data);
    const checksum = crc32(data) >>> 0;
    const flags = 0x0800; // UTF-8 filename flag
    const method = 8; // ZIP_DEFLATED
    const modTime = 0; // 00:00:00
    const modDate = 0x0021; // 1980-01-01

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(modTime, 10);
    local.writeUInt16LE(modDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(modTime, 12);
    central.writeUInt16LE(modDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  writeFileSync(destination, Buffer.concat([...localParts, centralDir, eocd]));
}

/**
 * Verify every entry in a ZIP archive (CRC32 + inflate + exact name set),
 * matching Python's `ZipFile.testzip()` and `namelist()`.
 */
export function verifyZip(path: string, expectedNames: Set<string>): void {
  const buf = readFileSync(path);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid system archive");
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  const names = new Set<string>();

  for (let idx = 0; idx < entryCount; idx++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid system archive");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    names.add(name);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error("Invalid system archive");
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const inflated = method === 8 ? inflateRawSync(compData) : method === 0 ? compData : null;
    if (!inflated || inflated.length !== uncompSize || (crc32(inflated) >>> 0) !== expectedCrc) {
      throw new Error("Invalid system archive");
    }
  }

  if (names.size !== expectedNames.size || [...expectedNames].some((n) => !names.has(n))) {
    throw new Error("Invalid system archive");
  }
}

function resolveMigratedFile(relPath: string): string {
  if (!existsSync(join(root, relPath)) && relPath.endsWith(".py")) {
    const tsPath = relPath.slice(0, -3) + ".ts";
    if (existsSync(join(root, tsPath))) {
      return tsPath;
    }
  }
  return relPath;
}

export function exportPack(binary: string, destination: string): void {
  const cli = (...args: string[]): Buffer => {
    const result = Bun.spawnSync([binary, ...args], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `CLI ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.toString("utf8")}`,
      );
    }
    return Buffer.from(result.stdout);
  };

  type SystemRow = { id: string; industry: string; title: string; [k: string]: unknown };
  const systems: SystemRow[] = [];
  while (true) {
    const page = JSON.parse(
      cli(
        "--json",
        "catalogue",
        "search",
        "",
        "--level",
        "System",
        "--offset",
        String(systems.length),
        "--limit",
        "100",
      ).toString("utf8"),
    ) as { results: SystemRow[]; total: number };
    if (!page.results || page.results.length === 0) {
      throw new Error("Empty or incomplete system index");
    }
    systems.push(...page.results);
    if (systems.length === page.total) {
      break;
    }
  }

  const files = new Set<string>([
    "LICENSE-APACHE",
    "LICENSE-MIT",
    "apps/web/public/catalogue-notices.txt",
  ]);
  const records: Record<string, { file: string; test: string; command: string; [k: string]: unknown }> = {};

  const status = JSON.parse(
    cli("--json", "catalogue", "show", "ofbiz.status-change").toString("utf8"),
  ) as {
    excerpt: string;
    reference: { file: string; command: string };
    ofbiz: { ruleMachine: string; [k: string]: unknown };
  };
  if (!readFileSync(join(root, status.reference.file), "utf8").includes(status.excerpt)) {
    throw new Error("Rebuild CLI for the OFBiz release");
  }
  files.add(status.reference.file);

  const rules = JSON.parse(
    cli("--json", "catalogue", "show", status.ofbiz.ruleMachine).toString("utf8"),
  ) as {
    excerpt: string;
    reference: { file: string; command: string };
  };
  if (!readFileSync(join(root, rules.reference.file), "utf8").includes(rules.excerpt)) {
    throw new Error("Rebuild CLI for the OFBiz eligibility checker");
  }
  files.add(rules.reference.file);
  files.add("apps/demo/tests/lifecycles/ofbiz_rule_cases_tests.blood");

  const contents = new Map<string, Buffer>();
  contents.set("ofbiz.json", Buffer.from(JSON.stringify(status.ofbiz, null, 2), "utf8"));
  contents.set("lifecycles.json", Buffer.from(JSON.stringify(lifecycleIndex, null, 2), "utf8"));
  files.add("apps/web/scripts/extract/extract-lifecycles.ts");
  files.add("apps/web/src/catalogue/generated/lifecycleTables.ts");

  files.add("apps/web/scripts/tests/ops/test-tigerbeetle.ts");
  files.add("apps/web/scripts/tests/ops/tigerbeetle-cases.ts");
  contents.set("finance.json", Buffer.from(JSON.stringify(financeIndex, null, 2), "utf8"));
  contents.set("databases.json", Buffer.from(JSON.stringify(databaseIndex, null, 2), "utf8"));

  for (const probe of databaseIndex.probes) {
    files.add(resolveMigratedFile(probe.file));
  }
  for (const entry of readdirSync(join(root, "apps/web/src/catalogue/databases"))) {
    if (entry.startsWith("db") && entry.endsWith(".ts")) {
      files.add(`apps/web/src/catalogue/databases/${entry}`);
    }
  }
  files.add("apps/web/scripts/build/build-database-tests.mjs");

  const manifest: Record<string, unknown>[] = [];
  const overview: string[] = [
    "# Flatline system catalogue",
    "",
    "Open a system below. Its Markdown page gives the operating boundaries, transitions and recovery rules. " +
      "Use the two Mermaid files for the component diagram and the system statechart.",
    "",
    "For an agent, start with index.json and open the named bundle. Follow architecture.links to find each " +
      "component contract. Read sources[record.sourceIndex].code beside its scenarios and reference.scope.",
    "",
    "Use [ofbiz.json](ofbiz.json) to look up status pairs and registered service and entity rules. " +
      "Run the complete status check with `" +
      status.reference.command +
      "`. " +
      "Check rule eligibility with `" +
      rules.reference.command +
      "`. " +
      "These cases take predicate results from the adapter and do not invoke any services.",
    "",
    "Use [finance.json](finance.json) to trace a supplier payment across its banking, FX, payout and accounting records. " +
      "Trace a [multi-currency payment run](finance.batch-reconciliation/system.md) from [Airwallex partner payouts](airwallex.batch-payments/system.md) " +
      "to an existing [Xero batch](xero.batch-register/system.md) and TrueLayer debit. " +
      "Use [Xero contact sync](xero.contact-sync/system.md) for competing ERP and provider edits. " +
      "Check [post-funded conversion settlement](fx.postfunded-settlement/system.md) against both wallet legs. " +
      "Start with [a late payout failure](finance.supplier-settlement/system.md) and read its SQLite restart test. " +
      "Compare the [Wise transfer return](wise.multi-currency-transfer/system.md), [Stripe bank reconciliation](banking.stripe-reconciliation/system.md), " +
      "[Business Central invoice sync](erp.business-central-sync/system.md) and [ERPNext split receipt](erpnext.receivable-sync/system.md).",
    "",
    "Trace a $100 wire in the [interbank close](banking.interbank-close/system.md). " +
      "Compare [Fedwire settlement](fedwire.customer-settlement/system.md), " +
      "the [$102 bank journal](tigerbeetle.journal-system/system.md) and " +
      "[statement allocation](camt.statement-control/system.md). " +
      "A [fee correction](tigerbeetle.fee-correction/system.md) and a " +
      "[wire return](fedwire.return-case/system.md) each require separate authority.",
    "",
    "Start the TigerBeetle examples with [transfer recovery](tigerbeetle.transfer-recovery/system.md). " +
      "Compare [card capture](tigerbeetle.card-authorisation/system.md), [linked FX settlement](tigerbeetle.fx-settlement/system.md) " +
      "and a [liquidity sweep](tigerbeetle.liquidity-sweep/system.md). " +
      "For an independent ledger check run `bun apps/web/scripts/tests/ops/test-tigerbeetle.ts /path/to/tigerbeetle` " +
      "with TigerBeetle 0.18.2. The test starts a temporary local replica with synthetic balances.",
    "",
    "[databases.json](databases.json) maps engine editions to database operation examples. " +
      "Read support.code for the shared Blood journal and retain the original evidence for every receipt. " +
      "The optional engine tests cover selected observations and require the prerequisites in each script.",
    "",
    "[lifecycles.json](lifecycles.json) maps the pinned Sylius, Plone, Apache Helix and ROS 2 definitions " +
      "to catalogue IDs. Compare named actions, source states, target states and permissions against the " +
      "matching version before adapting the Blood tests.",
    "",
    "Run the commands in the matching Flatline checkout after blood pkg fetch. " +
      "This archive includes the referenced source files and test fixtures. It needs the full checkout to compile. " +
      "The tests use synthetic events. Validate the cited edition, adapter and storage guarantees before deployment.",
    "",
    "| Industry | System | Focused test |",
    "| --- | --- | --- |",
  ];

  type Bundle = {
    root: string;
    schema: unknown;
    flatline: unknown;
    blood: unknown;
    support?: { file: string; code: string };
    sources: { file: string; code: string }[];
    records: {
      id: string;
      sourceIndex: number;
      reference: { file: string; test: string; command: string; [k: string]: unknown };
      lifecycle?: { sha: string; model: string };
      durability?: { file: string; excerpt: string };
      pagination?: unknown;
      waiter?: unknown;
    }[];
  };

  let lastBundle: Bundle | undefined;
  const sortedSystems = [...systems].sort(
    (a, b) => cmpStr(a.industry, b.industry) || cmpStr(a.title, b.title),
  );

  for (const row of sortedSystems) {
    const key = row.id;
    const rawBundle = cli("catalogue", "show", key, "--format", "bundle");
    contents.set(`${key}/bundle.json`, rawBundle);
    const bundle = JSON.parse(rawBundle.toString("utf8")) as Bundle;
    lastBundle = bundle;

    if (key !== bundle.root || key in records) {
      throw new Error("Duplicate or mismatched system " + key);
    }
    if (key.startsWith("db.")) {
      const support = bundle.support!;
      if (support.code !== readFileSync(join(root, support.file), "utf8").trimEnd()) {
        throw new Error("Rebuild CLI for the database journal");
      }
      files.add(support.file);
    }

    for (const item of bundle.records) {
      const ref = item.reference;
      if (item.lifecycle) {
        const binding = lifecycleIndex.mappings[item.id as keyof typeof lifecycleIndex.mappings];
        const release = lifecycleIndex.releases[binding.repo as keyof typeof lifecycleIndex.releases];
        if (item.lifecycle.sha !== release.sha || item.lifecycle.model !== binding.model) {
          throw new Error("Stale lifecycle for " + item.id);
        }
      }
      const source = bundle.sources[item.sourceIndex]!;
      if (source.file !== ref.file || !readFileSync(join(root, ref.file), "utf8").includes(source.code)) {
        throw new Error("Rebuild CLI for " + ref.file);
      }
      files.add(ref.file);
      files.add(ref.test);
      if (item.durability) {
        const restart = item.durability;
        if (!readFileSync(join(root, restart.file), "utf8").includes(restart.excerpt)) {
          throw new Error("Stale restart test for " + item.id);
        }
        files.add(restart.file);
      }
      if (item.pagination) {
        files.add("packages/patterns/tests/cases/page_cases_tests.blood");
      }
      if (item.waiter) {
        files.add("packages/patterns/tests/cases/waiter_cases_tests.blood");
      }
      if (item.id in records) {
        if (!Bun.deepEquals(records[item.id], ref, true)) {
          throw new Error("Conflicting references for " + item.id);
        }
      } else {
        records[item.id] = ref;
      }
    }

    for (const [fmt, name] of [
      ["markdown", "system.md"],
      ["architecture", "architecture.mmd"],
      ["mermaid", "statechart.mmd"],
    ] as const) {
      contents.set(`${key}/${name}`, cli("catalogue", "show", key, "--format", fmt));
    }

    manifest.push({
      ...row,
      bundle: `${key}/bundle.json`,
      test: records[key]!.command,
      components: bundle.records.filter((r) => r.id !== key).map((r) => r.id),
    });
    overview.push(`| ${row.industry} | [${row.title}](${key}/system.md) | \`${records[key]!.command}\` |`);
  }

  const missing = Object.keys(lifecycleIndex.mappings)
    .filter((k) => !(k in records))
    .sort(cmpStr);
  if (missing.length > 0) {
    throw new Error("Lifecycle outside all system bundles: " + JSON.stringify(missing));
  }

  for (const system of financeIndex.systems) {
    const expected = new Set<string>();
    for (const workflow of system.workflows) {
      expected.add(workflow.id);
      for (const row of workflow.machines) {
        expected.add(row.id);
      }
    }
    const actualBundle = JSON.parse(contents.get(`${system.id}/bundle.json`)!.toString("utf8")) as Bundle;
    const actual = new Set(actualBundle.records.filter((r) => r.id !== system.id).map((r) => r.id));
    if (expected.size !== actual.size || [...expected].some((id) => !actual.has(id))) {
      throw new Error("Finance bundle mismatch for " + system.id);
    }
  }

  const dbEntries = new Set<string>();
  for (const s of databaseIndex.systems) {
    dbEntries.add(s.id);
    for (const w of s.workflows) {
      dbEntries.add(w.id);
      for (const m of w.machines) {
        dbEntries.add(m.id);
      }
    }
  }
  const actualDbEntries = new Set(Object.keys(records).filter((key) => key.startsWith("db.")));
  if (dbEntries.size !== actualDbEntries.size || [...dbEntries].some((id) => !actualDbEntries.has(id))) {
    throw new Error("Database index and system bundles disagree");
  }

  if (!lastBundle) {
    throw new Error("Empty or incomplete system index");
  }
  const metadata = {
    schema: lastBundle.schema,
    flatline: lastBundle.flatline,
    blood: lastBundle.blood,
  };
  contents.set("index.json", Buffer.from(JSON.stringify({ ...metadata, systems: manifest }, null, 2), "utf8"));
  contents.set("README.md", Buffer.from(overview.join("\n") + "\n", "utf8"));
  for (const file of files) {
    contents.set(file, readFileSync(join(root, file)));
  }

  mkdirSync(dirname(destination), { recursive: true });
  const sortedEntries = [...contents.entries()].sort(([a], [b]) => cmpStr(a, b));
  writeZip(destination, sortedEntries);
  verifyZip(destination, new Set(contents.keys()));

  const sources = [...files].filter((name) => name.endsWith(".blood")).length;
  console.log(
    `${systems.length} systems, ${Object.keys(records).length} distinct records, ${sources} Blood files in ${destination}`,
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help") || args.length !== 2) {
    const out = args.includes("-h") || args.includes("--help") ? console.log : console.error;
    out("Usage: bun apps/web/scripts/tools/export-systems.ts <binary> <output>");
    process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
  }
  exportPack(realpathSync(args[0]!), resolve(args[1]!));
}
