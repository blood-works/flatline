#!/usr/bin/env python3
"""FL-38 local rehearsal. Pass the directory of disposable demo builds (see FL-38.md)."""
from contextlib import closing, contextmanager
from dataclasses import replace
import json
import os
from pathlib import Path
import re
import runpy
import select
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

from fl38_inventory import BIAS, Summary, backup_digest, check_retirement, discrepancies, inventory

protocol = runpy.run_path(str(Path(__file__).with_name("definition-protocol.py")))
upgrade = protocol["upgrade"]
demo, wait_for, request = upgrade["demo"], upgrade["wait_for"], upgrade["request"]
submit, completed = upgrade["submit"], upgrade["completed"]
HANDLER = ("order.fulfillment", 1)
CLEAR = Summary(HANDLER, "drained", (), ())
HELD = "/workflows/order%3Aheld"
QUEUED = "/workflows/order%3Aqueued"
PEER = "/workflows/order%3Apeer"


def copy_db(db, target):
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as src, \
            closing(sqlite3.connect(target)) as dst:
        src.backup(dst)
    return target


def message(proc, pattern):
    data = b""
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if select.select([proc.stdout], [], [], 0.25)[0]:
            chunk = proc.stdout.read(4096)
            if not chunk:
                break
            data += chunk
            match = re.search(pattern, data)
            if match:
                return match[1]
    raise RuntimeError((pattern, data, proc.poll()))


@contextmanager
def draining_worker(binary, db):
    env = {k: v for k, v in os.environ.items()
           if k not in {"DATABASE_URL", "FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH"}}
    with subprocess.Popen([binary, "--port", "0", "--sqlite", db], env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as proc:
        try:
            yield proc, int(message(proc, rb"127\.0\.0\.1:(\d+)\s"))
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)


def legacy_copy(backup, target, original):
    # Fail before launching a legacy process. Only the pristine offline image
    # is eligible, even if another database has the right schema marker.
    if target.exists() or protocol["snapshot"](backup) != original:
        raise ValueError("not the pre-activation image")
    copy_db(backup, target)
    if protocol["sql"](target, "SELECT key,value FROM schema_meta") != [("schema_version", "1")] \
            or protocol["snapshot"](target) != original:
        raise ValueError("incompatible restore")
    return target


class MixedRelease(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="fl38-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.db = self.root / "current.db"

    def test_legacy_boundary(self):
        with demo(builds / "old-demo", self.db, seed=True) as port:
            normal = wait_for(port, upgrade["COMPLETE"], completed)
            parked = wait_for(port, upgrade["PARKED"],
                              lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key"))
        original = protocol["snapshot"](self.db)
        backup = copy_db(self.db, self.root / "pre.db")
        candidate = builds / "new-demo"
        protocol["refuse"](candidate, self.db, "blocked journal")
        with demo(candidate, self.db, upgrade=True) as port:
            upgrade["verify_binding"](normal, request(port, upgrade["COMPLETE"]))
            mapped = upgrade["verify_binding"](parked, request(port, upgrade["PARKED"]))
            submit(port, "peer", False)
            wait_for(port, PEER, completed)
        active = protocol["snapshot"](self.db)
        with self.assertRaisesRegex(ValueError, "pre-activation"):
            legacy_copy(self.db, self.root / "unsafe.db", original)
        self.assertEqual(protocol["snapshot"](self.db), active)
        restored = legacy_copy(backup, self.root / "restored.db", original)
        for _ in range(2):
            with demo(builds / "old-demo", restored) as port:
                self.assertEqual(request(port, upgrade["COMPLETE"]), normal)
                self.assertEqual(request(port, upgrade["PARKED"]), parked)
            with demo(candidate, self.db) as port:
                self.assertEqual(request(port, upgrade["PARKED"]), mapped)
                self.assertTrue(completed(request(port, PEER)))
        self.assertEqual(protocol["snapshot"](backup), original)

    def test_graceful(self):
        self.overlap(kill=False)

    def test_definition_rollback(self):
        """Even within protocol 2, reinstating v1 cannot retire a needed v2."""
        v2 = (HANDLER[0], 2)
        with demo(builds / "v2-demo", self.db) as port:
            request(port, "/queues/inventory/pause", {})
            submit(port, "peer", False)
            waiting = request(port, PEER)
            self.assertEqual(waiting["envelope"]["definition_version"], 2)
            self.assertEqual(waiting["intents"][0]["attempt"], 0)
        rollback = copy_db(self.db, self.root / "rollback.db")
        with demo(builds / "v1-demo", rollback) as port:
            request(port, "/queues/inventory/resume", {})
            submit(port, "queued", False)
            wait_for(port, QUEUED, completed)
            self.assertEqual(request(port, PEER), waiting)
        actual = inventory(rollback, {}, v2, manifest={})
        self.assertEqual([r[1] for r in actual.retained], ["order:peer"])
        with self.assertRaisesRegex(ValueError, "keep handler"):
            check_retirement(actual, rollback, {}, v2, manifest={})
        with demo(builds / "v2-demo", rollback) as port:
            result = wait_for(port, PEER, completed)
            self.assertEqual([i["attempt"] for i in result["intents"]], [1, 1, 1])
        with demo(builds / "v2-demo", rollback) as port:
            self.assertEqual(request(port, PEER), result)
        self.assertEqual(inventory(self.db, {}, v2, manifest={}), actual)

    def test_inventory(self):
        """Mutate detached rows only. No demo process opens the changed database."""
        with demo(builds / "new-demo", self.db) as port:
            submit(port, "held", False)
            wait_for(port, HELD, completed)
        self.assertEqual(inventory(self.db, {}, HANDLER, manifest={}), CLEAR)
        check_retirement(CLEAR, self.db, {}, HANDLER, manifest={})
        self.refuse(None)
        self.refuse(replace(CLEAR, phase="draining"))
        self.refuse(replace(CLEAR, handler=(HANDLER[0], 2)))
        sql = protocol["sql"]
        completed_copy = copy_db(self.db, self.root / "completed.db")
        sql(self.db, "UPDATE workflows SET closure='Open'")  # still tagged Completed
        self.refuse(CLEAR)
        manifest = {"sleeping": backup_digest(self.db)}
        supported = {"sleeping": self.db}
        summary = inventory(completed_copy, supported, HANDLER, manifest=manifest)
        self.assertEqual([(r[0], r[1]) for r in summary.retained], [("sleeping", "order:held")])
        with self.assertRaisesRegex(ValueError, "keep handler"):
            check_retirement(summary, completed_copy, supported, HANDLER, manifest=manifest)
        with self.assertRaisesRegex(ValueError, "restore set"):
            check_retirement(CLEAR, completed_copy, {}, HANDLER, manifest=manifest)
        substitute = copy_db(completed_copy, self.root / "substitute.db")
        with self.assertRaisesRegex(ValueError, "restore image changed"):
            check_retirement(CLEAR, completed_copy, {"sleeping": substitute}, HANDLER, manifest=manifest)
        with self.assertRaises(FileNotFoundError):
            check_retirement(CLEAR, completed_copy, {"sleeping": self.root / "missing.db"},
                             HANDLER, manifest=manifest)
        # A compatible backup with no open work is a valid positive control.
        check_retirement(CLEAR, completed_copy, {"closed": substitute}, HANDLER,
                         manifest={"closed": backup_digest(substitute)})
        sql(self.db, f"""INSERT INTO timers(timer_id,workflow_id,event_name,kind,
            fire_at_ns,status,created_at_ns,updated_at_ns)
            VALUES('sleep','order:held','wake','Once',{-BIAS+99},'Scheduled',0,0)""")
        sql(self.db, f"""INSERT INTO signals(signal_id,workflow_id,signal_name,status,
            lease_owner,lease_expires_at_ns,created_at_ns,processed_at_ns,claim_generation)
            VALUES('wake','order:held','wake','InFlight','old',{-BIAS+1},0,0,{-BIAS+2})""")
        observed = inventory(self.db, {}, HANDLER, manifest={})
        self.assertEqual(observed.claims, (("signal", "order:held", "wake", "old", 2),))
        self.assertIn(("timer", "sleep", "Scheduled", 99), observed.retained[0][-1])
        sql(self.db, "UPDATE signals SET lease_owner='replacement' WHERE signal_id='wake'")
        self.assertEqual(discrepancies(observed, inventory(self.db, {}, HANDLER, manifest={})), ("claims",))
        self.refuse(observed)
        sql(self.db, "UPDATE signals SET claim_generation=claim_generation+1 WHERE signal_id='wake'")
        self.assertEqual(inventory(self.db, {}, HANDLER, manifest={}).claims[0][-1], 3)
        sql(self.db, "UPDATE signals SET status='Parked', lease_owner='' WHERE signal_id='wake'")
        parked = inventory(self.db, {}, HANDLER, manifest={})
        self.assertFalse(parked.claims)
        self.assertIn(("signal", "wake", "Parked", 3), parked.retained[0][-1])
        self.refuse(parked)
        sql(self.db, "UPDATE workflows SET definition_version=0")
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            check_retirement(CLEAR, self.db, {}, HANDLER, manifest={})
        sql(self.db, "UPDATE schema_meta SET value='3' WHERE key='active_protocol'")
        with self.assertRaisesRegex(ValueError, "unsupported"):
            check_retirement(CLEAR, self.db, {}, HANDLER, manifest={})

    def test_kill(self):
        self.overlap(kill=True)

    def overlap(self, kill):
        with draining_worker(builds / "v1-demo", self.db) as (old, first):
            submit(first, "held", True)
            key, payload = json.loads(message(old, rb"CHARGE (.+)\n"))
            self.assertEqual(json.loads(payload)["order_id"], "held")
            # Commit the synthetic payment independently before withholding its reply.
            ledger = self.root / "receipt.json"
            with ledger.open("x") as f:
                json.dump([key, payload, {"payment_id": "receipt-38"}], f)
                f.flush()
                os.fsync(f.fileno())
            request(first, "/queues/inventory/pause", {})
            submit(first, "queued", False)
            with demo(builds / "v2-demo", self.db) as second:
                before = request(second, QUEUED)
                self.assertEqual(before["intents"][0]["attempt"], 0)
                old.terminate()
                message(old, rb"(DRAINING)\n")
                request(second, "/queues/inventory/resume", {})
                submit(second, "peer", False)
                peer = wait_for(second, PEER, completed)
                self.assertEqual(peer["envelope"]["definition_version"], 2)
                self.assertEqual(request(second, QUEUED), before)
                lease = next(i for i in request(second, HELD)["intents"] if i["activity_name"] == "charge_payment")
                self.assertEqual((lease["status"], lease["attempt"], lease["idempotency_key"], lease["payload_json"]),
                                 ("InFlight", 1, key, payload))
                summary = inventory(self.db, {}, HANDLER, manifest={})
                self.assertEqual(summary.phase, "draining")
                [(kind, wid, command, owner, attempt)] = summary.claims
                self.assertEqual((kind, wid, command, attempt), ("intent", "order:held", key, 1))
                self.assertTrue(owner.startswith(f"fixture-v1-{first}:"))
                self.assertEqual(owner, lease["lease_owner"])
                self.assertEqual({r[1] for r in summary.retained}, {"order:held", "order:queued"})
                self.refuse(CLEAR)
                self.refuse(summary)
                started = time.monotonic()
                if kill:
                    old.kill()
                    self.assertEqual(old.wait(timeout=10), -signal.SIGKILL)
                    recovered = wait_for(second, HELD, lambda d: any(
                        i["status"] == "UnknownOutcome" for i in d["intents"]))
                    [recovery] = [a for a in recovered["audit_log"] if a["kind"] == "LeaseRecovered"]
                    self.assertGreaterEqual(recovery["at_ns"], lease["lease_expires_at_ns"])
                else:
                    old.stdin.close()
                    self.assertEqual(old.wait(timeout=10), 0)
                    self.assertIn(b"drained cleanly (claimed=2, succeeded=2, unknown=0", old.stdout.read())
                self.assertEqual(request(second, QUEUED), before)
                self.assertEqual(request(second, PEER), peer)
                print(json.dumps(dict(cut="kill" if kill else "EOF", owner=owner, peer=second,
                                      key=key, expiry_floor_ns=lease["lease_expires_at_ns"],
                                      recovered_ns=recovery["at_ns"] if kill else None,
                                      elapsed_ms=round((time.monotonic()-started)*1000))))
        # C093: the last published summary is still draining. A v2 worker
        # may recover an expired lease, but cannot acknowledge the v1 wake.
        pending = protocol["sql"](self.db, """SELECT signal_id FROM signals
            WHERE workflow_id='order:held' AND status='Pending'""")
        self.assertEqual(len(pending), 1)
        owners = protocol["sql"](self.db, """SELECT DISTINCT processed_by FROM signals
            WHERE workflow_id='order:peer' AND status='Processed'""")
        self.assertEqual(owners, [(f"fixture-v2-{second}:signal_pump",)])
        after = inventory(self.db, {}, HANDLER, manifest={})
        self.assertEqual(discrepancies(summary, after), ("phase", "claims", "retained"))
        self.assertEqual(after.claims, ())
        self.refuse(summary)
        self.refuse(after)
        self.finish(kill, key, payload, ledger)

    def refuse(self, summary):
        with self.assertRaisesRegex(ValueError, "keep handler"):
            check_retirement(summary, self.db, {}, HANDLER, manifest={})

    def finish(self, kill, key, payload, ledger):
        current = builds / "new-demo"
        recorded_key, recorded_payload, receipt = json.loads(ledger.read_text())
        self.assertEqual((recorded_key, recorded_payload), (key, payload))
        with demo(current, self.db) as port:
            wait_for(port, QUEUED, completed)
            if kill:
                parked = wait_for(port, HELD, lambda d: json.loads(d["envelope"]["state_json"]).get("unknown_charge_key") == key)
                [charge] = request(port, "/intents/unknown-outcomes")["items"]
                self.assertEqual((charge["idempotency_key"], charge["payload_json"], charge["attempt"]),
                                 (key, payload, 1))
                self.assertEqual([a["kind"] for a in parked["audit_log"]].count("LeaseRecovered"), 1)
            else:
                settled = wait_for(port, HELD, completed)
        if kill:
            backup = copy_db(self.db, self.root / "parked.db")
            manifest = {"before-review": backup_digest(backup)}
            for _ in range(2):
                with demo(current, self.db) as port:
                    self.assertEqual(request(port, HELD), parked)
            with demo(current, self.db) as port:
                review = dict(idempotency_key=key, expected_attempt=1,
                              evidence=dict(actor="fixture", reference="receipt-38", late_effect_excluded=False),
                              outcome={"ConfirmedSucceeded": {"output_json": json.dumps(receipt)}})
                request(port, upgrade["RESOLVE"], dict(review, expected_attempt=2), 409)
                self.assertEqual(request(port, HELD), parked)
                request(port, upgrade["RESOLVE"], review)
                settled = wait_for(port, HELD, completed)
                self.assertEqual([a["kind"] for a in settled["audit_log"]].count("ActivityReconciled"), 1)
            backups = {"before-review": backup}
            actual = inventory(self.db, backups, HANDLER, manifest=manifest)
            self.assertEqual([(r[0], r[1]) for r in actual.retained], [("before-review", "order:held")])
            for report in (CLEAR, actual):
                with self.assertRaisesRegex(ValueError, "keep handler"):
                    check_retirement(report, self.db, backups, HANDLER, manifest=manifest)
            with self.assertRaisesRegex(ValueError, "restore set"):
                check_retirement(CLEAR, self.db, {}, HANDLER, manifest=manifest)
            restored = copy_db(backup, self.root / "review-copy.db")
            for binary in ("v2-demo", "new-demo"):
                with demo(builds / binary, restored) as port:
                    self.assertEqual(request(port, HELD), parked)
        self.assertEqual(json.loads(settled["envelope"]["state_json"])["payment_id"], receipt["payment_id"])
        [paid] = [i for i in settled["intents"] if i["activity_name"] == "charge_payment"]
        self.assertEqual((paid["idempotency_key"], paid["payload_json"], json.loads(paid["output_json"])),
                         (key, payload, receipt))
        self.assertEqual(sorted((i["activity_name"], i["attempt"], i["status"]) for i in settled["intents"]),
                         [(name, 1, "Succeeded") for name in ("charge_payment", "reserve_inventory", "ship_order")])
        for _ in range(2):
            with demo(current, self.db) as port:
                self.assertEqual(request(port, HELD), settled)
        # Current rows are clear. The parked backup in the kill schedule still blocks removal.
        self.assertEqual(inventory(self.db, {}, HANDLER, manifest={}), CLEAR)
        if not kill:
            self.refuse(replace(CLEAR, phase="draining"))
            check_retirement(CLEAR, self.db, {}, HANDLER, manifest={})


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("requires Python assertions")
    builds = Path(sys.argv.pop(1)).resolve()
    for name in ("old", "new", "v1", "v2"):
        version = subprocess.check_output([builds / f"{name}-demo", "--version"], text=True).strip()
        if version != ("0.1.0" if name == "old" else "0.1.1"):
            raise ValueError((name, version))
    unittest.main(verbosity=2)
