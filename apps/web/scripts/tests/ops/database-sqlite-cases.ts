import assert from "node:assert/strict";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { ptr } from "bun:ffi";
import type { SQLiteHarness, SqliteFfi } from "./test-database-sqlite.ts";

const SQLITE_OK = 0;
const SQLITE_ERROR = 1;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_DONE = 101;
const SQLITE_BUSY_SNAPSHOT = 517;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

export function createSqliteCases(sqliteC: SqliteFfi): [string, (h: SQLiteHarness) => void][] {
  return [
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
}
