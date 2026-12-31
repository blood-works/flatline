#!/usr/bin/env python3
"""Exercise the real Blood service binary over loopback with isolated SQLite files.

Run scripts/test-rail-recovery.py /path/to/flatline-rail. No Railway project,
network credentials, existing database or JavaScript process is needed.
"""
import argparse
import copy
import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack
from http.client import HTTPConnection, HTTPException
from pathlib import Path

SOURCES = ("web-store", "marketplace", "trade")
WAREHOUSES = ("manchester", "rotterdam", "leipzig")
ERP = "flatline-erp"
ROLES = SOURCES + (ERP,) + WAREHOUSES + ("payments", "bank-api", "dispatch", "carrier-api")
CAPACITY = 50_000
PRICES = (1295, 849, 1750, 495, 4599, 7995)


def check(condition, detail):
    if not condition:
        raise AssertionError(detail)


def verify(ledgers, limit):
    total = limit * len(SOURCES)
    erp = ledgers[ERP]
    for key in ("received", "authorised", "completed"):
        check(erp[key] == total, (key, erp[key]))
    for key in ("web", "marketplace", "trade"):
        check(erp[key] == limit, (key, erp[key]))
    check(erp["recovered"] > 0, "No recovered orders")
    check(sum(erp[w] for w in WAREHOUSES) == total, "Warehouse allocation mismatch")

    # Each lane is sequential and fenced. Match the durable producer and
    # consumer high-water marks, including both reservation and shipment.
    sent = {}
    received = {}
    for role, ledger in ledgers.items():
        domain = ledger["d"]
        check(ledger["role"] == role and not ledger["outbox"] and not domain["open"], role)
        count = limit if role in SOURCES else erp[role] if role in WAREHOUSES else total
        check(sum(b["orders"] for b in domain["bins"]) == count, (role, domain["bins"]))
        if role in SOURCES:
            check(domain["generated"] == limit, (role, domain["generated"]))
        # ERP consumes orders and confirmations. Each warehouse consumes
        # reservations and shipments. Both gateways emit two commands per order.
        ingress = 2 * count if role in WAREHOUSES + (ERP,) else count
        egress = 2 * count if role in ("payments", "dispatch") else ingress
        transitions = count * (3 if role == ERP else 1 if role.endswith("-api") else 2)
        check(ledger["ingress"] == ingress, (role, "ingress", ledger["ingress"], ingress))
        check(ledger["egress"] == egress, (role, "egress", ledger["egress"], egress))
        check(domain["transitions"] == transitions, (role, "transitions", domain["transitions"], transitions))
        # The first delivery on each lane commits before its response fails.
        # A blind retry could otherwise return accepted without reconciliation.
        if ledger["lanes"]:
            check(ledger["reconciled"] > 0, (role, "first delivery was never reconciled"))
        for lane in ledger["lanes"]:
            sent[role, lane["target"]] = lane["last"]
        for packet in ledger["seen"]:
            received[packet["origin"], role] = packet["seq"]
    check(sent == received and len(sent) == 13, (sent, received))

    # Compare per-product counts at every stage, and independently price the
    # units actually shipped to check the bank's committed effect.
    cents = 0
    for sku, price in enumerate(PRICES):
        def orders(role):
            return ledgers[role]["d"]["bins"][sku]["orders"]

        expected = sum(orders(role) for role in SOURCES)
        check(sum(orders(w) for w in WAREHOUSES) == expected, ("warehouse SKU", sku))
        for role in (ERP, "payments", "bank-api", "dispatch", "carrier-api"):
            check(orders(role) == expected, (role, sku, orders(role), expected))
        for warehouse in WAREHOUSES:
            stock = ledgers[warehouse]["d"]["bins"][sku]
            check(stock["reserved"] == 0, (warehouse, sku, stock))
            check(stock["available"] + stock["shipped"] == stock["inbound"], (warehouse, sku, stock))
            cents += price * stock["shipped"]
    check(ledgers["bank-api"]["d"]["authorised_cents"] == cents, ("authorised cents", cents))
    print(f"{total} completed, {cents} cents authorised, {sum(sent.values())} deliveries verified")


def exercise(binary, directory, cleanup, backlog):
    limit = 17_000 if backlog else 1000
    total = limit * len(SOURCES)
    started = time.monotonic()

    # Reserve all ports together so a later service cannot reuse one.
    sockets = {}
    ports = {}
    for name in ROLES + ("viewer",):
        sock = cleanup.enter_context(socket.socket())
        sock.bind(("127.0.0.1", 0))
        sockets[name] = sock
        ports[name] = sock.getsockname()[1]
    env = {f"ORIGIN_{r.upper().replace('-', '_')}": f"http://127.0.0.1:{ports[r]}" for r in ROLES}
    env.update(PATH=os.environ["PATH"], FLATLINE_INTERVAL_MS="1" if backlog else "80", FLATLINE_LIMIT=str(limit))
    processes = {}

    def start(role):
        sockets[role].close()
        settings = dict(env, ERP_ROLE=role, PORT=str(ports[role]), FLATLINE_DB=str(directory / f"{role}.db"))
        if role == ERP:
            sockets["viewer"].close()
            settings["ERP_VIEWER_PORT"] = str(ports["viewer"])
        with (directory / f"{role}.log").open("ab") as log:
            processes[role] = subprocess.Popen([binary], cwd=directory, env=settings,
                                               stdout=log, stderr=subprocess.STDOUT)

    def stop():
        for proc in processes.values():
            if proc.poll() is None:
                proc.kill()
        for proc in processes.values():
            proc.wait()

    cleanup.callback(stop)

    def api(role, path, status=200, packet=None):
        conn = HTTPConnection("127.0.0.1", ports[role], timeout=2)
        try:
            if packet is None:
                conn.request("GET", path)
            else:
                conn.request("POST", path, json.dumps(packet), {"Content-Type": "application/json"})
            res = conn.getresponse()
            data = res.read()
            check(res.status == status, (role, path, res.status, data[:240]))
            return True if path == "/health" or status != 200 else json.loads(data)
        finally:
            conn.close()

    def wait(label, probe, timeout=45):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for name, proc in processes.items():
                if proc.poll() is not None:
                    raise RuntimeError(f"{name} exited ({proc.returncode})")
            try:
                result = probe()
                if result:
                    return result
            except (OSError, HTTPException):
                pass  # readiness probes can race a service startup
            time.sleep(0.2 if backlog else 0.03)
        raise TimeoutError(label)

    def crash(role):
        terminal = role.endswith("-api")

        def active():
            state = api(role, "/identity")
            if state["ingress"] and (terminal or state["queued"]):
                return state

        before = wait(f"{role} activity", active)
        proc = processes[role]
        proc.kill()
        check(proc.wait(timeout=5) == -signal.SIGKILL, role)
        print(f"Killed {role} at {before['ingress']} in, {before['queued']} queued", flush=True)
        start(role)
        wait(f"{role} restart", lambda: api(role, "/health"))
        after = api(role, "/identity")
        check(after["name"] == role and after["ingress"] >= before["ingress"], (before, after))

    last = started
    prev = 0

    def progress(field, count, force=False):
        nonlocal last, prev
        now = time.monotonic()
        if force or now - last >= 10:
            rate = (count - prev) / (now - last)
            size = sum(p.stat().st_size for p in directory.glob("*.db*")) / 1048576
            print(f"{now - started:.1f}s {count} {field}, {rate:.0f}/s, {size:.1f} MiB on disk", flush=True)
            last, prev = now, count

    def saturated():
        state = api(ERP, "/identity")
        count = state["received"]
        check(state["completed"] == 0 and count <= CAPACITY, state)
        progress("received", count)
        # Orders enter as an atomic batch of up to 85. Prove the cap has
        # blocked every remaining channel, even if a few slots remain free.
        if count < CAPACITY - 84:
            return False
        for source in SOURCES:
            ledger = api(source, "/audit")
            if ledger["egress"] == limit:
                continue
            if not ledger["outbox"]:
                return False
            pending = ledger["outbox"][0]
            if pending["attempts"] < 2 or count + pending["packet"]["send"]["batch"]["count"] <= CAPACITY:
                return False
        progress("received", count, True)
        return True

    if backlog:
        for role in ROLES:
            if role != "payments":
                start(role)
        wait("backpressure at ERP capacity", saturated, timeout=600)
        prev = 0
        start("payments")
    else:
        # Start each tier with its downstream unavailable. A crash must preserve
        # queued packets even when no receiver was alive to acknowledge them.
        for tier in (SOURCES, (ERP,), WAREHOUSES, ("payments",), ("bank-api",), ("dispatch",), ("carrier-api",)):
            for role in tier:
                start(role)
            for role in tier:
                crash(role)

    def drained():
        completed = api(ERP, "/identity")["completed"]
        if backlog:
            progress("completed", completed)
        if completed != total:
            return None
        ledgers = {role: api(role, "/audit") for role in ROLES}
        if all(not state["outbox"] for state in ledgers.values()):
            return ledgers

    ledgers = wait("drain after recovery", drained, timeout=1200 if backlog else 120)
    progress("completed", total, True)
    verify(ledgers, limit)

    # Replay every lane's last packet, then reuse its sequence with different
    # terms. Neither the duplicate nor the conflict may alter any ledger.
    for role, ledger in ledgers.items():
        for packet in ledger["seen"]:
            check(api(role, "/ingress", packet=packet) == "accepted", (role, packet["seq"]))
            changed = copy.deepcopy(packet)
            changed["send"]["batch"]["first"] += 1
            api(role, "/ingress", 409, changed)
        check(api(role, "/audit") == ledger, (role, "replay changed ledger"))

    retries = sum(x["retries"] for x in ledgers.values())
    reconciled = sum(x["reconciled"] for x in ledgers.values())
    check(retries and reconciled, ("retry/reconciliation", retries, reconciled))
    print(f"{retries} retry orders, {reconciled} reconciled")

    def final_frame():
        frames = api("viewer", "/snapshot")["frames"]
        if frames and frames[-1]["completed"] == total:
            return frames[-1]

    latest = wait("public snapshot to reflect final ledger", final_frame)
    for key in ("open", "missing", "duplicates", "audit_failures"):
        check(latest[key] == 0, (key, latest[key]))
    api("viewer", "/audit", 404)
    api("viewer", "/identity", 404)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--backlog", action="store_true", help="hold payments offline until 50k backpressure, then drain")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="rail-recovery-") as tmp:
        try:
            with ExitStack() as stack:
                exercise(args.binary.resolve(strict=True), Path(tmp), stack, args.backlog)
        except Exception:
            for path in Path(tmp).glob("*.log"):
                if path.stat().st_size:
                    print(path.name, path.read_bytes()[-1500:].decode(errors="replace"))
            raise
