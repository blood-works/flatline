// Validate the shipped agent instructions against Blood itself. Never use a shell.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { entry, index, version } from "../../../src/catalogue/library.ts";
import { compilerReference } from "../../../src/catalogue/compiler.ts";
import { crashTest } from "../../../src/content/guides.ts";

const cwd = fileURLToPath(new URL("../../../../../", import.meta.url));
const read = path => readFileSync(cwd + path, "utf8");
const env = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
for (const key of ["FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"]) delete env[key];
const blood = args => execFileSync("blood", args, {
  cwd, env, timeout: 240000, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
});
const query = args => {
  const result = JSON.parse(blood(args));
  assert.notEqual(result.ok, false, args.join(" "));
  return result;
};
const test = args => {
  const r = query(args);
  assert.ok(r.ok && r.executed > 0 && r.executed === r.picked && r.passed === r.executed &&
    !r.cached && !r.skipped && !r.failed && !r.refused, args.join(" "));
};

assert.equal(blood(["--version"]).split(" ")[1], version.blood);
assert.equal(read(".agents/skills/blood/.version").trim(), version.blood);
const kit = JSON.parse(read("apps/web/public/flatline.json"));
assert.equal(kit.version, version.flatline);
assert.equal(kit.blood, version.blood);
assert.ok(read("apps/web/src/content/chapters/agents.ts").includes("](/flatline.json)"));
assert.ok(read("apps/web/src/content/llms.ts").includes("](/flatline.json)"));
for (const name of [...kit.discoverySkills, "flatline-patterns", "flatline-review"]) {
  const skill = read(".agents/skills/" + name + "/SKILL.md");
  assert.ok(skill.includes("name: " + name + "\n") && read("docs/agents.md").includes(name));
}
assert.deepEqual(kit.bootstrap, ["bun", "tools/agents/install.ts", "--json"]);
assert.deepEqual(kit.codex.events, ["SessionStart", "SubagentStart", "UserPromptSubmit"]);
assert.ok(read("docs/agents.md").includes(kit.codex.review));
assert.ok(read("tools/agents/install.ts").includes(kit.codex.skip));
assert.deepEqual(kit.recommend, ["flatline", "--json", "recommend", "TASK"]);
assert.deepEqual(kit.preview, ["flatline", "--json", "init", "--profile", "PROFILE", "--dry-run"]);
assert.ok(read("workspace.blood").includes('toolchain: "' + version.blood + '"'));
const consumer = read(".agents/skills/flatline/SKILL.md");
const engineering = read(".agents/skills/blood-engineering/SKILL.md");
assert.ok(consumer.includes("Flatline " + version.flatline) && consumer.includes("Blood " + version.blood));
assert.ok(engineering.includes("Blood " + version.blood));
const sources = ["packages/workflow/memory/layer.blood", "packages/workflow/tests/handbook_tests.blood", "packages/workflow/tests/intent_recovery_tests.blood"];
const snippets = [...(engineering + "\n" + consumer).matchAll(/^ *```blood\n([\s\S]*?)\n *```/gm)];
assert.equal(snippets.length, sources.length);
snippets.forEach(([, excerpt], i) => assert.ok(read(sources[i]).includes(excerpt), "Stale skill example in " + sources[i]));

const commands = new Set();
const compilerSection = read("AGENTS.md")
  .split("## Compiler-first development")[1]
  ?.split(/\n## /)[0] ?? "";
assert.ok(compilerSection.length > 0, "Missing ## Compiler-first development section in AGENTS.md");
// The staged suite lives in packages/AGENTS.md with a disposable database prerequisite.
// Validate its commands separately. Only run the compiler queries below.
const stagedSection = read("packages/AGENTS.md")
  .split("## Staged testing for core engine changes")[1]
  ?.split(/\n## /)[0] ?? "";
assert.ok(stagedSection.length > 0, "Missing ## Staged testing for core engine changes section in packages/AGENTS.md");
assert.ok(stagedSection.includes("export BLOOD_NO_VERDICT_CACHE=1"));
assert.ok(stagedSection.includes('export FLATLINE_PG_URL="${FLATLINE_PG_URL:?'));
assert.deepEqual(stagedSection.match(/^ +blood .+$/gm)?.map(line => line.trim()), [
  "blood --frozen test --skip-tag pg packages/state packages/workflow packages/runner packages/stores",
  "blood --frozen test --tag pg packages/stores/pg",
]);
for (const text of [consumer, engineering, read("docs/agents.md"), compilerSection]) {
  for (const [, block] of text.matchAll(/^```sh\n([\s\S]*?)\n```/gm)) {
    for (const line of block.split("\n")) {
      assert.match(line, /^blood (?:--frozen )?--json (guide|show|map|check|test) /);
      commands.add(line);
    }
  }
}
for (const line of commands) {
  const args = line.replaceAll("'", "").split(" ").slice(1);
  if (args.includes("test") && !args.includes("--list")) {
    // The symbol suite is exercised by normal CI. Validate its selection here.
    if (args.at(-1).endsWith(".blood")) { test(args); continue; }
    args.splice(args.indexOf("test")+1, 0, "--list");
  }
  const data = query(args);
  if (args.includes("--list")) assert.ok(data.listed > 0 && !data.refused && data.choices.some(x => x.name.includes("mid-flight crash")));
  else if (args.includes("map")) assert.ok(data.sigs.length && !data.skipped);
  else if (args.includes("--callers")) assert.ok(data.callers.some(x => x.file === "packages/workflow/tests/handbook_tests.blood"));
  else if (args.includes("check")) assert.equal(data.ok, true);
  else assert.ok(data.text, line);
}
test(["--frozen", "--json", "test", "--engine", "vm", "packages/workflow/tests/intent_recovery_tests.blood", "-k", "mid-flight crash"]);

const manifests = new Map();
const symbols = new Map();
function register(ref) {
  const c = ref.compiler;
  if (!manifests.has(c.manifest)) {
    const file = read(c.manifest);
    const caps = key => file.match(new RegExp("\\n    " + key + ": \\[([^\\]]*)\\]"))[1].match(/\w+/g) ?? [];
    assert.ok(file.includes('version: "' + version.flatline + '"'));
    manifests.set(c.manifest, { namespace:file.match(/name: "([^"]+)"/)[1], caps:caps("caps"), test:caps("test_caps") });
  }
  const m = manifests.get(c.manifest);
  assert.equal(c.symbol, m.namespace + "." + ref.symbol);
  assert.deepEqual(c.packageCaps, m.caps);
  assert.deepEqual(c.testCaps, m.test);
  assert.equal(c.test[3], ref.test);
  assert.ok(!symbols.has(c.symbol) || symbols.get(c.symbol) === ref.file, c.symbol);
  symbols.set(c.symbol, ref.file);
}
for (const {id} of index) register(entry(id).reference);
for (const symbol of ["crash_pod_slot", "run_interactive_reconcile_and_replay"]) {
  const ref = {symbol, file:"packages/sim-core/session/chaos.blood", test:"packages/sim-core/tests/sim_core_tests.blood", command:crashTest.code};
  register({...ref, compiler:compilerReference(ref)});
}
// Batch show returns each owning file even for private symbols missing from map.
const names = [...symbols.keys()];
for (let start = 0; start < names.length; start += 200) {
  const batch = names.slice(start, start + 200);
  if (batch.length === 1) batch.push(names[0]);
  const result = query(["--frozen", "--json", "show", "--sig", ...batch]);
  assert.deepEqual(new Set(result.items.map(x => x.name)), new Set(batch));
  for (const item of result.items) assert.equal(item.file, symbols.get(item.name), item.name);
}
const sample = entry("resilience.backoff").reference;
assert.equal(query(sample.compiler.inspect).name, sample.compiler.symbol);
assert.ok(query(sample.compiler.callers).count > 0);
test(sample.compiler.test);
assert.throws(() => compilerReference({...sample, command:sample.command + " && echo invalid"}));
console.log("Verified", commands.size, "agent commands,", snippets.length, "source excerpts,",
  index.length, "catalogue entries and", symbols.size, "compiler symbols including crash replay.");
