import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createLiveClusterSource, createWasmSandboxSource } from "../../../src/engine/dataSource.ts";
import { createSimController } from "../../../src/engine/simController.ts";

test("stopping during bridge initialisation releases the late bridge without creating a session", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const source = createWasmSandboxSource({ bridgeFactory: () => pending.promise });
  const started = source.start(() => calls.push("frame"));
  source.stop();
  pending.resolve({
    dispose: () => calls.push("dispose"),
    createSession: () => calls.push("session"),
  });
  await started;
  assert.deepEqual(calls, ["dispose"]);
  assert.deepEqual(await source.getStatecharts(), []);
});

test("a pending sandbox starts once with the latest scenario", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const source = createWasmSandboxSource({
    bridgeFactory: () => {
      calls.push("load");
      return pending.promise;
    },
  });
  const started = source.start(() => calls.push("frame"));
  await source.setScenario("Sandbox", 9);
  pending.resolve({
    createSession(scenario, seed) {
      calls.push([scenario, seed]);
      return 4n;
    },
    step: () => ({ paused_queues: [] }),
    destroySession: (handle) => calls.push(handle),
    dispose: () => calls.push("dispose"),
  });
  await started;
  source.stop();
  assert.deepEqual(calls, ["load", ["Sandbox", 9], "frame", 4n, "dispose"]);
});

test("a command during a live poll reads the next cursor, with no duplicate frame", async (t) => {
  const first = Promise.withResolvers();
  const requests = [];
  const frames = [];
  const reply = (seq) => Response.json({ seq, frame: { paused_queues: [], seq } });
  const source = createLiveClusterSource({
    fetchImpl: async (path, options) => {
      requests.push(path);
      if (options.method === "POST") return Response.json({});
      return requests.length === 1 ? first.promise : reply(10);
    },
  });
  t.after(() => source.stop());
  const started = source.start((frame) => frames.push(frame.seq));
  const step = source.step();
  const action = source.triggerAction({ kind: "power_cut" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2);
  first.resolve(reply(8));
  await Promise.all([started, action, step]);
  assert.deepEqual(frames, [8, 10]);
  assert.deepEqual(requests, ["/api/live/live/frame?since_seq=0", "/api/live/live/chaos", "/api/live/live/frame?since_seq=8"]);
});

test("late reads and command acknowledgements cannot cross a live session restart", async t => {
  const first = Promise.withResolvers();
  const action = Promise.withResolvers();
  const received = [];
  const requests = [];
  const source = createLiveClusterSource({
    fetchImpl: async (path, { method, signal }) => {
      if (method === "POST") return action.promise;
      requests.push(signal);
      if (requests.length === 1) return first.promise;
      return Response.json({ seq: 1, frame: { paused_queues: [], seq: 1 } });
    },
  });
  t.after(() => source.stop());
  const start = source.start(frame => received.push(frame.seq));
  const attempt = source.triggerAction({ kind: "power_cut" });
  source.stop();
  await source.start(frame => received.push(frame.seq));
  assert.ok(requests[0].aborted);
  first.resolve(Response.json({ seq: 7, frame: { paused_queues: [], seq: 7 } }));
  action.resolve(Response.json({}));
  await start;
  assert.equal(await attempt, null);
  assert.deepEqual(received, [1]);
  assert.equal(requests.length, 2);
});

test("inspector requests are lazy, deduplicated and cannot publish stale details", async t => {
  const pending = Promise.withResolvers();
  let reads = 0;
  const source = {
    async start() {},
    stop() {},
    async getStatecharts() {
      reads++;
      return [{ workflow_type: "order" }];
    },
    async inspectWorkflow(id) {
      if (id === "old") return pending.promise;
      return { workflow_id: id };
    },
  };
  const controller = createSimController({ initialMode: "live", createLiveSource: () => source });
  t.after(() => controller.dispose());
  await controller.start();
  assert.equal(reads, 0);
  await Promise.all([controller.loadStatecharts(), controller.loadStatecharts()]);
  await controller.loadStatecharts();
  assert.equal(reads, 1);
  await controller.inspectWorkflow("first");
  const old = controller.inspectWorkflow("old");
  assert.equal(controller.getHudSnapshot().inspectedWorkflow, null);
  await controller.inspectWorkflow("new");
  pending.reject(new Error("stale request"));
  await old;
  assert.equal(controller.getHudSnapshot().inspectedWorkflow.workflow_id, "new");
  assert.equal(controller.getHudSnapshot().error, null);
});

test("real sandbox publishes step timings and loads statecharts on demand", async t => {
  const controller = createSimController({
    createWasmSource: () => createWasmSandboxSource({
      loadBytes: () => readFile(new URL("../../../public/flatline_sim.wasm", import.meta.url)),
    }),
  });
  t.after(() => controller.dispose());
  await controller.start();
  const hud = controller.getHudSnapshot();
  assert.ok(hud.connected, hud.error);
  assert.ok(Number.isFinite(hud.lastStepMs));
  assert.deepEqual(hud.statecharts, []);
  await controller.loadStatecharts();
  assert.ok(controller.getHudSnapshot().statecharts.length > 0);
});

test("a failed sandbox stays idle until the operator requests another start", async t => {
  let attempts = 0;
  const controller = createSimController({
    createWasmSource: () => createWasmSandboxSource({
      async bridgeFactory() {
        attempts++;
        throw new Error("sandbox unavailable");
      },
    }),
    setTimeoutImpl() {
      assert.fail("failed sandbox should not tick");
    },
  });
  t.after(() => controller.dispose());
  await controller.start();
  assert.equal(controller.getHudSnapshot().error, "sandbox unavailable");
  controller.setSpeed(2);
  assert.equal(attempts, 1);
  await controller.setMode("wasm");
  assert.equal(attempts, 2);
});
