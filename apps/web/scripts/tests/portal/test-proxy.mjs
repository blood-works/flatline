import assert from "node:assert/strict";
import http from "node:http";
import {
  handleLiveProxyRequest,
  createRateLimiter,
  createQueueResumeTimers,
  MAX_RATE_LIMIT_BUCKETS,
} from "../../../src/server/liveProxy.server.ts";
import { makeFrame, runControllerAndWasmTests } from "./proxy-controller-tests.mjs";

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

    await runControllerAndWasmTests();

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
