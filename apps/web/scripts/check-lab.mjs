// Compile each unique policy once. Multiple catalogue entries can share the
// same state table but carry different scenarios and guard descriptions.
import assert from "node:assert/strict";
import { index, entry } from "../src/catalogue/library.ts";
import { course } from "../src/content/academy.ts";
import { lessons } from "../src/catalogue/brief.ts";
import { compile, policy } from "../src/server/compiler.server.ts";
import { model, parse, verify } from "../src/features/lab/model.ts";

const groups = new Map();
const guides = new Set([...lessons.map(([,id]) => id), ...course.map(l => l.id)]);
for (const {id} of index) {
  const m = model(entry(id));
  assert.equal(parse(m,m.source).length,m.edges.length);
  if (!guides.has(id) && !process.argv.includes("--all")) continue;
  const key = policy(m,m.source);
  if (!groups.has(key)) groups.set(key,[]);
  groups.get(key).push(id);
}
let count=0, paths=0, built=0;
const queue = groups.values();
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
    if (++built % 200 === 0) console.log(built,"of",groups.size,"compiled");
  }
}
await Promise.all(Array.from({length:process.argv.includes("--all") ? 3 : 1},worker));
console.log(`Blood 0.0.28 · ${built} modules, ${count} charts, ${paths} scenarios passed. Parsed ${index.length} charts.`);
