import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const sources = ["web-store", "marketplace", "trade"];
const sites = ["manchester", "rotterdam", "leipzig"];
const roles = [...sources, ...sites, "payments", "dispatch", "bank-api", "carrier-api"];
const unsigned = (n) => Number.isSafeInteger(n) && n >= 0;

// Discard extraneous fields at the host boundary. Invalid JSON types must
// never kill a long-lived process or clear its receipt window.
function requestItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("Invalid request");
  const row = {};
  for (const key of ["run", "id", "sku", "quantity", "cents", "count"]) {
    if (item[key] === undefined) continue;
    if (!unsigned(item[key])) throw Error("Invalid integer");
    row[key] = item[key];
  }
  for (const key of ["primary", "down"]) {
    if (item[key] === undefined) continue;
    if (typeof item[key] !== "boolean") throw Error("Invalid flag");
    row[key] = item[key];
  }
  for (const key of ["preferred", "status"]) {
    if (item[key] === undefined) continue;
    if (typeof item[key] !== "string" || !/^[a-z-]{0,32}$/.test(item[key])) throw Error("Invalid label");
    row[key] = item[key];
  }
  return row;
}

function project(role, action, rows) {
  if (sources.includes(role))
    return rows.map(({ sku, quantity, preferred }) => ({ sku, quantity, preferred }));
  if (action === "inventory")
    return rows.map(({ inbound, available, reserved, shipped, orders, rerouted }) => ({
      inbound,
      available,
      reserved,
      shipped,
      orders,
      rerouted,
    }));
  if (sites.includes(role)) return rows.map(({ status }) => ({ status }));
  return rows.map(({ status, cents }) => ({ status, cents }));
}

// Requests from concurrent HTTP handlers share one ordered stream. Never
// replay a batch after a lost ack or silently replace the in-memory ledger.
export function createNativeNode(
  role,
  executable = process.env.FLATLINE_NODE_BIN || "flatline-node",
  now = Date.now,
  seed = Math.floor(Math.random() * 4294967296),
) {
  if (!roles.includes(role) || !unsigned(seed)) throw Error("Invalid node configuration");
  const child = spawn(executable, [], { stdio: ["pipe", "pipe", "inherit"] });
  const replies = createInterface({ input: child.stdout });
  let seq = 0,
    tail = Promise.resolve(),
    pending,
    failure;
  const partner = role === "bank-api" || role === "carrier-api";
  const stats = { transitions: 0, event: "" };
  if (partner) Object.assign(stats, { partnerReceived: 0, partnerReplied: 0 });

  function stop(error) {
    if (failure) return;
    failure = error;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = undefined;
    }
    replies.close();
    child.stdin.destroy();
    child.kill();
  }
  child.on("error", stop);
  child.stdin.on("error", stop);
  replies.on("error", stop);
  child.once("exit", () => stop(Error("Native node exited")));
  replies.once("close", () => stop(Error("Native node stream closed")));
  replies.on("line", (line) => {
    try {
      const {
        seq: id,
        transitions,
        event,
        results,
        partner_received: partnerReceived,
        partner_replied: partnerReplied,
      } = JSON.parse(line);
      if (
        !pending ||
        seq !== id ||
        !unsigned(transitions) ||
        transitions < stats.transitions ||
        typeof event !== "string" ||
        !Array.isArray(results)
      )
        throw Error("Invalid node response");
      if (partner) {
        if (
          !unsigned(partnerReceived) ||
          !unsigned(partnerReplied) ||
          partnerReceived - stats.partnerReceived !== results.length ||
          partnerReplied < stats.partnerReplied ||
          partnerReplied - stats.partnerReplied > results.length
        )
          throw Error("Invalid partner counters");
        Object.assign(stats, { partnerReceived, partnerReplied });
      }
      Object.assign(stats, { transitions, event });
      if (results.length !== pending.count) pending.reject(Error("Rejected node batch"));
      else pending.resolve(project(role, pending.action, results));
      clearTimeout(pending.timer);
      pending = undefined;
    } catch (error) {
      stop(error);
    }
  });

  function send(action, items) {
    if (failure) throw failure;
    if (
      typeof action !== "string" ||
      !/^[a-z_-]{1,32}$/.test(action) ||
      !Array.isArray(items) ||
      items.length > 8192
    )
      throw Error("Invalid node batch");
    const rows = Array.from(items, requestItem);
    let count = action === "inventory" ? 6 : rows.length;
    if (action === "ping") {
      if (count) throw Error("Invalid ping");
    } else if (sources.includes(role)) {
      count = rows[0]?.count;
      if (action !== "orders" || rows.length !== 1 || !unsigned(count) || count > 10000)
        throw Error("Invalid source request");
    }
    const timestamp = now();
    if (!unsigned(timestamp)) throw Error("Invalid timestamp");
    const line = JSON.stringify({ seq: seq + 1, role, action, items: rows, now: timestamp, seed }) + "\n";
    if (Buffer.byteLength(line) > 1048576) throw Error("Node batch too large");
    seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(Error("Native node timed out")), 5000);
      pending = { action, count, resolve, reject, timer };
      child.stdin.write(line);
    });
  }

  function batch(action, items) {
    const result = tail.then(() => send(action, items));
    tail = result.catch(() => {});
    return result;
  }

  return {
    batch,
    ping: () => batch("ping", []),
    getStats: () => ({ ...stats }),
    close: () => stop(Error("Native node closed")),
  };
}
