#!/usr/bin/env python3
"""Create independent repair tasks. Score isolated copies with uncached Blood tests."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
# Each edit is unique in its source. Never apply edits in the developer's tree.
CASES = {
    "retry": ("packages/workflow/retry.blood", "packages/workflow/workflow_tests.blood", "retry policy",
              "if is_final { delay_hint_ns }", "if !is_final { delay_hint_ns }",
              "A rate-limited client retries before the server delay floor. Preserve capped backoff, retry bounds and timestamp saturation."),
    "saga": ("packages/patterns/saga.blood", "packages/patterns/saga_tests.blood", "SagaTracker",
             "if active != step {", "if active == step {",
             "Rollback stalls on the correct acknowledgement. Preserve LIFO order and reject a wrong acknowledgement without mutating state."),
    "crash": ("packages/workflow/store.blood", "packages/workflow/workflow_tests.blood", "mid-flight crash",
              "next.status = ActivityStatus.UnknownOutcome", "next.status = ActivityStatus.Pending",
              "In-memory worker recovery breaks after lease expiry. A possible write must stay parked, signal review and block a second claim until explicit reconciliation."),
    "lease": ("packages/workflow/store_rules.blood", "packages/workflow/recovery_tests.blood", "expired ticket",
              "if now_ns >= cur.lease_expires_at_ns {", "if now_ns == cur.lease_expires_at_ns {",
              "A worker reports success after its authority expired and before recovery ran. Reject both late settlement and late renewal without changing the record."),
    "reconciliation": ("packages/workflow/store_rules.blood", "packages/workflow/recovery_tests.blood", "stale reconciliation",
                       '"only UnknownOutcome intents can be reconciled" }\n    }\n    if next.attempt != expected_attempt {',
                       '"only UnknownOutcome intents can be reconciled" }\n    }\n    if next.attempt < expected_attempt {',
                       "An old operator decision reopens a later uncertain charge. Only accept evidence for the exact attempt being reviewed."),
    "sync": ("apps/demo/drive_sync_tests.blood", "apps/demo/drive_sync_tests.blood", "DriveChangeMachine",
             "more == !page.new_start.is_empty()", "more && page.new_start.is_empty()",
             "A valid Drive continuation is rejected and ambiguous pages can advance the durable cursor. Preserve atomic projection across SQLite restart."),
    "payment": ("apps/demo/tiger_recovery_tests.blood", "apps/demo/tiger_recovery_tests.blood", "TigerProof",
                "e.attempt != attempt || e.request", "e.attempt > attempt || e.request",
                "A stale receipt can settle a later transfer attempt. Reject unrelated evidence and preserve the inconclusive lost-reply path."),
}


def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def workspace(dest):
    for name in ("workspace.blood", "package.lock", "blood-lint.json"):
        shutil.copy2(ROOT/name, dest/name)
    members = json.loads(re.search(r'members:\s*(\[[^\]]+\])', (ROOT/"workspace.blood").read_text())[1])
    for member in members:
        target = dest/member
        target.mkdir(parents=True)
        for source in (ROOT/member).iterdir():
            if source.suffix in (".blood", ".c"):
                shutil.copy2(source, target/source.name)


def plant(dest, case):
    file, _, _, old, new, _ = CASES[case]
    path = dest/file
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f"Review stale mutation for {case}")
    path.write_text(text.replace(old, new))
    return fingerprint(path)


def prepare(case, baseline):
    dest = Path(tempfile.mkdtemp(prefix="flatline-" + case + "-"))
    workspace(dest)
    file, _, _, _, _, brief = CASES[case]
    task = dict(case=case, file=file, brief=brief, initial=plant(dest, case), baseline=baseline)
    for skill in (["blood"] if baseline else ["blood", "blood-engineering", "flatline"]):
        shutil.copytree(ROOT/".agents/skills"/skill, dest/".agents/skills"/skill)
    if not baseline:
        shutil.copy2(ROOT/"AGENTS.md", dest)
        (dest/"docs").mkdir()
        shutil.copy2(ROOT/"docs/agents.md", dest/"docs")
    shutil.copy2(ROOT/"tools/agents/measure.py", dest/"measure")
    (dest/"measure").chmod(0o755)
    (dest/"assignment.json").write_text(json.dumps(task, indent=2))
    print(dest)


def run(dest, case, broken=False):
    _, tests, selector, *_ = CASES[case]
    env = dict(os.environ, BLOOD_NO_VERDICT_CACHE="1")
    for key in ("FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"):
        env.pop(key, None)
    command = ["blood", "--frozen", "--json", "test", tests, "-k", selector]
    result = subprocess.run(command, cwd=dest, env=env, capture_output=True, timeout=300)
    data = json.loads(result.stdout)
    counts = {k:data[k] for k in ("picked", "executed", "cached", "passed", "failed", "skipped", "refused")}
    if (counts["executed"] == 0 or counts["executed"] != counts["picked"] or
        any(counts[k] for k in ("cached", "skipped", "refused")) or
        (broken and (not counts["failed"] or not any(
            (x.get("observation") or {}).get("stop") == "Failed" for x in data["choices"]))) or
        (not broken and (result.returncode or not data["ok"] or counts["passed"] != counts["executed"]))):
        raise ValueError((case, broken, counts, str(data["refusals"])[:500], result.stderr[:300]))
    return counts


def check(case):
    with tempfile.TemporaryDirectory() as directory:
        dest = Path(directory)
        workspace(dest)
        clean = run(dest, case)
        plant(dest, case)
        print(json.dumps(dict(case=case, clean=clean, mutant=run(dest, case, True))), flush=True)


def score(dest):
    task = json.loads((dest/"assignment.json").read_text())
    case = task["case"]
    file = CASES[case][0]
    events = [json.loads(line) for line in (dest/"measurements.jsonl").read_text().splitlines()]
    events.sort(key=lambda event: event["start"])
    first = events[0]["start"]
    end = max(e["start"] + e["seconds"] for e in events)
    changes = [e for e in events if e["source"] != task["initial"] and
               ("check" in e["args"] or ("test" in e["args"] and "--list" not in e["args"]))]
    if not changes or not any(e.get("failed", 0) and e["source"] == task["initial"] for e in events):
        raise ValueError("Measure the initial failing JSON test and a changed-source verdict")
    checks = [e for e in changes if "check" in e["args"]]
    passed = [e for e in changes if e["source"] == fingerprint(dest/file) and
              e.get("passed") and e.get("ok") and e["exit"] == 0]
    if not checks or not passed:
        raise ValueError("Measure a changed-source check and a passing JSON test for the submitted revision")
    with tempfile.TemporaryDirectory() as directory:
        clean = Path(directory)
        workspace(clean)
        if plant(clean, case) != task["initial"]:
            raise ValueError("Source drift. Recreate this assignment")
        # Only the submitted implementation is carried over. Preserve all original tests.
        source = (dest/file).read_text()
        original = (clean/file).read_text()

        def tests(text):
            return re.findall(r'^test ".*?^}\s*$', text, re.M | re.S)

        if tests(original) != tests(source):
            raise ValueError("Existing test section changed")
        (clean/file).write_text(source)
        verified = run(clean, case)
    first_pass = min(passed, key=lambda e: e["start"] + e["seconds"])
    print(json.dumps(dict(case=case, baseline=task["baseline"], verified=verified,
        measured_calls=len(events), output_bytes=sum(e["output_bytes"] for e in events),
        elapsed_seconds=round(end-first, 2),
        first_pass_seconds=round(first_pass["start"] + first_pass["seconds"] - first, 2),
        tests_at_first_pass=first_pass["passed"],
        failed_rerun=any("--failed" in e["args"] and e["exit"] == 0 for e in events),
        tested_symbol=any(any(a.startswith("flatline.") and " " not in a for a in e["args"])
                          for e in passed),
        first_check_exit=checks[0]["exit"], refusals=sum(e.get("refused", 0) for e in events),
        first_verdict_exit=changes[0]["exit"], revisions=len(set(e["source"] for e in changes)),
        candidate=fingerprint(dest/file))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "score", "check"])
    parser.add_argument("target", help="case name, all for check, or assignment directory for score")
    parser.add_argument("--baseline", action="store_true", help="prepare with only Blood's language skill")
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.target, args.baseline)
    elif args.action == "score":
        score(Path(args.target))
    else:
        for name in CASES if args.target == "all" else [args.target]:
            check(name)
