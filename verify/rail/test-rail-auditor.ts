#!/usr/bin/env bun
/** Run the real eleven Blood services and auditor locally, with disposable SQLite files. */
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical } from "../trials/trial-history.ts";

export const SOURCES = ["web-store", "marketplace", "trade"] as const;
export const ERP = "flatline-erp";
export const BANK = "bank-api";
export const AUDITOR = "auditor";
export const ROLES = [
  ...SOURCES,
  ERP,
  "manchester",
  "rotterdam",
  "leipzig",
  "payments",
  BANK,
  "dispatch",
  "carrier-api",
] as const;
export const A = "a".repeat(40);
export const B = "b".repeat(40);
export const LIMIT = 500;
export const WAVE = SOURCES.length * LIMIT;

export function check(condition: unknown, detail: unknown): asserts condition {
  if (!condition) {
    throw new Error(
      typeof detail === "string"
        ? detail
        : JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
    );
  }
}

export async function reserveLoopbackPort(): Promise<{ server: Server; port: number }> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((sock) => {
      sock.destroy();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("failed to bind loopback port"));
        return;
      }
      resolvePromise({ server, port: addr.port });
    });
  });
}

export function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((r) => {
    try {
      server.close(() => r());
      server.closeAllConnections?.();
    } catch {
      r();
    }
  });
}

export interface StartOptions {
  sha?: string;
  limit?: number;
  db?: string;
  executable?: string;
  overrides?: Record<string, string>;
}

export interface MigrationHooks {
  start: (role: string, options?: StartOptions) => Promise<ReturnType<typeof Bun.spawn>>;
  kill: (role: string) => Promise<void>;
  wait: <T>(label: string, role: string, path: string, predicate: (data: any) => boolean) => Promise<T>;
  get: (role: string, path: string) => Promise<any>;
  drained: (total: number, after?: number) => Promise<Record<string, any>>;
}

export async function exercise(
  binaryPath: string,
  directory: string,
  options: {
    previous?: string | null;
    migration?: (hooks: MigrationHooks) => Promise<void>;
  } = {},
): Promise<void> {
  const servers = new Map<string, Server>();
  const ports = new Map<string, number>();
  const processes = new Map<string, ReturnType<typeof Bun.spawn>>();
  let activeBinary = binaryPath;

  const reservePort = async (role: string) => {
    const prev = servers.get(role);
    if (prev) await closeServer(prev);
    const { server, port } = await reserveLoopbackPort();
    servers.set(role, server);
    ports.set(role, port);
  };

  const stopAll = async () => {
    for (const [role, proc] of [...processes.entries()]) {
      processes.delete(role);
      try {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // Ignore already dead.
      }
      await Promise.race([proc.exited, Bun.sleep(5_000)]);
    }
    for (const [, srv] of [...servers.entries()]) {
      await closeServer(srv);
    }
    servers.clear();
  };

  try {
    for (const role of [...ROLES, "viewer"]) {
      await reservePort(role);
    }
    const origins: Record<string, string> = {};
    for (const r of ROLES) {
      origins[`ORIGIN_${r.toUpperCase().replace(/-/g, "_")}`] = `http://127.0.0.1:${ports.get(r)!}`;
    }

    const start = async (
      role: string,
      opts: StartOptions = {},
    ): Promise<ReturnType<typeof Bun.spawn>> => {
      const sha = opts.sha ?? A;
      const limit = opts.limit ?? LIMIT;
      const db = opts.db ?? role;
      // Only this harness calls the auditor. Its previous port can still
      // be in use after a hard kill, so restart on a fresh listener while
      // reopening the same journal. Peers keep their advertised origins.
      if (role === AUDITOR) {
        await reservePort(role);
      }
      await closeServer(servers.get(role));
      servers.delete(role);

      const env: Record<string, string> = {
        ...origins,
        PATH: process.env.PATH ?? "",
        ERP_ROLE: role,
        PORT: String(ports.get(role)!),
        FLATLINE_INTERVAL_MS: "80",
        FLATLINE_LIMIT: String(limit),
        FLATLINE_RELEASE_SHA: sha,
        FLATLINE_DB: join(directory, `${db}.db`),
        ...(opts.overrides ?? {}),
      };
      if (role === ERP) {
        await closeServer(servers.get("viewer"));
        servers.delete("viewer");
        env.ERP_VIEWER_PORT = String(ports.get("viewer")!);
      }

      const logFd = openSync(join(directory, `${role}.log`), "a");
      try {
        const proc = Bun.spawn([opts.executable ?? activeBinary], {
          cwd: directory,
          env,
          stdout: logFd,
          stderr: logFd,
        });
        processes.set(role, proc);
        return proc;
      } finally {
        closeSync(logFd);
      }
    };

    const kill = async (role: string): Promise<void> => {
      const proc = processes.get(role);
      processes.delete(role);
      if (!proc) return;
      try {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // Ignore already dead.
      }
      await proc.exited;
    };

    const get = async (role: string, path: string): Promise<any> => {
      const res = await fetch(`http://127.0.0.1:${ports.get(role)!}${path}`, {
        headers: { Connection: "close" },
        signal: AbortSignal.timeout(2_000),
      });
      const text = await res.text();
      if (res.status === 503) {
        throw new Error(`${role} not ready`);
      }
      check(res.status === 200, [role, path, res.status, text.slice(0, 200)]);
      return JSON.parse(text);
    };

    const wait = async <T = any>(
      label: string,
      role: string,
      path: string,
      predicate: (data: any) => boolean,
    ): Promise<T> => {
      const deadline = performance.now() + 90_000;
      let last: unknown = null;
      while (performance.now() < deadline) {
        for (const [name, proc] of processes.entries()) {
          if (proc.exitCode !== null) {
            const logText = readFileSync(join(directory, `${name}.log`), "utf8");
            throw new Error(
              JSON.stringify([name, proc.exitCode, logText.slice(-800)]),
            );
          }
        }
        try {
          last = await get(role, path);
          if (predicate(last)) {
            return last as T;
          }
        } catch (exc) {
          last = exc;
        }
        await Bun.sleep(100);
      }
      throw new Error(`${label}: ${String(last).slice(0, 1600)}`);
    };

    const drained = async (total: number, after = 0): Promise<Record<string, any>> => {
      const done = (report: Record<string, any>) => {
        const counts = report.lifetime;
        check(!report.gaps && !counts.mismatches, report);
        check(counts.completed <= total && counts.verified <= total, report);
        return (
          report.sampled_ms > after &&
          report.reporting === ROLES.length &&
          report.pending === 0 &&
          counts.completed === total &&
          counts.verified + counts.unverified === total
        );
      };

      const report = await wait<Record<string, any>>("auditor drain", AUDITOR, "/history", done);
      const counts = report.lifetime;
      check(counts.received === total && counts.transitions === total * 3, report);
      check(!report.overdue && !report.more, report);
      for (const [metric, value] of Object.entries<number>(counts)) {
        const sum = (report.releases as Array<Record<string, number>>).reduce(
          (acc, row) => acc + row[metric]!,
          0,
        );
        check(value === sum, [metric, report]);
      }
      return report;
    };

    if (options.previous) {
      const current = activeBinary;
      activeBinary = options.previous;
      for (const role of ROLES) {
        await start(role);
      }
      const legacy = await wait<Record<string, any>>(
        "old ERP",
        ERP,
        "/audit",
        (ledger) => ledger.completed === WAVE,
      );
      for (const role of ROLES) {
        await kill(role);
      }
      activeBinary = current;
      for (const role of [...ROLES.slice(SOURCES.length), ...SOURCES, AUDITOR]) {
        await start(role, { limit: 2 * LIMIT });
      }
      const upgraded = await drained(2 * WAVE);
      check(upgraded.started_ms === legacy.started, upgraded);
      const [newest, baseline] = upgraded.releases;
      check(baseline.commit === "baseline" && baseline.completed === WAVE, baseline);
      check(baseline.unverified === WAVE && baseline.verified === 0, baseline);
      check(newest.commit === A && newest.completed === WAVE && newest.verified > 0, newest);
      console.log("Previous SQLite journals upgraded without reset", upgraded.lifetime);
      return;
    }

    for (const role of [...ROLES.slice(SOURCES.length), ...SOURCES, AUDITOR]) {
      await start(role);
    }
    const first = await drained(WAVE);
    check(
      canonical(first.releases.map((row: any) => row.commit)) === canonical([A]),
      first,
    );

    // Block completion during intake. The auditor must persist partial proofs
    // and assign the final effects to the new ERP release after a hard kill.
    await kill(BANK);
    for (const role of SOURCES) {
      await kill(role);
      await start(role, { limit: 2 * LIMIT });
    }
    await wait("new intake", ERP, "/audit", (ledger) => ledger.received === 2 * WAVE);
    await wait(
      "saved partial proofs",
      AUDITOR,
      "/history",
      (r) => r.pending === WAVE && r.lifetime.received === 2 * WAVE,
    );
    await kill(AUDITOR);
    await kill(ERP);
    await start(ERP, { sha: B });
    await start(BANK);
    await wait("completion without auditor", ERP, "/audit", (ledger) => ledger.completed === 2 * WAVE);
    await start(AUDITOR);
    const final = await drained(2 * WAVE);
    check(
      canonical(final.releases.map((row: any) => row.commit)) === canonical([B, A]),
      final,
    );
    const [newest, old] = final.releases;
    check(
      canonical([old.received, old.completed, old.transitions]) ===
        canonical([2 * WAVE, WAVE, 4 * WAVE]),
      old,
    );
    check(
      canonical([newest.received, newest.completed, newest.transitions]) ===
        canonical([0, WAVE, 2 * WAVE]),
      newest,
    );
    check(
      newest.verified === WAVE && old.verified === first.lifetime.verified,
      final,
    );
    const erpAudit = await get(ERP, "/audit");
    check(final.lifetime.recovered === erpAudit.recovered, final);
    const beforeReleases = await get(AUDITOR, `/history?before=${newest.first_ms}`);
    check(canonical(beforeReleases.releases) === canonical([old]), final);

    await kill(AUDITOR);
    await start(AUDITOR);
    const reopened = await drained(2 * WAVE, final.sampled_ms);
    for (const key of ["lifetime", "releases", "started_ms", "audit_started_ms"] as const) {
      check(canonical(reopened[key]) === canonical(final[key]), [key, reopened]);
    }
    await kill(AUDITOR);
    console.log("Cross-release verification and checkpoint replay passed", final.lifetime);

    if (options.migration) {
      await options.migration({ start, kill, wait, get, drained });
      return;
    }

    // A separate auditor consumes the same journals via a loopback proxy
    // that changes one bank charge by one cent without touching the ledger.
    let tamperedRevision: number | null = null;
    let tamperedOrders = 0;

    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const page = await get(BANK, url.pathname + url.search);
        for (const fact of page.facts) {
          if (fact.op === "charge" && fact.at >= newest.first_ms) {
            if (tamperedRevision === null) {
              tamperedRevision = fact.revision;
              tamperedOrders = fact.orders;
            }
            if (fact.revision === tamperedRevision) {
              fact.cents += 1;
            }
          }
        }
        return new Response(JSON.stringify(page), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      await start(AUDITOR, {
        db: "tampered",
        overrides: { ORIGIN_BANK_API: `http://127.0.0.1:${proxy.port}` },
      });
      const result = await wait<Record<string, any>>(
        "changed charge detected",
        AUDITOR,
        "/history",
        (r) =>
          r.lifetime.completed === 2 * WAVE &&
          r.lifetime.mismatches > 0 &&
          r.pending === tamperedOrders,
      );
      check(!result.gaps && result.lifetime.mismatches === 1, result);
      check(result.lifetime.verified + tamperedOrders === final.lifetime.verified, result);
      console.log("One-cent evidence discrepancy detected", result.lifetime);
    } finally {
      proxy.stop(true);
    }
  } finally {
    await stopAll();
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun test-rail-auditor.ts <binary> [--previous <binary>]");
    process.exit(0);
  }
  let binaryArg: string | null = null;
  let previousArg: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--previous") {
      previousArg = argv[++i] ?? null;
    } else if (!arg.startsWith("-") && binaryArg === null) {
      binaryArg = arg;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!binaryArg) {
    console.error("error: binary path is required");
    process.exit(2);
  }

  const directory = mkdtempSync(join(tmpdir(), "flatline-rail-auditor-"));
  try {
    await exercise(realpathSync(binaryArg), directory, {
      previous: previousArg ? realpathSync(previousArg) : null,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
