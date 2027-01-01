import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { index, entry, totalScenarios } from "../../../src/catalogue/library.ts";
import { lessons, agentBrief } from "../../../src/catalogue/brief.ts";
import { sourceResponse } from "../../../src/server/source.server.ts";
import { replayPage } from "../../../src/server/replay.server.ts";
import { choices, handoff, instruction, sourceLine } from "../../../src/features/replay/trace.ts";
import { crashFamilies, crashRun, crashCheckpoint } from "../../../src/features/replay/crash.ts";
import { loadWasmBridge } from "../../../src/engine/wasmBridge.ts";

const load = (id, query = "") => replayPage(id, new Request("http://localhost/replay/" + id + query));
const read = path => readFileSync(new URL("../../../../../" + path, import.meta.url), "utf8");

test("every walkthrough uses source from the checkout and keeps the exact scenario prefix", async () => {
  const files = new Map();
  const checked = new Set();
  let count = 0;
  for (const { id } of index) {
    const data = load(id);
    if (!checked.has(data.code)) {
      if (!files.has(data.file)) {
        const response = await sourceResponse(id,false);
        assert.equal(response.status,200,data.file);
        const full = await response.text();
        assert.equal(full,read(data.file),data.file);
        files.set(data.file,full);
      }
      assert.ok(data.code && files.get(data.file).includes(data.code), id + " " + data.file);
      checked.add(data.code);
    }
    assert.equal(data.brief.blood, "0.0.28");
    for (const path of data.scenarios) {
      count++;
      for (let n = 0; n < path.steps.length; n++) {
        const options = choices(data.scenarios, path, n);
        assert.equal(options[0].next, path.steps[n], id);
        for (const option of options.slice(1)) {
          const other = data.scenarios[option.index];
          assert.deepEqual(other.steps.slice(0, n), path.steps.slice(0, n), id);
          assert.equal(option.next.from, path.steps[n].from, id);
        }
      }
      assert.equal(path.steps.at(-1).to, path.end, id);
    }
  }
  assert.equal(count, totalScenarios);
});

test("every lesson deep link restores a checkpoint and keeps the canonical brief", () => {
  for (const [, id, name] of lessons) {
    const item = entry(id);
    const canonical = agentBrief(item, item.scenarios.find(s => s.name === name));
    for (let n = 0; n <= canonical.scenario.steps.length; n++) {
      const url = canonical.resources.replay + "&step=" + n;
      const data = replayPage(id, new Request("http://localhost" + url));
      assert.deepEqual(JSON.parse(JSON.stringify(data)), data, "Vessel JSON " + id);
      const path = data.scenarios[data.index];
      const { checkpoint, ...brief } = handoff(data, path, data.step);
      const { resources, ...expected } = canonical;
      assert.deepEqual(brief, expected);
      assert.equal(checkpoint.replay, url);
      assert.equal(checkpoint.lastTransition, path.steps[n-1] ?? null);
      assert.equal(checkpoint.state, path.steps[n-1]?.to ?? item.initial);
      assert.equal(checkpoint.brief, resources.scenarios[data.index].href + "&step=" + n);
    }
  }
});

test("a missing receipt is a separate decision even if the phase did not change", () => {
  const data = load("payments.account-transfer", "?scenario=Two%20crash%20points");
  const path = data.scenarios[data.index];
  for (const [n, label] of [[2, "Verify debit receipt"], [4, "Confirm no credit, then retry"]]) {
    const next = choices(data.scenarios, path, n);
    assert.equal(next.length, 1);
    assert.equal(instruction(data.brief.id, path.steps[n-1], next[0].next), label);
    assert.equal(path.steps[n-1].from, path.steps[n-1].to);
  }
  const parked = load("payments.account-transfer", "?scenario=Clearing%20receipt%20missing&step=4");
  const end = parked.scenarios[parked.index];
  assert.ok(!parked.terminals.includes(end.end));
  assert.deepEqual(choices(parked.scenarios, end, 4), []);
  const parcel = load("retail.parcel-dispatch", "?scenario=Missing%20scan&step=3");
  assert.deepEqual(choices(parcel.scenarios, parcel.scenarios[parcel.index], 3).map(c => c.next.event), ["VerifiedScan", "VerifiedRefusal"]);
  const line = name => sourceLine(parcel.code, parcel.brief.reference.symbol,
    parcel.scenarios.find(s => s.name === name).steps.find(s => s.event === "Lost"));
  assert.match(parcel.code.split("\n")[line("Missing scan")], /CheckingCustody/);
  assert.match(parcel.code.split("\n")[line("Receipt recovered")], /CheckingLabel/);
});

test("a WASM crash verifies the matching probe and exposes only observations through the selected tick", async () => {
  const bytes = readFileSync(new URL("../../../public/flatline_sim.wasm", import.meta.url));
  const bridge = await loadWasmBridge({ loadBytes: async () => bytes });
  try {
    for (const [id, family] of Object.entries(crashFamilies)) {
      assert.equal(load(id).family, family);
      const { sandbox } = load(id);
      for (const code of Object.values(sandbox.sources)) assert.ok(read("packages/sim-core/session/chaos.blood").includes(code));
      assert.ok(sandbox.command.includes("inject_crash_pod consumes"));
      const result = crashRun(bridge, family);
      const { faultTick, checkTick, doneTick, confirmed } = result.proof;
      const crash = crashCheckpoint(result, faultTick).frame;
      const probe = crashCheckpoint(result, checkTick).frame;
      const final = crashCheckpoint(result, doneTick).frame;
      assert.ok(faultTick < checkTick && checkTick <= doneTick);
      assert.equal(crash.unknown, 1);
      assert.equal(crash.resolution, "");
      assert.equal(crash.attempts, 1);
      assert.equal(crash.effects, Number(confirmed));
      assert.ok(crash.key && crash.key === probe.key);
      assert.equal(probe.resolution, confirmed ? "confirmed_succeeded" : "confirmed_not_executed");
      assert.equal(final.unknown, 0);
      assert.equal(final.attempts, confirmed ? 1 : 2);
      assert.equal(final.effects, 1);
      assert.equal(final.doubleExecutions, 0);
      assert.ok(entry(id).terminals.includes(final.phase));
    }
  } finally { bridge.dispose(); }
});

test("shipping compensation highlights the next command and final settlement separately",()=>{
  const data=load("retail.order-fulfilment","?scenario=Shipping%20refused");
  const lines=data.scenarios[data.index].steps.slice(-2).map(step =>
    data.code.split("\n")[sourceLine(data.code,data.brief.reference.symbol,step)].trim());
  assert.deepEqual(lines,[".Ok(.Compensate(next_step)) => {",".Ok(.AllCompensated) => {"]);
});
