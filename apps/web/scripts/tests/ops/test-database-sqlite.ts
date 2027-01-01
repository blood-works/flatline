/**
 * Run with Bun 1.5+ from any directory: bun apps/web/scripts/tests/ops/test-database-sqlite.ts
 *
 * Probe real SQLite outcomes in private temporary files. This checks the event to
 * receipt mapping in dbRelational.ts, independently of generated Blood tests.
 * No system database, external service, network or installed package.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { dlopen, FFIType, ptr, suffix, type Pointer } from "bun:ffi";
import { relational } from "../../../src/catalogue/databases/dbRelational.ts";
import { createSqliteCases } from "./database-sqlite-cases.ts";

const SQLITE_OK = 0;
const SQLITE_ERROR = 1;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_DONE = 101;
const SQLITE_OPEN_READWRITE = 2;
const SQLITE_OPEN_CREATE = 4;

type BranchMap = Map<string, Map<string, [string, boolean]>>;

const OBSERVED = new Set<string>();

function loadSqliteFfi() {
  const candidates =
    process.platform === "darwin"
      ? [`libsqlite3.${suffix}`, "/usr/lib/libsqlite3.dylib"]
      : process.platform === "linux"
        ? ["libsqlite3.so.0", `libsqlite3.${suffix}`]
        : [`sqlite3.${suffix}`, `libsqlite3.${suffix}`];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return dlopen(candidate, {
        sqlite3_open_v2: { args: [FFIType.cstring, FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
        sqlite3_close_v2: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_extended_result_codes: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
        sqlite3_get_autocommit: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_exec: { args: [FFIType.ptr, FFIType.cstring, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
        sqlite3_blob_open: {
          args: [FFIType.ptr, FFIType.cstring, FFIType.cstring, FFIType.cstring, FFIType.i64, FFIType.i32, FFIType.ptr],
          returns: FFIType.i32,
        },
        sqlite3_blob_write: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
        sqlite3_blob_close: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_backup_init: { args: [FFIType.ptr, FFIType.cstring, FFIType.ptr, FFIType.cstring], returns: FFIType.ptr },
        sqlite3_backup_step: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
        sqlite3_backup_remaining: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_backup_pagecount: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_backup_finish: { args: [FFIType.ptr], returns: FFIType.i32 },
        sqlite3_errcode: { args: [FFIType.ptr], returns: FFIType.i32 },
      }).symbols;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Unable to load libsqlite3 via bun:ffi: ${String(lastError)}`);
}

const sqliteC = loadSqliteFfi();
export type SqliteFfi = typeof sqliteC;

function cstr(value: string): Buffer {
  return Buffer.from(`${value}\0`, "utf8");
}

class RawSqlite {
  handle: Pointer;
  private closed = false;

  constructor(path: string) {
    const out = new BigUint64Array(1);
    const rc = sqliteC.sqlite3_open_v2(cstr(path), ptr(out), SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, null);
    if (rc !== SQLITE_OK) {
      throw new Error(`sqlite3_open_v2(${path}) failed with code ${rc}`);
    }
    this.handle = Number(out[0]) as unknown as Pointer;
    sqliteC.sqlite3_extended_result_codes(this.handle, 1);
  }

  get inTransaction(): boolean {
    return sqliteC.sqlite3_get_autocommit(this.handle) === 0;
  }

  exec(sql: string): number {
    return sqliteC.sqlite3_exec(this.handle, cstr(sql), null, null, null);
  }

  execOk(sql: string): void {
    const rc = this.exec(sql);
    assert.equal(rc, SQLITE_OK, `Expected SQLITE_OK for ${sql}, got ${rc}`);
  }

  openBlob(table: string, column: string, rowid: bigint, flags = 1): Pointer {
    const out = new BigUint64Array(1);
    const rc = sqliteC.sqlite3_blob_open(
      this.handle,
      cstr("main"),
      cstr(table),
      cstr(column),
      rowid,
      flags,
      ptr(out),
    );
    assert.equal(rc, SQLITE_OK, `sqlite3_blob_open failed with ${rc}`);
    return Number(out[0]) as unknown as Pointer;
  }

  backupTo(
    destination: RawSqlite,
    options: {
      pages?: number;
      progress?: (status: number, remaining: number, total: number) => void;
    } = {},
  ): void {
    const pages = options.pages ?? -1;
    const backup = sqliteC.sqlite3_backup_init(destination.handle, cstr("main"), this.handle, cstr("main"));
    if (!backup) {
      const code = sqliteC.sqlite3_errcode(destination.handle);
      const err = new Error(`sqlite3_backup_init failed with ${code}`) as Error & { errno: number };
      err.errno = code;
      throw err;
    }
    let finishCalled = false;
    try {
      while (true) {
        const rc = sqliteC.sqlite3_backup_step(backup, pages);
        const remaining = sqliteC.sqlite3_backup_remaining(backup);
        const total = sqliteC.sqlite3_backup_pagecount(backup);
        if (options.progress) {
          options.progress(rc, remaining, total);
        }
        if (rc === SQLITE_DONE) {
          break;
        }
        if (rc === SQLITE_OK) {
          continue;
        }
        if (rc === SQLITE_BUSY || rc === SQLITE_LOCKED) {
          if (!options.progress) {
            const err = new Error(`sqlite3_backup_step failed with ${rc}`) as Error & { errno: number };
            err.errno = rc;
            throw err;
          }
          continue;
        }
        const err = new Error(`sqlite3_backup_step failed with ${rc}`) as Error & { errno: number };
        err.errno = rc;
        throw err;
      }
    } finally {
      if (!finishCalled) {
        finishCalled = true;
        sqliteC.sqlite3_backup_finish(backup);
      }
    }
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      sqliteC.sqlite3_close_v2(this.handle);
    }
  }
}

function declarations(): BranchMap {
  const systems = relational.filter((s) => s.engine === "SQLite");
  const rows = systems.flatMap((s) =>
    s.workflows.flatMap((w) =>
      w.slice(4).map((entry) => {
        const [slug, , , , , ...branches] = entry as [string, unknown, unknown, unknown, unknown, ...[string, unknown, string][]];
        return [
          "db." + slug,
          branches.map(([event, , end], i) => [event, end, i === 0] as [string, string, boolean]),
        ] as [string, [string, string, boolean][]];
      }),
    ),
  );
  const checks: BranchMap = new Map();
  for (const [slug, branches] of rows) {
    const map = new Map<string, [string, boolean]>();
    for (const [event, end, passes] of branches) {
      map.set(event, [end, passes]);
    }
    checks.set(slug, map);
  }
  if (
    rows.length === 0 ||
    checks.size !== rows.length ||
    rows.some(([k, v]) => checks.get(k)?.size !== v.length)
  ) {
    throw new assert.AssertionError({ message: "Missing or duplicate SQLite declarations" });
  }
  return checks;
}

export class SQLiteHarness {
  readonly checks: BranchMap;
  readonly root: string;
  readonly a: Database;
  readonly b: Database;
  private readonly cleanups: (() => void)[] = [];

  constructor(checks: BranchMap) {
    this.checks = checks;
    this.root = mkdtempSync(join(tmpdir(), "flatline-db-"));
    this.a = this.openDb();
    this.b = this.openDb();
    assert.deepEqual(this.fetchOne(this.a, "PRAGMA journal_mode=DELETE"), ["delete"]);
    this.a.run("CREATE TABLE tasks(id INTEGER PRIMARY KEY, version INTEGER UNIQUE)");
    this.a.run("INSERT INTO tasks VALUES(1, 1)");
  }

  openDb(name = "case.db"): Database {
    const db = new Database(join(this.root, name), { create: true, readwrite: true });
    this.cleanups.push(() => {
      try {
        db.close();
      } catch {
        // Already closed by test.
      }
    });
    return db;
  }

  openRaw(name = "case.db"): RawSqlite {
    const raw = new RawSqlite(join(this.root, name));
    this.cleanups.push(() => raw.close());
    return raw;
  }

  fetchOne(db: Database, sql: string): unknown[] | undefined {
    const rows = db.query(sql).values();
    return rows[0];
  }

  fetchAll(db: Database, sql: string): unknown[][] {
    return db.query(sql).values();
  }

  event(suffixName: string, eventName: string, expectedEnd: string, stop = false): void {
    const key = "db.sqlite-" + suffixName;
    const branch = this.checks.get(key);
    assert.ok(branch !== undefined, `Missing check ${key}`);
    const actual = branch.get(eventName);
    assert.ok(actual !== undefined, `Missing event ${eventName} on ${key}`);
    assert.deepEqual(actual, [expectedEnd, !stop], `${key} / ${eventName}`);
    OBSERVED.add(`${key}/${eventName}`);
  }

  rejected(db: Database, sql: string, code: number): void {
    let caught: unknown;
    try {
      db.run(sql);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught !== undefined, `Expected SQLite error ${code} for: ${sql}`);
    const errno = (caught as { errno?: number }).errno;
    assert.equal(errno, code, `${sql} (got errno=${errno}, err=${String(caught)})`);
  }

  close(): void {
    for (let i = this.cleanups.length - 1; i >= 0; i--) {
      this.cleanups[i]!();
    }
    rmSync(this.root, { recursive: true, force: true });
  }
}

const coreTests: [string, (h: SQLiteHarness) => void][] = [
  [
    "test_writer_reservation_and_deferred_promotion",
    (h) => {
      const { a, b } = h;
      assert.equal(a.inTransaction, false);
      h.event("prior-transaction", "AutocommitOn", "CleanSession");
      a.run("BEGIN IMMEDIATE");
      assert.equal(a.inTransaction, true);
      h.event("begin-result", "BeginAccepted", "Begun");
      h.event("writer-reservation", "ReservationHeld", "WriterReserved");
      h.rejected(b, "BEGIN IMMEDIATE", SQLITE_BUSY);
      assert.equal(b.inTransaction, false);
      h.event("begin-result", "BusyBegin", "WriterOccupied", true);
      h.event("writer-reservation", "ReservationDenied", "WriterConflict", true);
      b.run("BEGIN DEFERRED");
      assert.deepEqual(h.fetchOne(b, "SELECT version FROM tasks"), [1]);
      h.event("shared-lock", "SharedGranted", "ReadAdmitted");
      h.rejected(b, "UPDATE tasks SET version = 2", SQLITE_BUSY);
      assert.equal(b.inTransaction, true);
      h.event("read-promotion", "PromotionBusy", "PromotionBlocked", true);
      h.rejected(b, "BEGIN", SQLITE_ERROR);
      assert.equal(b.inTransaction, true);
      h.event("begin-result", "NestedBegin", "AlreadyOpen", true);
      h.event("prior-transaction", "AutocommitOff", "PriorOwner", true);
      b.run("ROLLBACK");
      a.run("ROLLBACK");
    },
  ],
  [
    "test_rollback_reader_blocks_only_commit",
    (h) => {
      const { a, b } = h;
      assert.deepEqual(h.fetchOne(a, "PRAGMA journal_mode"), ["delete"]);
      h.event("journal-policy", "DurableMode", "ModeKnown");
      b.run("BEGIN");
      assert.deepEqual(h.fetchOne(b, "SELECT version FROM tasks"), [1]);
      a.run("BEGIN IMMEDIATE");
      a.run("UPDATE tasks SET version = version + 1");
      h.event("pending-write", "WritesFinished", "StatementsClosed");
      h.rejected(a, "COMMIT", SQLITE_BUSY);
      assert.equal(a.inTransaction, true);
      assert.deepEqual(h.fetchOne(a, "SELECT version FROM tasks"), [2]);
      assert.deepEqual(h.fetchOne(b, "SELECT version FROM tasks"), [1]);
      h.event("commit-busy", "ReaderBusy", "RetryCommitOnly", true);
      // The writer has PENDING access. New readers cannot prolong this wait.
      const c = h.openDb();
      h.rejected(c, "SELECT * FROM tasks", SQLITE_BUSY);
      h.event("shared-lock", "SharedDenied", "OpenBlocked", true);
      b.run("ROLLBACK");
      a.run("COMMIT");
      assert.equal(a.inTransaction, false);
      assert.deepEqual(h.fetchOne(c, "SELECT version FROM tasks"), [2]);
      h.event("commit-busy", "CommitOk", "CommitConfirmed");
      h.event("return-handle", "SessionReleased", "Returnable");
    },
  ],
];

function main(): void {
  const checks = declarations();
  const mem = new Database(":memory:");
  const version = (mem.query("SELECT sqlite_version()").values()[0]?.[0] as string) ?? "unknown";
  mem.close();

  const tests = [...coreTests, ...createSqliteCases(sqliteC)];
  let failures = 0;
  for (const [name, fn] of tests) {
    const harness = new SQLiteHarness(checks);
    try {
      fn(harness);
      process.stderr.write(`${name} ... ok\n`);
    } catch (error) {
      failures++;
      process.stderr.write(`${name} ... FAIL\n`);
      console.error(error);
    } finally {
      harness.close();
    }
  }

  const distinctChecks = new Set([...OBSERVED].map((entry) => entry.split("/")[0]));
  console.log(
    `SQLite ${version}: ${OBSERVED.size} observed branches across ${distinctChecks.size} database checks`,
  );
  if (failures > 0) {
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
