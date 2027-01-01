/**
 * Run with Bun 1.5+ from any directory: bun apps/web/scripts/test-database-sqlite.ts
 *
 * Probe real SQLite outcomes in private temporary files. This checks the event to
 * receipt mapping in dbRelational.ts, independently of generated Blood tests.
 * No system database, external service, network or installed package.
 */

import assert from "node:assert/strict";
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { dlopen, FFIType, ptr, suffix, type Pointer } from "bun:ffi";
import { relational } from "../src/catalogue/databases/dbRelational.ts";

const SQLITE_OK = 0;
const SQLITE_ERROR = 1;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_DONE = 101;
const SQLITE_BUSY_SNAPSHOT = 517;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
const SQLITE_CONSTRAINT_UNIQUE = 2067;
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

class SQLiteHarness {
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

const tests: [string, (h: SQLiteHarness) => void][] = [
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
  [
    "test_wal_snapshot_requires_a_new_read",
    (h) => {
      const { a, b } = h;
      assert.deepEqual(h.fetchOne(a, "PRAGMA journal_mode=WAL"), ["wal"]);
      assert.deepEqual(h.fetchOne(a, "PRAGMA read_uncommitted"), [0]);
      a.run("BEGIN");
      assert.deepEqual(h.fetchOne(a, "SELECT version FROM tasks"), [1]);
      b.run("UPDATE tasks SET version = 2");
      assert.deepEqual(h.fetchOne(a, "SELECT version FROM tasks"), [1]);
      h.event("dirty-read", "IsolatedReader", "Isolated");
      h.rejected(a, "UPDATE tasks SET version = 3", SQLITE_BUSY_SNAPSHOT);
      assert.equal(a.inTransaction, true);
      h.event("read-promotion", "SnapshotSuperseded", "RestartReads", true);
      a.run("ROLLBACK");
      a.run("BEGIN");
      assert.deepEqual(h.fetchOne(a, "SELECT version FROM tasks"), [2]);
      const changed = a.run("UPDATE tasks SET version = 3 WHERE version = 2").changes;
      assert.equal(changed, 1);
      h.event("read-promotion", "WriterEstablished", "Writable");
      a.run("COMMIT");
      assert.deepEqual(h.fetchOne(b, "SELECT version FROM tasks"), [3]);
    },
  ],
  [
    "test_nested_batch_and_error_scope",
    (h) => {
      const { a, b } = h;
      a.run("BEGIN");
      a.run("SAVEPOINT batch");
      a.run("INSERT INTO tasks VALUES(2, 2)");
      a.run("SAVEPOINT batch");
      a.run("INSERT INTO tasks VALUES(3, 3)");
      a.run("ROLLBACK TO batch");
      assert.deepEqual(h.fetchAll(a, "SELECT id FROM tasks ORDER BY id"), [[1], [2]]);
      h.event("savepoint-target", "NameShadowed", "WrongBoundary", true);
      h.event("inner-release", "BatchRewound", "BatchDiscarded", true);
      a.run("RELEASE batch");
      a.run("RELEASE batch");
      assert.equal(a.inTransaction, true);
      assert.deepEqual(h.fetchOne(b, "SELECT count(*) FROM tasks"), [1]);
      h.event("inner-release", "NestedRelease", "ParentPending");
      h.rejected(a, "ROLLBACK TO batch", SQLITE_ERROR);
      h.event("savepoint-target", "MarkAbsent", "MissingMark", true);
      h.rejected(a, "INSERT INTO tasks VALUES(3, 2)", SQLITE_CONSTRAINT_UNIQUE);
      assert.equal(a.inTransaction, true);
      assert.deepEqual(h.fetchOne(a, "SELECT count(*) FROM tasks"), [2]);
      h.event("error-scope", "StatementFailed", "PartialBatch", true);
      h.rejected(a, "INSERT OR ROLLBACK INTO tasks VALUES(3, 2)", SQLITE_CONSTRAINT_UNIQUE);
      assert.equal(a.inTransaction, false);
      assert.deepEqual(h.fetchOne(a, "SELECT count(*) FROM tasks"), [1]);
      h.event("error-scope", "ErrorRolledBack", "ParentGone", true);
      a.run("SAVEPOINT outside");
      a.run("INSERT INTO tasks VALUES(2, 2)");
      a.run("RELEASE outside");
      assert.equal(a.inTransaction, false);
      assert.deepEqual(h.fetchOne(b, "SELECT count(*) FROM tasks"), [2]);
      h.event("inner-release", "OutermostRelease", "UnexpectedCommit", true);
    },
  ],
  [
    "test_write_statement_and_blob_block_commit",
    (h) => {
      const { a, b } = h;
      a.run("CREATE TABLE files(payload BLOB)");
      a.run("BEGIN");
      const stmt = a.prepare("INSERT INTO files VALUES(zeroblob(4)) RETURNING rowid");
      const iter = stmt.iterate();
      try {
        const first = iter.next();
        assert.equal(first.done, false);
        assert.deepEqual(first.value, { rowid: 1 });
        h.rejected(a, "COMMIT", SQLITE_BUSY);
        assert.equal(a.inTransaction, true);
        h.event("pending-write", "WriteCursor", "BusyStatement", true);
        const tail = iter.next();
        assert.equal(tail.done, true);
      } finally {
        stmt.finalize();
      }
      a.run("COMMIT");

      const raw = h.openRaw();
      raw.execOk("BEGIN");
      const blob = raw.openBlob("files", "payload", 1n, 1);
      try {
        const data = Buffer.from("data", "utf8");
        assert.equal(sqliteC.sqlite3_blob_write(blob, ptr(data), data.length, 0), SQLITE_OK);
        assert.equal(raw.exec("COMMIT"), SQLITE_BUSY);
        assert.equal(raw.inTransaction, true);
        h.event("pending-write", "OpenBlob", "BlobOutstanding", true);
      } finally {
        assert.equal(sqliteC.sqlite3_blob_close(blob), SQLITE_OK);
      }
      raw.execOk("COMMIT");
      const row = h.fetchOne(b, "SELECT payload FROM files");
      assert.ok(row !== undefined);
      assert.deepEqual(Buffer.from(row[0] as Uint8Array), Buffer.from("data", "utf8"));
    },
  ],
  [
    "test_hot_journal_recovery_after_writer_exit",
    (h) => {
      // Only the child process touches this new test database before recovery.
      // Dirty more pages than the tiny cache can retain so rollback data spills.
      const dbPath = join(h.root, "interrupted.db");
      const script = `
        import { Database } from "bun:sqlite";
        import { dlopen, FFIType } from "bun:ffi";
        const libcName = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
        const libc = dlopen(libcName, {
          _exit: { args: [FFIType.i32], returns: FFIType.void },
        });
        const db = new Database(process.argv[1], { create: true, readwrite: true });
        db.run("PRAGMA journal_mode=DELETE");
        db.run("PRAGMA synchronous=FULL");
        db.run("PRAGMA cache_size=5");
        db.run("PRAGMA cache_spill=ON");
        db.run("CREATE TABLE sample(id INTEGER PRIMARY KEY, version INTEGER, payload BLOB)");
        db.run("BEGIN");
        const ins = db.prepare("INSERT INTO sample VALUES(?, 1, zeroblob(3500))");
        for (let i = 0; i < 256; i++) ins.run(i);
        db.run("COMMIT");
        db.run("BEGIN IMMEDIATE");
        db.run("UPDATE sample SET version=2");
        libc.symbols._exit(0);
      `;
      const result = Bun.spawnSync([process.execPath, "-e", script, dbPath], {
        timeout: 30_000,
        stdout: "pipe",
        stderr: "pipe",
      });
      assert.equal(result.exitCode, 0, result.stderr.toString("utf8"));
      const journal = join(h.root, "interrupted.db-journal");
      assert.ok(statSync(journal).size > 512);
      const header = Buffer.alloc(8);
      const fd = openSync(journal, "r");
      try {
        assert.equal(readSync(fd, header, 0, 8, 0), 8);
      } finally {
        closeSync(fd);
      }
      assert.notDeepEqual(header, Buffer.alloc(8));
      const recovered = h.openDb("interrupted.db");
      assert.deepEqual(
        h.fetchAll(recovered, "SELECT version, count(*) FROM sample GROUP BY version"),
        [[1, 256]],
      );
      assert.equal(existsSync(journal), false);
      h.event("hot-journal", "RecoveryClear", "ConsistentOpen");
    },
  ],
  [
    "test_rebuild_with_references_and_reader_contention",
    (h) => {
      const { a, b } = h;
      a.run("PRAGMA foreign_keys=ON");
      assert.deepEqual(h.fetchOne(a, "PRAGMA foreign_keys"), [1]);
      h.event("fk-capability", "EnforcementOn", "OriginalOn");
      a.run("CREATE TABLE refs(task_id REFERENCES tasks(id))");
      a.run("INSERT INTO refs VALUES(1)");
      a.run("CREATE INDEX task_versions ON tasks(version DESC)");
      a.run("BEGIN");
      a.run("PRAGMA foreign_keys=OFF");
      assert.deepEqual(h.fetchOne(a, "PRAGMA foreign_keys"), [1]);
      h.event("fk-window", "NoEffect", "SettingUnchanged", true);
      a.run("ROLLBACK");
      a.run("PRAGMA foreign_keys=OFF");
      assert.deepEqual(h.fetchOne(a, "PRAGMA foreign_keys"), [0]);
      h.event("fk-window", "DisabledOutside", "WindowEstablished");
      b.run("BEGIN");
      assert.deepEqual(h.fetchAll(b, "SELECT * FROM tasks"), [[1, 1]]);
      a.run("BEGIN IMMEDIATE");
      const catalog =
        "SELECT name, sql FROM sqlite_schema WHERE tbl_name='tasks' AND type='index' AND sql IS NOT NULL";
      const indexes = h.fetchAll(a, catalog);
      assert.deepEqual(
        indexes.map(([name]) => name),
        ["task_versions"],
      );
      h.event("schema-inventory", "DefinitionsCaptured", "InventoryReady");
      a.run("CREATE TABLE new_tasks(id INTEGER PRIMARY KEY, version INTEGER NOT NULL UNIQUE, state TEXT)");
      assert.deepEqual(h.fetchOne(a, "SELECT count(*) FROM new_tasks"), [0]);
      assert.deepEqual(h.fetchOne(a, "SELECT count(*) FROM tasks"), [1]);
      h.event("shadow-name", "ShadowCreated", "ReplacementReady");
      a.run("INSERT INTO new_tasks SELECT id, version, 'ready' FROM tasks");
      assert.deepEqual(h.fetchAll(a, "SELECT * FROM new_tasks"), [[1, 1, "ready"]]);
      h.event("copy-map", "RowsVerified", "CopyMatched");
      a.run("DROP TABLE tasks");
      a.run("ALTER TABLE new_tasks RENAME TO tasks");
      assert.deepEqual(h.fetchOne(a, "SELECT state FROM tasks"), ["ready"]);
      h.event("table-switch", "FinalNameBound", "NameRestored");
      for (const [, statement] of indexes) {
        a.run(statement as string);
      }
      assert.deepEqual(h.fetchAll(a, catalog), indexes);
      h.event("dependent-repair", "DependenciesRestored", "DefinitionsReady");
      a.run("SAVEPOINT invalid_child");
      a.run("INSERT INTO refs VALUES(99)");
      assert.deepEqual(h.fetchAll(a, "PRAGMA foreign_key_check"), [["refs", 2, "tasks", 0]]);
      h.event("fk-audit", "ViolationRows", "DanglingReference", true);
      a.run("ROLLBACK TO invalid_child");
      a.run("RELEASE invalid_child");
      assert.deepEqual(h.fetchAll(a, "PRAGMA foreign_key_check"), []);
      h.event("fk-audit", "NoViolations", "ReferencesValid");
      a.run("PRAGMA user_version=2");
      h.rejected(a, "COMMIT", SQLITE_BUSY);
      assert.equal(a.inTransaction, true);
      h.event("schema-commit", "MigrationPending", "ExclusiveWait", true);
      b.run("ROLLBACK");
      a.run("COMMIT");
      assert.deepEqual(h.fetchOne(b, "PRAGMA user_version"), [2]);
      assert.deepEqual(h.fetchAll(b, "SELECT * FROM tasks"), [[1, 1, "ready"]]);
      h.event("schema-commit", "MigrationDurable", "SchemaPublished");
      a.run("PRAGMA foreign_keys=ON");
      assert.deepEqual(h.fetchOne(a, "PRAGMA foreign_keys"), [1]);
      h.rejected(a, "INSERT INTO refs VALUES(99)", SQLITE_CONSTRAINT_FOREIGNKEY);
      h.event("fk-restored", "OriginalRestored", "PolicyRestored");
    },
  ],
  [
    "test_backup_busy_versus_source_writer",
    (h) => {
      const source = h.openRaw("case.db");
      const destination = h.openRaw("busy.db");
      const other = h.openRaw("busy.db");

      class StopOnFirstStep extends Error {
        constructor(readonly status: number) {
          super(`status=${status}`);
        }
      }

      const observe = (status: number) => {
        throw new StopOnFirstStep(status);
      };

      other.execOk("BEGIN IMMEDIATE");
      let external: StopOnFirstStep | undefined;
      try {
        source.backupTo(destination, { pages: 1, progress: observe });
      } catch (err) {
        if (err instanceof StopOnFirstStep) external = err;
        else throw err;
      }
      assert.ok(external !== undefined, "Expected StopOnFirstStep on external contention");
      assert.equal(external.status, SQLITE_BUSY);
      h.event("backup-lock", "BackupBusy", "ExternalContention", true);
      other.execOk("ROLLBACK");

      source.execOk("BEGIN IMMEDIATE");
      source.execOk("UPDATE tasks SET version=2");
      let local: StopOnFirstStep | undefined;
      try {
        source.backupTo(destination, { pages: 1, progress: observe });
      } catch (err) {
        if (err instanceof StopOnFirstStep) local = err;
        else throw err;
      }
      assert.ok(local !== undefined, "Expected StopOnFirstStep on source writer");
      // SQLite 3.53.4 backup.c returns BUSY here, while the C API
      // reference describes LOCKED. The source writer distinguishes them.
      assert.equal(source.inTransaction, true);
      assert.ok(local.status === SQLITE_BUSY || local.status === SQLITE_LOCKED);
      const version = (h.fetchOne(h.a, "SELECT sqlite_version()")?.[0] as string) ?? "";
      if (version === "3.53.4") {
        assert.equal(local.status, SQLITE_BUSY);
      }
      h.event("backup-lock", "SourceLocked", "SourceWriter", true);
      source.execOk("ROLLBACK");
    },
  ],
  [
    "test_backup_interruption_and_independent_validation",
    (h) => {
      const { a } = h;
      a.run("CREATE TABLE refs(task_id REFERENCES tasks(id))");
      a.run("INSERT INTO refs VALUES(1)");
      assert.ok((h.fetchOne(a, "PRAGMA page_count")?.[0] as number) > 1);
      const dst = h.openDb("copy.db");
      assert.notEqual(
        h.fetchOne(a, "PRAGMA database_list")?.[2],
        h.fetchOne(dst, "PRAGMA database_list")?.[2],
      );
      h.event("backup-identity", "HandlesDistinct", "EndpointsMapped");

      const srcRaw = h.openRaw("case.db");
      const dstRaw = h.openRaw("copy.db");
      dstRaw.execOk("CREATE TABLE marker(v)");
      dstRaw.execOk("BEGIN IMMEDIATE");
      assert.throws(() => {
        srcRaw.backupTo(dstRaw, { pages: 1 });
      });
      h.event("backup-idle", "DestinationInUse", "BusyDestination", true);
      dstRaw.execOk("ROLLBACK");
      assert.equal(dstRaw.inTransaction, false);
      h.event("backup-idle", "IdleDestination", "DestinationAvailable");
      assert.deepEqual(h.fetchOne(dst, "PRAGMA page_size"), h.fetchOne(a, "PRAGMA page_size"));
      h.event("copy-pagesize", "PagesCompatible", "WritableDestination");

      class StopCopy extends Error {}

      assert.throws(() => {
        srcRaw.backupTo(dstRaw, {
          pages: 1,
          progress(status, remaining, total) {
            assert.equal(status, SQLITE_OK);
            assert.ok(remaining > 0);
            assert.ok(remaining < total);
            h.event("copy-done", "MorePages", "CopyIncomplete", true);
            throw new StopCopy();
          },
        });
      }, StopCopy);
      // An abandoned backup must not replace the committed destination.
      assert.deepEqual(h.fetchAll(dst, "SELECT * FROM marker"), []);

      const samples: [number, number, number][] = [];
      const collect = (status: number, remaining: number, total: number) => {
        assert.ok(status === SQLITE_OK || status === SQLITE_DONE);
        samples.push([status, remaining, total]);
      };

      srcRaw.backupTo(dstRaw, { pages: 1, progress: collect });
      assert.ok(samples.length > 1);
      h.event("copy-handle", "BackupObject", "HandleAcquired");
      h.event("copy-isolation", "DestinationPrivate", "ExclusiveUse");
      h.event("backup-lock", "StepUnblocked", "NoLockConflict");
      h.event("backup-fatal", "TransferHealthy", "StepAccepted");
      assert.deepEqual(samples.at(-1), [SQLITE_DONE, 0, samples[0]![2]]);
      h.event("copy-progress", "CurrentSample", "ProgressBound");
      h.event("copy-done", "AllPages", "TransferComplete");
      dstRaw.close();
      dst.close();

      const copy = h.openDb("copy.db");
      assert.deepEqual(h.fetchAll(copy, "SELECT * FROM tasks"), [[1, 1]]);
      assert.deepEqual(h.fetchAll(copy, "PRAGMA integrity_check"), [["ok"]]);
      h.event("copy-structure", "IntegrityOk", "StructureVerified");
      assert.deepEqual(h.fetchAll(copy, "PRAGMA foreign_key_check"), []);
      h.event("copy-references", "CopyRelationsValid", "CopyVerified");

      // A different copy can be structurally sound yet contain an orphan.
      a.run("PRAGMA foreign_keys=OFF");
      a.run("INSERT INTO refs VALUES(999)");
      const otherRaw = h.openRaw("orphan.db");
      srcRaw.backupTo(otherRaw, { pages: 1, progress: collect });
      otherRaw.close();
      const inspected = h.openDb("orphan.db");
      assert.deepEqual(h.fetchAll(inspected, "PRAGMA integrity_check"), [["ok"]]);
      assert.deepEqual(h.fetchAll(inspected, "PRAGMA foreign_key_check"), [["refs", 2, "tasks", 0]]);
      h.event("copy-references", "CopyRelationsBroken", "CopyOrphans", true);
    },
  ],
];

function main(): void {
  const checks = declarations();
  const mem = new Database(":memory:");
  const version = (mem.query("SELECT sqlite_version()").values()[0]?.[0] as string) ?? "unknown";
  mem.close();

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
