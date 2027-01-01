// Run after build-wasm.sh. The public captures are independent regression fixtures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadWasmBridge } from "../../../src/engine/wasmBridge.ts";
import { prepareFlows, projectFlow } from "../../../src/features/flows/model.ts";
import { timeline, context, integration } from "../../../src/features/flows/timeline.ts";
import { layout } from "../../../src/features/flows/diagram.ts";
import { simulate } from "../../../src/features/flows/modelTrace.ts";

const asset = (path) => readFileSync(new URL("../../../public" + path, import.meta.url));
const cases = {
  ...JSON.parse(asset("/evidence/cases.json")),
  ...JSON.parse(asset("/evidence/extra.json")),
};
const families = ["supply", "trade", "shop", "document", "batch"];

for (const family of families) {
  test(`${family} reproduces the published events, states and balances`, async () => {
    const bridge = await loadWasmBridge({ loadBytes: async () => asset("/flatline_sim.wasm") });
    try {
      const actual = simulate(bridge, family);
      const expected = cases[family].crash;
      assert.equal(actual.id, expected.id);
      assert.deepEqual(actual.events, expected.events);
      assert.equal(actual.frames.length, expected.frames.length);
      for (const [tick, frame] of actual.frames.entries()) {
        for (const field of Object.keys(frame)) {
          assert.deepEqual(
            frame[field],
            expected.frames[tick][field],
            `${family} · tick ${tick} · ${field}`,
          );
        }
      }
      const { history, proof } = projectFlow(family, actual);
      const retryAllowed = family === "document" || family === "batch";
      assert.equal(proof.attempts, retryAllowed ? 2 : 1);
      assert.equal(proof.effects, 1);
      assert.equal(proof.confirmed, !retryAllowed);
      assert.equal(proof.ackMissing, true);
      assert.equal(proof.faultTick, expected.crashTick);
      assert.ok(proof.checkTick > proof.faultTick && proof.doneTick >= proof.checkTick);
      assert.equal(proof.doneTick, history.find((f) => f.phase === expected.final.phase).tick);
      const first = (pred) => history.find(pred);
      const hold = first((f) => f.held);
      const checked = first((f) => f.flags.verified);
      assert.equal(hold.tick, expected.crashTick);
      assert.ok(checked.flags.authorisedProbe && checked.tick > hold.tick);
      const retry = first((f) => f.flags.retried);
      if (family === "batch" || family === "document") assert.ok(retry.tick > checked.tick);
      else assert.equal(retry, undefined);
      assert.equal(history.at(-1).done, true);
      assert.equal(history.at(-1).phase, expected.final.phase);
    } finally {
      bridge.dispose();
    }
  });
}

test("the browser and recorded fallback produce identical charts and acquire only required assets", async (t) => {
  let wasmAvailable = true;
  const paths = [];
  const { signal } = new AbortController();
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.signal, signal);
    paths.push(path);
    const wasm = path === "/flatline_sim.wasm";
    if (wasm && !wasmAvailable) return new Response(null, { status: 404 });
    return new Response(asset(path), {
      headers: { "Content-Type": wasm ? "application/wasm" : "application/json" },
    });
  });
  const simulation = await prepareFlows(families, signal);
  assert.equal(simulation.recorded, false);
  assert.deepEqual(paths.sort(), ["/evidence/traffic.json", "/flatline_sim.wasm"]);
  const { supply, trade, shop, document, batch } = simulation.runs;
  assert.deepEqual(supply[0].history.find((f) => f.phase === "Completed").balances, [37, 0, 3]);
  assert.deepEqual(trade[0].history.find((f) => f.held).balances, [97338, 2662, 100000]);
  assert.deepEqual(trade[0].history.at(-1).balances, [97338, 0, 102662]);
  assert.deepEqual(
    shop.map((r) => r.market),
    ["Amazon", "eBay"],
  );
  for (const { history } of shop) {
    assert.deepEqual(
      history.filter((f) => typeof f.step === "string").map((f) => f.step),
      ["purchase", "import", "duplicate", "pick", "pack", "capture", "update"],
    );
    assert.deepEqual(history.at(-1).balances, [38, 0, 2]);
    assert.deepEqual(history.at(-1).applied, ["reserve_stock", "authorize_card", "ship_order"]);
    assert.equal(history.find((f) => f.step === "capture").flags.verified, true);
  }
  assert.deepEqual(document[0].history.at(-1).balances, [56.81, 56.21, 1]);
  assert.deepEqual(batch[0].history.at(-1).completedChildren, [0, 2, 3, 1]);
  for (const family of ["trade", "shop", "document", "batch"]) {
    const { fleet } = simulation;
    assert.equal(fleet[family].length, fleet.meta[family].submitted);
    for (const entry of fleet[family]) {
      assert.equal(entry.start + entry.path.at(-1)[0], entry.finish);
      assert.ok(entry.finish <= fleet.meta[family].ticks);
    }
  }

  wasmAvailable = false;
  paths.length = 0;
  const fallback = await prepareFlows(families, signal);
  assert.equal(fallback.recorded, true);
  assert.deepEqual(paths.sort(), [
    "/evidence/cases.json",
    "/evidence/extra.json",
    "/evidence/traffic.json",
    "/flatline_sim.wasm",
  ]);
  for (const family of families) {
    assert.deepEqual(
      fallback.runs[family].map((r) => r.history),
      simulation.runs[family].map((r) => r.history),
    );
  }
  paths.length = 0;
  await prepareFlows(["supply"], signal);
  assert.ok(!paths.includes("/evidence/extra.json"));
});

test("an aborted preparation cannot turn into a recorded playback", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path === "/flatline_sim.wasm") {
      controller.abort();
      throw controller.signal.reason;
    }
    return new Response(asset(path));
  });
  await assert.rejects(prepareFlows(["supply"], controller.signal), { name: "AbortError" });
});

test("a wrong key, false outcome or retry before verification cannot be presented as recovery", () => {
  const order = structuredClone(cases.supply.crash);
  order.events.find((e) => e.ReconcilerProbed).ReconcilerProbed.idempotency_key += "/wrong";
  assert.throws(() => projectFlow("supply", order), /Reconciliation/);
  const document = structuredClone(cases.document.crash);
  const i = document.events.findIndex((e) => e.ReconcilerProbed);
  document.events[i].ReconcilerProbed.resolution = "confirmed_succeeded";
  assert.throws(() => projectFlow("document", document), /Reconciliation/);
  const { seq, tick } = document.events[i].ReconcilerProbed;
  document.events[i] = { PodClaimed: { ...document.events[i + 1].PodClaimed, seq, tick } };
  assert.throws(() => projectFlow("document", document), /Unverified retry/);
});

const paths = {
  stock: [0, 1, 5, 6, 1, 2, 3, 4],
  enrichment: [0, 1, 2, 3, 5, 6, 7, 4],
  supply: [0, 1, 5, 6, 2, 3, 4],
  trade: [0, 1, 5, 6, 2, 3, 4],
  shop: [0, 1, 2, 7, 8, 3, 5, 6, 9, 4],
  document: [0, 1, 2, 3, 5, 6, 3, 4],
  batch: [0, 1, 2, 5, 6, 2, 3, 4],
};
for (const family of Object.keys(paths)) {
  test(`${family} chart follows the decision and loops with a static reduced-motion outcome`, () => {
    const run = families.includes(family)
      ? projectFlow(family, cases[family].crash)
      : integration(family);
    const story = timeline(run);
    assert.deepEqual(
      story.points.map((p) => p.where),
      paths[family],
    );
    for (const [w, h] of [
      [1280, family === "shop" ? 560 : 474],
      [490, family === "shop" ? 884 : 792],
    ]) {
      const { routes, P, inputs, phone, decision, W, H } = layout(family, w, h);
      assert.deepEqual([W, H], [w, h]);
      assert.ok(P.every(([x, y]) => x > 0 && y > 0 && x < w && y < h));
      assert.ok(inputs.length);
      // A plate and its caption are separate. No connector can cross the text,
      // even when its destination is one row below and one column across.
      const captions = P.filter(
        (_, i) => i !== decision && i !== 4 && (family !== "batch" || i === 0 || i === 3),
      );
      for (const route of routes) {
        assert.ok(route.path.d > 0);
        assert.ok(route.path.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
      }
      for (const path of [...inputs, ...routes.map((edge) => edge.path)]) {
        for (let step = 0; step <= 50; step++) {
          const [x, y] = path.at(step / 50);
          const overlaps = captions.some(
            ([cx, cy]) =>
              Math.abs(x - cx) < 77 && y > cy + (phone ? 39 : 47) && y < cy + (phone ? 81 : 90),
          );
          assert.ok(!overlaps, `${family} ${w}px, path crosses a caption at ${x},${y}`);
        }
      }
      for (const [i, to] of paths[family].entries()) {
        if (!i) continue;
        const from = paths[family][i - 1];
        assert.ok(
          routes.some((e) => e.a === from && e.b === to),
          family + " path " + from + " to " + to,
        );
      }
      if (family === "batch") {
        assert.equal(routes.filter((e) => e.job !== undefined).length, 8);
        if (phone) assert.ok(P[7][1] - 23 > P[0][1] + 81, "Job 1 must clear the batch caption");
      }
    }
    if (family === "supply") {
      const recovery = story.points.filter((p) => [1, 5, 6].includes(p.where));
      assert.ok(recovery.reduce((seconds, p) => seconds + p.span, 0) <= 4);
    }
    let elapsed = 0;
    for (const point of story.points) {
      const pose = story.at(elapsed + point.span / 2, 1 / 60, false);
      assert.equal(pose.where, point.where);
      if ("steps" in run) {
        const step = run.steps[pose.index];
        assert.ok(step.message.length);
        assert.equal(step.restored, pose.recover);
      } else {
        const frame = run.history[pose.index];
        assert.ok(context(run, frame, pose.where).length);
        if (pose.where === 5) assert.equal(frame.flags.verified, false);
        if (pose.recover) assert.equal(frame.flags.verified, true);
      }
      elapsed += point.span;
    }
    const final = story.at(0, 0, true);
    assert.equal(final.where, 4);
    assert.ok(final.took(5, 6));
    if (family === "supply" || family === "trade") {
      assert.ok(final.took(6, 2));
      assert.equal(final.took(1, 2), false);
    }
    if (family === "supply") assert.deepEqual(run.history[final.index].balances, [37, 0, 3]);
    const next = story.at(story.total, 1 / 60, false);
    assert.equal(next.where, 0);
    assert.equal(next.recover, false);
  });
}
