"""Regression checks for the release gate, independent of the Blood compiler."""
from contextlib import redirect_stdout, redirect_stderr
from io import StringIO
from pathlib import Path
import runpy
import unittest

gate = runpy.run_path(str(Path(__file__).with_name("check-core-verdict.py")))


def verdict(backend, release=True):
    names = gate["REQUIRED"][backend]
    if backend == "sqlite" and not release:
        names = names | gate["SEEDED"]
    tests = []
    for name in sorted(names):
        engine = "release" if release else ("vm" if name in gate["SEEDED"] else "native")
        tests.append(dict(name=name, engine=engine, cached=False, cases=1, first=0,
                          observation=dict(stop="Complete", ran=1, engine=engine, budget_reached=False)))
    return dict(ok=True, head="a"*64, evaluated="a"*64, listing=False, release=release, guard="underflow" if release else "off", choices=tests,
                requested_engine="release" if release else "auto",
                picked=len(tests), executed=len(tests), passed=len(tests), failed=0,
                skipped=0, refused=0, omitted=0, cached=0, refusals=[])


class CoreSafety(unittest.TestCase):
    def test_rejects_stale_or_missing_source_even_with_complete_observations(self):
        for backend in ("sqlite", "pg"):
            for release in (False, True):
                good = verdict(backend, release)
                for changes in (dict(head="b"*64), dict(evaluated="b"*64),
                                dict(head="b"*64, evaluated="b"*64), dict(head=None, evaluated=None), dict(head="x", evaluated="x")):
                    with self.subTest(backend=backend, release=release, changes=changes), redirect_stdout(StringIO()):
                        with self.assertRaisesRegex(SystemExit, "source"):
                            gate["check"](dict(good, **changes), backend, release, "a"*64)

    def test_vm_preference_cannot_be_satisfied_by_a_second_native_verdict(self):
        with redirect_stdout(StringIO()):
            native = verdict("sqlite", False)
            check = gate["check"]
            with self.assertRaisesRegex(SystemExit, "engine"):
                check(native, "sqlite", False, "a"*64, vm_preferred=True)
            mixed = verdict("sqlite", False)
            probe = next(t for t in mixed["choices"] if t["name"] == gate["ENGINE_PROBE"])
            probe["engine"] = "vm"
            with self.assertRaisesRegex(SystemExit, "engine"):
                check(mixed, "sqlite", False, "a"*64, vm_preferred=True)
            probe["observation"]["engine"] = "vm"
            check(mixed, "sqlite", False, "a"*64, vm_preferred=True)
            with self.assertRaisesRegex(SystemExit, "engine"):
                check(mixed, "sqlite", False, "a"*64)
            for backend in ("sqlite", "pg"):
                guarded = verdict(backend, True)
                for wrong in ("native", "vm", None):
                    guarded["choices"][0]["engine"] = wrong
                    with self.assertRaisesRegex(SystemExit, "engine"):
                        check(guarded, backend, True, "a"*64)

    def test_rejects_truncated_runs_and_wrong_observed_engine(self):
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            for release in (False, True):
                for changes in (dict(budget_reached=True), dict(engine="other"), dict(ran=2)):
                    report = verdict("sqlite", release)
                    report["choices"][0]["observation"].update(changes)
                    with self.assertRaises(SystemExit):
                        gate["check"](report, "sqlite", release, "a"*64)

    def test_explicit_vm_rejects_short_execution_wrong_seed_and_missing_tests(self):
        with redirect_stdout(StringIO()):
            for backend, width in (("state", 1), ("seeds", 100)):
                report = verdict(backend, False)
                report.update(requested_engine="vm", exclusions=[])
                for test in report["choices"]:
                    test.update(first=0, cases=width, engine="vm")
                    test["observation"].update(engine="vm", ran=width)
                check = gate["check"]
                check(report, backend, False, "a"*64)
                first = report["choices"][0]
                for changes in (dict(first=1), dict(engine="native"),
                                dict(observation=dict(first["observation"], ran=width-1))):
                    with self.assertRaises(SystemExit):
                        check(dict(report, choices=[dict(first, **changes), *report["choices"][1:]]),
                              backend, False, "a"*64)
                with self.assertRaises(SystemExit):
                    check(dict(report, choices=report["choices"][1:]), backend, False, "a"*64)
                with self.assertRaises(SystemExit):
                    check(dict(report, skipped=1, exclusions=[dict(why="timed out")]), backend, False, "a"*64)

    def test_requires_both_complete_selections(self):
        for backend in ("sqlite", "pg"):
            with self.subTest(backend=backend), redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                check = gate["check"]
                good = verdict(backend)
                check(good, backend, True, "a"*64)
                for field in ("skipped", "refused", "omitted", "cached", "failed"):
                    with self.assertRaises(SystemExit):
                        check(dict(good, **{field: 1}), backend, True, "a"*64)
                for change in (dict(ok=False), dict(refusals=["not run"]), dict(guard="off"), dict(release=False), dict(listing=True),
                               dict(choices=[], picked=0, passed=0, executed=0)):
                    with self.assertRaises(SystemExit):
                        check(dict(good, **change), backend, True, "a"*64)
                for change in (dict(name="unrelated"), dict(cached=True),
                               dict(observation={"stop": "Complete", "ran": 0}),
                               dict(observation={"stop": "Timeout", "ran": 1})):
                    bad = verdict(backend)
                    bad["choices"][0].update(change)
                    with self.assertRaises(SystemExit):
                        check(bad, backend, True, "a"*64)

    def test_removing_any_required_regression_fails_even_with_matching_totals(self):
        for backend in ("sqlite", "pg"):
            for release in (False, True):
                with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    full = verdict(backend, release)
                    gate["check"](full, backend, release, "a"*64)
                    for i, test in enumerate(full["choices"]):
                        with self.subTest(backend=backend, release=release, test=test["name"]):
                            remaining = full["choices"][:i] + full["choices"][i + 1:]
                            n = len(remaining)
                            with self.assertRaisesRegex(SystemExit, "Required tests"):
                                gate["check"](dict(full, choices=remaining, picked=n, executed=n, passed=n),
                                              backend, release, "a"*64)

    def test_extra_incomplete_or_duplicate_observations_cannot_hide_behind_totals(self):
        for backend in ("sqlite", "pg"):
            full = verdict(backend)
            test = full["choices"][0]
            for extra in (test, dict(test, cached=True), dict(test, observation=None)):
                with self.subTest(backend=backend), redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    with self.assertRaises(SystemExit):
                        gate["check"](dict(full, choices=[*full["choices"], extra]), backend, True, "a"*64)

    def test_store_cases_have_a_named_regression_on_both_adapters(self):
        for backend in ("sqlite", "pg"):
            for scenario in gate["STORE_CASES"]:
                self.assertIn(f"flatline.store.{backend}.{backend} {scenario}", gate["REQUIRED"][backend])


if __name__ == "__main__":
    unittest.main()
