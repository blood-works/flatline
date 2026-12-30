import assert from "node:assert/strict";
import http from "node:http";
import {
  handleLiveProxyRequest,
  createRateLimiter,
  createQueueResumeTimers,
  MAX_RATE_LIMIT_BUCKETS,
} from "../src/server/liveProxy.server.ts";
import { createSimController } from "../src/engine/simController.ts";
import { createLiveClusterSource } from "../src/engine/dataSource.ts";
import { loadWasmBridge } from "../src/engine/wasmBridge.ts";

function makeFrame(source, tick, overrides = {}) {
  return {
    schema_version: 1,
    source,
    cursor_seq: tick,
    cursor_reset: false,
    scenario: "Sandbox",
    snapshot: {
      seed: 1,
      profile: "Steady",
      backend: source === "live" ? "Sqlite" : "Memory",
      tick,
      total_ticks: 1000,
      virtual_now_ns: 1_700_000_000_000_000_000 + tick * 1_000_000_000,
      total_workflows: 1,
      target_workflows: 0,
      total_transitions: tick,
      rate_limited: 0,
      payments: { submitted: 1, active: 1, completed: 0, compensated: 0, escalated: 0, rejected: 0 },
      orders: { submitted: 0, active: 0, completed: 0, compensated: 0, escalated: 0, rejected: 0 },
      docs: { submitted: 0, active: 0, completed: 0, compensated: 0, escalated: 0, rejected: 0 },
      batches: { submitted: 0, active: 0, completed: 0, compensated: 0, escalated: 0, rejected: 0 },
      bank_total: 800_000,
      bank_pending_clearing: 0,
      bank_accounts: [100_000, 100_000, 100_000, 100_000, 100_000, 100_000, 100_000, 100_000],
      stock_available: 240,
      stock_reserved: 0,
      stock_shipped: 0,
      sku_available: [40, 40, 40, 40, 40, 40],
      sku_reserved: [0, 0, 0, 0, 0, 0],
      sku_shipped: [0, 0, 0, 0, 0, 0],
      double_executions: 0,
      unknown_outcomes_pending: 0,
      unknown_outcomes_reconciled: 0,
      dlq_pending: 0,
      dlq_replayed: 0,
      disk_crashes_survived: 0,
      queue_pause_storm_active: false,
      last_event: "ok",
      tick_transitions_history: [tick],
      tick_workflows_history: [1],
      recent_events: [],
      violations: [],
    },
    pods: [],
    paused_queues: [],
    missions: [],
    events: [],
    consumer_deliveries: 0,
    return_acks: 0,
    dlq_parked_total: 0,
    ...overrides,
  };
}

function startMockUpstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method, url: req.url, body });

      if (req.url === "/live/stats" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ store_backend: "sqlite", events_ingested: 7 }));
        return;
      }
      if (req.url?.startsWith("/live/frame") && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ seq: 3, cursor_reset: false, stats: { store_backend: "sqlite" }, frame: makeFrame("live", 3) }));
        return;
      }
      if (req.url === "/live/events" && req.method === "POST") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ workflow_id: "live-pay-1", family: "payment", status_tag: "Debiting" }));
        return;
      }
      if (req.url?.match(/^\/admin\/v1\/queues\/[^/]+\/(pause|resume)$/) && req.method === "POST") {
        const paused = req.url.endsWith("/pause");
        const q = decodeURIComponent(req.url.split("/")[4]);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ queue: q, paused }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        seen,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function getClosedPortUrl() {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(`http://127.0.0.1:${addr.port}`));
    });
  });
}

async function runTests() {
  const upstream = await startMockUpstream();
  const queueTimers = createQueueResumeTimers();

  try {
    // 1. Path traversal rejected with 400
    for (const segs of [
      ["..", "etc", "passwd"],
      ["admin%2f..%2fsecret"],
      ["admin", "v1", "workflows", "foo\\bar"],
      ["admin", "%2e%2e", "secret"],
      ["live", "stats%252f.."],
    ]) {
      const req = new Request("http://localhost:3000/api/live/bad", { method: "GET" });
      const res = await handleLiveProxyRequest(req, segs, {
        upstreamUrl: upstream.url,
        rateLimiter: createRateLimiter(),
        queueTimers,
      });
      assert.equal(res.status, 400, `expected 400 for traversal segments ${JSON.stringify(segs)}`);
    }
    console.log("PASS 1: path traversal rejected with 400");

    // 2. Disallowed routes & methods rejected with 403
    for (const [method, segs] of [
      ["GET", ["internal", "debug"]],
      ["POST", ["metrics"]],
      ["POST", ["live", "callbacks"]],
      ["DELETE", ["admin", "v1", "workflows", "wf-1"]],
      ["PUT", ["live", "events"]],
      ["GET", ["admin", "v1", "intents", "replay"]],
    ]) {
      const req = new Request(`http://localhost:3000/api/live/${segs.join("/")}`, { method });
      const res = await handleLiveProxyRequest(req, segs, {
        upstreamUrl: upstream.url,
        rateLimiter: createRateLimiter(),
        queueTimers,
      });
      assert.equal(res.status, 403, `expected 403 for ${method} /${segs.join("/")}`);
    }
    console.log("PASS 2: disallowed routes and methods rejected with 403");

    // 3. POST bodies > 64 KiB rejected with 413 (both Content-Length and streamed)
    {
      const bigBody = JSON.stringify({ family: "payment", emitter_label: "x".repeat(65 * 1024) });
      const reqWithLen = new Request("http://localhost:3000/api/live/live/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(bigBody)),
        },
        body: bigBody,
      });
      const res1 = await handleLiveProxyRequest(reqWithLen, ["live", "events"], {
        upstreamUrl: upstream.url,
        rateLimiter: createRateLimiter(),
        queueTimers,
      });
      assert.equal(res1.status, 413, "expected 413 for oversized Content-Length POST");

      const encoder = new TextEncoder();
      const chunk = encoder.encode("x".repeat(20 * 1024));
      const stream = new ReadableStream({
        start(ctrl) {
          for (let i = 0; i < 4; i += 1) ctrl.enqueue(chunk);
          ctrl.close();
        },
      });
      const reqStreamed = new Request("http://localhost:3000/api/live/live/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      });
      const res2 = await handleLiveProxyRequest(reqStreamed, ["live", "events"], {
        upstreamUrl: upstream.url,
        rateLimiter: createRateLimiter(),
        queueTimers,
      });
      assert.equal(res2.status, 413, "expected 413 for oversized streamed POST without Content-Length");
    }
    console.log("PASS 3: POST bodies > 64 KiB rejected with 413");

    // 4. Sliding-window rate limit (> 20 writes/min from same IP -> 429)
    {
      const limiter = createRateLimiter();
      let now = 1_000_000;
      for (let i = 0; i < 20; i += 1) {
        const req = new Request("http://localhost:3000/api/live/live/events", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-real-ip": "198.51.100.7",
          },
          body: JSON.stringify({ family: "payment" }),
        });
        const res = await handleLiveProxyRequest(req, ["live", "events"], {
          upstreamUrl: upstream.url,
          rateLimiter: limiter,
          queueTimers,
          nowMs: () => now,
        });
        assert.equal(res.status, 201, `write ${i + 1} should succeed`);
      }

      const blockedReq = new Request("http://localhost:3000/api/live/live/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.7",
        },
        body: JSON.stringify({ family: "payment" }),
      });
      const blockedRes = await handleLiveProxyRequest(blockedReq, ["live", "events"], {
        upstreamUrl: upstream.url,
        rateLimiter: limiter,
        queueTimers,
        nowMs: () => now,
      });
      assert.equal(blockedRes.status, 429, "21st write in 60s window must return 429");

      // Different IP still allowed
      const otherIpReq = new Request("http://localhost:3000/api/live/live/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.8",
        },
        body: JSON.stringify({ family: "payment" }),
      });
      const otherRes = await handleLiveProxyRequest(otherIpReq, ["live", "events"], {
        upstreamUrl: upstream.url,
        rateLimiter: limiter,
        queueTimers,
        nowMs: () => now,
      });
      assert.equal(otherRes.status, 201, "separate IP must not share quota");

      // After 61s sliding window expires, original IP can write again
      now += 61_000;
      const recoveredReq = new Request("http://localhost:3000/api/live/live/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.7",
        },
        body: JSON.stringify({ family: "payment" }),
      });
      const recoveredRes = await handleLiveProxyRequest(recoveredReq, ["live", "events"], {
        upstreamUrl: upstream.url,
        rateLimiter: limiter,
        queueTimers,
        nowMs: () => now,
      });
      assert.equal(recoveredRes.status, 201, "write after window expiry should succeed");
    }
    console.log("PASS 4: per-IP 20/min sliding-window write rate limiter returns 429");

    // 5. Unreachable upstream returns clean 503 JSON { backend_available: false }
    {
      const deadUrl = await getClosedPortUrl();
      const req = new Request("http://localhost:3000/api/live/live/stats", { method: "GET" });
      const res = await handleLiveProxyRequest(req, ["live", "stats"], {
        upstreamUrl: deadUrl,
        timeoutMs: 1_000,
        rateLimiter: createRateLimiter(),
        queueTimers,
      });
      assert.equal(res.status, 503, "unreachable upstream must return 503");
      const json = await res.json();
      assert.equal(json.backend_available, false);
      assert.equal(json.reason, "hub_unreachable");
    }
    console.log("PASS 5: unreachable upstream returns 503 { backend_available: false }");

    // 6. Valid GET/POST routes proxy cleanly + queue pause auto-resume fires
    {
      upstream.seen.length = 0;
      const statsRes = await handleLiveProxyRequest(
        new Request("http://localhost:3000/api/live/live/stats", { method: "GET" }),
        ["live", "stats"],
        { upstreamUrl: upstream.url, rateLimiter: createRateLimiter(), queueTimers },
      );
      assert.equal(statsRes.status, 200);
      assert.equal((await statsRes.json()).events_ingested, 7);

      const frameRes = await handleLiveProxyRequest(
        new Request("http://localhost:3000/api/live/live/frame?since_seq=0", { method: "GET" }),
        ["live", "frame"],
        { upstreamUrl: upstream.url, rateLimiter: createRateLimiter(), queueTimers },
      );
      assert.equal(frameRes.status, 200);
      const frameJson = await frameRes.json();
      assert.equal(frameJson.seq, 3);
      assert.equal(frameJson.frame.source, "live");

      const postRes = await handleLiveProxyRequest(
        new Request("http://localhost:3000/api/live/live/events", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ family: "payment", emitter_label: "proxy-test" }),
        }),
        ["live", "events"],
        { upstreamUrl: upstream.url, rateLimiter: createRateLimiter(), queueTimers },
      );
      assert.equal(postRes.status, 201);
      assert.equal((await postRes.json()).workflow_id, "live-pay-1");

      // Verify auto-resume fires after configured delay when queue is paused
      const pauseRes = await handleLiveProxyRequest(
        new Request("http://localhost:3000/api/live/admin/v1/queues/sim.payments/pause", { method: "POST" }),
        ["admin", "v1", "queues", "sim.payments", "pause"],
        {
          upstreamUrl: upstream.url,
          rateLimiter: createRateLimiter(),
          queueTimers,
          queueAutoResumeMs: 60,
        },
      );
      assert.equal(pauseRes.status, 200);
      await new Promise((r) => setTimeout(r, 120));
      assert.ok(
        upstream.seen.some((s) => s.method === "POST" && s.url === "/admin/v1/queues/sim.payments/resume"),
        "expected queue auto-resume POST to upstream",
      );
    }
    console.log("PASS 6: valid GET/POST proxy + queue auto-resume verified");

    // 7. SimController rapid live <-> wasm switching: stops old before starting next, immediate flush, zero leaked timers
    {
      const lifecycle = [];
      let activeTimers = 0;
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const tracked = new Set();

      const fakeSetTimeout = (fn, ms) => {
        const id = origSetTimeout(() => {
          tracked.delete(id);
          activeTimers = tracked.size;
          fn();
        }, ms);
        tracked.add(id);
        activeTimers = tracked.size;
        return id;
      };
      const fakeClearTimeout = (id) => {
        if (tracked.delete(id)) {
          activeTimers = tracked.size;
        }
        origClearTimeout(id);
      };

      const makeMockSource = (mode) => {
        let running = false;
        let tick = 0;
        let onFrameCb = null;
        const src = {
          mode,
          async start(onFrame) {
            lifecycle.push(`start:${mode}`);
            running = true;
            onFrameCb = onFrame;
            tick = 1;
            onFrame(makeFrame(mode, tick));
          },
          stop() {
            if (running) {
              running = false;
            }
            onFrameCb = null;
            lifecycle.push(`stop:${mode}`);
          },
          async step() {
            if (!running) return null;
            tick += 1;
            const frame = makeFrame(mode, tick);
            onFrameCb?.(frame);
            return frame;
          },
          async setScenario() {
            tick = 0;
            const frame = makeFrame(mode, 0);
            onFrameCb?.(frame);
            return frame;
          },
          async triggerAction(action) {
            const frame =
              action.kind === "crash_pod"
                ? makeFrame(mode, tick, {
                    events: [
                      { PodCrashed: { seq: 1, tick, pod_idx: action.podIdx, queue: "sim.payments", workflow_id: "wf-1", activity: "pay", after_effect: true } },
                      { UnknownShieldRaised: { seq: 2, tick, workflow_id: "wf-1", idempotency_key: "k1", activity: "pay" } },
                    ],
                  })
                : makeFrame(mode, tick);
            onFrameCb?.(frame);
            return frame;
          },
          async inspectWorkflow(id) {
            return { workflow_id: id, workflow_type: "sim.payment.saga", status_tag: "Debiting", revision: 1, state_json: "{}", audits: [], intents: [] };
          },
          async getStatecharts() {
            return [];
          },
        };
        return src;
      };

      const hudSnapshots = [];
      const controller = createSimController({
        initialMode: "wasm",
        createWasmSource: () => makeMockSource("wasm"),
        createLiveSource: () => makeMockSource("live"),
        setTimeoutImpl: fakeSetTimeout,
        clearTimeoutImpl: fakeClearTimeout,
        hudThrottleMs: 1_000, // Large throttle proves mode switch & actions flush immediately
      });
      const unsub = controller.subscribeHud(() => {
        hudSnapshots.push(controller.getHudSnapshot());
      });

      await controller.start();
      assert.equal(controller.getHudSnapshot().mode, "wasm");
      await controller.setMode("live");
      await controller.setMode("wasm");
      await controller.setMode("live");

      // Verify every new start is preceded by stopping the previous source
      const transitions = lifecycle.filter((e) => e.startsWith("start:") || e.startsWith("stop:"));
      assert.deepEqual(transitions, [
        "start:wasm",
        "stop:wasm",
        "start:live",
        "stop:live",
        "start:wasm",
        "stop:wasm",
        "start:live",
      ]);

      // Verify immediate HUD flush on mode switches despite 1000ms throttle
      const modesSeen = hudSnapshots.map((s) => s.mode);
      assert.ok(modesSeen.includes("live") && modesSeen.includes("wasm"), "HUD must flush immediately on mode change");

      // Trigger action and confirm challenge progression + immediate flush
      await controller.triggerAction({ kind: "crash_pod", podIdx: 0 });
      assert.equal(controller.getHudSnapshot().challenge.crashed, true);
      assert.equal(controller.getHudSnapshot().challenge.shielded, true);

      // Verify zero leaked timers on dispose
      controller.dispose();
      unsub();
      assert.equal(activeTimers, 0, `expected 0 leaked timers after dispose(), got ${activeTimers}`);
    }
    console.log("PASS 7: SimController rapid live <-> wasm switching & zero leaked timers");

    // 8. Regression: single applyFrame delivery on setScenario/triggerAction + live cursor_reset preserved
    {
      const rawCalls = [];
      let cbRef = null;
      const dualEmitSource = {
        mode: "wasm",
        async start(onFrame) {
          cbRef = onFrame;
          const f = makeFrame("wasm", 1, {
            events: [{ MissionSpawned: { seq: 1, tick: 1, workflow_id: "wf-init", family: "sim.payment.saga", label: "init" } }],
          });
          onFrame(f, { connected: true, backendAvailable: true, error: null, liveStats: null });
        },
        stop() {
          cbRef = null;
        },
        async step() {
          return null;
        },
        async setScenario() {
          const f = makeFrame("wasm", 2, {
            events: [{ MissionSpawned: { seq: 2, tick: 2, workflow_id: "wf-scen", family: "sim.payment.saga", label: "scen" } }],
          });
          cbRef?.(f, { connected: true, backendAvailable: true, error: null, liveStats: null });
          return f;
        },
        async triggerAction() {
          const f = makeFrame("wasm", 3, {
            events: [{ PodCrashed: { seq: 3, tick: 3, pod_idx: 0, queue: "sim.payments", workflow_id: "wf-scen", activity: "pay", after_effect: true } }],
          });
          cbRef?.(f, { connected: true, backendAvailable: true, error: null, liveStats: null });
          return f;
        },
        async inspectWorkflow() {
          return null;
        },
        async getStatecharts() {
          return [];
        },
      };

      const controller = createSimController({
        initialMode: "wasm",
        createWasmSource: () => dualEmitSource,
        createLiveSource: () => dualEmitSource,
        hudThrottleMs: 1_000,
      });
      const unsubRaw = controller.subscribeRawFrame((frame, events) => {
        rawCalls.push({ tick: frame.snapshot.tick, count: events.length });
      });

      await controller.start();
      rawCalls.length = 0;

      await controller.setScenario("Sandbox", 9);
      assert.equal(rawCalls.length, 1, `expected setScenario to fire raw frame once, got ${rawCalls.length}`);
      assert.equal(controller.getHudSnapshot().recentVisualEvents.length, 1, "expected no duplicate events after setScenario");

      rawCalls.length = 0;
      await controller.triggerAction({ kind: "crash_pod", podIdx: 0 });
      assert.equal(rawCalls.length, 1, `expected triggerAction to fire raw frame once, got ${rawCalls.length}`);
      assert.equal(controller.getHudSnapshot().recentVisualEvents.length, 2, "expected exactly 2 unique events after setScenario + triggerAction");

      unsubRaw();
      controller.dispose();

      // Also verify LiveClusterSource preserves cursor_reset on both callback and returned frame
      const liveFrames = [];
      const liveSrc = createLiveClusterSource({
        apiBase: "http://mock.local/api/live",
        pollIntervalMs: 60_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              seq: 5,
              cursor_reset: true,
              stats: { store_backend: "sqlite" },
              frame: makeFrame("live", 5, { cursor_reset: false }),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      });
      await liveSrc.start((frame) => liveFrames.push(frame));
      const stepped = await liveSrc.step();
      liveSrc.stop();
      assert.equal(liveFrames[0].cursor_reset, true, "onFrame must receive merged cursor_reset: true");
      assert.equal(stepped?.cursor_reset, true, "returned frame must also preserve merged cursor_reset: true");
    }
    console.log("PASS 8: single applyFrame delivery & live cursor_reset preserved");

    // 9. Regression: withHostUtf8 must NOT call blood_free after a WASM trap
    {
      // Tiny hand-assembled WASM module exporting required ABI symbols where sim_action traps (`unreachable`).
      // Build using WAT->WASM? No external tool needed — assemble valid bytes directly.
      const encodeUleb = (n) => {
        const out = [];
        let v = n >>> 0;
        do {
          let b = v & 0x7f;
          v >>>= 7;
          if (v !== 0) b |= 0x80;
          out.push(b);
        } while (v !== 0);
        return out;
      };
      const strBytes = (s) => [...encodeUleb(s.length), ...Array.from(s, (c) => c.charCodeAt(0))];
      const section = (id, payload) => [id, ...encodeUleb(payload.length), ...payload];
      const vec = (items) => [...encodeUleb(items.length), ...items.flat()];

      const I32 = 0x7f;
      const I64 = 0x7e;
      const typeSig = (params, results) => [0x60, ...vec(params.map((p) => [p])), ...vec(results.map((r) => [r]))];

      const types = vec([
        typeSig([I32, I32], [I32]),               // 0: blood_alloc(i32, i32) -> i32
        typeSig([I32, I32], []),                  // 1: blood_free / sim_free_buf(i32, i32)
        typeSig([], [I32]),                       // 2: sim_abi_version() -> i32
        typeSig([I32, I32, I32], [I64]),          // 3: sim_create(i32, i32, i32) -> i64
        typeSig([I32, I32], [I64]),               // 4: sim_create_custom(i32, i32) -> i64
        typeSig([I64], []),                       // 5: sim_destroy(i64)
        typeSig([I64, I32], [I64]),               // 6: sim_step(i64, i32) -> i64
        typeSig([I64, I32, I32, I32, I32], [I64]),// 7: sim_action(...) -> i64
        typeSig([I64, I32, I32], [I64]),          // 8: sim_inspect(...) -> i64
        typeSig([], [I64]),                       // 9: sim_statecharts / sim_last_error -> i64
      ]);
      const funcs = vec([[0], [1], [2], [3], [4], [5], [6], [7], [8], [9], [9], [1]]);
      const memories = vec([[0x00, 0x01]]); // min 1 page
      const globals = vec([[I32, 0x01, 0x41, 0x00, 0x0b]]); // (mut i32) free_calls = 0
      const exportItems = [
        ["memory", 0x02, 0],
        ["free_calls", 0x03, 0],
        ["blood_alloc", 0x00, 0],
        ["blood_free", 0x00, 1],
        ["sim_abi_version", 0x00, 2],
        ["sim_create", 0x00, 3],
        ["sim_create_custom", 0x00, 4],
        ["sim_destroy", 0x00, 5],
        ["sim_step", 0x00, 6],
        ["sim_action", 0x00, 7],
        ["sim_inspect", 0x00, 8],
        ["sim_statecharts", 0x00, 9],
        ["sim_last_error", 0x00, 10],
        ["sim_free_buf", 0x00, 11],
      ].map(([name, kind, idx]) => [...strBytes(name), kind, ...encodeUleb(idx)]);
      const exportsSec = vec(exportItems);
      const body = (codeBytes) => [...encodeUleb(codeBytes.length), ...codeBytes];
      const codes = vec([
        body([0x00, 0x41, 0x10, 0x0b]),                               // 0 blood_alloc -> 16
        body([0x00, 0x23, 0x00, 0x41, 0x01, 0x6a, 0x24, 0x00, 0x0b]), // 1 blood_free -> free_calls += 1
        body([0x00, 0x41, 0x01, 0x0b]),                               // 2 sim_abi_version -> 1
        body([0x00, 0x42, 0x01, 0x0b]),                               // 3 sim_create -> 1n
        body([0x00, 0x42, 0x00, 0x0b]),                               // 4 sim_create_custom -> 0n
        body([0x00, 0x0b]),                                           // 5 sim_destroy
        body([0x00, 0x42, 0x00, 0x0b]),                               // 6 sim_step -> 0n
        body([0x00, 0x00, 0x0b]),                                     // 7 sim_action -> unreachable (TRAP!)
        body([0x00, 0x42, 0x00, 0x0b]),                               // 8 sim_inspect -> 0n
        body([0x00, 0x42, 0x00, 0x0b]),                               // 9 sim_statecharts -> 0n
        body([0x00, 0x42, 0x00, 0x0b]),                               // 10 sim_last_error -> 0n
        body([0x00, 0x0b]),                                           // 11 sim_free_buf
      ]);
      const wasmBytes = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...section(1, types),
        ...section(3, funcs),
        ...section(5, memories),
        ...section(6, globals),
        ...section(7, exportsSec),
        ...section(10, codes),
      ]);

      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      const origInstantiate = WebAssembly.instantiate;
      let capturedFreeCalls = -1;
      WebAssembly.instantiate = async () => ({ instance, module: {} });
      try {
        const bridge = await loadWasmBridge({ loadBytes: async () => wasmBytes });
        assert.throws(
          () => bridge.action(1n, "toggle_queue", 0, "sim.payments"),
          (err) => err && err.code === "TRAP",
        );
        capturedFreeCalls = instance.exports.free_calls.value;
        bridge.dispose();
      } finally {
        WebAssembly.instantiate = origInstantiate;
      }
      assert.equal(capturedFreeCalls, 0, `expected blood_free NOT to run on trapped instance, got ${capturedFreeCalls}`);
    }
    console.log("PASS 9: withHostUtf8 skips blood_free when WASM traps");

    // 10. Rate-limiter header precedence (x-forwarded-for over x-real-ip) and hard FIFO bucket cap
    {
      const limiter = createRateLimiter();
      const now = 5_000_000;
      for (let i = 0; i < 20; i += 1) {
        const req = new Request("http://localhost:3000/api/live/live/events", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.10, 10.0.0.1",
            "x-real-ip": `198.51.100.${i}`, // spoofed rotating header must be ignored
          },
          body: JSON.stringify({ family: "payment" }),
        });
        const res = await handleLiveProxyRequest(req, ["live", "events"], {
          upstreamUrl: upstream.url,
          rateLimiter: limiter,
          queueTimers,
          nowMs: () => now,
        });
        assert.equal(res.status, 201, `write ${i + 1} for same x-forwarded-for should succeed`);
      }
      const blocked = await handleLiveProxyRequest(
        new Request("http://localhost:3000/api/live/live/events", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.10, 10.0.0.1",
            "x-real-ip": "198.51.100.250",
          },
          body: JSON.stringify({ family: "payment" }),
        }),
        ["live", "events"],
        { upstreamUrl: upstream.url, rateLimiter: limiter, queueTimers, nowMs: () => now },
      );
      assert.equal(blocked.status, 429, "x-forwarded-for must take precedence over spoofed x-real-ip");

      // Hard FIFO cap at MAX_RATE_LIMIT_BUCKETS (4096):
      assert.equal(MAX_RATE_LIMIT_BUCKETS, 4096);
      const capLimiter = createRateLimiter();
      // Exhaust ip-0 so it would be blocked if not evicted.
      for (let j = 0; j < 20; j += 1) {
        assert.equal(capLimiter.check("ip-0", now).allowed, true);
      }
      assert.equal(capLimiter.check("ip-0", now).allowed, false);
      // Fill 4096 distinct new IPs within the same active window, evicting ip-0 via FIFO.
      for (let k = 1; k <= MAX_RATE_LIMIT_BUCKETS; k += 1) {
        assert.equal(capLimiter.check(`ip-${k}`, now).allowed, true);
      }
      assert.equal(capLimiter.check("ip-0", now).allowed, true, "oldest bucket must be FIFO-evicted past 4096 cap");
    }
    console.log("PASS 10: x-forwarded-for precedence & 4096 FIFO rate-limit bucket cap");
  } finally {
    queueTimers.disposeAll();
    await upstream.close();
  }
}

runTests().catch((err) => {
  console.error("FAIL proxy/controller tests:", err);
  process.exit(1);
});
