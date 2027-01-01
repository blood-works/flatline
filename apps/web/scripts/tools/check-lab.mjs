// Compile each unique policy once. Multiple catalogue entries can share the
// same state table but carry different scenarios and guard descriptions.
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { index, entry } from "../../src/catalogue/library.ts";
import { course } from "../../src/content/academy.ts";
import { lessons } from "../../src/catalogue/brief.ts";
import { compile, policy } from "../../src/server/compiler.server.ts";
import { model, parse, verify } from "../../src/features/lab/model.ts";

const argv = process.argv.slice(2);
const all = argv.includes("--all");
let shard = 1;
let total = 1;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--all") continue;
  if (argv[i] === "--shard") {
    const spec = argv[++i] ?? "";
    if (spec.includes("/")) {
      const [s, t] = spec.split("/");
      shard = Number(s);
      total = Number(t);
    } else {
      shard = Number(spec);
      total = Number(argv[++i] ?? "");
    }
  } else {
    throw new Error(`Unknown argument: ${argv[i]}`);
  }
}

const groups = new Map();
const guides = new Set([...lessons.map(([,id]) => id), ...course.map(l => l.id)]);
for (const {id} of index) {
  const m = model(entry(id));
  assert.equal(parse(m,m.source).length,m.edges.length);
  if (!guides.has(id) && !all) continue;
  const key = policy(m,m.source);
  if (!groups.has(key)) groups.set(key,[]);
  groups.get(key).push(id);
}

const allGroups = [...groups.values()];
assert.ok(
  Number.isInteger(shard) && Number.isInteger(total) && 1 <= shard && shard <= total && total <= allGroups.length,
  `Invalid lab shard ${shard}/${total} for ${allGroups.length} modules`,
);
const selected = total === 1 ? allGroups : allGroups.filter((_, i) => i % total === shard - 1);
if (total > 1) console.log(`Lab shard ${shard}/${total}: ${selected.length} of ${allGroups.length} modules`);

let count = 0, paths = 0, built = 0;
const queue = selected.values();
async function worker() {
  for (const ids of queue) {
    const m = model(entry(ids[0]));
    const {wasm} = await compile(m,m.source);
    for (const id of ids) {
      const report = await verify(model(entry(id)),Buffer.from(wasm,"base64"));
      assert.ok(report.matches,id + " " + JSON.stringify(report.differences));
      count++;
      paths += report.scenarios.length;
    }
    if (++built % 200 === 0) console.log(built,"of",selected.length,"compiled");
  }
}
const concurrency = all ? Math.max(3, Math.min(4, availableParallelism())) : 1;
await Promise.all(Array.from({length: concurrency}, worker));
console.log(`Blood 0.0.28 · ${built} modules, ${count} charts, ${paths} scenarios passed. Parsed ${index.length} charts.`);
