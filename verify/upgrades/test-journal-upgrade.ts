#!/usr/bin/env bun
/** Reopen a synthetic, interrupted 0.1.0 demo journal with the candidate demo. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";

export const ADMIN = "/admin/v1";
export const PARKED = "/workflows/order%3Ademo-crash-1";
export const COMPLETE = "/workflows/order%3Ademo-ok-1";
export const RESOLVE = "/intents/reconcile";

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const WUNTRACED = 2;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LINUX_F_SETLK = 6;
const LINUX_F_WRLCK = 1;

export type AnyRow = Record<string, any>;
export type PredicateFn = (detail: AnyRow) => unknown;
export type TempDirFn<T> = (dir: string) => Promise<T> | T;
export type PostgresFn<T> = (url: string) => Promise<T> | T;
export type DemoFn<T> = (value: any) => Promise<T> | T;

export interface DemoOptions {
  seed?: boolean;
  hold_charge?: boolean;
  upgrade?: boolean;
}

export interface SpawnCheckedOpts {
  cwd?: string;
  env?: Record<string, string>;
  input?: string | Uint8Array;
  timeoutMs?: number;
}

export interface BufferedSpawnOpts {
  cwd?: string;
  env?: Record<string, string>;
  stdin?: "pipe" | "ignore";
  stderr?: "inherit" | "pipe" | "ignore";
}

export interface ReadUntilResult {
  match: RegExpExecArray;
  consumed: string;
}

let cachedLibc: ReturnType<typeof loadLibc> | null = null;

function loadLibc() {
  const libName = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
  return dlopen(libName, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    waitpid: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  });
}

function getLibc() {
  if (!cachedLibc) cachedLibc = loadLibc();
  return cachedLibc;
}

export function isPgUrl(db: string): boolean {
  return db.startsWith("postgres://") || db.startsWith("postgresql://");
}

export function normalizeInt(value: bigint): number | bigint {
  return value >= MIN_SAFE_BIG && value <= MAX_SAFE_BIG ? Number(value) : value;
}

export function normalizeValue(value: unknown): unknown {
  if (typeof value === "bigint") return normalizeInt(value);
  return value;
}

export function normalizeRow(row: Record<string, unknown>): AnyRow {
  const out: AnyRow = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeValue(v);
  }
  return out;
}

export function normalizeTuple(row: unknown[]): unknown[] {
  return row.map((v) => normalizeValue(v));
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "bigint" && typeof b === "number") {
    return Number.isInteger(b) && a === BigInt(b);
  }
  if (typeof a === "number" && typeof b === "bigint") {
    return Number.isInteger(a) && BigInt(a) === b;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false;
    if (!deepEqual(aObj[key], bObj[key])) return false;
  }
  return true;
}

export function timeNs(): bigint {
  return BigInt(Date.now()) * 1_000_000n;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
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

export function runSyncChecked(cmd: string[], opts: SpawnCheckedOpts = {}): string {
  const stdinData =
    opts.input === undefined
      ? undefined
      : typeof opts.input === "string"
        ? new TextEncoder().encode(opts.input)
        : opts.input;
  const result = Bun.spawnSync(cmd, {
    cwd: opts.cwd,
    env: opts.env,
    stdin: stdinData,
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeoutMs,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Command failed (${result.exitCode}): ${cmd.join(" ")}\n${result.stderr.toString()}`,
    );
  }
  return result.stdout.toString();
}

export function stopAndWaitPid(pid: number): void {
  process.kill(pid, "SIGSTOP");
  const statusBuf = new Int32Array(1);
  const wpid = getLibc().symbols.waitpid(pid, ptr(statusBuf), WUNTRACED);
  const status = statusBuf[0];
  const stopped = (status & 0x7f) === 0x7f;
  const sig = (status >> 8) & 0xff;
  assert(
    wpid === pid && stopped && sig === osConstants.signals.SIGSTOP,
    `expected pid ${pid} stopped by SIGSTOP, got wpid=${wpid} status=${status}`,
  );
}

export function acquireExclusiveFileLock(fd: number): void {
  const libc = getLibc();
  const rc = libc.symbols.flock(fd, LOCK_EX | LOCK_NB);
  assert(rc === 0, `flock failed with ${rc}`);
  if (process.platform === "linux") {
    const buf = new ArrayBuffer(32);
    const view = new DataView(buf);
    view.setInt16(0, LINUX_F_WRLCK, true);
    view.setInt16(2, 0, true); // SEEK_SET
    view.setBigInt64(8, 0n, true);
    view.setBigInt64(16, 0n, true);
    view.setInt32(24, 0, true);
    const rc2 = libc.symbols.fcntl(fd, LINUX_F_SETLK, ptr(new Uint8Array(buf)));
    assert(rc2 === 0, `fcntl F_SETLK failed with ${rc2}`);
  }
}

export class BufferedProcess {
  readonly proc: ReturnType<typeof Bun.spawn>;
  private unread = "";
  private eof = false;
  private waiters: Array<() => void> = [];
  private pumpDone: Promise<void>;
  private stdinClosed = false;

  constructor(cmd: string[], opts: BufferedSpawnOpts = {}) {
    this.proc = Bun.spawn(cmd, {
      cwd: opts.cwd,
      env: opts.env,
      stdin: opts.stdin ?? "pipe",
      stdout: "pipe",
      stderr: opts.stderr ?? "inherit",
    });
    this.pumpDone = this.pump();
  }

  get pid(): number {
    return this.proc.pid;
  }

  get exitCode(): number | null {
    return this.proc.exitCode;
  }

  get signalCode(): string | null {
    return this.proc.signalCode;
  }

  isAlive(): boolean {
    return this.proc.exitCode === null && this.proc.signalCode === null;
  }

  peekUnread(): string {
    return this.unread;
  }

  private notify(): void {
    const list = this.waiters;
    this.waiters = [];
    for (const fn of list) fn();
  }

  private async pump(): Promise<void> {
    const stream = this.proc.stdout;
    if (!stream || typeof stream === "number") {
      this.eof = true;
      this.notify();
      return;
    }
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          this.unread += decoder.decode(value, { stream: true });
          this.notify();
        }
      }
      const tail = decoder.decode();
      if (tail) this.unread += tail;
    } catch {
      // Pipe closed on kill
    } finally {
      this.eof = true;
      this.notify();
    }
  }

  private waitForData(timeoutMs: number): Promise<boolean> {
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise((resolvePromise) => {
      let settled = false;
      const onData = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.waiters = this.waiters.filter((w) => w !== onData);
        resolvePromise(false);
      }, timeoutMs);
      this.waiters.push(onData);
    });
  }

  async hasUnreadOutput(waitMs = 0): Promise<boolean> {
    if (this.unread.length > 0) return true;
    if (this.eof || waitMs <= 0) return false;
    await this.waitForData(waitMs);
    return this.unread.length > 0;
  }

  async readLine(timeoutMs = 30_000): Promise<string> {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      const nl = this.unread.indexOf("\n");
      if (nl !== -1) {
        const line = this.unread.slice(0, nl).replace(/\r$/, "");
        this.unread = this.unread.slice(nl + 1);
        return line;
      }
      if (this.eof) {
        const rest = this.unread;
        this.unread = "";
        return rest;
      }
      const rem = deadline - performance.now();
      if (rem <= 0) throw new Error("Timed out reading line from child process");
      await this.waitForData(rem);
    }
  }

  async readUntil(pattern: RegExp, timeoutMs = 30_000): Promise<ReadUntilResult> {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      const match = pattern.exec(this.unread);
      if (match) {
        const end = match.index + match[0].length;
        const consumed = this.unread.slice(0, end);
        this.unread = this.unread.slice(end);
        return { match, consumed };
      }
      if (this.eof) {
        throw new Error(`process exited before pattern ${pattern}: ${JSON.stringify(this.unread)}`);
      }
      const rem = deadline - performance.now();
      if (rem <= 0) {
        throw new Error(`timeout waiting for ${pattern}: ${JSON.stringify(this.unread)}`);
      }
      await this.waitForData(rem);
    }
  }

  async writeStdin(data: string | Uint8Array): Promise<void> {
    const sink = this.proc.stdin;
    assert(sink && typeof sink !== "number", "child stdin is not piped");
    sink.write(data);
    await sink.flush();
  }

  closeStdin(): void {
    if (this.stdinClosed) return;
    this.stdinClosed = true;
    const sink = this.proc.stdin;
    if (sink && typeof sink !== "number") {
      sink.end();
    }
  }

  stopAndWait(): void {
    stopAndWaitPid(this.proc.pid);
  }

  resume(): void {
    this.proc.kill("SIGCONT");
  }

  async waitExit(timeoutMs = 10_000): Promise<number> {
    const timer = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout waiting for child exit")), timeoutMs),
    );
    const code = await Promise.race([this.proc.exited, timer]);
    await Promise.race([this.pumpDone, sleep(1000)]);
    return code;
  }

  async killAndWait(timeoutMs = 10_000): Promise<void> {
    try {
      this.proc.kill("SIGKILL");
    } catch {
      // Already exited
    }
    await this.waitExit(timeoutMs);
  }

  async drainRemaining(): Promise<string> {
    await Promise.race([this.pumpDone, sleep(2000)]);
    const rest = this.unread;
    this.unread = "";
    return rest;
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

export async function interrupt_charge(
  writer: string,
  candidate: string,
  db: string,
  ledger: string,
): Promise<void> {
  let key = "";
  let payload = "";
  await withDemo(writer, db, { hold_charge: true }, (pair) => {
    [key, payload] = pair;
    assert((parseJsonStrict(payload) as AnyRow).order_id === "demo-crash-1");
    const receipt = { payment_id: "historical-demo-receipt" };
    // Commit outside the workflow journal before killing the old worker.
    const fd = openSync(ledger, "wx");
    try {
      writeSync(fd, canonical([key, payload, receipt]));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  });

  let normal: AnyRow = {};
  let pending: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(candidate, db, { upgrade: true }, async (port: number) => {
    const initial = await request(port, PARKED);
    assert(initial.envelope.definition_version === 1);
    assert(
      initial.audit_log.filter((a: AnyRow) => a.kind === "DefinitionMigrated").length === 1,
    );
    const activeList = initial.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
    assert(activeList.length === 1);
    const active = activeList[0];
    assert(active.status === "InFlight" && active.attempt === 1, canonical(active));
    assert(active.lease_owner && toBigInt(active.lease_expires_at_ns) > timeNs());
    assert(deepEqual([active.idempotency_key, active.payload_json], [key, payload]));
    assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
    normal = await wait_for(port, COMPLETE, completed);
    pending = await wait_for(
      port,
      PARKED,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key === key,
    );
    const unknownItems = (await request(port, "/intents/unknown-outcomes")).items;
    assert(unknownItems.length === 1);
    charge = unknownItems[0];
    assert(charge.status === "UnknownOutcome" && charge.attempt === 1);
    assert(deepEqual([charge.idempotency_key, charge.payload_json], [key, payload]));
    assert(deepEqual(pending.audit_log.slice(0, initial.audit_log.length), initial.audit_log));
    const recoveries = pending.audit_log.filter((a: AnyRow) => a.kind === "LeaseRecovered");
    assert(recoveries.length === 1);
    const recovery = recoveries[0];
    assert(
      recovery.idempotency_key === key &&
        toBigInt(recovery.at_ns) >= toBigInt(active.lease_expires_at_ns),
    );
  });
  const [saved_key, saved_payload, saved_receipt] = parseJsonStrict(
    readFileSync(ledger, "utf8"),
  ) as [string, string, AnyRow];
  assert(deepEqual([saved_key, saved_payload], [key, payload]));
  await resolve_and_reopen(candidate, db, normal, pending, charge, saved_receipt);
}

export async function check(old: string, candidate: string, db: string): Promise<void> {
  let normal: AnyRow = {};
  let pending: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    normal = await wait_for(port, COMPLETE, completed);
    pending = await wait_for(
      port,
      PARKED,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
    const unknownItems = await request(port, "/intents/unknown-outcomes");
    assert(Array.isArray(unknownItems) && unknownItems.length === 1);
    charge = unknownItems[0];
    assert(charge.activity_name === "charge_payment" && charge.attempt === 1);
    const key = charge.idempotency_key;
    assert((parseJsonStrict(pending.envelope.state_json) as AnyRow).unknown_charge_key === key);
  });
  await resolve_and_reopen(candidate, db, normal, pending, charge, {
    payment_id: "historical-demo-receipt",
  });
}

export function verify_binding(original: AnyRow, reopened: AnyRow): AnyRow {
  /** Only permit the exact audited mapping, with the old state and work intact. */
  const old = original.envelope;
  if (Object.prototype.hasOwnProperty.call(old, "definition_version")) {
    assert(deepEqual(reopened, original));
    return reopened;
  }
  const wf = old.workflow_id;
  const nextEnv = reopened.envelope;
  assert(
    deepEqual(nextEnv, {
      ...old,
      definition_version: 1,
      closure: "Open",
      revision: old.revision + 1,
      updated_at_ns: nextEnv.updated_at_ns,
    }),
  );
  const log = original.audit_log;
  const migration = reopened.audit_log[reopened.audit_log.length - 1];
  const intents = original.intents.map((command: AnyRow) => ({ ...command, retry_profile: null }));
  assert(
    deepEqual(reopened, {
      ...original,
      envelope: nextEnv,
      intents,
      audit_log: [...log, migration],
    }),
  );
  assert(
    deepEqual(migration, {
      workflow_id: wf,
      seq: log.length + 1,
      revision: nextEnv.revision,
      at_ns: nextEnv.updated_at_ns,
      kind: "DefinitionMigrated",
      event_name: "definition_migration",
      idempotency_key: "",
      detail: migration.detail,
    }),
  );
  assert(
    deepEqual(parseJsonStrict(migration.detail), {
      workflow_id: wf,
      workflow_type: old.workflow_type,
      expected_revision: old.revision,
      expected_definition: 0,
      target_definition: 1,
      operator: "flatline-demo",
      quarantine: false,
      accepted_events: [
        "activity.succeeded",
        "activity.failed",
        "activity.dead_letter",
        "activity.unknown_outcome",
      ],
      accepted_activities: [
        "reserve_inventory",
        "charge_payment",
        "ship_order",
        "refund_payment",
        "release_inventory",
      ],
      evidence_ref: "cli-v0.1.0/order.fulfillment/v1",
    }),
  );
  return reopened;
}

export async function resolve_and_reopen(
  candidate: string,
  db: string,
  normalIn: AnyRow,
  pendingIn: AnyRow,
  charge: AnyRow,
  receipt: AnyRow,
): Promise<void> {
  const key = charge.idempotency_key;
  let normal = normalIn;
  let pending = pendingIn;
  let settled: AnyRow = {};
  await withDemo(
    candidate,
    db,
    { upgrade: !Object.prototype.hasOwnProperty.call(pending.envelope, "definition_version") },
    async (port: number) => {
      normal = verify_binding(normal, await request(port, COMPLETE));
      pending = verify_binding(pending, await request(port, PARKED));
      assert(
        deepEqual((await request(port, "/intents/unknown-outcomes")).items, [
          { ...charge, retry_profile: null },
        ]),
      );
      const decision = { idempotency_key: key, outcome: "ConfirmedNotExecuted" };
      await request(port, RESOLVE, decision, 422);
      await request(port, RESOLVE, { ...decision, expected_attempt: 1 }, 422);
      const evidence = {
        actor: "upgrade-reviewer",
        reference: "historical-demo-receipt",
        late_effect_excluded: false,
      };
      await request(port, RESOLVE, { ...decision, expected_attempt: 1, evidence }, 400);
      await request(port, RESOLVE, { ...decision, expected_attempt: 2, evidence }, 409);
      assert(deepEqual(await request(port, PARKED), pending));
      const verdict = {
        idempotency_key: key,
        expected_attempt: charge.attempt,
        evidence,
        outcome: { ConfirmedSucceeded: { output_json: canonical(receipt) } },
      };
      assert((await request(port, RESOLVE, verdict)).status === "Succeeded");
      settled = await wait_for(port, PARKED, completed);
      assert(settled.envelope.closure === "Completed");
      assert(
        (parseJsonStrict(settled.envelope.state_json) as AnyRow).payment_id === receipt.payment_id,
      );
      const paidList = settled.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(paidList.length === 1);
      const paid = paidList[0];
      for (const field of ["idempotency_key", "attempt", "payload_json", "workflow_id"]) {
        assert(deepEqual(paid[field], charge[field]));
      }
      assert(paid.status === "Succeeded");
      assert(deepEqual(settled.audit_log.slice(0, pending.audit_log.length), pending.audit_log));
      const reviews = settled.audit_log.filter((a: AnyRow) => a.kind === "ActivityReconciled");
      assert(reviews.length === 1);
      const review = reviews[0];
      assert(review.idempotency_key === key && toBigInt(review.at_ns) > 0n);
      const reviewDecision = parseJsonStrict(review.detail) as AnyRow;
      assert(
        reviewDecision.expected_attempt === charge.attempt &&
          deepEqual(reviewDecision.evidence, evidence),
      );
      assert(reviewDecision.outcome === "confirmed_succeeded");
    },
  );

  await withDemo(candidate, db, {}, async (port: number) => {
    assert(deepEqual(await request(port, PARKED), settled));
    assert(deepEqual(await request(port, COMPLETE), normal));
    assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
  });
}

function parseUpgradeArgs(argv: string[]) {
  const positional: string[] = [];
  let inflightWriter: string | null = null;
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrades/test-journal-upgrade.ts <old> <candidate> [--inflight-writer PATH] [--pg-port PORT]",
      );
      process.exit(0);
    } else if (arg === "--inflight-writer") {
      inflightWriter = argv[++i] ?? null;
      if (!inflightWriter) throw new Error("--inflight-writer requires a path");
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    throw new Error("Expected positional arguments: <old> <candidate>");
  }
  return {
    old: resolve(positional[0]),
    candidate: resolve(positional[1]),
    inflight_writer: inflightWriter ? resolve(inflightWriter) : null,
    pg_port: pgPort,
  };
}

if (import.meta.main) {
  const args = parseUpgradeArgs(process.argv.slice(2));
  const versions = [args.old, args.candidate].map((p) => runSyncChecked([p, "--version"]).trim());
  assert(versions[0] === "0.1.0" && versions[1] !== versions[0], JSON.stringify(versions));
  if (args.inflight_writer) {
    assert(runSyncChecked([args.inflight_writer, "--version"]).trim() === versions[0]);
  }
  await withTempDir(async (folder) => {
    await check(args.old, args.candidate, join(folder, "upgrade.sqlite"));
    if (args.inflight_writer) {
      await interrupt_charge(
        args.inflight_writer,
        args.candidate,
        join(folder, "active.sqlite"),
        join(folder, "receipt"),
      );
      console.log("PASS SQLite active lease -> expiry -> review -> settlement -> reopen");
    }
  });
  console.log(`PASS SQLite demo ${versions[0]} -> ${versions[1]} -> reopen, one charge attempt`);
  if (args.pg_port !== null) {
    await withPostgres(args.pg_port, async (url) => {
      await check(args.old, args.candidate, url);
    });
    if (args.inflight_writer) {
      await withPostgres(args.pg_port, async (url) => {
        await withTempDir(async (folder) => {
          await interrupt_charge(args.inflight_writer!, args.candidate, url, join(folder, "receipt"));
        });
      });
      console.log("PASS PostgreSQL active lease -> expiry -> review -> settlement -> reopen");
    }
    console.log(
      `PASS PostgreSQL demo ${versions[0]} -> ${versions[1]} -> reopen, one charge attempt`,
    );
  }
}
