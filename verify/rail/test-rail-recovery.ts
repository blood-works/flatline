#!/usr/bin/env bun
/**
 * Exercise the real Blood service binary over loopback with isolated SQLite files.
 *
 * Run bun verify/rail/test-rail-recovery.ts /path/to/flatline-rail. No Railway project,
 * network credentials, existing database or JavaScript process is needed.
 */
import {
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical } from "../trials/trial-history.ts";
import { check, closeServer, reserveLoopbackPort } from "./test-rail-auditor.ts";

export const SOURCES = ["web-store", "marketplace", "trade"] as const;
export const WAREHOUSES = ["manchester", "rotterdam", "leipzig"] as const;
export const ERP = "flatline-erp";
export const ROLES = [
  ...SOURCES,
  ERP,
  ...WAREHOUSES,
  "payments",
  "bank-api",
  "dispatch",
  "carrier-api",
] as const;
export const CAPACITY = 50_000;
export const PRICES = [1295, 849, 1750, 495, 4599, 7995] as const;

export function verify(ledgers: Record<string, Record<string, any>>, limit: number): void {
  const total = limit * SOURCES.length;
  const erp = ledgers[ERP]!;
  for (const key of ["received", "authorised", "completed"] as const) {
    check(erp[key] === total, [key, erp[key]]);
  }
  for (const key of ["web", "marketplace", "trade"] as const) {
    check(erp[key] === limit, [key, erp[key]]);
  }
  check(erp.recovered > 0, "No recovered orders");
  const warehouseTotal = WAREHOUSES.reduce((sum, w) => sum + Number(erp[w]), 0);
  check(warehouseTotal === total, "Warehouse allocation mismatch");

  // Each lane is sequential and fenced. Match the durable producer and
  // consumer high-water marks, including both reservation and shipment.
  const sent: Record<string, number> = {};
  const received: Record<string, number> = {};
  const sourceSet = new Set<string>(SOURCES);
  const warehouseSet = new Set<string>(WAREHOUSES);

  for (const [role, ledger] of Object.entries(ledgers)) {
    const domain = ledger.d;
    const isEmpty = (v: unknown): boolean =>
      !v ||
      (Array.isArray(v) && v.length === 0) ||
      (typeof v === "object" && Object.keys(v as Record<string, unknown>).length === 0);
    check(
      ledger.role === role &&
        isEmpty(ledger.outbox) &&
        isEmpty(domain.open),
      role,
    );
    const count = sourceSet.has(role)
      ? limit
      : warehouseSet.has(role)
        ? Number(erp[role])
        : total;
    const binOrders = (domain.bins as Array<{ orders: number }>).reduce(
      (sum, b) => sum + b.orders,
      0,
    );
    check(binOrders === count, [role, domain.bins]);
    if (sourceSet.has(role)) {
      check(domain.generated === limit, [role, domain.generated]);
    }
    // ERP consumes orders and confirmations. Each warehouse consumes
    // reservations and shipments. Both gateways emit two commands per order.
    const ingress = warehouseSet.has(role) || role === ERP ? 2 * count : count;
    const egress = role === "payments" || role === "dispatch" ? 2 * count : ingress;
    const transitions = count * (role === ERP ? 3 : role.endsWith("-api") ? 1 : 2);
    check(ledger.ingress === ingress, [role, "ingress", ledger.ingress, ingress]);
    check(ledger.egress === egress, [role, "egress", ledger.egress, egress]);
    check(domain.transitions === transitions, [role, "transitions", domain.transitions, transitions]);
    // The first delivery on each lane commits before its response fails.
    // A blind retry could otherwise return accepted without reconciliation.
    if (ledger.lanes && ledger.lanes.length > 0) {
      check(ledger.reconciled > 0, [role, "first delivery was never reconciled"]);
    }
    for (const lane of ledger.lanes) {
      sent[`${role}->${lane.target}`] = lane.last;
    }
    for (const packet of ledger.seen) {
      received[`${packet.origin}->${role}`] = packet.seq;
    }
  }
  check(
    canonical(sent) === canonical(received) && Object.keys(sent).length === 13,
    [sent, received],
  );

  // Compare per-product counts at every stage, and independently price the
  // units actually shipped to check the bank's committed effect.
  let cents = 0;
  for (let sku = 0; sku < PRICES.length; sku++) {
    const price = PRICES[sku]!;
    const orders = (role: string): number => ledgers[role]!.d.bins[sku].orders;
    const expected = SOURCES.reduce((sum, role) => sum + orders(role), 0);
    check(
      WAREHOUSES.reduce((sum, w) => sum + orders(w), 0) === expected,
      ["warehouse SKU", sku],
    );
    for (const role of [ERP, "payments", "bank-api", "dispatch", "carrier-api"] as const) {
      check(orders(role) === expected, [role, sku, orders(role), expected]);
    }
    for (const warehouse of WAREHOUSES) {
      const stock = ledgers[warehouse]!.d.bins[sku];
      check(stock.reserved === 0, [warehouse, sku, stock]);
      check(stock.available + stock.shipped === stock.inbound, [warehouse, sku, stock]);
      cents += price * stock.shipped;
    }
  }
  check(ledgers["bank-api"]!.d.authorised_cents === cents, ["authorised cents", cents]);
  const deliveries = Object.values(sent).reduce((a, b) => a + b, 0);
  console.log(`${total} completed, ${cents} cents authorised, ${deliveries} deliveries verified`);
}

export async function exercise(
  binary: string,
  directory: string,
  backlog: boolean,
): Promise<void> {
  const limit = backlog ? 17_000 : 1000;
  const total = limit * SOURCES.length;
  const started = performance.now();

  const servers = new Map<string, Server>();
  const ports = new Map<string, number>();
  const processes = new Map<string, ReturnType<typeof Bun.spawn>>();

  const stopAll = async () => {
    for (const proc of processes.values()) {
      try {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // Ignore already dead.
      }
    }
    await Promise.all(
      [...processes.values()].map((proc) => Promise.race([proc.exited, Bun.sleep(5_000)])),
    );
    processes.clear();
    for (const srv of servers.values()) {
      await closeServer(srv);
    }
    servers.clear();
  };

  try {
    // Reserve all ports together so a later service cannot reuse one.
    for (const name of [...ROLES, "viewer"]) {
      const { server, port } = await reserveLoopbackPort();
      servers.set(name, server);
      ports.set(name, port);
    }

    const baseEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      FLATLINE_INTERVAL_MS: backlog ? "1" : "80",
      FLATLINE_LIMIT: String(limit),
    };
    for (const r of ROLES) {
      baseEnv[`ORIGIN_${r.toUpperCase().replace(/-/g, "_")}`] = `http://127.0.0.1:${ports.get(r)!}`;
    }

    const start = async (role: string) => {
      await closeServer(servers.get(role));
      servers.delete(role);
      const settings: Record<string, string> = {
        ...baseEnv,
        ERP_ROLE: role,
        PORT: String(ports.get(role)!),
        FLATLINE_DB: join(directory, `${role}.db`),
      };
      if (role === ERP) {
        await closeServer(servers.get("viewer"));
        servers.delete("viewer");
        settings.ERP_VIEWER_PORT = String(ports.get("viewer")!);
      }
      const fd = openSync(join(directory, `${role}.log`), "a");
      try {
        processes.set(
          role,
          Bun.spawn([binary], { cwd: directory, env: settings, stdout: fd, stderr: fd }),
        );
      } finally {
        closeSync(fd);
      }
    };

    const api = async (
      role: string,
      path: string,
      status = 200,
      packet?: unknown,
    ): Promise<any> => {
      const init: RequestInit = {
        method: packet === undefined ? "GET" : "POST",
        headers: packet === undefined
          ? { Connection: "close" }
          : { "Content-Type": "application/json", Connection: "close" },
        signal: AbortSignal.timeout(2_000),
      };
      if (packet !== undefined) {
        init.body = JSON.stringify(packet);
      }
      const res = await fetch(`http://127.0.0.1:${ports.get(role)!}${path}`, init);
      const data = await res.text();
      check(res.status === status, [role, path, res.status, data.slice(0, 240)]);
      return path === "/health" || status !== 200 ? true : JSON.parse(data);
    };

    const wait = async <T>(
      label: string,
      probe: () => Promise<T | null | undefined | false>,
      timeoutS = 45,
    ): Promise<T> => {
      const deadline = performance.now() + timeoutS * 1000;
      while (performance.now() < deadline) {
        for (const [name, proc] of processes.entries()) {
          if (proc.exitCode !== null) {
            throw new Error(`${name} exited (${proc.exitCode})`);
          }
        }
        try {
          const result = await probe();
          if (result) return result;
        } catch {
          // readiness probes can race a service startup
        }
        await Bun.sleep(backlog ? 200 : 30);
      }
      throw new Error(`Timeout: ${label}`);
    };

    const crash = async (role: string) => {
      const terminal = role.endsWith("-api");
      const before = await wait<Record<string, any>>(`${role} activity`, async () => {
        const state = await api(role, "/identity");
        if (state.ingress && (terminal || state.queued)) {
          return state;
        }
        return null;
      });
      const proc = processes.get(role)!;
      proc.kill("SIGKILL");
      const exited = await Promise.race([
        proc.exited,
        Bun.sleep(5_000).then(() => {
          throw new Error(`${role} SIGKILL timeout`);
        }),
      ]);
      check(proc.signalCode === "SIGKILL" || exited === 137, role);
      console.log(`Killed ${role} at ${before.ingress} in, ${before.queued} queued`);
      await start(role);
      await wait(`${role} restart`, () => api(role, "/health"));
      const after = await api(role, "/identity");
      check(after.name === role && after.ingress >= before.ingress, [before, after]);
    };

    let last = started;
    let prev = 0;

    const progress = (field: string, count: number, force = false) => {
      const now = performance.now();
      if (force || now - last >= 10_000) {
        const dt = Math.max((now - last) / 1000, 1e-6);
        const rate = (count - prev) / dt;
        const sizeBytes = readdirSync(directory)
          .filter((name) => name.includes(".db"))
          .reduce((sum, name) => sum + statSync(join(directory, name)).size, 0);
        const sizeMib = sizeBytes / 1_048_576;
        console.log(
          `${((now - started) / 1000).toFixed(1)}s ${count} ${field}, ${rate.toFixed(0)}/s, ${sizeMib.toFixed(1)} MiB on disk`,
        );
        last = now;
        prev = count;
      }
    };

    const saturated = async (): Promise<boolean> => {
      const state = await api(ERP, "/identity");
      const count: number = state.received;
      check(state.completed === 0 && count <= CAPACITY, state);
      progress("received", count);
      // Orders enter as an atomic batch of up to 85. Prove the cap has
      // blocked every remaining channel, even if a few slots remain free.
      if (count < CAPACITY - 84) return false;
      for (const source of SOURCES) {
        const ledger = await api(source, "/audit");
        if (ledger.egress === limit) continue;
        if (!ledger.outbox || ledger.outbox.length === 0) return false;
        const pending = ledger.outbox[0];
        if (
          pending.attempts < 2 ||
          count + pending.packet.send.batch.count <= CAPACITY
        ) {
          return false;
        }
      }
      progress("received", count, true);
      return true;
    };

    if (backlog) {
      for (const role of ROLES) {
        if (role !== "payments") await start(role);
      }
      await wait("backpressure at ERP capacity", saturated, 600);
      prev = 0;
      await start("payments");
    } else {
      // Start each tier with its downstream unavailable. A crash must preserve
      // queued packets even when no receiver was alive to acknowledge them.
      const tiers: ReadonlyArray<readonly string[]> = [
        SOURCES,
        [ERP],
        WAREHOUSES,
        ["payments"],
        ["bank-api"],
        ["dispatch"],
        ["carrier-api"],
      ];
      for (const tier of tiers) {
        for (const role of tier) await start(role);
        for (const role of tier) await crash(role);
      }
    }

    const drained = async (): Promise<Record<string, Record<string, any>> | null> => {
      const completed: number = (await api(ERP, "/identity")).completed;
      if (backlog) progress("completed", completed);
      if (completed !== total) return null;
      const ledgers: Record<string, Record<string, any>> = {};
      for (const role of ROLES) {
        ledgers[role] = await api(role, "/audit");
      }
      if (Object.values(ledgers).every((state) => !state.outbox || state.outbox.length === 0)) {
        return ledgers;
      }
      return null;
    };

    const ledgers = await wait("drain after recovery", drained, backlog ? 1200 : 120);
    progress("completed", total, true);
    verify(ledgers, limit);

    // Replay every lane's last packet, then reuse its sequence with different
    // terms. Neither the duplicate nor the conflict may alter any ledger.
    for (const [role, ledger] of Object.entries(ledgers)) {
      for (const packet of ledger.seen) {
        check((await api(role, "/ingress", 200, packet)) === "accepted", [role, packet.seq]);
        const changed = structuredClone(packet);
        changed.send.batch.first += 1;
        await api(role, "/ingress", 409, changed);
      }
      check(
        canonical(await api(role, "/audit")) === canonical(ledger),
        [role, "replay changed ledger"],
      );
    }

    const retries = Object.values(ledgers).reduce((sum, x) => sum + Number(x.retries), 0);
    const reconciled = Object.values(ledgers).reduce((sum, x) => sum + Number(x.reconciled), 0);
    check(retries > 0 && reconciled > 0, ["retry/reconciliation", retries, reconciled]);
    console.log(`${retries} retry orders, ${reconciled} reconciled`);

    const latest = await wait<Record<string, any>>(
      "public snapshot to reflect final ledger",
      async () => {
        const frames = (await api("viewer", "/snapshot")).frames;
        if (frames && frames.length > 0 && frames[frames.length - 1].completed === total) {
          return frames[frames.length - 1];
        }
        return null;
      },
    );
    for (const key of ["open", "missing", "duplicates", "audit_failures"] as const) {
      check(latest[key] === 0, [key, latest[key]]);
    }
    await api("viewer", "/audit", 404);
    await api("viewer", "/identity", 404);
  } finally {
    await stopAll();
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun test-rail-recovery.ts <binary> [--backlog]");
    process.exit(0);
  }
  let binaryArg: string | null = null;
  let backlog = false;
  for (const arg of argv) {
    if (arg === "--backlog") {
      backlog = true;
    } else if (arg.startsWith("-")) {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    } else if (binaryArg === null) {
      binaryArg = arg;
    } else {
      console.error(`error: unexpected argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!binaryArg) {
    console.error("error: binary path is required");
    process.exit(2);
  }

  const tmp = mkdtempSync(join(tmpdir(), "rail-recovery-"));
  try {
    await exercise(realpathSync(binaryArg), tmp, backlog);
  } catch (error) {
    for (const name of readdirSync(tmp)) {
      if (name.endsWith(".log")) {
        const full = join(tmp, name);
        if (statSync(full).size > 0) {
          const tail = readFileSync(full).subarray(-1500).toString("utf8");
          console.log(name, tail);
        }
      }
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
