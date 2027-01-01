"""Run synthetic banking cases against an isolated TigerBeetle 0.18.2 cluster.

Usage: python3 apps/web/scripts/test-tigerbeetle.py /path/to/tigerbeetle
The executable must already be installed. No external addresses are accepted.
"""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time


@contextmanager
def cluster(binary):
    with tempfile.TemporaryDirectory(prefix="flatline-tiger-") as directory:
        def run(*args):
            result = subprocess.run([binary, *args], cwd=directory, capture_output=True,
                                    stdin=subprocess.DEVNULL, text=True, timeout=15)
            if result.returncode:
                raise RuntimeError(f"{args}: {result.stdout} {result.stderr}")
            return result.stdout

        db = "fixture.tigerbeetle"
        run("format", "--development", "--cluster=0", "--replica=0", "--replica-count=1", db)
        log = Path(directory) / "server.log"
        with log.open("wb") as stderr, subprocess.Popen(
            [binary, "start", "--development", "--addresses=127.0.0.1:0", db],
            cwd=directory, stderr=stderr, stdout=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
        ) as server:
            try:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and server.poll() is None:
                    match = re.search(rb"listening on 127\.0\.0\.1:(\d+)\b", log.read_bytes())
                    if match:
                        break
                    time.sleep(0.05)
                else:
                    raise RuntimeError("TigerBeetle failed to start: " + log.read_text()[-2000:])
                address = f"--addresses=127.0.0.1:{int(match[1])}"

                def repl(command):
                    if server.poll() is not None:
                        raise RuntimeError("TigerBeetle stopped: " + log.read_text()[-2000:])
                    data = run("repl", "--cluster=0", address, "--command=" + command + ";")
                    # One JSON object per result, with whitespace between objects.
                    objects = []
                    decoder = json.JSONDecoder()
                    data = data.strip()
                    while data:
                        row, end = decoder.raw_decode(data)
                        objects.append(row)
                        data = data[end:].lstrip()
                    return objects

                yield repl
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait(timeout=5)


def equal(actual, expected, label):
    if actual != expected:
        raise AssertionError(f"{label}: expected {expected}, got {actual}")


def create(repl, kind, rows, statuses=None):
    command = "create_" + kind + " " + ", ".join(
        " ".join(f"{key}={value}" for key, value in row.items()) for row in rows)
    results = repl(command)
    expected = statuses if statuses is not None else ["created"] * len(rows)
    equal([row["status"].split(".")[-1] for row in results], expected, command)
    return [int(row["timestamp"]) for row in results]


def accounts(repl, ledger, *ids, debit_limit=(), credit_limit=()):
    rows = []
    for key in ids:
        row = dict(id=key, ledger=ledger, code=1)
        if key in debit_limit:
            row["flags"] = "debits_must_not_exceed_credits"
        if key in credit_limit:
            row["flags"] = "credits_must_not_exceed_debits"
        rows.append(row)
    create(repl, "accounts", rows)


def transfer(key, debit, credit, amount, ledger, code=1, **fields):
    return dict(id=key, debit_account_id=debit, credit_account_id=credit,
                amount=amount, ledger=ledger, code=code, **fields)


def lookup(repl, kind, expected, missing=()):
    ids = list(expected) + list(missing)
    rows = repl("lookup_" + kind + " " + ", ".join(f"id={key}" for key in ids))
    equal(sorted(int(row["id"]) for row in rows), sorted(expected), f"lookup_{kind} IDs")
    for row in rows:
        for name, value in expected[int(row["id"])].items():
            actual = row[name]
            if isinstance(value, int):
                actual = int(actual)
            equal(actual, value, f"{kind} {row['id']} {name}")


def balances(repl, expected):
    fields = ("debits_posted", "credits_posted", "debits_pending", "credits_pending")
    lookup(repl, "accounts", {key: dict(zip(fields, values)) for key, values in expected.items()})


def payment(repl):
    # tiger_recovery_tests.blood / tiger_order. Keep both halves of the wide fields.
    accounts(repl, 826, 101, 102)
    key = (7 << 64) | 17
    order = transfer(key, 101, 102, 8750, 826, 7, user_data_128=(19 << 64) | 123,
                     user_data_64=2, user_data_32=5)
    created = create(repl, "transfers", [order])
    equal(create(repl, "transfers", [order], ["exists"]), created, "duplicate timestamp")
    for field, changed in [("amount", 8751), ("user_data_128", 123)]:
        create(repl, "transfers", [dict(order, **{field: changed})],
               ["exists_with_different_" + field])
    lookup(repl, "transfers", {key: dict(order, flags=[], pending_id=0, timeout=0, timestamp=created[0])})
    balances(repl, {101: (8750, 0, 0, 0), 102: (0, 8750, 0, 0)})

    # Funding a constrained account does not revive its failed transfer ID.
    accounts(repl, 826, 103, 104, debit_limit=(103,))
    refused = transfer(key + 1, 103, 104, 100, 826)
    create(repl, "transfers", [refused], ["exceeds_credits"])
    create(repl, "transfers", [transfer(key + 2, 104, 103, 100, 826)])
    create(repl, "transfers", [refused], ["id_already_failed"])
    lookup(repl, "transfers", {key + 2: dict(amount=100)}, missing=(key + 1,))
    balances(repl, {103: (0, 100, 0, 0), 104: (100, 0, 0, 0)})


def card(repl):
    # tiger_hold_tests.blood / tb_opening. Offset accounts reproduce the
    # customer's outstanding debit and the merchant's unrelated pending credit.
    accounts(repl, 1, 10, 11, 12, debit_limit=(11,))
    create(repl, "transfers", [
        transfer(13, 10, 11, 120, 1), transfer(14, 11, 10, 30, 1),
        transfer(15, 10, 12, 16, 1), transfer(16, 11, 10, 10, 1, flags="pending"),
        transfer(17, 10, 12, 5, 1, flags="pending"),
    ])
    balances(repl, {11: (30, 120, 10, 0), 12: (0, 16, 0, 5)})
    hold = transfer(18, 11, 12, 80, 1, flags="pending", timeout=300)
    create(repl, "transfers", [hold])
    balances(repl, {11: (30, 120, 90, 0), 12: (0, 16, 0, 85)})
    create(repl, "transfers", [dict(id=19, pending_id=18, amount=60, flags="post_pending_transfer")])
    create(repl, "transfers", [dict(id=20, pending_id=18, flags="void_pending_transfer")],
           ["pending_transfer_already_posted"])
    lookup(repl, "transfers", {
        18: dict(hold, flags=["pending"]),
        19: transfer(19, 11, 12, 60, 1, pending_id=18, flags=["post_pending_transfer"]),
    }, missing=(20,))
    balances(repl, {11: (90, 120, 10, 0), 12: (0, 76, 0, 5)})


def sweep(repl):
    # tiger_sweep_tests.blood / sweep_deposit and sweep_loan. Add a concurrent
    # 170 debit after the 250 forecast so only 130 of the 500 cap can post.
    accounts(repl, 826, 21, 22, 33, debit_limit=(22,), credit_limit=(33,))
    create(repl, "transfers", [
        transfer(80, 21, 22, 1000, 826), transfer(81, 22, 21, 600, 826),
        transfer(82, 22, 21, 100, 826, flags="pending"), transfer(83, 21, 22, 900, 826, flags="pending"),
        transfer(84, 33, 21, 600, 826), transfer(85, 21, 33, 200, 826),
        transfer(86, 21, 33, 150, 826, flags="pending"), transfer(87, 33, 21, 750, 826, flags="pending"),
    ])
    balances(repl, {22: (600, 1000, 100, 900), 33: (600, 200, 750, 150)})
    plan = transfer(9001, 22, 33, 500, 826, 11, user_data_64=401, flags="balancing_debit|balancing_credit")
    create(repl, "transfers", [transfer(88, 22, 21, 170, 826), plan])
    lookup(repl, "transfers", {9001: dict(plan, amount=130, flags=["balancing_debit", "balancing_credit"])})
    # The stored amount alone cannot prove the original cap. Even a different
    # cap may return exists. A new mandate with no remaining room posts zero.
    create(repl, "transfers", [dict(plan, amount=200)], ["exists"])
    create(repl, "transfers", [dict(plan, id=9002, user_data_64=402)])
    lookup(repl, "transfers", {9001: dict(amount=130), 9002: dict(amount=0, user_data_64=402)})
    balances(repl, {22: (900, 1000, 100, 900), 33: (600, 330, 750, 150)})


def exchange(repl):
    # tiger_fx_tests.blood / tb_fx_order. Use a different deal and IDs for the
    # initial liquidity refusal. The fourth transfer has its own disposition.
    accounts(repl, 840, 1, 2, 5, 6, 7, debit_limit=(1, 7))
    accounts(repl, 356, 3, 4, 8, debit_limit=(3,))
    create(repl, "transfers", [transfer(90, 5, 1, 10035, 840)])

    def chain(first, deal):
        return [
            transfer(first, 1, 2, 10000, 840, 1, user_data_128=deal, flags="linked"),
            transfer(first + 1, 3, 4, 824214, 356, 2, user_data_128=deal, flags="linked"),
            transfer(first + 2, 1, 2, 35, 840, 3, user_data_128=deal),
        ]

    independent = transfer(204, 5, 6, 1, 840)
    create(repl, "transfers", chain(201, 8) + [independent],
           ["linked_event_failed", "exceeds_credits", "linked_event_failed", "created"])
    lookup(repl, "transfers", {204: independent}, missing=(201, 202, 203))
    balances(repl, {1: (0, 10035, 0, 0), 2: (0, 0, 0, 0), 3: (0, 0, 0, 0),
                    4: (0, 0, 0, 0), 6: (0, 1, 0, 0)})

    create(repl, "transfers", [transfer(91, 8, 3, 824214, 356)])
    order = chain(101, 7)
    create(repl, "transfers", order + [transfer(104, 7, 6, 1, 840)],
           ["created", "created", "created", "exceeds_credits"])
    # 0.18.2 returns the linked flag on individual rows. There is no peer ID
    # in that flag. Check the persisted deal key and all three transfer IDs.
    lookup(repl, "transfers", {
        101: dict(order[0], flags=["linked"]),
        102: dict(order[1], flags=["linked"]),
        103: dict(order[2], flags=[]),
    }, missing=(104,))
    balances(repl, {1: (10035, 10035, 0, 0), 2: (0, 10035, 0, 0), 3: (824214, 824214, 0, 0),
                    4: (0, 824214, 0, 0), 6: (0, 1, 0, 0), 7: (0, 0, 0, 0)})


def journal(repl):
    # tiger_journal_entry_tests.blood / tb_journal_order. Deposit liabilities
    # and fee income are credit-normal. The nostro asset is debit-normal.
    accounts(repl, 840, 41, 42, 43, debit_limit=(41, 43), credit_limit=(42,))

    def legs(first_id, payment_id):
        return [
            transfer(first_id, 41, 42, 10000, 840, 1, user_data_128=payment_id, flags="linked"),
            transfer(first_id + 1, 41, 43, 200, 840, 2, user_data_128=payment_id),
        ]

    # Only the principal fits. Neither transfer may survive the fee refusal.
    funding = transfer(490, 42, 41, 10000, 840)
    create(repl, "transfers", [funding])
    create(repl, "transfers", legs(491, 122), ["linked_event_failed", "exceeds_credits"])
    # Include a known transfer because the CLI reports a fully empty lookup as an error.
    lookup(repl, "transfers", {490: funding}, missing=(491, 492))
    balances(repl, {41: (0, 10000, 0, 0), 42: (10000, 0, 0, 0), 43: (0, 0, 0, 0)})

    # A distinct approved payment starts with the fixture's $200 deposit.
    create(repl, "transfers", [transfer(500, 42, 41, 10000, 840)])
    rows = legs(501, 123)
    stamps = create(repl, "transfers", rows)
    original = {
        501: dict(rows[0], timestamp=stamps[0], flags=["linked"], user_data_64=0),
        502: dict(rows[1], timestamp=stamps[1], flags=[], user_data_64=0),
    }
    lookup(repl, "transfers", original, missing=(491, 492))
    balances(repl, {41: (10200, 20000, 0, 0), 42: (20000, 10000, 0, 0), 43: (0, 200, 0, 0)})
    return original


def correction(repl, original):
    # tiger_correction_tests.blood / rebate_row. Reduce the fee from $2 to
    # $1.25 by appending a credit. Both original entries must remain intact.
    rebate = transfer(503, 43, 41, 75, 840, 3, user_data_128=123, user_data_64=502)
    stamps = create(repl, "transfers", [rebate])
    equal(create(repl, "transfers", [rebate], ["exists"]), stamps, "duplicate fee correction")
    create(repl, "transfers", [dict(rebate, user_data_64=501)], ["exists_with_different_user_data_64"])
    create(repl, "transfers", [dict(rebate, amount=76)], ["exists_with_different_amount"])
    lookup(repl, "transfers", {
        **original,
        503: dict(rebate, timestamp=stamps[0], flags=[], pending_id=0, timeout=0, user_data_32=0),
    })
    balances(repl, {41: (10200, 20075, 0, 0), 42: (20000, 10000, 0, 0), 43: (75, 200, 0, 0)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    with cluster(parser.parse_args().binary.resolve(strict=True)) as repl:
        for case in (payment, card, sweep, exchange):
            case(repl)
            print(f"{case.__name__}: passed", flush=True)
        original = journal(repl)
        print("journal: passed", flush=True)
        correction(repl, original)
        print("correction: passed", flush=True)


if __name__ == "__main__":
    main()
