// One private service owns one native run. Browsers only read its recent samples.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { readFrame } from "../../src/features/reliability/types.ts";
import { railwayService } from "../../src/server/deployment.server.ts";
import { current, cursor, follows, WINDOW } from "../../src/server/reliability.server.ts";
import { createProbe } from "./probe.mjs";

export function createRelay(
  now = Date.now,
  {
    coordinator,
    ready,
    identity = railwayService,
    host = process.env.FLATLINE_PROBE_HOST,
    fetchImpl = fetch,
  } = {},
) {
  const frames = [];
  const probe = identity() && createProbe(host, frames, { now, fetchImpl });
  const server = createServer((req, res) => {
    res.setHeader("cache-control", "no-store");
    if (coordinator && (req.url === "/batch" || req.url === "/identity"))
      return coordinator.transport.server.emit("request", req, res);
    if (req.method !== "GET") return res.writeHead(405, { allow: "GET" }).end();
    let url, since;
    try {
      url = new URL(req.url, "http://localhost");
      since = cursor(url);
    } catch {
      return res.writeHead(400).end();
    }
    if (ready && url.pathname === "/ready") return res.writeHead(ready() ? 200 : 503).end();
    if (url.pathname === "/deployment") {
      const service = identity();
      if (!service) return res.writeHead(404).end();
      const body = JSON.stringify({
        service,
        checks: probe?.status() ?? null,
        nodes: coordinator?.nodes(),
      });
      res.setHeader("content-length", Buffer.byteLength(body));
      res.setHeader("content-type", "application/json");
      return res.end(body);
    }
    if (url.pathname !== "/health" && url.pathname !== "/snapshot") return res.writeHead(404).end();
    if (!current(frames.at(-1), now())) return res.writeHead(503).end();
    if (url.pathname === "/health") return res.end("ok");

    // An expired or unknown cursor gets the full window. A poll between samples
    // gets one unchanged frame so it cannot be mistaken for an empty run.
    const index = frames.findIndex((frame) => frame.sampled_ms === since);
    const start = Math.min(index + 1, frames.length - 1);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ frames: frames.slice(start) }));
  });
  server.once("close", () => probe?.stop());

  function record(line) {
    const frame = readFrame(JSON.parse(line));
    const last = frames.at(-1);
    if (!current(frame, now()) || (last && !follows(last, frame))) throw new Error("Invalid ERP sample");
    if (last) {
      delete last.trace;
      delete last.products;
    }
    frames.push(frame);
    while (frames.length > WINDOW || frame.sampled_ms - frames[0].sampled_ms > 61_000) frames.shift();
    if (!last) void probe?.start();
  }

  return { server, record };
}

function run() {
  const { server, record } = createRelay();
  const worker = spawn(process.env.FLATLINE_ERP_BIN || "flatline-erp", [], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let stopping = false;
  function stop(reason) {
    if (stopping) return;
    stopping = true;
    if (reason) {
      console.error(reason);
      process.exitCode = 1;
    }
    clearTimeout(watchdog);
    server.close();
    server.closeAllConnections();
    worker.kill();
    setTimeout(() => worker.kill("SIGKILL"), 3_000).unref();
  }

  // Exit on producer failure so a service restart starts a visibly new run.
  const watchdog = setTimeout(() => stop("ERP producer stopped reporting"), 15_000);
  process.once("SIGTERM", () => stop());
  process.once("SIGINT", () => stop());
  worker.once("error", () => stop("Unable to start ERP producer"));
  worker.once("exit", () => stop("ERP producer exited"));
  const lines = createInterface({ input: worker.stdout });
  lines.on("error", () => stop("ERP producer stream failed"));
  lines.on("line", (line) => {
    if (stopping) return;
    try {
      record(line);
      watchdog.refresh();
    } catch {
      stop("ERP producer emitted an invalid sample");
    }
  });
  server.once("error", () => stop("ERP relay failed to listen"));
  server.listen(Number(process.env.PORT ?? 4336), process.env.HOST || "127.0.0.1", () => {
    console.log(`ERP relay listening on port ${server.address().port}`);
  });
}

if (import.meta.main) run();
