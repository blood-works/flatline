#!/usr/bin/env python3
"""Exercise a real SQLite cutover, PostgreSQL 18 crash recovery and auditor replay.

Requires Docker. Creates only an isolated loopback database, with no production
URL option. Both arguments are native Blood executables, SQLite first.
"""
import argparse
import json
import os
import runpy
import secrets
import socket
import sqlite3
import subprocess
import tempfile
import time
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

harness = runpy.run_path(str(Path(__file__).with_name("test-rail-auditor.py")))
AUDITOR, BANK, ERP = harness["AUDITOR"], harness["BANK"], harness["ERP"]
SOURCES, WAVE, LIMIT = harness["SOURCES"], harness["WAVE"], harness["LIMIT"]
check = harness["check"]

# Railway uses a locally issued root CA and a separate server certificate.
# The two self-signed roots here have the same subject and different keys.
# Keep them through a server crash, but never copy private keys out of Docker.
TLS_SERVER = """
set -eu
umask 077
if [ ! -s /tmp/server.crt ]; then
    for name in root other; do
        openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=root-ca \
            -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign \
            -keyout /tmp/$name.key -out /tmp/$name.crt
    done
    openssl req -new -newkey rsa:2048 -nodes -subj /CN=localhost \
        -keyout /tmp/server.key -out /tmp/server.csr
    printf '%s\\n' 'basicConstraints=CA:FALSE' 'extendedKeyUsage=serverAuth' \
        'subjectAltName=DNS:localhost,DNS:postgres.railway.internal' > /tmp/server.ext
    openssl x509 -req -in /tmp/server.csr -CA /tmp/root.crt -CAkey /tmp/root.key \
        -CAcreateserial -extfile /tmp/server.ext -days 1 -out /tmp/server.crt
    chown postgres:postgres /tmp/server.crt /tmp/server.key
fi
umask 022
exec docker-entrypoint.sh postgres -c ssl=on \
    -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key
"""


def docker(*args, **kwargs):
    return subprocess.check_output(["docker", *args], text=True, timeout=120, **kwargs).strip()


@contextmanager
def database(colima=False):
    password = secrets.token_hex(20)
    container = docker("run", "-d", "--publish", "127.0.0.1::5432",
                       "--env", "POSTGRES_PASSWORD", "postgres:18", "sh", "-c", TLS_SERVER,
                       env={**os.environ, "POSTGRES_PASSWORD": password})
    tunnels = ExitStack()
    try:
        def sql(query):
            return docker("exec", container, "psql", "-XAtq", "-U", "postgres",
                          "-v", "ON_ERROR_STOP=1", "-c", query)

        def connect():
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                try:
                    # During initdb the temporary server only listens on a socket.
                    docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres")
                    guest_port = int(docker("port", container, "5432/tcp").split(":")[-1])
                    port = guest_port
                    if colima:
                        # A port published on the VM's loopback may not be
                        # forwarded to the host. Bind both ends to loopback.
                        with socket.socket() as sock:
                            sock.bind(("127.0.0.1", 0))
                            port = sock.getsockname()[1]
                        config = tunnels.enter_context(tempfile.NamedTemporaryFile())
                        subprocess.run(["colima", "ssh-config"], stdout=config, check=True)
                        config.flush()
                        tunnel = tunnels.enter_context(subprocess.Popen([
                            "ssh", "-o", "ExitOnForwardFailure=yes", "-o", "BatchMode=yes",
                            "-F", config.name, "-N", "-L", f"127.0.0.1:{port}:127.0.0.1:{guest_port}",
                            "-L", f"[::1]:{port}:127.0.0.1:{guest_port}", "colima"]))
                        tunnels.callback(tunnel.terminate)
                    while True:
                        try:
                            socket.create_connection(("127.0.0.1", port), timeout=1).close()
                            break
                        except OSError:
                            if time.monotonic() >= deadline or (colima and tunnel.poll() is not None):
                                raise
                            time.sleep(0.1)
                    return f"postgres://postgres:{password}@localhost:{port}/postgres?sslmode=verify-full"
                except subprocess.CalledProcessError:
                    if docker("inspect", "-f", "{{.State.Running}}", container) != "true":
                        raise RuntimeError("Disposable PostgreSQL server exited before startup")
                    time.sleep(0.2)
            raise TimeoutError("PostgreSQL did not become ready")

        def recover():
            tunnels.close()
            docker("kill", "--signal", "KILL", container)
            docker("start", container)
            return connect()

        url = connect()
        version = sql("SHOW server_version")
        check(version.startswith("18."), version)
        print("Isolated PostgreSQL", version, flush=True)
        ca, other = [docker("exec", container, "cat", f"/tmp/{name}.crt") + "\n"
                     for name in ("root", "other")]
        yield url, sql, recover, ca, other
    finally:
        tunnels.close()
        docker("rm", "--force", "--volumes", container)


def checkpoint(path):
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        row = dict(db.execute("SELECT * FROM workflows WHERE workflow_id='rail/auditor'").fetchone())
        log = [dict(r) for r in db.execute(
            "SELECT * FROM audit_log WHERE workflow_id='rail/auditor' ORDER BY seq")]
    return row, log


def exercise(sqlite_binary, pg_binary, directory, cleanup, url, sql, recover, ca, other):
    def migrate(start, kill, wait, get, drained):
        # The harness already produced two releases and 3,000 completions.
        # Leave a third wave in flight with a proof prefix in the journal.
        kill(BANK)
        for role in SOURCES:
            kill(role)
            start(role, limit=3 * LIMIT)
        start(AUDITOR)
        wait("partial proof", AUDITOR, "/history",
             lambda r: r["pending"] == WAVE and r["lifetime"]["received"] == 3 * WAVE)
        kill(AUDITOR)
        source = directory / "auditor.db"
        row, log = checkpoint(source)
        book = json.loads(json.loads(row["state_json"])["payload"])
        check(len(book["releases"]) == 2 and len(book["cursors"]) == 11, "missing SQLite history")
        check(sum(r["count"] for r in book["reviews"]) == WAVE, "no SQLite proof prefix")

        def pg(target, certificate=ca, **env):
            return start(AUDITOR, executable=pg_binary, FLATLINE_AUDIT_DATABASE_URL=target,
                         FLATLINE_AUDIT_CA=certificate, **env)

        def verify_tls():
            # docker exec psql uses a Unix socket. Check the auditor's TCP sessions.
            versions = sql("""
                SELECT DISTINCT CASE WHEN s.ssl THEN s.version ELSE 'plaintext' END
                FROM pg_stat_activity a JOIN pg_stat_ssl s USING(pid)
                WHERE a.datname=current_database() AND a.client_addr IS NOT NULL
            """).splitlines()
            check(versions and set(versions) <= {"TLSv1.2", "TLSv1.3"}, ("unexpected TLS", versions))
            print("Auditor transport confirmed by pg_stat_ssl", versions, flush=True)

        # Even when import is authorised, the wrong self-signed certificate
        # must prevent the connection before the workflow schema is created.
        wrong = pg(url, certificate=other, FLATLINE_AUDIT_IMPORT="1")
        check(wrong.wait(timeout=15) != 0, "accepted an unrelated certificate")
        kill(AUDITOR)
        check(sql("SELECT to_regclass('public.workflows')") == "", "wrote through an untrusted server")

        # Empty targets must not start from scratch or silently import SQLite.
        unconfigured = pg(url)
        check(unconfigured.wait(timeout=15) != 0, "empty target accepted")
        kill(AUDITOR)
        check(sql("SELECT count(*) FROM workflows") == "0", "created a blank workflow")
        pg(url, FLATLINE_AUDIT_IMPORT="1")
        partial = wait("PostgreSQL import", AUDITOR, "/history",
                       lambda r: r["sampled_ms"] > book["sampled_ms"])
        for key in ("lifetime", "started_ms", "audit_started_ms"):
            check(partial[key] == book[key], f"changed {key} at import")
        check(partial["pending"] == WAVE and partial["gaps"] == 0, "lost pending proofs")
        verify_tls()
        kill(AUDITOR)
        # A redeploy can restart the importer before its opt-in flag is removed.
        # The receipt must make that restart idempotent.
        pg(url, FLATLINE_AUDIT_IMPORT="1")
        replay = wait("idempotent import", AUDITOR, "/history",
                      lambda r: r["sampled_ms"] > partial["sampled_ms"])
        check(replay["lifetime"] == partial["lifetime"] and replay["gaps"] == 0,
              "repeated import changed lifetime counters")
        kill(AUDITOR)

        # Compare every byte of the journal (including all 11 cursors, partial
        # proofs and retired intervals), plus every retained diagnostic row.
        proof = json.loads(sql("SELECT row_to_json(p) FROM rail_auditor_import p "
                               "WHERE workflow_id='rail/auditor'"))
        check(proof["state_json"] == row["state_json"], "imported journal differs")
        check(proof["diagnostics"] == log, "retained audit log differs")
        check(proof["revision"] == row["revision"] + 2**63, "import revision differs")
        check(proof["last_seq"] == log[-1]["seq"] + 2**63, "import sequence differs")
        check(checkpoint(source) == (row, log), "migration changed the source")
        print("Verified all SQLite cursors, releases, pending proofs and", len(log),
              "retained diagnostics at revision", proof["revision"], flush=True)

        def snapshot():
            return json.loads(sql("SELECT row_to_json(w) FROM workflows w "
                                  "WHERE workflow_id='rail/auditor'"))

        before = snapshot()
        for key in ("workflow_id", "workflow_type", "dedupe_key", "schema_version", "created_at_ns",
                    "definition_version", "request_identity", "closure"):
            check(before[key] == row[key], f"lost {key}")
        check(before["revision"] > row["revision"], "no new PostgreSQL checkpoint")
        # Hide SQLite and its WAL from the restarted auditor.
        rollback = directory / "rollback"
        rollback.mkdir()
        for component in directory.glob("auditor.db*"):
            component.rename(rollback / component.name)
        restarted_url = recover()
        check(snapshot() == before, "PG crash lost the last acknowledged checkpoint")
        kill(ERP)
        start(ERP, "c" * 40)
        start(BANK)
        wait("drain without auditor", ERP, "/audit", lambda ledger: ledger["completed"] == 3 * WAVE)
        pg(restarted_url)
        final = drained(3 * WAVE, after=partial["sampled_ms"])
        check(len(final["releases"]) == 3 and final["releases"][0]["verified"] == WAVE, final)
        check(final["lifetime"]["verified"] == partial["lifetime"]["verified"] + WAVE, final)
        check(final["lifetime"]["recovered"] == get(ERP, "/audit")["recovered"], final)
        verify_tls()
        kill(AUDITOR)
        pg(restarted_url)
        reopened = drained(3 * WAVE, after=final["sampled_ms"])
        for key in ("lifetime", "releases", "started_ms", "audit_started_ms"):
            check(reopened[key] == final[key], f"changed {key} on restart")
        kill(AUDITOR)
        # Model a missing workflow after a partial restore. A migration
        # receipt alone cannot authorise creating a fresh checkpoint.
        sql("UPDATE workflows SET workflow_id='hidden', dedupe_key='hidden' "
            "WHERE workflow_id='rail/auditor'")
        broken = pg(restarted_url)
        check(broken.wait(timeout=15) != 0, "accepted a missing checkpoint")
        kill(AUDITOR)
        check(sql("SELECT count(*) FROM workflows WHERE workflow_id='rail/auditor'") == "0",
              "silently recreated a missing checkpoint")
        check(not source.exists(), "auditor silently re-created SQLite")
        print("PostgreSQL recovery and three-release replay passed", reopened["lifetime"], flush=True)

    harness["exercise"](sqlite_binary, directory, cleanup, migration=migrate)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sqlite_binary", type=Path)
    parser.add_argument("pg_binary", type=Path)
    parser.add_argument("--colima", action="store_true", help="forward the Docker VM's private loopback")
    args = parser.parse_args()
    sqlite_binary = args.sqlite_binary.resolve(strict=True)
    pg_binary = args.pg_binary.resolve(strict=True)
    with tempfile.TemporaryDirectory() as tmp, database(args.colima) as db, ExitStack() as cleanup:
        exercise(sqlite_binary, pg_binary, Path(tmp), cleanup, *db)
