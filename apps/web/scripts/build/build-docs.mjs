// The production web image has no Blood checkout. Generate only public data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compatibility, repo } from "../../src/content/model.ts";
import { workflowIssues } from "../../src/content/workflowIssues.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (file) => readFileSync(root + file, "utf8");
const blood = (...args) => execFileSync("blood", args, {
  cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
});
const pinned = compatibility.blood;
assert.equal(blood("--version").split(" ")[1], pinned);
assert.equal(read(".agents/skills/blood/.version").trim(), pinned);
const workspace = read("workspace.blood");
assert.equal(workspace.match(/toolchain: "([^"]+)"/)[1], pinned);
const packages = JSON.parse(workspace.match(/members: (\[[^\]]+\])/)[1]);
const map = JSON.parse(blood("--frozen", "--json", "map", "--sig", "--docs", "--limit", "20000"));
assert.equal(map.skipped, 0, "Incomplete compiler map");
const api = packages.map((folder) => {
  const manifest = read(folder + "/package.blood");
  const name = manifest.match(/name: "([^"]+)"/)[1];
  const caps = manifest.match(/^    caps: (\[[^\]]*\])/m)?.[1];
  assert.ok(caps, "Missing capabilities for " + name);
  assert.equal(manifest.match(/^    version: "([^"]+)"/m)?.[1], compatibility.flatline, folder);
  const entries = map.sigs.filter((s) => (s.module === folder || s.module.startsWith(folder + "/")) && s.visibility === "pub" &&
      s.kind !== "impl" && s.name.startsWith(name + "."))
    .map(({ name, kind, sig, file, doc }) => {
      assert.ok(file.startsWith(folder + "/") && !file.includes(".."), file);
      // The compiler supplies the header. Include visible fields, variants
      // and service operations from its owning source, hiding private fields.
      if (["trait", "service", "struct", "enum"].includes(kind)) {
        const lines = read(file).split("\n");
        const key = kind + " " + name.split(".").at(-1);
        const start = lines.findIndex((line) => /^(pub|extern) /.test(line) &&
          (line.includes(key + " {") || line.includes(key + "<")));
        assert.ok(start >= 0, name);
        if (!lines[start].endsWith("{}")) {
          const end = lines.indexOf("}", start + 1);
          assert.ok(end > start && lines[start].endsWith("{"), name);
          const members = lines.slice(start + 1, end).filter((line) =>
            kind === "struct" ? line.trimStart().startsWith("pub ") :
              !/^\s*(?:\/\/|@|$)/.test(line));
          if (members.length) sig += " {\n" + members.join("\n") + "\n}";
        }
      }
      return { name, kind, sig, file, doc: doc ?? "" };
    }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  assert.ok(entries.length, name);
  assert.equal(new Set(entries.map((s) => s.name)).size, entries.length, name);
  return { name, folder, caps, entries };
});

const publisher = read("packages/workflow/tests/handbook_tests.blood").trimEnd();
assert.ok(publisher.indexOf("priv fn publish_event") > 0, "Missing agent tool tutorial split");
// The simulator catalogue shows one handler. The walkthrough follows the
// entire step function. Keep these extracts separate from CLI catalogue packs.
const replay = {};
for (const [symbol, flow] of [
  ["PaymentSagaMachine", "payment"],
  ["OrderFulfillmentMachine", "order"],
  ["DocPipelineMachine", "doc"],
  ["BatchParentMachine", "batch"],
]) {
  const flows = read(`packages/sim-core/flows/${flow}.blood`);
  const impl = flows.indexOf("for " + symbol);
  const start = flows.indexOf("    fn step(", impl);
  const end = flows.indexOf("\n    fn events(", start);
  assert.ok(impl >= 0 && start > impl && end > start && flows.slice(start,end).includes("_m: " + symbol), symbol);
  replay[symbol] = flows.slice(start, end).trimEnd();
}
// Design-only adaptations cite these related tests without a reducer of their own.
for (const [symbol, file, label] of [
  ["reconcile_intent", "packages/workflow/tests/intent_recovery_tests.blood", "reconcile ConfirmedNotExecuted"],
  ["SagaTracker", "packages/patterns/tests/unit/saga_unit_tests.blood", "SagaTracker executes exact LIFO"],
]) {
  const code = read(file);
  const start = code.indexOf('test "' + label);
  const end = code.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, label);
  replay[symbol] = code.slice(start, end + 2);
}
const session = read("packages/sim-core/session/chaos.blood");
const sandbox = {};
for (const symbol of ["crash_pod_slot", "run_interactive_reconcile_and_replay"]) {
  const start = session.indexOf("priv fn " + symbol + "(");
  const end = session.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, symbol);
  sandbox[symbol] = session.slice(start, end + 2);
}
const data = { api, publisher, replay, sandbox, machine: read("packages/state/machine.blood") };
const file = "apps/web/src/content/generated.ts";
const content = "// Generated by bun apps/web/scripts/build/build-docs.mjs with Blood " + pinned +
  ".\nexport const handbook = " + JSON.stringify(data, null, 2) + ";\n";
if (process.argv.includes("--check")) {
  assert.ok(content === read(file), "Handbook drift. Run bun apps/web/scripts/build/build-docs.mjs and review the diff.");
} else {
  writeFileSync(root + file, content);
}
// Keep the offline register readable without a running portal or a published branch.
const register = "docs/workflow-engine-issues.md";
const issueText = [
  "# " + workflowIssues.title,
  "<!-- Generated from apps/web/src/content/workflowIssues.ts by bun run docs:generate in apps/web. -->",
  workflowIssues.summary,
  ...workflowIssues.sections.flatMap(({ heading, paragraphs, bullets }) => [
    "## " + heading, ...paragraphs, ...(bullets ? [bullets.map(item => "- " + item).join("\n")] : []),
  ]),
].join("\n\n").replaceAll(repo + "/blob/main/", "../") + "\n";
if (process.argv.includes("--check")) {
  assert.equal(read(register), issueText, "Workflow issue register drift. Run bun run docs:generate in apps/web.");
} else {
  writeFileSync(root + register, issueText);
}
console.log("Verified", api.length, "packages and", api.flatMap((item) => item.entries).length, "public declarations.");
