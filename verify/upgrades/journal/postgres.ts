/** Disposable SQLite/PostgreSQL fixtures and demo HTTP client helpers for upgrade drills. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { type AnyRow, BufferedProcess, runSyncChecked, sleep } from "./process.ts";

export const ADMIN = "/admin/v1";
export const PARKED = "/workflows/order%3Ademo-crash-1";
export const COMPLETE = "/workflows/order%3Ademo-ok-1";
export const RESOLVE = "/intents/reconcile";

export type PredicateFn = (detail: AnyRow) => unknown;
export type TempDirFn<T> = (dir: string) => Promise<T> | T;
export type PostgresFn<T> = (url: string) => Promise<T> | T;
export type DemoFn<T> = (value: any) => Promise<T> | T;

export interface DemoOptions {
  seed?: boolean;
  hold_charge?: boolean;
  upgrade?: boolean;
}

export function isPgUrl(db: string): boolean {
  return db.startsWith("postgres://") || db.startsWith("postgresql://");
}

export function cleanDemoEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k === "DATABASE_URL" || k === "FLATLINE_PG_URL" || k === "FLATLINE_SQLITE_PATH") continue;
    env[k] = v;
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) env[k] = v;
  }
  return env;
}

export async function withTempDir<T>(fn: TempDirFn<T>, parent?: string): Promise<T> {
  const base = parent ?? tmpdir();
  const dir = mkdtempSync(join(base, "flatline-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function sqliteBackup(sourcePath: string, destPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = destPath + suffix;
    if (existsSync(p)) rmSync(p, { force: true });
  }
  const db = new Database(sourcePath, { safeIntegers: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.query("VACUUM INTO ?").run(destPath);
  } finally {
    db.close();
  }
}

export async function withPostgres<T>(port: number, fn: PostgresFn<T>): Promise<T> {
  if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) {
    throw new Error("invalid port");
  }
  const name = `flatline_upgrade_${randomBytes(12).toString("hex")}`;
  const password = process.env.PGPASSWORD;
  if (password === undefined) throw new Error("PGPASSWORD is required");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("PG")) env[k] = v;
  }
  env.PGPASSWORD = password;
  env.PGSSLMODE = "disable";
  const args = ["-w", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", name];
  runSyncChecked(["createdb", ...args], { env });
  const url = `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${name}?sslmode=disable`;
  try {
    return await fn(url);
  } finally {
    runSyncChecked(["dropdb", "--force", ...args], { env });
  }
}

export async function withDemo<T>(
  binary: string,
  db: string,
  opts: DemoOptions,
  fn: DemoFn<T>,
): Promise<T> {
  const env = cleanDemoEnv();
  const command = [binary, "--port", "0"];
  if (isPgUrl(db)) {
    env.FLATLINE_PG_URL = db;
  } else {
    command.push("--sqlite", db);
  }
  if (opts.upgrade) command.push("--upgrade-v1-offline");
  if (opts.seed) command.push("--seed-demo");

  const proc = new BufferedProcess(command, { env, stdin: "pipe", stderr: "inherit" });
  try {
    let portMatch: RegExpExecArray;
    try {
      const res = await proc.readUntil(/127\.0\.0\.1:(\d+)\s/, 30_000);
      portMatch = res.match;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("process exited before")) {
        throw new Error(`demo exited before listening: ${msg}`);
      }
      throw new Error("demo startup");
    }
    const port = Number.parseInt(portMatch[1], 10);
    if (opts.hold_charge) {
      // Finish the control order before starting another worker.
      // Killing both while leased would correctly park both.
      await submit(port, "demo-ok-1", false);
      await wait_for(port, COMPLETE, completed);
      await submit(port, "demo-crash-1", true);
      // Keep stdin open. The historical executor is awaiting the reply.
      const chargeRes = await proc.readUntil(/^CHARGE (.+)\n/m, 30_000);
      return await fn(parseJsonStrict(chargeRes.match[1]));
    }
    return await fn(port);
  } finally {
    // Simulate client process loss without a graceful shutdown.
    await proc.killAndWait(10_000);
  }
}

export async function request(
  port: number,
  path: string,
  body: unknown = null,
  expected = 200,
  prefix = ADMIN,
): Promise<any> {
  const url = `http://127.0.0.1:${port}${prefix}${path}`;
  const init: RequestInit = {
    method: body === null ? "GET" : "POST",
    signal: AbortSignal.timeout(5_000),
  };
  if (body !== null) {
    init.headers = { "Content-Type": "application/json" };
    init.body = canonical(body);
  }
  const response = await fetch(url, init);
  const raw = await response.text();
  assert(
    response.status === expected,
    `${path}: expected ${expected}, got ${response.status}: ${raw}`,
  );
  return expected === 200 ? parseJsonStrict(raw) : null;
}

export async function submit(port: number, order_id: string, crash: boolean): Promise<void> {
  await request(
    port,
    "/orders",
    {
      order_id,
      customer_id: "upgrade-test",
      amount_cents: 12900,
      simulate_crash_on_charge: crash,
    },
    201,
    "",
  );
}

export async function wait_for(port: number, path: string, predicate: PredicateFn): Promise<AnyRow> {
  const deadline = performance.now() + 30_000;
  while (true) {
    const detail = await request(port, path);
    if (predicate(detail)) return detail;
    if (performance.now() >= deadline) {
      throw new Error(`timeout waiting for ${path}: ${canonical(detail)}`);
    }
    await sleep(100);
  }
}

export function completed(detail: AnyRow): boolean {
  return detail.envelope.status_tag === "Completed";
}
