import { createServer, request } from "node:http";
import { railwayService } from "../src/server/deployment.server.ts";
import { createNativeNode } from "./native-node.mjs";

// No proxy route. Only a node's fixed role handlers choose the next service.
const actions = new Map([
  ["web-store", ["orders"]],
  ["marketplace", ["orders"]],
  ["trade", ["orders"]],
  ...["manchester", "rotterdam", "leipzig"].map((role) => [
    role,
    ["reserve", "reservation", "ship", "shipped", "inventory", "pay", "lookup"],
  ]),
  ["payments", ["pay", "lookup", "dispatch", "track"]],
  ["bank-api", ["pay", "lookup"]],
  ["dispatch", ["dispatch", "track"]],
  ["carrier-api", ["dispatch", "track"]],
  ["flatline-erp", ["confirm"]],
]);
// Only follow the named service links. A readiness request never emits an
// order. The callback points to the ERP that is itself waiting to start.
const links = {
  manchester: ["payments"],
  rotterdam: ["payments"],
  leipzig: ["payments"],
  payments: ["bank-api", "dispatch"],
  dispatch: ["carrier-api"],
};
const limit = 1024 * 1024;
const deadline = 1200;

function origin(env, role) {
  if (!actions.has(role)) throw Error("Unknown ERP service");
  const value = env["ORIGIN_" + role.replaceAll("-", "_").toUpperCase()];
  if (
    !value ||
    !/^http:\/\/(?:[a-z0-9-]+\.railway\.internal|127\.0\.0\.1):[1-9]\d{0,4}\/?$/.test(value)
  ) {
    throw Error("Missing or invalid private ERP origin for " + role);
  }
  return new URL(value);
}

function encode(data) {
  const body = Buffer.from(JSON.stringify(data));
  if (body.length > limit) throw Error("ERP batch too large");
  return body;
}

async function decode(message) {
  const parts = [];
  let size = 0;
  if (Number(message.headers["content-length"]) > limit) throw RangeError("Batch too large");
  for await (const part of message.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > limit) throw RangeError("Batch too large");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts, size).toString("utf8"));
}

// node:http keeps private connections alive and never follows redirects.
// One deadline covers connection setup, response headers and the entire body.
function exchange(url, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: body ? "POST" : "GET",
        signal: AbortSignal.timeout(deadline),
        headers: body ? { "content-type": "application/json", "content-length": body.length } : {},
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) throw Error("ERP service returned " + res.statusCode);
          resolve(await decode(res));
        } catch (err) {
          res.destroy();
          reject(err);
        }
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function createTransport({ role, env = process.env, onConfirm, now, seed }) {
  const allowed = actions.get(role);
  if (!allowed) throw Error("Unknown ERP role");
  let batches = 0;
  const requests = () => batches;

  async function observe(target) {
    const identity = await exchange(new URL("/identity", origin(env, target)));
    if (identity === null) return null;
    if (identity.name !== target || !Number.isSafeInteger(identity.requests) || identity.requests < 0) {
      throw Error("Unexpected ERP identity");
    }
    return identity;
  }

  async function checkLinks() {
    if (role === "dispatch") origin(env, "flatline-erp");
    await node?.ping();
    await Promise.all(
      (links[role] ?? []).map(async (target) => {
        const peer = await observe(target);
        if (env.RAILWAY_PROJECT_ID && !peer) throw Error("Missing peer identity");
      }),
    );
  }

  // An ERP cutover must wait for all ten upstream builds. Otherwise an
  // earlier container can accept reservations and disappear mid-order.
  async function ready(target) {
    const peer = await exchange(new URL("/ready", origin(env, target)));
    if (peer?.name !== target || peer.revision !== (env.RAILWAY_GIT_COMMIT_SHA ?? "local"))
      throw Error("Waiting for matching ERP revision");
  }

  async function call(target, action, items) {
    if (!actions.get(target)?.includes(action) || !Array.isArray(items))
      throw Error("Unsupported ERP batch");
    const result = await exchange(new URL("/batch", origin(env, target)), encode({ action, items }));
    const count = action === "inventory" ? 6 : action === "orders" ? items[0]?.count : items.length;
    if (!Array.isArray(result) || result.length !== count) throw Error("Incomplete ERP response");
    return result;
  }

  const node = role === "flatline-erp" ? null : createNativeNode(role, undefined, now, seed);
  const getStats = () => node?.getStats() ?? { transitions: 0, event: "" };

  // Forward only the rows that the local machine released. Preserve indexes
  // when one order in the batch is rejected, late or already completed.
  async function batch(action, items) {
    if (!node) return onConfirm(items);
    const gateway = role === "payments" || role === "dispatch";
    const release = !gateway && (action === "pay" || action === "lookup") && role !== "bank-api";
    if (!gateway && !release) return node.batch(action, items);
    const commands = await node.batch(release ? "reservation" : action, items);
    const indexes = [];
    const outgoing = items.filter((_, i) => {
      if (commands[i].status !== (release ? "ok" : action)) return false;
      indexes.push(i);
      return true;
    });
    if (!outgoing.length) return commands;
    const target = release
      ? "payments"
      : role === "dispatch"
        ? "carrier-api"
        : action === "pay" || action === "lookup"
          ? "bank-api"
          : "dispatch";
    const replies = await call(target, action, outgoing).catch(() => []);
    const receipts = outgoing.map((item, i) => ({
      ...item,
      status: replies[i]?.cents === item.cents ? replies[i].status : "unknown",
    }));
    const results = release
      ? receipts.map(({ status, cents }) => ({ status, cents }))
      : await node.batch("result", receipts);
    if (role === "dispatch") {
      const confirmed = outgoing.filter((_, i) => results[i].status === "confirm");
      if (confirmed.length) {
        const acks = await call("flatline-erp", "confirm", confirmed).catch(() => []);
        let cursor = 0;
        for (const row of results) {
          if (row.status === "confirm") row.status = acks[cursor++]?.status === "ok" ? "ok" : "lost";
        }
      }
    }
    indexes.forEach((index, i) => {
      commands[index] = results[i];
    });
    return commands;
  }

  const server = createServer({ requestTimeout: deadline }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    function reply(value) {
      const body = encode(value);
      res.writeHead(200, { "content-type": "application/json", "content-length": body.length });
      res.end(body);
    }
    if (req.method === "GET" && req.url === "/ready") {
      try {
        await checkLinks();
        return reply({ name: role, revision: env.RAILWAY_GIT_COMMIT_SHA ?? "local" });
      } catch {
        return res.writeHead(503).end();
      }
    }
    if (req.method === "GET" && (req.url === "/health" || req.url === "/identity")) {
      try {
        await node?.ping();
      } catch {
        return res.writeHead(503).end();
      }
      if (req.url === "/health") return res.end("ok");
    }
    if (req.method === "GET" && req.url === "/identity") {
      const service = railwayService();
      return reply(service && { ...service, name: role, requests: requests(), ...getStats() });
    }
    if (req.method !== "POST" || req.url !== "/batch") return res.writeHead(404).end();
    if (req.headers["content-type"] !== "application/json") return res.writeHead(415).end();
    let payload;
    try {
      payload = await decode(req);
    } catch (err) {
      // Drain without buffering. Closing during a loopback upload can turn
      // an otherwise valid 413 response into a connection reset.
      const reject = () => res.writeHead(err instanceof RangeError ? 413 : 400).end();
      if (req.readableEnded) return reject();
      req.setTimeout(deadline, () => req.destroy());
      req.on("error", () => res.destroy());
      req.once("end", reject);
      req.resume();
      return;
    }
    if (!allowed.includes(payload?.action) || !Array.isArray(payload.items))
      return res.writeHead(400).end();
    batches++;
    try {
      reply(await batch(payload.action, payload.items));
    } catch {
      res.writeHead(502).end();
    }
  });
  server.once("close", () => node?.close());
  return { server, call, requests, observe, ready, checkLinks, getStats, ping: () => node?.ping() };
}
