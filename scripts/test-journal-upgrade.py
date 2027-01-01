#!/usr/bin/env python3
"""Reopen a synthetic, interrupted 0.1.0 demo journal with the candidate demo."""
import argparse
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import secrets
import select
import subprocess
import tempfile
import time
from urllib.parse import quote

ADMIN = "/admin/v1"
PARKED = "/workflows/order%3Ademo-crash-1"
COMPLETE = "/workflows/order%3Ademo-ok-1"
RESOLVE = "/intents/reconcile"


@contextmanager
def postgres(port):
    """Only create and remove our own database on a disposable local server."""
    if not 1 <= port <= 65535:
        raise ValueError("invalid port")
    name = "flatline_upgrade_" + secrets.token_hex(12)
    password = os.environ["PGPASSWORD"]
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env.update(PGPASSWORD=password, PGSSLMODE="disable")
    args = ["-w", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", name]
    subprocess.run(["createdb", *args], check=True, env=env)
    try:
        yield f"postgres://postgres:{quote(password, safe='')}@127.0.0.1:{port}/{name}?sslmode=disable"
    finally:
        subprocess.run(["dropdb", "--force", *args], check=True, env=env)


@contextmanager
def demo(binary, db, seed=False, hold_charge=False, upgrade=False):
    env = {k: v for k, v in os.environ.items()
           if k not in {"DATABASE_URL", "FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH"}}
    command = [binary, "--port", "0"]
    if isinstance(db, Path):
        command.extend(["--sqlite", db])
    else:
        env["FLATLINE_PG_URL"] = db
    if upgrade:
        command.append("--upgrade-v1-offline")
    if seed:
        command.append("--seed-demo")
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=0) as proc:
        try:
            submitted = False
            banner = b""
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if not select.select([proc.stdout], [], [], 1)[0]:
                    continue
                chunk = proc.stdout.read(4096)
                if not chunk:
                    raise RuntimeError(f"demo exited before listening: {banner!r}")
                banner += chunk
                match = re.search(rb"127\.0\.0\.1:(\d+)\s", banner)
                if hold_charge:
                    if match and not submitted:
                        # Finish the control order before starting another worker.
                        # Killing both while leased would correctly park both.
                        port = int(match[1])
                        submit(port, "demo-ok-1", False)
                        wait_for(port, COMPLETE, completed)
                        submit(port, "demo-crash-1", True)
                        submitted = True
                    # Keep stdin open. The historical executor is awaiting the reply.
                    charge = re.search(rb"(?m)^CHARGE (.+)\n", banner)
                    if charge:
                        yield json.loads(charge[1])
                        return
                    continue
                if match:
                    yield int(match[1])
                    return
            raise TimeoutError("demo startup")
        finally:
            # Simulate client process loss without a graceful shutdown.
            proc.kill()
            proc.wait(timeout=10)


def request(port, path, body=None, expected=200, prefix=ADMIN):
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        if body is None:
            conn.request("GET", prefix + path)
        else:
            conn.request("POST", prefix + path, json.dumps(body),
                         {"Content-Type": "application/json"})
        response = conn.getresponse()
        raw = response.read()
        assert response.status == expected, (path, response.status, raw)
        return json.loads(raw) if expected == 200 else None
    finally:
        conn.close()


def submit(port, order_id, crash):
    request(port, "/orders", {"order_id": order_id, "customer_id": "upgrade-test",
                              "amount_cents": 12900, "simulate_crash_on_charge": crash}, 201, prefix="")


def wait_for(port, path, predicate):
    deadline = time.monotonic() + 30
    while True:
        detail = request(port, path)
        if predicate(detail):
            return detail
        if time.monotonic() >= deadline:
            raise TimeoutError((path, detail))
        time.sleep(0.1)


def completed(detail):
    return detail["envelope"]["status_tag"] == "Completed"


def interrupt_charge(writer, candidate, db, ledger):
    with demo(writer, db, hold_charge=True) as (key, payload):
        assert json.loads(payload)["order_id"] == "demo-crash-1"
        receipt = {"payment_id": "historical-demo-receipt"}
        # Commit outside the workflow journal before killing the old worker.
        with ledger.open("x") as provider:
            json.dump([key, payload, receipt], provider)
            provider.flush()
            os.fsync(provider.fileno())

    with demo(candidate, db, upgrade=True) as port:
        initial = request(port, PARKED)
        assert initial["envelope"]["definition_version"] == 1
        assert sum(a["kind"] == "DefinitionMigrated" for a in initial["audit_log"]) == 1
        [active] = [i for i in initial["intents"] if i["activity_name"] == "charge_payment"]
        assert active["status"] == "InFlight" and active["attempt"] == 1, active
        assert active["lease_owner"] and active["lease_expires_at_ns"] > time.time_ns()
        assert [active["idempotency_key"], active["payload_json"]] == [key, payload]
        assert request(port, "/intents/unknown-outcomes")["items"] == []
        normal = wait_for(port, COMPLETE, completed)
        pending = wait_for(port, PARKED, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key") == key)
        [charge] = request(port, "/intents/unknown-outcomes")["items"]
        assert charge["status"] == "UnknownOutcome" and charge["attempt"] == 1
        assert [charge["idempotency_key"], charge["payload_json"]] == [key, payload]
        assert pending["audit_log"][:len(initial["audit_log"])] == initial["audit_log"]
        [recovery] = [a for a in pending["audit_log"] if a["kind"] == "LeaseRecovered"]
        assert recovery["idempotency_key"] == key and recovery["at_ns"] >= active["lease_expires_at_ns"]
    saved_key, saved_payload, saved_receipt = json.loads(ledger.read_text())
    assert [saved_key, saved_payload] == [key, payload]
    resolve_and_reopen(candidate, db, normal, pending, charge, saved_receipt)


def check(old, candidate, db):
    with demo(old, db, seed=True) as port:
        normal = wait_for(port, COMPLETE, completed)
        pending = wait_for(port, PARKED, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
        [charge] = request(port, "/intents/unknown-outcomes")
        assert charge["activity_name"] == "charge_payment" and charge["attempt"] == 1
        key = charge["idempotency_key"]
        assert json.loads(pending["envelope"]["state_json"])["unknown_charge_key"] == key
    resolve_and_reopen(candidate, db, normal, pending, charge, {"payment_id": "historical-demo-receipt"})


def verify_binding(original, reopened):
    """Only permit the exact audited mapping, with the old state and work intact."""
    old = original["envelope"]
    if "definition_version" in old:
        assert reopened == original
        return reopened
    wf = old["workflow_id"]
    new = reopened["envelope"]
    assert new == dict(old, definition_version=1, closure="Open", revision=old["revision"] + 1,
                       updated_at_ns=new["updated_at_ns"])
    log = original["audit_log"]
    migration = reopened["audit_log"][-1]
    intents = [dict(command, retry_profile=None) for command in original["intents"]]
    assert reopened == dict(original, envelope=new, intents=intents, audit_log=[*log, migration])
    assert migration == dict(workflow_id=wf, seq=len(log) + 1, revision=new["revision"],
                             at_ns=new["updated_at_ns"], kind="DefinitionMigrated",
                             event_name="definition_migration", idempotency_key="",
                             detail=migration["detail"])
    assert json.loads(migration["detail"]) == dict(
        workflow_id=wf, workflow_type=old["workflow_type"], expected_revision=old["revision"],
        expected_definition=0, target_definition=1, operator="flatline-demo", quarantine=False,
        accepted_events=["activity.succeeded", "activity.failed", "activity.dead_letter", "activity.unknown_outcome"],
        accepted_activities=["reserve_inventory", "charge_payment", "ship_order", "refund_payment", "release_inventory"],
        evidence_ref="cli-v0.1.0/order.fulfillment/v1")
    return reopened


def resolve_and_reopen(candidate, db, normal, pending, charge, receipt):
    key = charge["idempotency_key"]
    with demo(candidate, db, upgrade="definition_version" not in pending["envelope"]) as port:
        normal = verify_binding(normal, request(port, COMPLETE))
        pending = verify_binding(pending, request(port, PARKED))
        assert request(port, "/intents/unknown-outcomes")["items"] == [dict(charge, retry_profile=None)]
        decision = {"idempotency_key": key, "outcome": "ConfirmedNotExecuted"}
        request(port, RESOLVE, decision, 422)
        request(port, RESOLVE, dict(decision, expected_attempt=1), 422)
        evidence = {"actor": "upgrade-reviewer", "reference": "historical-demo-receipt", "late_effect_excluded": False}
        request(port, RESOLVE, dict(decision, expected_attempt=1, evidence=evidence), 400)
        request(port, RESOLVE, dict(decision, expected_attempt=2, evidence=evidence), 409)
        assert request(port, PARKED) == pending
        verdict = {"idempotency_key": key, "expected_attempt": charge["attempt"], "evidence": evidence,
                   "outcome": {"ConfirmedSucceeded": {"output_json": json.dumps(receipt)}}}
        assert request(port, RESOLVE, verdict)["status"] == "Succeeded"
        settled = wait_for(port, PARKED, completed)
        assert settled["envelope"]["closure"] == "Completed"
        assert json.loads(settled["envelope"]["state_json"])["payment_id"] == receipt["payment_id"]
        [paid] = [i for i in settled["intents"] if i["activity_name"] == "charge_payment"]
        for field in ("idempotency_key", "attempt", "payload_json", "workflow_id"):
            assert paid[field] == charge[field]
        assert paid["status"] == "Succeeded"
        assert settled["audit_log"][:len(pending["audit_log"])] == pending["audit_log"]
        [review] = [a for a in settled["audit_log"] if a["kind"] == "ActivityReconciled"]
        assert review["idempotency_key"] == key and review["at_ns"] > 0
        decision = json.loads(review["detail"])
        assert decision["expected_attempt"] == charge["attempt"] and decision["evidence"] == evidence
        assert decision["outcome"] == "confirmed_succeeded"

    with demo(candidate, db) as port:
        assert request(port, PARKED) == settled
        assert request(port, COMPLETE) == normal
        assert request(port, "/intents/unknown-outcomes")["items"] == []


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--inflight-writer", type=Path, help="Historical demo built with the blocking test executor")
    parser.add_argument("--pg-port", type=int,
                        help="Also test a disposable loopback PostgreSQL server using PGPASSWORD")
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Python assertions must be enabled")
    versions = [subprocess.check_output([p, "--version"], text=True).strip()
                for p in (args.old, args.candidate)]
    assert versions[0] == "0.1.0" and versions[1] != versions[0], versions
    if args.inflight_writer:
        assert subprocess.check_output([args.inflight_writer, "--version"], text=True).strip() == versions[0]
    with tempfile.TemporaryDirectory() as folder:
        check(args.old, args.candidate, Path(folder) / "upgrade.sqlite")
        if args.inflight_writer:
            interrupt_charge(args.inflight_writer, args.candidate, Path(folder) / "active.sqlite", Path(folder) / "receipt")
            print("PASS SQLite active lease -> expiry -> review -> settlement -> reopen")
    print(f"PASS SQLite demo {versions[0]} -> {versions[1]} -> reopen, one charge attempt")
    if args.pg_port is not None:
        with postgres(args.pg_port) as url:
            check(args.old, args.candidate, url)
        if args.inflight_writer:
            with postgres(args.pg_port) as url, tempfile.TemporaryDirectory() as folder:
                interrupt_charge(args.inflight_writer, args.candidate, url, Path(folder) / "receipt")
            print("PASS PostgreSQL active lease -> expiry -> review -> settlement -> reopen")
        print(f"PASS PostgreSQL demo {versions[0]} -> {versions[1]} -> reopen, one charge attempt")
