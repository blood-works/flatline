// Execute the exact focused test selectors and read-only compiler queries in
// the handbook. No shell evaluation. Other commands are checked by test-docs-runtime.
import { execFile, execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { entry, index } from "../../../src/catalogue/library.ts";
import { guides } from "../../../src/content/docs.ts";

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const env = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
for (const key of ["FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"]) delete env[key];
const runSync = (...args) => execFileSync("blood", args, {
  cwd: root, env, timeout: 600000, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
});
const runAsync = async (...args) => (await execFileAsync("blood", args, {
  cwd: root, env, timeout: 300000, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
})).stdout;

assert.match(runSync("--version"), /^blood 0\.0\.28 /);
const commands = new Set();
function collect(raw, required = false) {
  const line = raw.replace(/^BLOOD_NO_VERDICT_CACHE=1 /, "");
  if (line.startsWith("blood --frozen test ") && !line.endsWith("--skip-tag pg")) {
    // Catalogue references may quote a filter with single or double quotes.
    const match = /^blood --frozen test ((?:--engine (?:vm|native) )?(?:--seeds 0:20 )?)([\w/-]+_tests\.blood)(?: -k (?:'([^']+)'|"([^"]+)"|(\w+)))?$/.exec(line);
    assert.ok(match, "Unsupported Blood test command " + line);
    const [, flags, file, single, double, bare] = match;
    const filter = single ?? double ?? bare;
    commands.add(JSON.stringify(["--frozen", "--json", "test", ...flags.split(" ").filter(Boolean), file, ...(filter ? ["-k", filter] : [])]));
  } else if (!required && line.startsWith("blood ") && line.includes("--json ") && !line.includes(" run ")) {
    assert.match(line, /^blood (?:--json guide ownership|--frozen --json show --(?:sig|callers) flatline\.[\w.]+)$/);
    commands.add(JSON.stringify(line.split(" ").slice(1)));
  } else if (required) assert.fail("Missing test for " + raw);
}
for (const guide of guides) {
  for (const section of guide.sections) {
    for (const example of [section.code, ...section.examples ?? []]) {
      if (example?.language === "sh") for (const line of example.code.split("\n")) collect(line);
    }
  }
}
for (const { id } of index) {
  const item = entry(id);
  collect(item.reference.command, true);
  assert.ok(commands.has(JSON.stringify(item.reference.compiler.test)), "Compiler arguments drifted for " + id);
  if (item.durability) collect(item.durability.command, true);
}
assert.ok(commands.size > 30);

// CI divides the same deduplicated list across runners. Local runs select all.
const options = process.argv.slice(2);
assert.ok(options.length === 0 || options.length === 2, "Expected shard number and total");
const [shard = 1, total = 1] = options.map(Number);
assert.ok(Number.isInteger(shard) && Number.isInteger(total) &&
  1 <= shard && shard <= total && total <= commands.size, "Invalid handbook shard");

const sortedCommands = [...commands].sort().map((raw) => ({ raw, args: JSON.parse(raw) }));
const queries = [];
const groups = new Map();
for (const cmd of sortedCommands) {
  if (!cmd.args.includes("test")) {
    queries.push(cmd);
    continue;
  }
  const testIdx = cmd.args.indexOf("test");
  const kIdx = cmd.args.indexOf("-k");
  const head = kIdx === -1 ? cmd.args.slice(testIdx + 1) : cmd.args.slice(testIdx + 1, kIdx);
  const file = head[head.length - 1];
  const flags = head.slice(0, -1);
  const filter = kIdx === -1 ? null : cmd.args[kIdx + 1];
  const groupKey = JSON.stringify({ flags, file });
  if (!groups.has(groupKey)) groups.set(groupKey, { flags, file, selectors: [] });
  groups.get(groupKey).selectors.push({ raw: cmd.raw, args: cmd.args, filter });
}

// Balance shards greedily by selector count (largest file groups first).
const buckets = Array.from({ length: total }, () => ({ queries: [], groups: [], count: 0 }));
for (let i = 0; i < queries.length; i++) {
  buckets[i % total].queries.push(queries[i]);
  buckets[i % total].count++;
}
const sortedGroups = [...groups.values()].sort((a, b) =>
  b.selectors.length - a.selectors.length ||
  a.file.localeCompare(b.file) ||
  a.flags.join(" ").localeCompare(b.flags.join(" ")),
);
for (const group of sortedGroups) {
  let target = buckets[0];
  for (const b of buckets) if (b.count < target.count) target = b;
  target.groups.push(group);
  target.count += group.selectors.length;
}

const mine = buckets[shard - 1];
const selectorTotal = mine.groups.reduce((n, g) => n + g.selectors.length, 0);
console.log(`Handbook ${shard}/${total}: ${mine.count} of ${commands.size} commands (${mine.queries.length} queries, ${selectorTotal} test selectors across ${mine.groups.length} file groups)`);

// Initialize the workspace store once before parallel read-only selector discovery.
runSync("--frozen", "check");

// 1. Execute read-only compiler/guide queries.
for (const q of mine.queries) {
  const execArgs = q.args.includes("--frozen") ? ["--read-only-store", ...q.args] : q.args;
  const reply = JSON.parse(await runAsync(...execArgs));
  if (q.args.includes("--callers")) assert.ok(reply.callers.some((c) => c.name.includes("mid-flight crash recovers")));
  else assert.ok(reply.text && reply.ok !== false, q.raw);
  console.log("PASS blood", ...q.args);
}

// 2. Verify every individual handbook selector via `blood test --list` and collect exact test names per flag set.
const allSelectors = mine.groups.flatMap((g) => g.selectors.map((s) => ({ group: g, selector: s })));
const listConcurrency = Math.max(1, Math.min(4, availableParallelism()));
const testsByFlags = new Map();
const listQueue = allSelectors.values();
async function listWorker() {
  for (const { group, selector } of listQueue) {
    const listArgs = [
      "--read-only-store",
      "--frozen",
      "--json",
      "test",
      "--list",
      group.file,
      ...(selector.filter ? ["-k", selector.filter] : []),
    ];
    const reply = JSON.parse(await runAsync(...listArgs));
    assert.ok(
      reply.ok && reply.listed > 0 && !reply.refused && Array.isArray(reply.choices) && reply.choices.length === reply.listed,
      `Selector failed discovery: ${selector.raw}`,
    );
    const fk = JSON.stringify(group.flags);
    if (!testsByFlags.has(fk)) testsByFlags.set(fk, { flags: group.flags, names: new Set() });
    const set = testsByFlags.get(fk).names;
    for (const c of reply.choices) set.add(c.name);
  }
}
await Promise.all(Array.from({ length: listConcurrency }, listWorker));
console.log(`Verified ${allSelectors.length} individual handbook selectors via --list across ${testsByFlags.size} flag set(s).`);

// 3. Execute all discovered exact tests per flag set in a single uncached cohort pass.
const SQLITE_CONFORMANCE = "flatline.store.sqlite.tests.sqlite file-backed store passes full flatline.store.conformance suite";
for (const { flags, names } of testsByFlags.values()) {
  const sortedNames = [...names].sort();
  const timeoutArgs = names.has(SQLITE_CONFORMANCE)
    ? [`--timeout=${SQLITE_CONFORMANCE}=600`]
    : [];
  const execArgs = [
    "--frozen",
    "--json",
    "test",
    ...(sortedNames.length > 500 ? ["--all-reaching"] : []),
    ...flags,
    ...timeoutArgs,
    ...sortedNames,
  ];
  const reply = JSON.parse(runSync(...execArgs));
  assert.ok(
    reply.ok &&
      reply.executed > 0 &&
      reply.executed === reply.picked &&
      reply.executed === reply.passed &&
      !reply.cached &&
      !reply.failed &&
      !reply.skipped &&
      !reply.refused,
    `Handbook batch failed for flags [${flags.join(" ")}] (${sortedNames.length} tests)`,
  );
  const passed = new Set(
    reply.choices
      .filter((c) => c.cached === false && c.observation?.stop === "Complete" && c.observation?.ran === c.cases && c.cases > 0)
      .map((c) => c.name),
  );
  for (const name of sortedNames) {
    assert.ok(passed.has(name), `Expected handbook test did not pass uncached: ${name}`);
  }
  console.log(`PASS blood --frozen test ${flags.join(" ")} (${sortedNames.length} distinct tests, ${reply.passed} passed)`);
}

console.log("Verified", mine.count, "distinct Blood test selectors and queries.");
