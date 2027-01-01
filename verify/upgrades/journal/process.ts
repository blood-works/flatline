/** Process control, OS locking/signaling, and value normalization helpers for journal drills. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert";
import { constants as osConstants } from "node:os";

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const WUNTRACED = 2;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LINUX_F_SETLK = 6;
const LINUX_F_WRLCK = 1;

export type AnyRow = Record<string, any>;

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
