"""FL-36 counterexamples. Run from the root with python3 -B scripts/test-r01.py."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

from r01 import fixture, verify


class Scaling(unittest.TestCase):
    def test_minor_stalls_while_busy_advances(self):
        trace = fixture(stall=True)
        # A broken process-wide progress check still sees work finishing.
        self.assertTrue(any(31 <= row["end"] <= 34 and row["state"] == "Completed"
                            for row in trace["journal"]))
        self.assertEqual(sum(r["key"].startswith("2/minor/") for r in trace["admissions"]), 3)
        self.assertFalse(any(r["key"].startswith("2/minor/") for r in trace["provider"]))
        with self.assertRaisesRegex(ValueError, "stalled 2/minor/0 at 35"):
            verify(trace)

    def test_same_demand_distinct_cohorts(self):
        trace = fixture()
        report = verify(trace)
        self.assertEqual(trace["replicas"], [1, 3, 6, 1])
        self.assertEqual(len(trace["offers"]), 48)
        self.assertEqual(len(report["queues"]), 8)
        for phase in range(4):
            cohort = [(o["key"][2:], o["kind"], o["due"] - o["offered"])
                      for o in trace["offers"] if o["offered"] == 14 * phase]
            if phase == 0:
                first = cohort
            self.assertEqual(cohort, first)
            self.assertEqual(report["queues"][f"{phase}/busy"],
                             dict(offered=9, committed=9, parked=1, completed=8,
                                  attempts=10, max_age=6, drain=16))
            self.assertEqual(report["queues"][f"{phase}/minor"],
                             dict(offered=3, committed=3, parked=0, completed=3,
                                  attempts=4, max_age=5, drain=13))
        self.assertEqual(report["parked"], [f"{i}/busy/8" for i in range(4)])
        self.assertEqual((report["requests"], report["effects"], report["receipts"]), (56, 48, 44))
        self.assertEqual(report["peaks"], dict(leases=[3]*4, requests_per_4_ticks=[4]*4,
                                               connections=[1, 3, 6, 3]))
        self.assertEqual([(r["owner"], r["writer"], r["state"], r["ticks_after_cut"])
                          for r in report["scale_in"]],
                         [("p2", "p2", "Completed", 1), ("p3", "p0", "UnknownOutcome", 2)])

    def test_concurrency_across_scale_out(self):
        trace = fixture()
        # One pre-scale lease overlaps three new claims. No process exceeds three.
        trace["journal"][13].update(end=17, expires=18)
        with self.assertRaisesRegex(ValueError, "cluster leases at 16: 4 > 3"):
            verify(trace)

    def test_rolling_rate_across_scale_in(self):
        trace = fixture()
        # Shift a provider arrival only. The journal and each process remain within budget.
        trace["provider"][39]["tick"] = 40
        with self.assertRaisesRegex(ValueError, "cluster requests_per_4_ticks at 43: 5 > 4"):
            verify(trace)

    def test_transient_connection(self):
        trace = fixture()
        trace["sessions"].append(dict(id="extra", process="p4", opened=41, closed=42))
        with self.assertRaisesRegex(ValueError, "cluster connections at 41: 7 > 6"):
            verify(trace)

    def test_missing_or_misassigned_evidence(self):
        for stream, reason in [("sessions", "session coverage"), ("offers", "manifest offers"),
                               ("admissions", "admission coverage"), ("wakes", "wake"),
                               ("journal", "stalled"), ("provider", "request authority"),
                               ("inventory", "inventory coverage")]:
            with self.subTest(stream=stream):
                trace = fixture()
                trace[stream].pop()
                with self.assertRaisesRegex(ValueError, reason):
                    verify(trace)
        for stream in ("sessions", "admissions", "journal", "provider", "wakes", "inventory"):
            with self.subTest(duplicate=stream):
                trace = fixture()
                trace[stream][-1] = trace[stream][0].copy()
                with self.assertRaisesRegex(ValueError, "duplicate"):
                    verify(trace)

    def test_bad_observations(self):
        for stream, offset, change, reason in [
            ("admissions", 0, dict(committed=1), "commit time"),
            ("wakes", 0, dict(source="signal"), "wake"),
            ("wakes", 1, dict(tick=1), "wake"),
            ("provider", 0, dict(response="missing"), "provider response"),
            ("provider", 1, dict(effect="second"), "provider effect"),
            ("provider", 3, dict(receipt="ack/0/busy/1"), "receipt"),
            ("provider", 41, dict(process="p0"), "request authority"),
            ("journal", 3, dict(attempt=True), "integer attempt"),
            ("journal", 5, dict(writer="p1"), "stale settlement"),
            ("journal", 40, dict(expires=43), "stale settlement"),
            ("journal", 41, dict(writer="p3"), "scale-in recovery"),
            ("journal", 41, dict(expires=45), "scale-in recovery"),
            ("journal", 41, dict(state="Retry"), "disposition"),
            ("journal", 42, dict(owner="p2"), "ineligible owner"),
            ("inventory", 32, dict(owner="p3"), "inventory mismatch"),
            ("inventory", 32, dict(state="Pending"), "inventory mismatch"),
            ("inventory", 32, dict(attempt=2), "inventory mismatch"),
        ]:
            with self.subTest(stream=stream, offset=offset, change=change):
                trace = fixture()
                trace[stream][offset].update(change)
                with self.assertRaisesRegex(ValueError, reason):
                    verify(trace)

    def test_settlement_deadlines_under_light_load(self):
        for boundary, reason in [(14, "drain 0/busy/8"), (42, "scale-in recovery 2/busy/8")]:
            with self.subTest(boundary=boundary):
                trace = fixture()
                for i in range(boundary, boundary + 3):
                    trace["journal"][i]["end"] = i + 1
                row = trace["journal"][boundary - 1]
                row["end"] = boundary + 4
                if boundary == 14:
                    row["expires"] = row["end"] + 1
                with self.assertRaisesRegex(ValueError, reason):
                    verify(trace)

    def test_idle_replica_hidden_by_queue_totals(self):
        trace = fixture()
        for stream, field in [("journal", "owner"), ("journal", "writer"),
                              ("provider", "process"), ("wakes", "process")]:
            for row in trace[stream]:
                if row[field] == "p5":
                    row[field] = "p0"
        with self.assertRaisesRegex(ValueError, "unused replica phase 2"):
            verify(trace)

    def test_scale_in_cannot_rewrite_outstanding_leases(self):
        # Each altered settlement still satisfies its own reported deadline.
        for offset, change in [(41, dict(expires=43, end=43)), (40, dict(expires=1000))]:
            with self.subTest(change=change):
                trace = fixture()
                trace["journal"][offset].update(change)
                with self.assertRaisesRegex(ValueError, "scale-in ownership coverage"):
                    verify(trace)

    def test_scale_in_is_independent_of_export_order(self):
        trace = fixture()
        expected = verify(trace)
        for stream in ("admissions", "inventory", "sessions", "journal", "provider", "wakes"):
            trace[stream].reverse()
        self.assertEqual(verify(trace)["scale_in"], expected["scale_in"])

    def test_no_silent_redispatch_even_with_matching_receipt_counts(self):
        trace = fixture()
        # Add a later attempt after the last scheduled request where the rate and concurrency checks alone pass.
        trace["journal"].append(dict(trace["journal"][41], attempt=2, owner="p0",
                                     claim=56, expires=59, end=58))
        trace["provider"].append(dict(trace["provider"][41], attempt=2, process="p0", tick=56))
        with self.assertRaisesRegex(ValueError, "extra attempt or provider request"):
            verify(trace)

    def test_early_retry_with_spare_capacity(self):
        trace = fixture()
        # Swap the first retry with an ordinary start, retaining all original totals.
        for stream, field in [("journal", "key"), ("journal", "attempt"), ("journal", "receipt"),
                              ("provider", "key"), ("provider", "attempt"), ("provider", "receipt"),
                              ("provider", "effect")]:
            a, b = trace[stream][4], trace[stream][7]
            a[field], b[field] = b[field], a[field]
        trace["wakes"][2]["tick"] = 7
        with self.assertRaisesRegex(ValueError, "early claim 0/busy/0"):
            verify(trace)

    def test_late_catchup_does_not_clear_stall(self):
        trace = fixture()
        # Delay the final minor signal. The queue still drains inside the overall deadline.
        trace["journal"][52].update(claim=56, end=58, expires=59)
        trace["provider"][52]["tick"] = 56
        trace["wakes"][-3]["tick"] = 56
        with self.assertRaisesRegex(ValueError, "stalled 3/minor/2 at 54"):
            verify(trace)

    def test_manifest_and_schema(self):
        for change in [dict(replicas=[1, 6, 3, 1]), dict(seed=37), dict(mode="hosted"),
                       dict(limits={"leases": 12}), dict(processes=[]), dict(worker_totals={})]:
            with self.subTest(change=change):
                trace = fixture()
                trace.update(change)
                with self.assertRaisesRegex(ValueError, "manifest|incomplete trace"):
                    verify(trace)

    def test_cli_round_trip_and_nonzero_controls(self):
        cmd = [sys.executable, "-B", str(Path(__file__).with_name("r01.py"))]
        for stall in (False, True):
            source = subprocess.check_output(cmd + ["--emit"] + (["--stall"] if stall else []))
            checked = subprocess.run(cmd + ["--check"], input=source, capture_output=True)
            if stall:
                self.assertEqual(checked.returncode, 1)
                self.assertIn(b"stalled 2/minor/0 at 35", checked.stderr)
            else:
                self.assertEqual(checked.returncode, 0)
                self.assertEqual(json.loads(checked.stdout), verify(fixture()))
        bad = subprocess.run(cmd + ["--check"], input=b'{"seed":0,"seed":36}', capture_output=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn(b"duplicate field", bad.stderr)


if __name__ == "__main__":
    unittest.main()
