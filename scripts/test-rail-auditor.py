#!/usr/bin/env python3
"""Run the real eleven Blood services and auditor locally, with disposable SQLite files."""
import argparse
import json
import os
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

SOURCES = ("web-store", "marketplace", "trade")
ERP, BANK, AUDITOR = "flatline-erp", "bank-api", "auditor"
ROLES = SOURCES + (ERP, "manchester", "rotterdam", "leipzig", "payments", BANK, "dispatch", "carrier-api")
A, B = "a" * 40, "b" * 40
LIMIT = 500
WAVE = len(SOURCES) * LIMIT


def check(condition, detail):
    if not condition:
        raise AssertionError(detail)


def exercise(binary, directory, cleanup, previous=None, *, migration=None):
    sockets = {}
    ports = {}

    def reserve_port(role):
        sock = cleanup.enter_context(socket.socket())
        sock.bind(("127.0.0.1", 0))
        sockets[role] = sock
        ports[role] = sock.getsockname()[1]

    for role in (*ROLES, "viewer"):
        reserve_port(role)
    origins = {f"ORIGIN_{r.upper().replace('-', '_')}": f"http://127.0.0.1:{ports[r]}" for r in ROLES}
    processes = {}

    def start(role, sha=A, limit=LIMIT, db=None, *, executable=None, **overrides):
        # Only this harness calls the auditor. Its previous port can still
        # be in use after a hard kill, so restart on a fresh listener while
        # reopening the same journal. Peers keep their advertised origins.
        if role == AUDITOR:
            reserve_port(role)
        sockets[role].close()
        env = dict(origins, PATH=os.environ["PATH"], ERP_ROLE=role, PORT=str(ports[role]),
                   FLATLINE_INTERVAL_MS="80", FLATLINE_LIMIT=str(limit), FLATLINE_RELEASE_SHA=sha,
                   FLATLINE_DB=str(directory / f"{db or role}.db"))
        env.update(overrides)
        if role == ERP:
            sockets["viewer"].close()
            env["ERP_VIEWER_PORT"] = str(ports["viewer"])
        with (directory / f"{role}.log").open("ab") as log:
            processes[role] = subprocess.Popen([executable or binary], cwd=directory, env=env,
                                               stdout=log, stderr=subprocess.STDOUT)
        return processes[role]

    def kill(role):
        proc = processes.pop(role)
        proc.kill()
        proc.wait()

    def stop():
        for role in list(processes):
            kill(role)

    cleanup.callback(stop)

    def get(role, path):
        conn = HTTPConnection("127.0.0.1", ports[role], timeout=2)
        try:
            conn.request("GET", path)
            response = conn.getresponse()
            data = response.read()
            if response.status == 503:
                raise OSError(f"{role} not ready")
            check(response.status == 200, (role, path, response.status, data[:200]))
            return json.loads(data)
        finally:
            conn.close()

    def wait(label, role, path, predicate):
        deadline = time.monotonic() + 90
        last = None
        while time.monotonic() < deadline:
            for name, proc in processes.items():
                if proc.poll() is not None:
                    raise AssertionError((name, proc.returncode, (directory / f"{name}.log").read_text()[-800:]))
            try:
                last = get(role, path)
                if predicate(last):
                    return last
            except (OSError, HTTPException) as exc:
                last = exc
            time.sleep(0.1)
        raise AssertionError((label, str(last)[:1600]))

    def drained(total, after=0):
        def done(report):
            counts = report["lifetime"]
            check(not report["gaps"] and not counts["mismatches"], report)
            check(counts["completed"] <= total and counts["verified"] <= total, report)
            return (report["sampled_ms"] > after and report["reporting"] == len(ROLES)
                    and report["pending"] == 0 and counts["completed"] == total
                    and counts["verified"] + counts["unverified"] == total)

        report = wait("auditor drain", AUDITOR, "/history", done)
        counts = report["lifetime"]
        check(counts["received"] == total and counts["transitions"] == total * 3, report)
        check(not report["overdue"] and not report["more"], report)
        for metric, value in counts.items():
            check(value == sum(row[metric] for row in report["releases"]), (metric, report))
        return report

    if previous:
        current = binary
        binary = previous
        for role in ROLES:
            start(role)
        legacy = wait("old ERP", ERP, "/audit", lambda ledger: ledger["completed"] == WAVE)
        for role in ROLES:
            kill(role)
        binary = current
        for role in (*ROLES[len(SOURCES):], *SOURCES, AUDITOR):
            start(role, limit=2 * LIMIT)
        upgraded = drained(2 * WAVE)
        check(upgraded["started_ms"] == legacy["started"], upgraded)
        new, baseline = upgraded["releases"]
        check(baseline["commit"] == "baseline" and baseline["completed"] == WAVE, baseline)
        check(baseline["unverified"] == WAVE and baseline["verified"] == 0, baseline)
        check(new["commit"] == A and new["completed"] == WAVE and new["verified"] > 0, new)
        print("Previous SQLite journals upgraded without reset", upgraded["lifetime"])
        return

    for role in (*ROLES[len(SOURCES):], *SOURCES, AUDITOR):
        start(role)
    first = drained(WAVE)
    check([row["commit"] for row in first["releases"]] == [A], first)
    # Block completion during intake. The auditor must persist partial proofs
    # and assign the final effects to the new ERP release after a hard kill.
    kill(BANK)
    for role in SOURCES:
        kill(role)
        start(role, limit=2 * LIMIT)
    wait("new intake", ERP, "/audit", lambda ledger: ledger["received"] == 2 * WAVE)
    wait("saved partial proofs", AUDITOR, "/history",
         lambda r: r["pending"] == WAVE and r["lifetime"]["received"] == 2 * WAVE)
    kill(AUDITOR)
    kill(ERP)
    start(ERP, B)
    start(BANK)
    wait("completion without auditor", ERP, "/audit", lambda ledger: ledger["completed"] == 2 * WAVE)
    start(AUDITOR)
    final = drained(2 * WAVE)
    check([row["commit"] for row in final["releases"]] == [B, A], final)
    new, old = final["releases"]
    check((old["received"], old["completed"], old["transitions"]) == (2 * WAVE, WAVE, 4 * WAVE), old)
    check((new["received"], new["completed"], new["transitions"]) == (0, WAVE, 2 * WAVE), new)
    check(new["verified"] == WAVE and old["verified"] == first["lifetime"]["verified"], final)
    check(final["lifetime"]["recovered"] == get(ERP, "/audit")["recovered"], final)
    check(get(AUDITOR, f"/history?before={new['first_ms']}")["releases"] == [old], final)
    kill(AUDITOR)
    start(AUDITOR)
    reopened = drained(2 * WAVE, after=final["sampled_ms"])
    for key in ("lifetime", "releases", "started_ms", "audit_started_ms"):
        check(reopened[key] == final[key], (key, reopened))
    kill(AUDITOR)
    print("Cross-release verification and checkpoint replay passed", final["lifetime"], flush=True)

    if migration:
        migration(start, kill, wait, get, drained)
        return

    # A separate auditor consumes the same journals via a loopback proxy
    # that changes one bank charge by one cent without touching the ledger.
    class BadCharge(BaseHTTPRequestHandler):
        revision = None
        orders = 0

        def do_GET(self):
            page = get(BANK, self.path)
            for fact in page["facts"]:
                if fact["op"] == "charge" and fact["at"] >= new["first_ms"]:
                    if BadCharge.revision is None:
                        BadCharge.revision = fact["revision"]
                        BadCharge.orders = fact["orders"]
                    if fact["revision"] == BadCharge.revision:
                        fact["cents"] += 1
            body = json.dumps(page).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    proxy = cleanup.enter_context(HTTPServer(("127.0.0.1", 0), BadCharge))
    Thread(target=proxy.serve_forever, daemon=True).start()
    cleanup.callback(proxy.shutdown)
    start(AUDITOR, db="tampered", ORIGIN_BANK_API=f"http://127.0.0.1:{proxy.server_port}")
    result = wait("changed charge detected", AUDITOR, "/history",
                  lambda r: r["lifetime"]["completed"] == 2 * WAVE and r["lifetime"]["mismatches"] > 0
                  and r["pending"] == BadCharge.orders)
    check(not result["gaps"] and result["lifetime"]["mismatches"] == 1, result)
    check(result["lifetime"]["verified"] + BadCharge.orders == final["lifetime"]["verified"], result)
    print("One-cent evidence discrepancy detected", result["lifetime"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--previous", type=Path, help="upgrade pre-auditor journals created by this release binary")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory, ExitStack() as cleanup:
        exercise(args.binary.resolve(strict=True), Path(directory), cleanup,
                 args.previous.resolve(strict=True) if args.previous else None)
