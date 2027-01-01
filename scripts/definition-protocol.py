#!/usr/bin/env python3
"""Exercise transactional DDL against real, isolated v1 journals on both stores."""
import argparse
import fcntl
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, nullcontext
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import runpy
import secrets
import sqlite3
import subprocess
import sys
import time
from tempfile import TemporaryDirectory
from threading import Barrier
from urllib.parse import urlsplit

upgrade = runpy.run_path(str(Path(__file__).with_name("test-journal-upgrade.py")))
demo, postgres = upgrade["demo"], upgrade["postgres"]
request, wait_for = upgrade["request"], upgrade["wait_for"]
complete, parked = upgrade["COMPLETE"], upgrade["PARKED"]
COLUMNS = [
    ("workflows", "definition_version"), ("workflows", "request_identity"),
    ("barriers", "required_children_json"),
    ("intents", "retry_profile_json"), ("workflows", "closure"), ("signals", "claim_generation"),
    ("signals", "claimed_at_ns"), ("signals", "processed_by"),
]
TABLES = "schema_meta workflows intents timers signals barriers barrier_children queues audit_log".split()


def pg_args(db):
    url = urlsplit(db)
    assert url.hostname == "127.0.0.1" and url.path.startswith("/flatline_upgrade_")
    return ["-w", "-h", "127.0.0.1", "-p", str(url.port), "-U", "postgres", "-d", url.path[1:]]


def sql(db, query):
    if isinstance(db, Path):
        with closing(sqlite3.connect(db)) as connection, connection:
            return connection.execute(query).fetchall()
    return subprocess.check_output(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
                                    *pg_args(db), "-c", query], text=True)


def snapshot(db):
    if isinstance(db, Path):
        with closing(sqlite3.connect(db)) as connection:
            return sorted(connection.iterdump())
    # Include columns, types, defaults, indexes and all logical rows, without
    # pg_dump timestamps, object identifiers or a per-dump random restrict key.
    queries = ["SELECT table_name,column_name,data_type,column_default,is_nullable "
               "FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
               "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1"]
    queries.extend(f"SELECT row_to_json(t)::text FROM {table} t ORDER BY 1" for table in TABLES)
    return sql(db, ";".join(queries))


def refuse(candidate, db, diagnostic, offline=False):
    before = snapshot(db)
    command = [candidate, "--port", "0"]
    env = {k: v for k, v in os.environ.items()
           if k not in {"DATABASE_URL", "FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH"}}
    if offline:
        command.append("--upgrade-v1-offline")
    if isinstance(db, Path):
        command.extend(["--sqlite", db])
    else:
        env["FLATLINE_PG_URL"] = db
    result = subprocess.run(command, env=env, capture_output=True, timeout=15, text=True)
    assert result.returncode == 1 and diagnostic in result.stderr, result.stderr
    assert before == snapshot(db), "refused open modified the journal"


def exercise(old, candidate, db, backup):
    with demo(old, db, seed=True) as port:
        control = wait_for(port, complete, upgrade["completed"])
        pending = wait_for(port, parked, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
        [charge] = request(port, "/intents/unknown-outcomes")
    assert charge["attempt"] == 1
    if isinstance(db, Path):
        with closing(sqlite3.connect(db)) as source, closing(sqlite3.connect(backup)) as target:
            source.backup(target)
    else:
        # PostgreSQL 17+ dump clients emit this session setting even when
        # targeting PostgreSQL 16, which does not recognise it.
        dump = subprocess.check_output(["pg_dump", *pg_args(db)])
        dump = dump.replace(b"\nSET transaction_timeout = 0;\n", b"\n", 1)
        subprocess.run(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", *pg_args(backup)],
                       input=dump, check=True, stdout=subprocess.DEVNULL)
    assert snapshot(db) == snapshot(backup)
    refuse(candidate, db, "blocked journal")
    for table, column in COLUMNS:
        # Interrupt each migration step with a DDL conflict. Earlier ALTERs and
        # any metadata changes must roll back before a second open.
        sql(db, f"ALTER TABLE {table} ADD COLUMN {column} TEXT")
        refuse(candidate, db, "failed to open", offline=True)
        sql(db, f"ALTER TABLE {table} DROP COLUMN {column}")
    if isinstance(db, Path):
        sql(db, "CREATE TRIGGER reject_activation BEFORE INSERT ON schema_meta "
                "BEGIN SELECT RAISE(ABORT,'blocked activation'); END")
        cleanup = "DROP TRIGGER reject_activation"
    else:
        sql(db, "ALTER TABLE schema_meta ADD CONSTRAINT reject_activation CHECK(value='1')")
        cleanup = "ALTER TABLE schema_meta DROP CONSTRAINT reject_activation"
    refuse(candidate, db, "failed to open", offline=True)
    sql(db, cleanup)
    # Last safe downgrade point. The legacy writer never sees an activated DB.
    with demo(old, db) as port:
        assert request(port, complete) == control
        assert request(port, parked) == pending

    upgrade["resolve_and_reopen"](candidate, db, control, pending, charge, {"payment_id": "historical-demo-receipt"})
    # Restore the pre-activation backup in isolation. Reconcile with the *same*
    # provider receipt. Reusing the legacy worker here would bypass the guard.
    upgrade["resolve_and_reopen"](candidate, backup, control, pending, charge, {"payment_id": "historical-demo-receipt"})
    assert snapshot(db)  # every domain table remains readable
    sql(db, "UPDATE schema_meta SET value='3' WHERE key='active_protocol'")
    refuse(candidate, db, "blocked journal", offline=True)
    sql(db, "UPDATE schema_meta SET value='2' WHERE key='active_protocol'")
    with demo(candidate, db) as port:
        assert request(port, "/intents/unknown-outcomes")["items"] == []


def worker_role(candidate, db):
    """Exercise an activated database without ownership or CREATE privilege."""
    role = "flatline_worker_" + secrets.token_hex(12)
    password = secrets.token_hex(24)
    worker_db = "postgres://" + role + ":" + password + "@" + db.split("@", 1)[1]
    sql(db, f"CREATE ROLE {role} LOGIN PASSWORD '{password}'")
    try:
        sql(db, f"GRANT USAGE ON SCHEMA public TO {role};"
                f"GRANT SELECT ON schema_meta TO {role};"
                f"GRANT SELECT, INSERT, UPDATE ON {','.join(TABLES[1:])} TO {role}")
        # PostgreSQL requires UPDATE on one column for SELECT FOR SHARE.
        refuse(candidate, worker_db, "failed to open")
        sql(db, f"GRANT UPDATE(key) ON schema_meta TO {role}")
        with demo(candidate, worker_db) as port:
            upgrade["submit"](port, "role-check", False)
            wait_for(port, "/workflows/order%3Arole-check", upgrade["completed"])
        assert sql(db, "SELECT value FROM schema_meta WHERE key='active_protocol'").strip() == "2"
    finally:
        sql(db, f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {role};"
                f"REVOKE USAGE ON SCHEMA public FROM {role}; DROP ROLE {role}")


def incompatible_input(old, candidate, db, field=None):
    """A broken old charge is retained and fenced while a neighbour runs."""
    with demo(old, db, seed=True) as port:
        control = wait_for(port, complete, upgrade["completed"])
        wait_for(port, parked, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
        [charge] = request(port, "/intents/unknown-outcomes")
    payload = json.loads(charge["payload_json"])
    if field == "amount_cents":
        payload[field] += 1
    elif field == "order_id":
        payload[field] = "demo-ok-1"
    else:
        payload["amount_cents"] = "sensitive-test-value"
    raw = json.dumps(payload, separators=(",", ":"))
    assert "'" not in raw  # fixed synthetic writer values only
    sql(db, f"UPDATE intents SET payload_json='{raw}' WHERE activity_name='charge_payment' "
            "AND workflow_id='order:demo-crash-1'")
    with demo(candidate, db, upgrade=True) as port:
        upgrade["verify_binding"](control, request(port, complete))
        bad = request(port, parked)
        assert bad["envelope"]["definition_version"] == 0, f"changed {field} was activated"
        [record] = [i for i in bad["intents"] if i["activity_name"] == "charge_payment"]
        assert record == dict(charge, payload_json=raw, retry_profile=None)
        incident = bad["audit_log"][-1]
        assert incident["workflow_id"] == record["workflow_id"]
        assert incident["event_name"] == "legacy_input_blocked"
        assert json.loads(incident["detail"]) == {
            "activity_name": "charge_payment", "field": field or "amount_cents", "contract_version": 1}
        upgrade["submit"](port, "healthy-neighbour", False)
        wait_for(port, "/workflows/order%3Ahealthy-neighbour", upgrade["completed"])
    for _ in range(2):
        with demo(candidate, db) as port:
            assert request(port, parked) == bad


def interrupted_start(old, candidate, db, case):
    """Observe the first durable request independently of the HTTP reply."""
    legacy = case == "legacy_partial"
    binary = old if legacy else candidate
    order = dict(order_id="first", customer_id="trial", amount_cents=12900, simulate_crash_on_charge=False)
    with demo(binary, db) as port:
        request(port, "/queues/inventory/pause", {})
    if case != "lost_reply":
        if isinstance(db, Path):
            sql(db, "CREATE TRIGGER stop_order BEFORE INSERT ON intents BEGIN SELECT RAISE(ABORT,'stop order'); END")
        else:
            sql(db, "CREATE FUNCTION stop_order() RETURNS trigger LANGUAGE plpgsql AS $$ "
                    "BEGIN RAISE EXCEPTION 'stop order'; END $$; "
                    "CREATE TRIGGER stop_order BEFORE INSERT ON intents FOR EACH ROW EXECUTE FUNCTION stop_order()")
    with demo(binary, db) as port, closing(HTTPConnection("127.0.0.1", port, timeout=10)) as client:
        client.request("POST", "/orders", json.dumps(order), {"Content-Type": "application/json"})
        if case == "lost_reply":
            deadline = time.monotonic() + 10
            while sql(db, "SELECT count(*) FROM intents WHERE workflow_id='order:first'") not in ([(1,)], "1\n"):
                assert time.monotonic() < deadline, "no durable start"
                time.sleep(0.02)
            # Close without reading the response.
        else:
            assert client.getresponse().status >= 400
    if case != "lost_reply":
        sql(db, "DROP TRIGGER stop_order" if isinstance(db, Path)
            else "DROP TRIGGER stop_order ON intents; DROP FUNCTION stop_order()")
    expected = {"lost_reply": [1, 2, 1], "legacy_partial": [1, 1, 0], "current_rollback": [0, 0, 0]}[case]
    for table, count in zip(("workflows", "audit_log", "intents", "signals", "timers"), expected + [0, 0]):
        result = sql(db, f"SELECT count(*) FROM {table} WHERE workflow_id='order:first'")
        assert result in ([(count,)], f"{count}\n"), (case, table, result)
    for first in (True, False, False):
        with demo(candidate, db, upgrade=legacy and first) as port:
            with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as client:
                client.request("POST", "/orders", json.dumps(order), {"Content-Type": "application/json"})
                response = client.getresponse()
                assert response.status == (409 if legacy else 201)
                if not legacy:
                    assert json.loads(response.read())["deduplicated"] == (case == "lost_reply" or not first)
            for changed in (dict(order, amount_cents=12901), dict(order, customer_id="another")):
                request(port, "/orders", changed, 409, prefix="")
            row = request(port, "/workflows/order%3Afirst")
            assert row["envelope"]["revision"] == row["envelope"]["definition_version"] == int(not legacy)
            assert len(row["audit_log"]) == (1 if legacy else 2)
            assert len(row["intents"]) == int(not legacy)
            if not legacy:
                [intent] = row["intents"]
                assert intent["attempt"] == 0 and intent["status"] == "Pending"
                assert json.loads(intent["payload_json"])["amount_cents"] == 12900


def pending_charges(old, candidate, db):
    """Only the intact never-claimed charge is eligible after releasing the queue."""
    cases = ("order_id", "amount_cents", "customer_id", "reservation_id", "simulate_crash_on_charge",
             "missing_receipt", "control")
    paths = {case: f"/workflows/order%3Aheld-{case}" for case in cases}
    originals = {}
    with demo(old, db) as port:
        request(port, "/queues/payments/pause", {})
        for case in cases:
            upgrade["submit"](port, "held-" + case, False)
        for case in cases:
            detail = wait_for(port, paths[case], lambda d: any(i["activity_name"] == "charge_payment"
                              for i in d["intents"]))
            [charge] = [i for i in detail["intents"] if i["activity_name"] == "charge_payment"]
            assert charge["attempt"] == 0 and charge["status"] == "Pending"
            originals[case] = charge
    for case in cases[:-1]:
        target = f"workflow_id='order:held-{case}'"
        if case == "missing_receipt":
            sql(db, f"DELETE FROM audit_log WHERE {target} AND kind='ActivityCompleted'")
        else:
            payload = json.loads(originals[case]["payload_json"])
            payload[case] = {"amount_cents": 12901, "simulate_crash_on_charge": True}.get(case, "foreign")
            raw = json.dumps(payload, separators=(",", ":"))
            assert "'" not in raw
            originals[case]["payload_json"] = raw
            sql(db, f"UPDATE intents SET payload_json='{raw}' WHERE {target} AND activity_name='charge_payment'")
    blocked = {}
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as port:
            if first:
                request(port, "/queues/payments/resume", {})
            healthy = wait_for(port, paths["control"], upgrade["completed"])
            assert json.loads(healthy["envelope"]["state_json"])["payment_id"] == "pay-held-control"
            for case in cases[:-1]:
                order = request(port, paths[case])
                assert order["envelope"]["definition_version"] == 0, f"activated inconsistent {case}"
                [charge] = [i for i in order["intents"] if i["activity_name"] == "charge_payment"]
                assert charge == dict(originals[case], retry_profile=None)
                [entry] = [e for e in order["audit_log"] if e["event_name"] == "legacy_input_blocked"]
                field = "audit_log.receipt" if case == "missing_receipt" else case
                assert json.loads(entry["detail"])["field"] == field
                assert blocked.setdefault(case, order) == order


def inconsistent_history(old, candidate, db):
    """An otherwise decodable audit entry attributes the charge to a different order."""
    with demo(old, db, seed=True) as port:
        control = wait_for(port, complete, upgrade["completed"])
        original = wait_for(port, parked, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
    [charge] = [i for i in original["intents"] if i["activity_name"] == "charge_payment"]
    [other] = [i for i in control["intents"] if i["activity_name"] == "charge_payment"]
    [receipt] = [a for a in original["audit_log"] if a["idempotency_key"] == charge["idempotency_key"]
                 and a["kind"] == "ActivityUnknownOutcome"]
    wrong_key = other["idempotency_key"]
    assert wrong_key != charge["idempotency_key"] and "'" not in wrong_key
    sql(db, f"UPDATE audit_log SET idempotency_key='{wrong_key}' WHERE workflow_id='order:demo-crash-1' "
            "AND kind='ActivityUnknownOutcome'")
    receipt["idempotency_key"] = wrong_key
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as port:
            upgrade["verify_binding"](control, request(port, complete))
            bad = request(port, parked)
            assert bad["envelope"]["definition_version"] == 0, "contradictory history was activated"
            assert bad["envelope"]["state_json"] == original["envelope"]["state_json"]
            assert bad["audit_log"][:-1] == original["audit_log"]
            incident = bad["audit_log"][-1]
            assert incident["event_name"] == "legacy_input_blocked"
            assert json.loads(incident["detail"])["field"] == "audit_log.idempotency_key"
            assert wrong_key not in incident["detail"]
            [retained] = [i for i in bad["intents"] if i["activity_name"] == "charge_payment"]
            assert retained == dict(charge, retry_profile=None)


def parked_evidence(old, candidate, db):
    """Valid types still need a matching key, review event and absent success result."""
    fields = {"foreign_key": "unknown_charge_key", "missing_event": "audit_log.receipt",
              "stale_result": "output_json"}
    records = {}
    with demo(old, db) as port:
        for case in fields:
            upgrade["submit"](port, case, True)
        for case in fields:
            item = wait_for(port, "/workflows/order%3A" + case,
                            lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
            [charge] = [i for i in item["intents"] if i["activity_name"] == "charge_payment"]
            records[case] = (charge, json.loads(item["envelope"]["state_json"]))
    records["foreign_key"][1]["unknown_charge_key"] = records["missing_event"][0]["idempotency_key"]
    state = json.dumps(records["foreign_key"][1], separators=(",", ":")).replace("'", "''")
    sql(db, f"UPDATE workflows SET state_json='{state}' WHERE workflow_id='order:foreign_key'")
    sql(db, "DELETE FROM audit_log WHERE workflow_id='order:missing_event' AND kind='ActivityUnknownOutcome'")
    records["stale_result"][0]["output_json"] = '{"payment_id":"other-receipt"}'
    sql(db, """UPDATE intents SET output_json='{"payment_id":"other-receipt"}'
               WHERE workflow_id='order:stale_result' AND activity_name='charge_payment'""")
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as port:
            for case, (charge, state) in records.items():
                item = request(port, "/workflows/order%3A" + case)
                assert item["envelope"]["definition_version"] == 0
                assert json.loads(item["envelope"]["state_json"]) == state
                [retained] = [i for i in item["intents"] if i["activity_name"] == "charge_payment"]
                assert retained == dict(charge, retry_profile=None)
                assert retained["status"] == "UnknownOutcome" and retained["attempt"] == 1
                [diagnostic] = [e for e in item["audit_log"] if e["event_name"] == "legacy_input_blocked"]
                assert json.loads(diagnostic["detail"])["field"] == fields[case]


def receipt_delivery(old, candidate, db):
    """Hold real historical notifications between activity settlement and delivery."""
    with demo(old, db):
        pass
    if isinstance(db, Path):
        # Suppress the historical pump without aborting its other queues.
        # Restore the pristine outbox rows before opening the candidate.
        sql(db, "CREATE TABLE held_charge AS SELECT * FROM signals WHERE 0")
        sql(db, "CREATE TRIGGER wait_charge AFTER INSERT ON signals WHEN NEW.payload_json LIKE '%charge_payment%' "
                "BEGIN INSERT INTO held_charge SELECT * FROM signals WHERE signal_id=NEW.signal_id; "
                "DELETE FROM signals WHERE signal_id=NEW.signal_id; END")
    else:
        sql(db, "CREATE FUNCTION wait_charge() RETURNS trigger LANGUAGE plpgsql AS $$ "
                # Skip the claim and its RETURNING row. An exception stops the
                # historical runner before the other payments can settle.
                "BEGIN RETURN NULL; END $$; "
                "CREATE TRIGGER wait_charge BEFORE UPDATE ON signals FOR EACH ROW "
                "WHEN (OLD.payload_json LIKE '%charge_payment%') EXECUTE FUNCTION wait_charge()")
    cases = ("control", "changed", "missing", "attempt", "spacing")
    paths = {case: "/workflows/order%3Areceipt-" + case for case in cases}
    settled = {}
    with demo(old, db) as port:
        request(port, "/queues/payments/pause", {})
        for case, path in paths.items():
            upgrade["submit"](port, "receipt-" + case, False)
            wait_for(port, path, lambda d: any(i["activity_name"] == "charge_payment" for i in d["intents"]))
        request(port, "/queues/payments/resume", {})
        for case, path in paths.items():
            original = wait_for(port, path, lambda d: any(i["activity_name"] == "charge_payment"
                                and i["status"] == "Succeeded" for i in d["intents"]))
            assert original["envelope"]["status_tag"] == "Charging"
            [settled[case]] = [i for i in original["intents"] if i["activity_name"] == "charge_payment"]
    sql(db, "DROP TRIGGER wait_charge" if isinstance(db, Path) else
        "DROP TRIGGER wait_charge ON signals; DROP FUNCTION wait_charge()")
    if isinstance(db, Path):
        assert sql(db, "SELECT count(*) FROM held_charge") == [(len(cases),)]
        sql(db, "INSERT INTO signals SELECT * FROM held_charge")
        sql(db, "DROP TABLE held_charge")

    def cell(case, column):
        raw = sql(db, f"SELECT {column} FROM signals WHERE workflow_id='order:receipt-{case}' "
                      "AND payload_json LIKE '%charge_payment%'")
        if isinstance(raw, str):
            return raw.strip()
        [(value,)] = raw
        return value
    for case in cases:
        assert cell(case, "status") == "Pending"
        signal = json.loads(cell(case, "payload_json"))
        assert signal["output_json"] == settled[case]["output_json"]
        if case != "control":
            if case == "attempt":
                signal["attempt"] += 1
            elif case == "spacing":
                signal["output_json"] += " "
            else:
                signal["output_json"] = "{}" if case == "missing" else '{"payment_id":"different-receipt"}'
            raw = json.dumps(signal, separators=(",", ":")).replace("'", "''")
            sql(db, f"UPDATE signals SET payload_json='{raw}' WHERE workflow_id='order:receipt-{case}' "
                    "AND payload_json LIKE '%charge_payment%'")
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as port:
            for case, path in paths.items():
                row = wait_for(port, path, lambda d: upgrade["completed"](d) or
                               any(a["kind"] == "SignalParked" for a in d["audit_log"]))
                [saved] = [i for i in row["intents"] if i["activity_name"] == "charge_payment"]
                assert saved == dict(settled[case], retry_profile=None)
                shipped = [json.loads(i["payload_json"])["payment_id"] for i in row["intents"]
                           if i["activity_name"] == "ship_order"]
                if case == "control":
                    assert shipped == ["pay-receipt-control"] and cell(case, "status") == "Processed"
                    continue
                assert not shipped and row["envelope"]["status_tag"] == "Charging"
                assert not json.loads(row["envelope"]["state_json"])["payment_id"]
                assert cell(case, "status") == "Parked"
                [audit] = [a for a in row["audit_log"] if a["kind"] == "SignalParked"]
                assert audit["event_name"] == "activity.succeeded"
                reason = json.loads(audit["detail"])
                assert reason["signal_id"] == cell(case, "signal_id")
                assert reason["expected_attempt"] == saved["attempt"] == 1
                assert "different-receipt" not in audit["detail"]


def admission(candidate, db):
    """Hold the startup lock past its deadline. No DDL or partial file is allowed."""
    lock_path = db.with_name(f".{db.name}.flatline-init.lock")
    with lock_path.open("xb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Linux record locks and whole-file locks have independent namespaces.
        if sys.platform == "linux":
            fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        env = {k: v for k, v in os.environ.items()
               if k not in {"DATABASE_URL", "FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH"}}
        started = time.monotonic()
        result = subprocess.run([candidate, "--port", "0", "--sqlite", db], env=env,
                                text=True, capture_output=True, timeout=15)
        assert result.returncode == 1 and "timed out waiting for journal startup" in result.stderr, result.stderr
        assert time.monotonic() - started >= 4.95 and not db.exists()
    for path in (db, db.parent/"new"/"nested"/"journal.db"):
        with demo(candidate, path) as port:
            assert request(port, "/intents/unknown-outcomes")["items"] == []


def race(old, candidate, db):
    with demo(old, db):
        pass
    # A same-named incompatible index survives CREATE INDEX IF NOT EXISTS.
    # Both initialisers must refuse it and leave the old journal untouched.
    sql(db, "DROP INDEX idx_timers_due")
    sql(db, "CREATE INDEX idx_timers_due ON timers (status)")
    with ThreadPoolExecutor(max_workers=2) as pool:
        rejected = [pool.submit(refuse, candidate, db, "idx_timers_due", True) for _ in range(2)]
        for future in rejected:
            future.result()
    sql(db, "DROP INDEX idx_timers_due")
    start = Barrier(2)
    opened = Barrier(2)

    def migrate():
        start.wait(timeout=20)
        with demo(candidate, db, upgrade=True) as port:
            opened.wait(timeout=20)
            assert request(port, "/intents/unknown-outcomes")["items"] == []

    with ThreadPoolExecutor(max_workers=2) as pool:
        tasks = [pool.submit(migrate) for _ in range(2)]
        for future in tasks:
            future.result()
    for _ in range(2):
        with demo(candidate, db) as port:
            assert request(port, "/intents/unknown-outcomes")["items"] == []


def verify_protocol(args, root):
    backend = "sqlite" if root is not None else "pg"

    def database(name):
        return nullcontext(root / f"{name}.db") if root is not None else postgres(args.pg_port)

    def passed(name):
        print(json.dumps(dict(engine=backend, case=name)), flush=True)

    with database("journal") as db, database("backup") as backup:
        exercise(args.old, args.candidate, db, backup)
    passed("exercise")
    for field in (None, "amount_cents", "order_id"):
        with database(f"incompatible-{field}") as db:
            incompatible_input(args.old, args.candidate, db, field)
        passed(f"incompatible-{field}")
    for probe in (inconsistent_history, pending_charges, parked_evidence, receipt_delivery):
        with database(probe.__name__) as db:
            probe(args.old, args.candidate, db)
        passed(probe.__name__)
    for case in ("lost_reply", "current_rollback", "legacy_partial"):
        with database(case) as db:
            interrupted_start(args.old, args.candidate, db, case)
        passed(case)
    if root is not None:
        admission(args.candidate, root / "admission.db")
        passed("admission")
    with database("race") as db:
        race(args.old, args.candidate, db)
        passed("race")
        if root is None:
            worker_role(args.candidate, db)
            passed("worker_role")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Python assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--pg-port", type=int, required=True)
    args = parser.parse_args()
    assert subprocess.check_output([args.old, "--version"], text=True).strip() == "0.1.0"
    assert subprocess.check_output([args.candidate, "--version"], text=True).strip() == "0.1.1"
    with TemporaryDirectory() as folder:
        verify_protocol(args, Path(folder))
    verify_protocol(args, None)
