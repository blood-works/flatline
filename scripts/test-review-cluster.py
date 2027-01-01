"""FL-40 constructed observations only. No worker, store or hosted installation."""
import copy
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import review_cluster as verifier


def claim(region="east", candidate="b"):
    def build(label):
        return dict(flatline="0.1.1-" + label, blood="0.0.28", source=label * 64)

    return dict(topology=dict(region=region, postgres="16.16", nodes=2,
                              synchronous_commit="on", promotion="synchronous-only",
                              endpoint="private-primary"),
                old=build("a"), new=build(candidate), seed=40,
                workload=dict(hot=8, cold=2, timers=1, signals=2, retries=1),
                limits=dict(recovery_ms=500, concurrency=12, rate_per_s=50,
                            connections=20, skew_ms=5))


def sample(plan, role, serial):
    prefix = f"mock-{serial}-{role}"
    header = dict(run=prefix, role=role, claim=copy.deepcopy(plan))
    journal, requests, effects, receipts, parked = [], [], [], [], []

    def operation(key, *, lost=False, unresolved=False, sent=True):
        command = dict(run=prefix, key=key, attempt=1, payload="value-" + key)
        receipt = "receipt-" + key.replace("/", "-")
        if sent:
            requests.append(dict(command, arrived=13) if key == "late" else dict(command))
            effects.append(dict(run=prefix, key=key, payload=command["payload"], receipt=receipt))
            receipts.append(dict(run=prefix, key=key, receipt=receipt, delivered=not lost))
        review = None
        if unresolved or not sent:
            parked.append(dict(run=prefix, key=key, attempt=1, reason="receipt uncertain"))
        elif lost:
            review = dict(actor="operator", reviewed_attempt=1, decision="ConfirmedSucceeded",
                          reference=receipt)
        history = ["InFlight", "Completed"]
        if unresolved or not sent:
            history = ["InFlight", "UnknownOutcome"]
        elif lost:
            history = ["InFlight", "UnknownOutcome", "ConfirmedSucceeded", "Completed"]
        journal.append(dict(**command, history=history,
                            state="UnknownOutcome" if unresolved or not sent else "Completed",
                            receipt=receipt if sent and not unresolved else None, review=review))
        return key

    scale = []
    for count in [1, 3, 6, 1]:
        def queue(n):
            return dict(offered=n, committed=n, completed=n, parked=0, age_ms=10, drain_ms=40)
        scale.append(dict(workers=count, hot=queue(8), cold=queue(2), concurrency=count,
                          connections=count + 1, rate_per_s=10, abandoned_leases=0,
                          timers=1, signals=2, retries=1))

    cuts = []
    for fault in ["kill", "pause", "restart"]:
        for cut in ["before-send", "after-effect", "during-ack"]:
            key = operation(f"{fault}/{cut}", sent=cut != "before-send", lost=cut != "before-send")
            cuts.append(dict(fault=fault, cut=cut, key=key, stale_write="rejected",
                             stale_ack="rejected", survivor="drained"))
    winner = operation("winner")
    late = operation("late", lost=True, unresolved=True)
    commit = operation("commit")
    skew = operation("skew", sent=False)
    protocols = []
    for mode in ["normal", "promotion"]:
        protocols.append(dict(mode=mode, readers_at=10, isolated_at=11, rollback_at=12,
                              activated_at=13, first_write_at=14, durable_protocol=2,
                              current_writer=2, promoted_at=13 if mode == "promotion" else None,
                              paused_claim="rejected", stale_settlement="rejected",
                              promoted=prefix + "-standby" if mode == "promotion" else None,
                              rollback_after="refused",
                              refused=[dict(connection=conn, build=plan["old"]["source"],
                                            observed_protocol=2, writes=0, decision="rejected")
                                       for conn in ["existing", "restart"]]))

    old, new = prefix + "-old", prefix + "-new"
    primary, promoted = prefix + "-primary", prefix + "-standby"
    run = dict(**header, cached=False, status="complete", installation=prefix + "-install",
               processes=[dict(process=p, deployment=p + "-deploy", replica=p + "-replica",
                               build=plan[side]["source"]) for p, side in [(old, "old"), (new, "new")]],
               databases=[primary, promoted] + [prefix + f"-standby-{n}"
                                                for n in range(2, plan["topology"]["nodes"])],
               journal=journal, parked=parked,
               inventory=dict(claims=["claim-1"], retained=["run-1"],
                              after_drain=dict(claims=[], retained=[])),
               exercises=dict(
                   R01=scale,
                   R02=dict(cuts=cuts, winner=winner, loser="ignored", redelivery="same-receipt"),
                   R03=dict(isolated=True, provider_reachable=True, new_dispatches=0,
                            last_check=10, expired=12, arrived=13, key=late, settlement="rejected"),
                   R04=dict(primary=primary, promoted=promoted, endpoint="private-primary",
                            synchronous=[promoted], under_load=True, committed=["acked", commit],
                            lost_reply=commit, lookup=commit, resumed_after_lookup=True),
                   R05=dict(written=100, expires=120, behind=96, beyond=123, regression="rejected",
                            stale="rejected", parked=skew, monitor="store samples",
                            blind_spot="between durable samples"),
                   R06=dict(overlap=[old, new], grace_ms=50, drain_claims=0, forced_kill=True,
                            in_flight=dict(handler=old, replacement=new, decision="refused"),
                            incompatible_dispatches=0, incompatible_acks=0, rollback="compatible-copy"),
                   R07=protocols),
               cases=dict(
                   C093=dict(issue="temporalio/temporal#14013", process=old, dropped=True,
                             summary="draining", claims=["claim-1"], retained=["run-1"],
                             handler="kept", retirement="refused", discrepancy=True,
                             stale_after_drain="draining",
                             corrected="drained"),
                   C094=dict(issue="temporalio/temporal#13833", key=winner, former=old, owner=new,
                             timeline=["cached", "transfer", "complete", "locked", "reject"],
                             cached=dict(state="Running", revision=1, attempt=0),
                             locked=dict(state="Completed", revision=2, attempt=1),
                             after=dict(state="Completed", revision=2, attempt=1),
                             receipt="receipt-winner", view="flagged", decision="rejected", emitted=[]),
                   C095=dict(issue="temporalio/temporal#11932", database=promoted,
                             deadline=100, before=dict(due=100, outbox=[]),
                             lost_reply=dict(due=None, outbox=["timer@100"]))))
    run["recovery_ms"] = {key: 20 for key in run["exercises"]}
    ledger = dict(run=prefix, database=primary, acknowledged=["acked"],
                  context=dict(role=role, installation=prefix + "-install", claim=copy.deepcopy(plan)),
                  requests=requests, effects=effects, receipts=receipts)
    return run, ledger


def bundle(*claims):
    runs, ledgers = [], []
    for serial, plan in enumerate(claims):
        for role in ("initial", "repeat"):
            run, ledger = sample(plan, role, serial)
            runs.append(run)
            ledgers.append(ledger)
    return dict(format="FL-40-synthetic-v1", claims=list(claims)), dict(runs=runs), dict(ledgers=ledgers)


class Review(unittest.TestCase):
    def setUp(self):
        self.plan, self.evidence, self.provider = bundle(claim(), claim("west"), claim("west", "c"))
        self.run = self.evidence["runs"][-1]
        self.ledger = self.provider["ledgers"][-1]

    def cli(self, expected, raw_plan=None):
        with tempfile.TemporaryDirectory() as folder:
            files = []
            for name, value in zip(("plan", "evidence", "provider"),
                                   (self.plan, self.evidence, self.provider)):
                path = Path(folder) / (name + ".json")
                path.write_text(raw_plan if name == "plan" and raw_plan is not None else json.dumps(value))
                files.append(path)
            proc = subprocess.run([sys.executable, "-B", Path(__file__).with_name("review_cluster.py"),
                                   *files], capture_output=True, text=True, timeout=10)
            self.assertEqual(proc.returncode, expected, proc.stderr)
            return proc.stderr if expected else json.loads(proc.stdout)

    def test_missing_rehearsal(self):
        report = self.cli(0)
        self.assertEqual(len(report["claims"]), 3)
        self.assertIs(report["qualified"], False)
        self.assertIs(report["independent_review_required"], True)
        self.assertEqual(report["scope"], "synthetic-only")
        for item in report["claims"]:
            for run in item["runs"].values():
                self.assertEqual([run[k] for k in ("requests", "effects", "receipts")], [9, 9, 9])
                self.assertEqual(len(run["parked"]), 5)
        del self.run["exercises"]["R07"]
        self.assertIn("R07", self.cli(1))

    def reject(self, target, key, value, error):
        with self.subTest(key=key, error=error):
            previous = target[key]
            try:
                target[key] = value
                with self.assertRaisesRegex(ValueError, error):
                    verifier.check(self.plan, self.evidence, self.provider)
            finally:
                target[key] = previous

    def test_register(self):
        docs = Path(__file__).resolve().parents[1] / "docs"
        register = (docs / "workflow-engine-issues.md").read_text()
        p3 = (docs / "core-tickets/p3.md").read_text()
        matrix = (docs / "core-reliability.md").read_text().split("### P3 · Cluster qualification")[1]
        self.assertEqual(re.findall(r"^\| (R\d+) \|", p3, re.M), list(verifier.EXERCISES))
        for case, issue in verifier.ISSUES.items():
            url = "https://github.com/" + issue.replace("#", "/issues/")
            self.assertEqual(register.count(url + ")"), 1)
            self.assertIn(url, matrix)
            self.assertIn(url, next(row for row in p3.splitlines() if row.startswith("| " + case + " |")))

    def test_malformed(self):
        self.assertIn("duplicate field", self.cli(1, '{"claims":[],"claims":[]}'))
        self.assertIn("FL-40 rejected", self.cli(1, '{"claims":[NaN]}'))
        self.assertIn("FL-40 rejected", self.cli(1, ""))
        self.reject(self.run["recovery_ms"], "R02", 0.0, "R02")
        self.reject(self.run["exercises"]["R01"][0], "rate_per_s", False, "R01")

    def test_distinct_nodes_and_measurements(self):
        extra = claim()
        extra["topology"]["nodes"] = 3
        plan, evidence, provider = bundle(claim(), extra)
        evidence["runs"][-1]["recovery_ms"]["R02"] = 500
        evidence["runs"][-1]["cases"]["C094"]["view"] = "refreshed"
        provider["ledgers"].reverse()
        self.assertEqual(len(verifier.check(plan, evidence, provider)["claims"]), 2)
        nodes = evidence["runs"][-1]["databases"]
        nodes[2] = nodes[0]
        with self.assertRaisesRegex(ValueError, "reused database"):
            verifier.check(plan, evidence, provider)

    def test_swapped_regions_and_roles(self):
        runs = self.evidence["runs"]
        # These two reports share the same builds and workload. The ledger
        # must still tie each run to the region in which it was captured.
        runs[1]["claim"], runs[3]["claim"] = runs[3]["claim"], runs[1]["claim"]
        with self.assertRaisesRegex(ValueError, "ledger context"):
            verifier.check(self.plan, self.evidence, self.provider)
        runs[1]["claim"], runs[3]["claim"] = runs[3]["claim"], runs[1]["claim"]
        runs[-2]["role"], runs[-1]["role"] = "repeat", "initial"
        with self.assertRaisesRegex(ValueError, "ledger context"):
            verifier.check(self.plan, self.evidence, self.provider)

    def test_copied_capture(self):
        earlier = self.provider["ledgers"][-2]
        for key in ("requests", "effects", "receipts"):
            self.reject(self.ledger, key, earlier[key], key[:-1])
            self.reject(self.ledger[key], 0, earlier[key][0], key[:-1])
        for key in ("journal", "parked"):
            rows = self.evidence["runs"][-2][key]
            self.reject(self.run, key, rows, key)
            self.reject(self.run[key], 0, rows[0], key)

    def test_late_request_time(self):
        # A plausible post-expiry time in the report still has to match
        # the request observed by the synthetic provider.
        self.reject(self.run["exercises"]["R03"], "arrived", 14, "request late")

    def test_ledger_order(self):
        for key in ("requests", "effects", "receipts"):
            self.reject(self.ledger, key, self.ledger[key][::-1], key + " order")

    def test_matrix(self):
        runs = self.evidence["runs"]
        self.reject(self.plan, "claims", [], "empty")
        self.reject(self.plan, "claims", [claim(), claim()], "duplicate")
        self.reject(self.plan, "claims", self.plan["claims"][:-1], "undeclared")
        self.reject(self.plan, "format", "hosted", "synthetic")
        self.reject(self.run, "role", "initial", "repeated")
        self.reject(self.run["claim"], "seed", 41, "frozen")
        self.reject(self.run["claim"]["new"], "blood", "0.0.29", "undeclared")
        self.reject(self.run["claim"]["old"], "source", "d" * 64, "undeclared")
        self.reject(self.run["claim"]["topology"], "region", "east", "undeclared")
        self.reject(self.run, "installation", runs[-2]["installation"], "reused")
        self.reject(self.run["processes"][0], "build", "e" * 64, "build")
        self.reject(self.run, "cached", 0, "cached")
        self.reject(self.run, "status", "timed-out", "incomplete")
        self.reject(self.evidence, "runs", runs + [self.run], "duplicate")
        self.reject(self.provider, "ledgers", self.provider["ledgers"][:-1], "provider runs")
        self.evidence["runs"].pop()
        self.provider["ledgers"].pop()
        with self.assertRaisesRegex(ValueError, r"claim\[2\].*repeat"):
            verifier.check(self.plan, self.evidence, self.provider)
        self.evidence["runs"].pop()
        self.provider["ledgers"].pop()
        with self.assertRaisesRegex(ValueError, r"claim\[2\].*initial.*repeat"):
            verifier.check(self.plan, self.evidence, self.provider)

    def test_all_omissions(self):
        for name in ("exercises", "cases", "recovery_ms"):
            for key in self.run[name]:
                self.reject(self.run, name, {k: v for k, v in self.run[name].items() if k != key}, key)

    def test_scale(self):
        stages = self.run["exercises"]["R01"]
        self.reject(stages[2], "workers", 3, "R01")
        self.reject(stages[-1], "abandoned_leases", 1, "R01")
        self.reject(stages[-1]["cold"], "completed", 1, "R01")
        self.reject(stages[0], "workers", True, "R01")
        self.reject(stages[0], "connections", 21, "R01")
        self.reject(stages[0], "rate_per_s", 51, "R01")
        self.reject(stages[0], "concurrency", 13, "R01")
        self.reject(self.run["recovery_ms"], "R04", 501, "R04")

    def test_same_workload(self):
        queue = self.run["exercises"]["R01"][0]["hot"]
        queue.update(offered=7, committed=7, completed=7)
        with self.assertRaisesRegex(ValueError, "R01"):
            verifier.check(self.plan, self.evidence, self.provider)

    def test_topology(self):
        for row in [self.plan["claims"][-1], *(r["claim"] for r in self.evidence["runs"][-2:])]:
            row["topology"]["nodes"] = 3
        with self.assertRaisesRegex(ValueError, "database"):
            verifier.check(self.plan, self.evidence, self.provider)

    def test_ownership_and_promotion(self):
        ex = self.run["exercises"]
        self.reject(ex["R02"], "cuts", ex["R02"]["cuts"][:-1], "R02")
        self.reject(ex["R02"]["cuts"][4], "stale_ack", "accepted", "R02")
        self.reject(ex["R02"], "loser", "committed", "R02")
        self.reject(ex["R03"], "arrived", 11, "R03")
        self.reject(ex["R03"], "new_dispatches", 1, "R03")
        self.reject(ex["R04"], "synchronous", [], "R04")
        self.reject(ex["R04"], "committed", ["commit"], "R04")
        self.reject(ex["R04"], "lookup", "acked", "R04")
        self.reject(self.ledger, "acknowledged", [], "R04")
        self.reject(ex["R05"], "behind", 101, "R05")
        self.reject(ex["R05"], "beyond", 120, "R05")
        self.reject(ex["R05"], "stale", "accepted", "R05")
        self.reject(self.plan["claims"][0]["topology"], "promotion", "any", "durability")

    def test_mixed_versions(self):
        ex = self.run["exercises"]
        self.reject(ex["R06"], "drain_claims", 1, "R06")
        self.reject(ex["R06"]["in_flight"], "decision", "accepted", "R06")
        self.reject(ex["R06"], "incompatible_acks", 1, "R06")
        self.reject(ex["R06"], "rollback", "unchecked", "R06")
        self.reject(ex, "R07", ex["R07"][:1], "R07")
        activation = ex["R07"][1]
        self.reject(activation, "activated_at", 9, "R07")
        self.reject(activation, "promoted_at", None, "R07")
        self.reject(activation, "current_writer", 1, "R07")
        self.reject(activation, "paused_claim", "accepted", "R07")
        self.reject(activation, "promoted", self.run["databases"][0], "R07")
        self.reject(activation["refused"][0], "writes", 1, "R07")
        self.reject(activation["refused"][1], "build", "unknown", "R07")

    def test_C093_deployment(self):
        row = self.run["cases"]["C093"]
        self.reject(row, "issue", "temporalio/temporal#13833", "C093")
        self.reject(row, "claims", [], "C093")
        self.reject(row, "discrepancy", False, "C093")
        self.reject(row, "handler", "retired", "C093")
        self.reject(self.run["inventory"]["after_drain"], "retained", ["run-1"], "C093")

    def test_C094_owner(self):
        row = self.run["cases"]["C094"]
        self.reject(row, "owner", row["former"], "C094")
        self.reject(row, "decision", "accepted", "C094")
        self.reject(row["locked"], "attempt", 0, "C094")
        self.reject(row["after"], "revision", 3, "C094")
        self.reject(row, "emitted", ["duplicate"], "C094")
        self.reject(row, "receipt", "receipt-late", "C094")

    def test_C095_timer(self):
        row = self.run["cases"]["C095"]
        self.reject(row, "database", self.run["databases"][0], "C095")
        self.reject(row["before"], "due", None, "C095")
        self.reject(row["before"], "outbox", ["timer@100"], "C095")
        self.reject(row["lost_reply"], "due", 100, "C095")
        self.reject(row["lost_reply"], "outbox", [], "C095")
        self.reject(row["lost_reply"], "outbox", ["timer@100"] * 2, "C095")

    def test_ledger(self):
        for where, key in [(self.run, "journal"), (self.run, "parked"), (self.ledger, "requests"),
                           (self.ledger, "effects"), (self.ledger, "receipts")]:
            rows = where[key]
            self.reject(where, key, rows[:-1], key.rstrip("s"))
            self.reject(where, key, rows + [rows[0]], "duplicate")
            self.reject(where, key, rows + [dict(rows[0], key="ghost")], "unaccounted")
        self.reject(self.ledger["requests"][0], "payload", "changed", "request")
        self.reject(self.ledger["effects"][0], "payload", "changed", "effect")
        self.reject(self.ledger["receipts"][0], "delivered", True, "receipt")
        # All exports agree on the omission. The schedule still requires the late request.
        for where, key in [(self.run, "journal"), (self.run, "parked"), (self.ledger, "requests"),
                           (self.ledger, "effects"), (self.ledger, "receipts")]:
            where[key] = [r for r in where[key] if r["key"] != "late"]
        with self.assertRaisesRegex(ValueError, "request late"):
            verifier.check(self.plan, self.evidence, self.provider)

    def test_uncertainty(self):
        items = {row["key"]: row for row in self.run["journal"]}
        self.reject(items["late"], "state", "Completed", "journal")
        self.reject(items["late"], "attempt", 2, "journal")
        reviewed = items["pause/after-effect"]
        self.reject(reviewed, "review", None, "journal")
        self.reject(reviewed["review"], "reviewed_attempt", 2, "journal")
        self.reject(reviewed["review"], "reference", "receipt-late", "journal")
        self.reject(reviewed, "history", ["InFlight", "Completed"], "journal")
        self.reject(items["late"], "history", ["InFlight", "UnknownOutcome", "InFlight",
                                              "UnknownOutcome"], "journal")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--example":
        directory = Path(sys.argv[2])
        directory.mkdir()
        for name, value in zip(("plan", "evidence", "provider"), bundle(claim())):
            (directory / (name + ".json")).write_text(json.dumps(value, indent=2) + "\n")
    else:
        unittest.main()
