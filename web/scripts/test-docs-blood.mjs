// Execute the exact focused test selectors and read-only compiler queries in
// the handbook. No shell evaluation. Other commands are checked by test-docs-runtime.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { entry, index } from "../src/catalogue/library.ts";
import { guides } from "../src/content/docs.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const env = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
for (const key of ["FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"]) delete env[key];
const run = (...args) => execFileSync("blood", args, {
  cwd: root, env, timeout: 240000, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
});
assert.match(run("--version"), /^blood 0\.0\.28 /);
const commands = new Set();
function collect(raw, required = false) {
  const line = raw.replace(/^BLOOD_NO_VERDICT_CACHE=1 /, "");
  if (line.startsWith("blood --frozen test ") && !line.endsWith("--skip-tag pg")) {
    // Catalogue references may quote a filter with single or double quotes.
    const match = /^blood --frozen test ((?:--engine vm )?(?:--seeds 0:20 )?)([\w/-]+_tests\.blood)(?: -k (?:'([^']+)'|"([^"]+)"|(\w+)))?$/.exec(line);
    assert.ok(match, "Unsupported Blood test command " + line);
    const [, flags, file, single, double, bare] = match;
    const filter = single ?? double ?? bare;
    commands.add(JSON.stringify(["--frozen", "test", ...flags.split(" ").filter(Boolean), file, ...(filter ? ["-k", filter] : [])]));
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
  if (item.durability) collect(item.durability.command, true);
}
assert.ok(commands.size > 30);
for (const command of commands) {
  const args = JSON.parse(command);
  const result = run(...args);
  if (args.includes("test")) {
    assert.match(result, /executed=[1-9]\d* passed=[1-9]\d* failed=0 skipped=0 refused=0/, command);
  } else {
    const reply = JSON.parse(result);
    if (args.includes("--callers")) assert.ok(reply.callers.some((c) => c.name.includes("mid-flight crash recovers")));
    else assert.ok(reply.text && reply.ok !== false, command);
  }
  console.log("PASS blood", ...args);
}
console.log("Verified", commands.size, "distinct Blood test selectors and queries.");
