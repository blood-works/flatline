// From the checkout or apps/web/, run with Node 22.24+ and optionally pass a built
// flatline-sim executable to avoid rebuilding the native simulation in CI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { references } from "../../../src/catalogue/references.ts";

const executable = process.argv[2];
const charts = JSON.parse(execFileSync(
  executable ? resolve(executable) : "blood",
  [...(executable ? [] : ["--frozen", "run", "flatline.sim.main", "--"]), "statecharts", "--json"],
  { cwd: new URL("../../../../../", import.meta.url), encoding: "utf8" },
));

const names = {
  PaymentSagaMachine: "payment_saga",
  OrderFulfillmentMachine: "order_fulfillment",
  DocPipelineMachine: "doc_pipeline",
  BatchParentMachine: "batch_etl",
};
assert.deepEqual(references.map((item) => item.reference.symbol).sort(), Object.keys(names).sort());
for (const { id, reference, edges, terminals, initial } of references) {
  const chart = charts[names[reference.symbol]];
  // Compare the actual derived graph, including self loops, in both directions.
  // The Blood model enumerates accepted inputs, so ignored events are separate.
  const expected = chart.trim().split("\n").map((line) => line.trim()).filter((line) => line.includes(" --> "));
  const documented = [`[*] --> ${initial}`, ...terminals.map((phase) => `${phase} --> [*]`)];
  for (const [from, event, , to] of edges) {
    if (event.endsWith(" [ignored]")) {
      assert.equal(from, to, id);
      continue;
    }
    documented.push(`${from} --> ${to} : ${event.split(" [")[0]}`);
  }
  assert.deepEqual(documented.sort(), expected.sort(), id);
  console.log(`${id} matches ${reference.symbol} phase graph`);
}
