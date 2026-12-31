import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { createTransport } from "./erp-transport.mjs";
import { createCoordinator } from "./erp-coordinator.mjs";
import { createRelay } from "./erp-stream.mjs";

// Only the read-only listener may be assigned a public domain. Business
// events and service identities stay on the private Railway port.
export function viewer(relay) {
  return createServer((req, res) => {
    res.setHeader("cache-control", "no-store");
    if (req.method !== "GET") return res.writeHead(405, { allow: "GET" }).end();
    if (req.url === "/") {
      return res
        .writeHead(302, { location: "https://flatline-erp.up.railway.app/reliability#deployment" })
        .end();
    }
    if (req.url === "/health" || /^\/snapshot(?:\?since=\d{1,16})?$/.test(req.url)) {
      return relay.emit("request", req, res);
    }
    res.writeHead(404).end();
  });
}

async function run() {
  const role = process.env.ERP_ROLE || process.env.RAILWAY_SERVICE_NAME;
  const port = Number(process.env.PORT || 4336);
  const host = process.env.HOST || "::";
  const services = [];
  let heartbeat,
    coordinator,
    stopping = false;
  function stop(failed = false) {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    if (failed) {
      console.error("Native ERP workflow stopped", role);
      process.exitCode = 1;
    }
    for (const server of services) {
      server.close();
      server.closeAllConnections();
    }
    coordinator?.close();
  }
  process.once("SIGTERM", () => stop());
  process.once("SIGINT", () => stop());
  if (role !== "flatline-erp") {
    const transport = createTransport({ role });
    services.push(transport.server);
    await transport.ping();
    transport.server.listen(port, host);
    heartbeat = setInterval(() => transport.ping().catch(() => stop(true)), 5000);
    return;
  }
  coordinator = createCoordinator();
  let deployable = false;
  const { server, record } = createRelay(Date.now, { coordinator, ready: () => deployable });
  services.push(server);
  server.listen(port, host);
  if (process.env.ERP_VIEWER_PORT) {
    const publicServer = viewer(server);
    services.push(publicServer);
    publicServer.listen(Number(process.env.ERP_VIEWER_PORT), host);
  }
  try {
    let previous = "";
    while (!stopping) {
      const pending = await coordinator.pendingServices();
      if (!pending.length) break;
      const list = pending.join(", ");
      if (list !== previous) console.log("Waiting for private service links", list);
      previous = list;
      await delay(1500);
    }
    if (stopping) return;
    await coordinator.verifyMachine();
    deployable = true;
    // Railway switches the private address after its readiness check.
    // Do not issue an order while callbacks still go to the previous ERP.
    const cutoff = Date.now() + 120000;
    while (!stopping && !(await coordinator.transport.callbackReady().catch(() => false))) {
      if (Date.now() > cutoff) throw Error("ERP callback not routed");
      await delay(500);
    }
    if (!stopping) await coordinator.runLoop(record);
  } catch {
    stop(true);
  }
}

if (import.meta.main) await run();
