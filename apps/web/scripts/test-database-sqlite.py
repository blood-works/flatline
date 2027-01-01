"""Run with Python 3.11+ and Node 22.24+ from any directory.

Probe real SQLite outcomes in private temporary files. This checks the event to
receipt mapping in dbRelational.ts, independently of generated Blood tests.
No system database, external service, network or installed Python package.
"""

from contextlib import ExitStack, closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


WEB = Path(__file__).resolve().parents[1]
OBSERVED = set()


def declarations():
    script = """
      import { relational } from './src/catalogue/dbRelational.ts';
      const systems = relational.filter(s => s.engine === "SQLite");
      const rows = systems.flatMap(s => s.workflows.flatMap(w =>
        w.slice(4).map(([slug, , , , , ...branches]) => ["db." + slug,
          branches.map(([event, , end], i) => [event, end, i === 0])])));
      console.log(JSON.stringify(rows));
    """
    output = subprocess.check_output(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", script],
        cwd=WEB, text=True, timeout=30,
    )
    rows = json.loads(output)
    checks = {slug: {event: (end, passes) for event, end, passes in branches}
              for slug, branches in rows}
    if not rows or len(checks) != len(rows) or any(len(checks[k]) != len(v) for k, v in rows):
        raise AssertionError("Missing or duplicate SQLite declarations")
    return checks


class SQLiteCases(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.checks = declarations()

    @classmethod
    def tearDownClass(cls):
        print(f"SQLite {sqlite3.sqlite_version}: {len(OBSERVED)} observed branches across "
              f"{len({key for key, _ in OBSERVED})} database checks")

    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(TemporaryDirectory(prefix="flatline-db-")))
        self.a = self.open_db()
        self.b = self.open_db()
        self.assertEqual(self.a.execute("PRAGMA journal_mode=DELETE").fetchone(), ("delete",))
        self.a.execute("CREATE TABLE tasks(id INTEGER PRIMARY KEY, version INTEGER UNIQUE)")
        self.a.execute("INSERT INTO tasks VALUES(1, 1)")

    def open_db(self, name="case.db"):
        connection = sqlite3.connect(self.root / name, isolation_level=None, timeout=0)
        return self.stack.enter_context(closing(connection))

    def event(self, suffix, event, expected_end, *, stop=False):
        key = "db.sqlite-" + suffix
        self.assertIn(key, self.checks)
        self.assertIn(event, self.checks[key])
        self.assertEqual(self.checks[key][event], (expected_end, not stop), (key, event))
        OBSERVED.add((key, event))

    def rejected(self, connection, sql, code):
        with self.assertRaises(sqlite3.Error) as error:
            connection.execute(sql)
        self.assertEqual(error.exception.sqlite_errorcode, code, sql)

    def test_writer_reservation_and_deferred_promotion(self):
        a, b = self.a, self.b
        self.assertFalse(a.in_transaction)
        self.event("prior-transaction", "AutocommitOn", "CleanSession")
        a.execute("BEGIN IMMEDIATE")
        self.assertTrue(a.in_transaction)
        self.event("begin-result", "BeginAccepted", "Begun")
        self.event("writer-reservation", "ReservationHeld", "WriterReserved")
        self.rejected(b, "BEGIN IMMEDIATE", sqlite3.SQLITE_BUSY)
        self.assertFalse(b.in_transaction)
        self.event("begin-result", "BusyBegin", "WriterOccupied", stop=True)
        self.event("writer-reservation", "ReservationDenied", "WriterConflict", stop=True)
        b.execute("BEGIN DEFERRED")
        self.assertEqual(b.execute("SELECT version FROM tasks").fetchone(), (1,))
        self.event("shared-lock", "SharedGranted", "ReadAdmitted")
        self.rejected(b, "UPDATE tasks SET version = 2", sqlite3.SQLITE_BUSY)
        self.assertTrue(b.in_transaction)
        self.event("read-promotion", "PromotionBusy", "PromotionBlocked", stop=True)
        self.rejected(b, "BEGIN", sqlite3.SQLITE_ERROR)
        self.assertTrue(b.in_transaction)
        self.event("begin-result", "NestedBegin", "AlreadyOpen", stop=True)
        self.event("prior-transaction", "AutocommitOff", "PriorOwner", stop=True)
        b.rollback()
        a.rollback()

    def test_rollback_reader_blocks_only_commit(self):
        a, b = self.a, self.b
        self.assertEqual(a.execute("PRAGMA journal_mode").fetchone(), ("delete",))
        self.event("journal-policy", "DurableMode", "ModeKnown")
        b.execute("BEGIN")
        self.assertEqual(b.execute("SELECT version FROM tasks").fetchone(), (1,))
        a.execute("BEGIN IMMEDIATE")
        a.execute("UPDATE tasks SET version = version + 1").close()
        self.event("pending-write", "WritesFinished", "StatementsClosed")
        self.rejected(a, "COMMIT", sqlite3.SQLITE_BUSY)
        self.assertTrue(a.in_transaction)
        self.assertEqual(a.execute("SELECT version FROM tasks").fetchone(), (2,))
        self.assertEqual(b.execute("SELECT version FROM tasks").fetchone(), (1,))
        self.event("commit-busy", "ReaderBusy", "RetryCommitOnly", stop=True)
        # The writer has PENDING access. New readers cannot prolong this wait.
        c = self.open_db()
        self.rejected(c, "SELECT * FROM tasks", sqlite3.SQLITE_BUSY)
        self.event("shared-lock", "SharedDenied", "OpenBlocked", stop=True)
        b.rollback()
        a.execute("COMMIT")
        self.assertFalse(a.in_transaction)
        self.assertEqual(c.execute("SELECT version FROM tasks").fetchone(), (2,))
        self.event("commit-busy", "CommitOk", "CommitConfirmed")
        self.event("return-handle", "SessionReleased", "Returnable")

    def test_wal_snapshot_requires_a_new_read(self):
        a, b = self.a, self.b
        self.assertEqual(a.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        self.assertEqual(a.execute("PRAGMA read_uncommitted").fetchone(), (0,))
        a.execute("BEGIN")
        self.assertEqual(a.execute("SELECT version FROM tasks").fetchone(), (1,))
        b.execute("UPDATE tasks SET version = 2")
        self.assertEqual(a.execute("SELECT version FROM tasks").fetchone(), (1,))
        self.event("dirty-read", "IsolatedReader", "Isolated")
        self.rejected(a, "UPDATE tasks SET version = 3", sqlite3.SQLITE_BUSY_SNAPSHOT)
        self.assertTrue(a.in_transaction)
        self.event("read-promotion", "SnapshotSuperseded", "RestartReads", stop=True)
        a.rollback()
        a.execute("BEGIN")
        self.assertEqual(a.execute("SELECT version FROM tasks").fetchone(), (2,))
        changed = a.execute("UPDATE tasks SET version = 3 WHERE version = 2").rowcount
        self.assertEqual(changed, 1)
        self.event("read-promotion", "WriterEstablished", "Writable")
        a.commit()
        self.assertEqual(b.execute("SELECT version FROM tasks").fetchone(), (3,))

    def test_nested_batch_and_error_scope(self):
        a = self.a
        a.execute("BEGIN")
        a.execute("SAVEPOINT batch")
        a.execute("INSERT INTO tasks VALUES(2, 2)")
        a.execute("SAVEPOINT batch")
        a.execute("INSERT INTO tasks VALUES(3, 3)")
        a.execute("ROLLBACK TO batch")
        self.assertEqual(a.execute("SELECT id FROM tasks ORDER BY id").fetchall(), [(1,), (2,)])
        self.event("savepoint-target", "NameShadowed", "WrongBoundary", stop=True)
        self.event("inner-release", "BatchRewound", "BatchDiscarded", stop=True)
        a.execute("RELEASE batch")
        a.execute("RELEASE batch")
        self.assertTrue(a.in_transaction)
        self.assertEqual(self.b.execute("SELECT count(*) FROM tasks").fetchone(), (1,))
        self.event("inner-release", "NestedRelease", "ParentPending")
        self.rejected(a, "ROLLBACK TO batch", sqlite3.SQLITE_ERROR)
        self.event("savepoint-target", "MarkAbsent", "MissingMark", stop=True)
        self.rejected(a, "INSERT INTO tasks VALUES(3, 2)", sqlite3.SQLITE_CONSTRAINT_UNIQUE)
        self.assertTrue(a.in_transaction)
        self.assertEqual(a.execute("SELECT count(*) FROM tasks").fetchone(), (2,))
        self.event("error-scope", "StatementFailed", "PartialBatch", stop=True)
        self.rejected(a, "INSERT OR ROLLBACK INTO tasks VALUES(3, 2)", sqlite3.SQLITE_CONSTRAINT_UNIQUE)
        self.assertFalse(a.in_transaction)
        self.assertEqual(a.execute("SELECT count(*) FROM tasks").fetchone(), (1,))
        self.event("error-scope", "ErrorRolledBack", "ParentGone", stop=True)
        a.execute("SAVEPOINT outside")
        a.execute("INSERT INTO tasks VALUES(2, 2)")
        a.execute("RELEASE outside")
        self.assertFalse(a.in_transaction)
        self.assertEqual(self.b.execute("SELECT count(*) FROM tasks").fetchone(), (2,))
        self.event("inner-release", "OutermostRelease", "UnexpectedCommit", stop=True)

    def test_write_statement_and_blob_block_commit(self):
        a = self.a
        a.execute("CREATE TABLE files(payload BLOB)")
        a.execute("BEGIN")
        with closing(a.execute("INSERT INTO files VALUES(zeroblob(4)) RETURNING rowid")) as cursor:
            self.rejected(a, "COMMIT", sqlite3.SQLITE_BUSY)
            self.assertTrue(a.in_transaction)
            self.event("pending-write", "WriteCursor", "BusyStatement", stop=True)
            self.assertEqual(cursor.fetchall(), [(1,)])
        with a.blobopen("files", "payload", 1) as blob:
            blob.write(b"data")
            self.rejected(a, "COMMIT", sqlite3.SQLITE_BUSY)
            self.assertTrue(a.in_transaction)
            self.event("pending-write", "OpenBlob", "BlobOutstanding", stop=True)
        a.commit()
        self.assertEqual(self.b.execute("SELECT payload FROM files").fetchone(), (b"data",))

    def test_hot_journal_recovery_after_writer_exit(self):
        # Only the child process touches this new test database before recovery.
        # Dirty more pages than the tiny cache can retain so rollback data spills.
        path = self.root / "interrupted.db"
        script = """
import os
import sqlite3
import sys

db = sqlite3.connect(sys.argv[1], isolation_level=None)
db.execute("PRAGMA journal_mode=DELETE")
db.execute("PRAGMA synchronous=FULL")
db.execute("PRAGMA cache_size=5")
db.execute("PRAGMA cache_spill=ON")
db.execute("CREATE TABLE sample(id INTEGER PRIMARY KEY, version INTEGER, payload BLOB)")
db.execute("BEGIN")
db.executemany("INSERT INTO sample VALUES(?, 1, zeroblob(3500))", [(i,) for i in range(256)])
db.execute("COMMIT")
db.execute("BEGIN IMMEDIATE")
db.execute("UPDATE sample SET version=2")
os._exit(0)
"""
        subprocess.run([sys.executable, "-I", "-c", script, str(path)], check=True, timeout=30)
        journal = self.root / "interrupted.db-journal"
        self.assertGreater(journal.stat().st_size, 512)
        with journal.open("rb") as handle:
            self.assertNotEqual(handle.read(8), bytes(8))
        recovered = self.open_db(path.name)
        self.assertEqual(recovered.execute("SELECT version, count(*) FROM sample GROUP BY version").fetchall(),
                         [(1, 256)])
        self.assertFalse(journal.exists())
        self.event("hot-journal", "RecoveryClear", "ConsistentOpen")

    def test_rebuild_with_references_and_reader_contention(self):
        a, b = self.a, self.b
        a.execute("PRAGMA foreign_keys=ON")
        self.assertEqual(a.execute("PRAGMA foreign_keys").fetchone(), (1,))
        self.event("fk-capability", "EnforcementOn", "OriginalOn")
        a.execute("CREATE TABLE refs(task_id REFERENCES tasks(id))")
        a.execute("INSERT INTO refs VALUES(1)")
        a.execute("CREATE INDEX task_versions ON tasks(version DESC)")
        a.execute("BEGIN")
        a.execute("PRAGMA foreign_keys=OFF")
        self.assertEqual(a.execute("PRAGMA foreign_keys").fetchone(), (1,))
        self.event("fk-window", "NoEffect", "SettingUnchanged", stop=True)
        a.rollback()
        a.execute("PRAGMA foreign_keys=OFF")
        self.assertEqual(a.execute("PRAGMA foreign_keys").fetchone(), (0,))
        self.event("fk-window", "DisabledOutside", "WindowEstablished")
        b.execute("BEGIN")
        self.assertEqual(b.execute("SELECT * FROM tasks").fetchall(), [(1, 1)])
        a.execute("BEGIN IMMEDIATE")
        catalog = "SELECT name, sql FROM sqlite_schema WHERE tbl_name='tasks' AND type='index' AND sql IS NOT NULL"
        indexes = a.execute(catalog).fetchall()
        self.assertEqual([name for name, _ in indexes], ["task_versions"])
        self.event("schema-inventory", "DefinitionsCaptured", "InventoryReady")
        a.execute("CREATE TABLE new_tasks(id INTEGER PRIMARY KEY, version INTEGER NOT NULL UNIQUE, state TEXT)")
        self.assertEqual(a.execute("SELECT count(*) FROM new_tasks").fetchone(), (0,))
        self.assertEqual(a.execute("SELECT count(*) FROM tasks").fetchone(), (1,))
        self.event("shadow-name", "ShadowCreated", "ReplacementReady")
        a.execute("INSERT INTO new_tasks SELECT id, version, 'ready' FROM tasks")
        self.assertEqual(a.execute("SELECT * FROM new_tasks").fetchall(), [(1, 1, "ready")])
        self.event("copy-map", "RowsVerified", "CopyMatched")
        a.execute("DROP TABLE tasks")
        a.execute("ALTER TABLE new_tasks RENAME TO tasks")
        self.assertEqual(a.execute("SELECT state FROM tasks").fetchone(), ("ready",))
        self.event("table-switch", "FinalNameBound", "NameRestored")
        for _, statement in indexes:
            a.execute(statement)
        self.assertEqual(a.execute(catalog).fetchall(), indexes)
        self.event("dependent-repair", "DependenciesRestored", "DefinitionsReady")
        a.execute("SAVEPOINT invalid_child")
        a.execute("INSERT INTO refs VALUES(99)")
        self.assertEqual(a.execute("PRAGMA foreign_key_check").fetchall(), [("refs", 2, "tasks", 0)])
        self.event("fk-audit", "ViolationRows", "DanglingReference", stop=True)
        a.execute("ROLLBACK TO invalid_child")
        a.execute("RELEASE invalid_child")
        self.assertEqual(a.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.event("fk-audit", "NoViolations", "ReferencesValid")
        a.execute("PRAGMA user_version=2")
        self.rejected(a, "COMMIT", sqlite3.SQLITE_BUSY)
        self.assertTrue(a.in_transaction)
        self.event("schema-commit", "MigrationPending", "ExclusiveWait", stop=True)
        b.rollback()
        a.execute("COMMIT")
        self.assertEqual(b.execute("PRAGMA user_version").fetchone(), (2,))
        self.assertEqual(b.execute("SELECT * FROM tasks").fetchall(), [(1, 1, "ready")])
        self.event("schema-commit", "MigrationDurable", "SchemaPublished")
        a.execute("PRAGMA foreign_keys=ON")
        self.assertEqual(a.execute("PRAGMA foreign_keys").fetchone(), (1,))
        self.rejected(a, "INSERT INTO refs VALUES(99)", sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY)
        self.event("fk-restored", "OriginalRestored", "PolicyRestored")

    def test_backup_busy_versus_source_writer(self):
        destination = self.open_db("busy.db")
        other = self.open_db("busy.db")

        class StopOnFirstStep(Exception):
            pass

        # The Python wrapper would otherwise retry these statuses itself.
        def observe(status, _remaining, _total):
            raise StopOnFirstStep(status)

        other.execute("BEGIN IMMEDIATE")
        with self.assertRaises(StopOnFirstStep) as external:
            self.a.backup(destination, pages=1, progress=observe, sleep=0)
        self.assertEqual(external.exception.args, (sqlite3.SQLITE_BUSY,))
        self.event("backup-lock", "BackupBusy", "ExternalContention", stop=True)
        other.rollback()
        self.a.execute("BEGIN IMMEDIATE")
        self.a.execute("UPDATE tasks SET version=2")
        with self.assertRaises(StopOnFirstStep) as local:
            self.a.backup(destination, pages=1, progress=observe, sleep=0)
        # SQLite 3.53.4 backup.c returns BUSY here, while the C API
        # reference describes LOCKED. The source writer distinguishes them.
        self.assertTrue(self.a.in_transaction)
        self.assertIn(local.exception.args, [(sqlite3.SQLITE_BUSY,), (sqlite3.SQLITE_LOCKED,)])
        if sqlite3.sqlite_version_info == (3, 53, 4):
            self.assertEqual(local.exception.args, (sqlite3.SQLITE_BUSY,))
        self.event("backup-lock", "SourceLocked", "SourceWriter", stop=True)
        self.a.rollback()

    def test_backup_interruption_and_independent_validation(self):
        a = self.a
        a.execute("CREATE TABLE refs(task_id REFERENCES tasks(id))")
        a.execute("INSERT INTO refs VALUES(1)")
        self.assertGreater(a.execute("PRAGMA page_count").fetchone()[0], 1)
        dst = self.open_db("copy.db")
        self.assertNotEqual(a.execute("PRAGMA database_list").fetchone()[2],
                            dst.execute("PRAGMA database_list").fetchone()[2])
        self.event("backup-identity", "HandlesDistinct", "EndpointsMapped")
        dst.execute("CREATE TABLE marker(v)")
        dst.execute("BEGIN IMMEDIATE")
        with self.assertRaises(sqlite3.OperationalError):
            a.backup(dst, pages=1)
        self.event("backup-idle", "DestinationInUse", "BusyDestination", stop=True)
        dst.rollback()
        self.assertFalse(dst.in_transaction)
        self.event("backup-idle", "IdleDestination", "DestinationAvailable")
        self.assertEqual(dst.execute("PRAGMA page_size").fetchone(), a.execute("PRAGMA page_size").fetchone())
        self.event("copy-pagesize", "PagesCompatible", "WritableDestination")

        class StopCopy(Exception):
            pass

        def interrupt(status, remaining, total):
            self.assertEqual(status, sqlite3.SQLITE_OK)
            self.assertGreater(remaining, 0)
            self.assertLess(remaining, total)
            self.event("copy-done", "MorePages", "CopyIncomplete", stop=True)
            raise StopCopy

        with self.assertRaises(StopCopy):
            a.backup(dst, pages=1, progress=interrupt, sleep=0)
        # An abandoned backup must not replace the committed destination.
        self.assertEqual(dst.execute("SELECT * FROM marker").fetchall(), [])
        samples = []

        def collect(status, remaining, total):
            self.assertIn(status, (sqlite3.SQLITE_OK, sqlite3.SQLITE_DONE))
            samples.append((status, remaining, total))

        a.backup(dst, pages=1, progress=collect, sleep=0)
        self.assertGreater(len(samples), 1)
        self.event("copy-handle", "BackupObject", "HandleAcquired")
        self.event("copy-isolation", "DestinationPrivate", "ExclusiveUse")
        self.event("backup-lock", "StepUnblocked", "NoLockConflict")
        self.event("backup-fatal", "TransferHealthy", "StepAccepted")
        self.assertEqual(samples[-1], (sqlite3.SQLITE_DONE, 0, samples[0][2]))
        self.event("copy-progress", "CurrentSample", "ProgressBound")
        self.event("copy-done", "AllPages", "TransferComplete")
        # Python's wrapper hides the C finish return code, so do not assert it.
        dst.close()
        copy = self.open_db("copy.db")
        self.assertEqual(copy.execute("SELECT * FROM tasks").fetchall(), [(1, 1)])
        self.assertEqual(copy.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
        self.event("copy-structure", "IntegrityOk", "StructureVerified")
        self.assertEqual(copy.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.event("copy-references", "CopyRelationsValid", "CopyVerified")
        # A different copy can be structurally sound yet contain an orphan.
        a.execute("PRAGMA foreign_keys=OFF")
        a.execute("INSERT INTO refs VALUES(999)")
        other = self.open_db("orphan.db")
        a.backup(other, pages=1, progress=collect, sleep=0)
        other.close()
        inspected = self.open_db("orphan.db")
        self.assertEqual(inspected.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
        self.assertEqual(inspected.execute("PRAGMA foreign_key_check").fetchall(), [("refs", 2, "tasks", 0)])
        self.event("copy-references", "CopyRelationsBroken", "CopyOrphans", stop=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
