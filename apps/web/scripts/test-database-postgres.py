"""PostgreSQL 17 behavioural checks for the first three dbPostgres systems.

Run python3 apps/web/scripts/test-database-postgres.py with Node, Docker and a
cached postgres:17-alpine. All SQL runs inside one disposable offline container.
The lost-commit case discards the reply at the client boundary, not a crash.
"""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import select
import subprocess
import time
from uuid import uuid4


def catalogue():
    js = """
      import { postgres } from './src/catalogue/dbPostgres.ts';
      console.log(JSON.stringify(Object.fromEntries(postgres.slice(0,3).flatMap(s =>
        s.workflows.flatMap(([, , , , ...checks]) =>
          checks.flatMap(([slug, , , , , ...options]) =>
            options.map(([event, , end]) => ['db.' + slug + '/' + event, end])))))));
    """
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", js], cwd=Path(__file__).resolve().parents[1],
        timeout=20))


def docker(*args):
    return subprocess.check_output(["docker", *args], timeout=25)


@contextmanager
def cluster():
    # The in-container local trust rule is restricted to the private socket.
    cid = docker("run", "--pull", "never", "--rm", "--detach", "--network", "none",
                 "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
                 "postgres:17-alpine", "postgres", "-c", "listen_addresses=",
                 "-c", "unix_socket_directories=/var/run/postgresql", "-c", "wal_level=logical",
                 "-c", "statement_timeout=8000", "-c", "lock_timeout=3000",
                 "-c", "idle_in_transaction_session_timeout=15000").decode().strip()
    try:
        # The image starts a temporary server during initdb. Wait for PID 1 to
        # become the final postmaster before opening any test sessions.
        docker("exec", cid, "sh", "-ec", """
          until [ "$(cat /proc/1/comm)" = postgres ] &&
            pg_isready -q -h /var/run/postgresql -U postgres; do sleep 0.1; done
        """)
        yield cid
    finally:
        docker("rm", "--force", cid)


@contextmanager
def session(cid, db="postgres"):
    """A persistent psql. Echo markers delimit responses, including expected SQL errors."""
    process = subprocess.Popen(
        ["docker", "exec", "-i", cid, "sh", "-c", 'exec psql "$@" 2>&1', "sh",
         "-XqtA", "-U", "postgres", "-h",
         "/var/run/postgresql", "-d", db, "-v", "VERBOSITY=sqlstate"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        def query(sql, state="00000", discard=False):
            marker = "END_" + uuid4().hex
            process.stdin.write(f"{sql};\n\\echo {marker} :SQLSTATE\n".encode())
            process.stdin.flush()
            deadline = time.monotonic() + 12
            response = b""
            while marker.encode() not in response or not response.endswith(b"\n"):
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([process.stdout], [], [], remaining)[0]:
                    raise TimeoutError(sql)
                chunk = os.read(process.stdout.fileno(), 65536)
                if not chunk:
                    raise RuntimeError((sql, response))
                response += chunk
            if discard:
                return None
            body, received = response.decode().rsplit(marker, 1)
            if received.strip() != state or (state == "00000" and "ERROR:" in body):
                raise AssertionError((sql, state, response))
            return body.strip()
        yield query
    finally:
        process.stdin.close()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        process.stdout.close()


def write_service(a, b, check):
    a("""CREATE TABLE ledger(id int PRIMARY KEY, version int NOT NULL);
         INSERT INTO ledger VALUES (1,0);
         CREATE TABLE commands(tenant int, cmd text, digest text, result int,
                               PRIMARY KEY(tenant,cmd))""")
    reserve = """INSERT INTO commands VALUES (7,'op','original',NULL)
                 ON CONFLICT (tenant,cmd) DO NOTHING RETURNING cmd"""
    lookup = "SELECT result FROM commands WHERE tenant=7 AND cmd='op' AND digest='original'"
    a("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE")
    check("write-isolation", "SerializableSelected", a("SHOW transaction_isolation") == "serializable")
    check("write-mode", "WritableMode", a("SHOW transaction_read_only") == "off")
    check("command-reservation", "RequestInserted", a(reserve) == "op")
    check("command-arbiter", "ArbiterInferred",
          "Conflict Arbiter Indexes: commands_pkey" in a("EXPLAIN " + reserve))
    check("lock-nowait", "RowLocked", a("SELECT version FROM ledger WHERE id=1 FOR UPDATE NOWAIT") == "0")
    check("lock-nowait", "LockUnavailable",
          "55P03" in b("SELECT id FROM ledger WHERE id=1 FOR UPDATE NOWAIT", "55P03"))
    change = "UPDATE ledger SET version=version+1 WHERE id=1 AND version=0 RETURNING version"
    check("lock-version", "VersionAdvanced", a(change) == "1")
    check("response-target", "UniqueResponseSource",
          a("SELECT count(*) FROM ledger WHERE id=1") == "1")
    check("response-image", "ResponseReturned",
          a("""UPDATE commands SET result=ledger.version FROM ledger
               WHERE id=1 AND tenant=7 AND cmd='op' AND digest='original' RETURNING cmd,result""") == "op|1")
    b("BEGIN ISOLATION LEVEL REPEATABLE READ")
    if b(lookup):
        raise AssertionError("Uncommitted result escaped")
    # Drop the reply before application logic sees a verdict. Reconcile only
    # through the authoritative key, never by assuming the write failed.
    check("commit-reply", "CommitUnknown", a("COMMIT", discard=True) is None)
    check("result-snapshot", "OldResultSnapshot", b(lookup) == "")
    b("ROLLBACK")
    check("result-snapshot", "FreshResultSnapshot",
          b("SHOW transaction_isolation") == "read committed" and b("SELECT pg_is_in_recovery()") == "f")
    check("result-identity", "StoredResultMatches", b(lookup) == "1")
    check("result-identity", "NoMatchingResult", b(lookup.replace("original", "conflict")) == "")
    check("command-reservation", "RequestSuppressed", b(reserve) == "")
    check("lock-version", "VersionNotUpdated", b(change) == "" and b(lookup) == "1")
    check("command-arbiter", "NoArbiter", "42P10" in b(reserve.replace("(tenant,cmd)", "(digest)"), "42P10"))
    # A stale serializable attempt cannot quietly adopt a competing command.
    a("BEGIN ISOLATION LEVEL SERIALIZABLE; SELECT count(*) FROM commands")
    race = reserve.replace("'op'", "'race'")
    if b(race) != "race":
        raise AssertionError("Competing request did not commit")
    check("command-reservation", "ReservationAborted", "40001" in a(race, "40001"))
    a("ROLLBACK")
    check("lock-nowait", "RowMissing", b("SELECT id FROM ledger WHERE id=9 FOR UPDATE NOWAIT") == "")
    # Hold a serializable snapshot across a competing committed update.
    a("BEGIN ISOLATION LEVEL SERIALIZABLE")
    a("INSERT INTO commands VALUES (7,'loser','rollback',NULL)")
    if a("SELECT version FROM ledger WHERE id=1") != "1":
        raise AssertionError("Unexpected starting revision")
    b("BEGIN ISOLATION LEVEL SERIALIZABLE")
    b("UPDATE ledger SET version=2 WHERE id=1")
    check("commit-reply", "CommitAcknowledged", b("COMMIT") == "")
    check("abort-kind", "SerializationFailure",
          "40001" in a("UPDATE ledger SET version=3 WHERE id=1", "40001"))
    a("ROLLBACK")
    if b("SELECT version FROM ledger") != "2" or b("SELECT cmd FROM commands WHERE cmd='loser'"):
        raise AssertionError("Aborted transaction left provisional work")
    b("BEGIN; SELECT count(*) FROM ledger")
    check("write-isolation", "SnapshotStarted",
          "25001" in b("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE", "25001"))
    b("ROLLBACK")
    b("BEGIN READ ONLY")
    check("write-mode", "ReadOnlyMode", "25006" in b("UPDATE ledger SET version=5", "25006"))
    b("ROLLBACK")


def migration(a, b, check):
    a("CREATE TABLE legacy(id int PRIMARY KEY); INSERT INTO legacy VALUES(1),(2)")
    a("BEGIN; SELECT * FROM legacy")
    b("BEGIN")
    lock = "LOCK TABLE legacy IN ACCESS EXCLUSIVE MODE NOWAIT"
    check("expand-lock", "MigrationBlocked", "55P03" in b(lock, "55P03"))
    b("ROLLBACK")
    a("ROLLBACK")
    b("BEGIN")
    check("expand-lock", "ExclusiveGranted", b(lock) == "")
    b("ALTER TABLE legacy ADD COLUMN new_key int; COMMIT")
    attrs = " FROM pg_attribute WHERE attrelid='legacy'::regclass AND attname='new_key'"
    check("expand-column", "NullableAdded",
          b("SELECT attnotnull,atthasdef,atttypid::regtype" + attrs) == "f|f|integer")
    check("writer-preview", "WriterProjectsKey",
          b("INSERT INTO legacy VALUES(3,30) RETURNING new_key") == "30")
    b("ALTER TABLE legacy ADD CONSTRAINT present CHECK(new_key IS NOT NULL) NOT VALID")
    valid = "SELECT convalidated FROM pg_constraint WHERE conrelid='legacy'::regclass AND conname='present'"
    check("pending-check", "PendingCheckInstalled",
          b(valid) == "f" and "23514" in b("INSERT INTO legacy VALUES(4,NULL)", "23514"))
    validate = "ALTER TABLE legacy VALIDATE CONSTRAINT present"
    check("validate-check", "CheckViolation", "23514" in b(validate, "23514"))
    a("BEGIN; SELECT * FROM legacy WHERE id=1 FOR UPDATE")
    batch = "SELECT id FROM legacy WHERE new_key IS NULL ORDER BY id LIMIT 2 FOR UPDATE SKIP LOCKED"
    b("CREATE TABLE progress(id int PRIMARY KEY); BEGIN")
    check("batch-lock", "BackfillCandidates", b(batch) == "2")
    check("backfill-count", "AllClaimsUpdated",
          b("UPDATE legacy SET new_key=id*10 WHERE id=2 RETURNING id") == "2")
    b("INSERT INTO progress VALUES(2); COMMIT")
    check("backfill-commit", "ChunkDurable", a("SELECT new_key FROM legacy JOIN progress USING(id)") == "20")
    check("batch-lock", "NoUnlockedCandidates", b(batch) == "")
    a("ROLLBACK")
    repair = "UPDATE legacy SET new_key=id*10 WHERE new_key IS NULL RETURNING id"
    check("residual-scan", "ResidualKeys", b(repair) == "1")
    check("residual-scan", "SweepClear", b(repair) == "")
    b(validate)
    check("validate-check", "CheckValidated", b(valid) == "t")
    build = "CREATE UNIQUE INDEX CONCURRENTLY legacy_unique ON legacy(new_key)"
    b("BEGIN")
    check("concurrent-context", "BuildInBlock", "25001" in b(build, "25001"))
    b("ROLLBACK")
    check("concurrent-context", "BuildStandalone", b(build) == "")
    check("concurrent-progress", "BuildFinished",
          b("SELECT count(*) FROM pg_stat_progress_create_index WHERE relid='legacy'::regclass") == "0")
    check("unique-validity", "UniqueIndexUsable",
          b("""SELECT indisunique AND indisvalid AND indisready AND indislive FROM pg_index
               WHERE indexrelid='legacy_unique'::regclass""") == "t")
    b("""BEGIN; ALTER TABLE legacy ADD CONSTRAINT legacy_unique UNIQUE USING INDEX legacy_unique;
         ALTER TABLE legacy ALTER COLUMN new_key SET NOT NULL; COMMIT""")
    check("promote-unique", "UniqueConstraintAttached",
          b("""SELECT conindid='legacy_unique'::regclass FROM pg_constraint
               WHERE conrelid='legacy'::regclass AND conname='legacy_unique'""") == "t"
          and "23505" in b("INSERT INTO legacy VALUES(4,30)", "23505"))
    check("enforce-key", "NotNullCommitted",
          b("SELECT attnotnull"+attrs) == "t" and b(valid) == "t"
          and "23502" in b("INSERT INTO legacy VALUES(4,NULL)", "23502"))


def eventually(query, sql, expected):
    end = time.monotonic() + 12
    while True:
        value = query(sql)
        if value == expected:
            return True
        if time.monotonic() >= end:
            raise AssertionError((sql, value, expected))
        time.sleep(0.1)


def subscriber(cid, pub, check):
    # Two databases in the same cluster require pre-creating the slot outside
    # CREATE SUBSCRIPTION. Otherwise the connection can wait on its own DDL.
    pub("CREATE DATABASE receiver")
    schema = """CREATE TABLE projection(id int, visible boolean, label text,
                 PRIMARY KEY(id,visible))"""
    pub(schema)
    pub("INSERT INTO projection VALUES (1,true,'initial'),(2,false,'excluded')")
    pub("""CREATE PUBLICATION scoped FOR TABLE projection WHERE (visible)
           WITH (publish='insert,update,delete')""")
    check("publish-table", "PublishableRelation",
          pub("SELECT relkind,relpersistence FROM pg_class WHERE oid='projection'::regclass") == "r|p")
    check("publish-actions", "DmlSetSelected",
          pub("SELECT pubinsert,pubupdate,pubdelete,pubtruncate FROM pg_publication WHERE pubname='scoped'")
          == "t|t|t|f")
    check("filter-identity", "FilterIdentified",
          pub("""SELECT pg_get_indexdef(indexrelid,2,true) FROM pg_index
                 WHERE indrelid='projection'::regclass AND indisprimary""") == "visible")
    pub("SELECT slot_name FROM pg_create_logical_replication_slot('scope_slot','pgoutput')")
    with session(cid, "receiver") as sub:
        sub(schema)
        mapping = """SELECT pg_get_constraintdef(oid) FROM pg_constraint
                     WHERE conrelid='public.projection'::regclass AND contype='p'"""
        check("subscriber-identity", "LookupCompatible", pub(mapping) == sub(mapping) == "PRIMARY KEY (id, visible)")
        sub("""CREATE SUBSCRIPTION incoming CONNECTION
               'host=/var/run/postgresql dbname=postgres user=postgres'
               PUBLICATION scoped WITH (copy_data=true, create_slot=false, slot_name=scope_slot)""")
        check("subscription-slot", "DedicatedSlot",
              sub("SELECT subslotname FROM pg_subscription WHERE subname='incoming'") == "scope_slot")
        check("table-sync", "TablesSynchronized",
              eventually(sub, """SELECT srsubstate FROM pg_subscription_rel
                                 WHERE srrelid='projection'::regclass""", "r"))
        rows = "SELECT id,label FROM projection ORDER BY id"
        check("subscription-bootstrap", "InitialCopyRequested", sub(rows) == "1|initial")
        check("apply-worker", "LeaderPresent",
              sub("""SELECT count(*) FROM pg_stat_subscription WHERE subname='incoming'
                     AND worker_type='apply' AND pid IS NOT NULL""") == "1")
        check("subscriber-retention", "SlotRetained",
              pub("""SELECT active AND wal_status IN ('reserved','extended')
                     FROM pg_replication_slots WHERE slot_name='scope_slot'""") == "t")
        pub("UPDATE projection SET visible=true WHERE id=2")
        eventually(sub, rows, "1|initial\n2|excluded")
        pub("UPDATE projection SET visible=false WHERE id=1")
        check("filter-move", "BoundaryTransformsVerified", eventually(sub, rows, "2|excluded"))
        pub("""BEGIN; UPDATE projection SET label='revised' WHERE id=2;
               INSERT INTO projection VALUES(3,true,'barrier'); COMMIT""")
        check("apply-errors", "ApplyAdvancing",
              eventually(sub, rows, "2|revised\n3|barrier") and
              sub("SELECT apply_error_count FROM pg_stat_subscription_stats WHERE subname='incoming'") == "0")
        check("missing-target", "ProjectionMatched",
              sub(rows) == pub("SELECT id,label FROM projection WHERE visible ORDER BY id"))
        # Once the healthy barrier is established, inject target-only loss.
        # A later replicated marker proves apply passed the missing UPDATE.
        sub("DELETE FROM projection WHERE id=2")
        pub("""BEGIN; UPDATE projection SET label='updated' WHERE id=2;
               INSERT INTO projection VALUES(4,true,'next-marker'); COMMIT""")
        check("missing-target", "MissingTargetRows",
              eventually(sub, rows, "3|barrier\n4|next-marker") and
              pub("SELECT label FROM projection WHERE id=2") == "updated")
        sub("DROP SUBSCRIPTION incoming")


def main():
    expected = catalogue()
    seen = set()

    def check(slug, event, observed):
        key = "db.pg-" + slug + "/" + event
        if not observed or expected.get(key) != event:
            raise AssertionError((key, expected.get(key), observed))
        seen.add(key)

    with cluster() as cid, session(cid) as a, session(cid) as b:
        version = a("SHOW server_version")
        if not version.startswith("17."):
            raise AssertionError(version)
        print("Isolated PostgreSQL", version)
        write_service(a, b, check)
        migration(a, b, check)
        subscriber(cid, a, check)
    print(f"Verified {len(seen)} PostgreSQL branches across {len({s.split('/')[0] for s in seen})} machines")


if __name__ == "__main__":
    main()
