"""FL-35 offline comparison. Run only the file SQLite branch of the P1 worker."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
import hashlib
import json
from pathlib import Path
import platform
import re
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time
import uuid

from fault_transactions import ROOT, TABLES, unpack
from operations import build, require, verify as verify_operations

MANIFEST = ROOT / "docs/core-tickets/work/FL-35-workload.json"
PLAN = json.loads(MANIFEST.read_text())
LIMIT = PLAN["sqlite"]
COUNT = PLAN["count"]
NS = 10**9
PROTOCOL = dict(schema_version="2", reader_version="2", writer_version="2",
                active_protocol="2", migration_state="active")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def check_plan(plan):
    require(plan["recipe"] == "FL-35/operations-v1" and plan["seed"] == 0 and plan["count"] == 64
            and plan["definition_version"] == 1 and plan["lease_ns"] == 60 * NS
            and plan["sqlite"]["workers"] == 1 and plan["sqlite"]["reopens_after_drain"] == 2,
            "workload mismatch")
    worker = ROOT / "scripts/operations.blood.in"
    require(hashlib.sha256(worker.read_bytes()).hexdigest() == plan["worker_sha256"], "worker template drift")
    trial = plan["trial_proposal"]
    require(trial["replicas"] == [1, 3, 6, 1] and trial["acknowledged_writes_lost"] == 0, "trial safety")
    for field, value in trial.items():
        if field not in ("replicas", "acknowledged_writes_lost"):
            require(type(value) is int and value > 0, ("invalid trial limit", field))
    require(trial["worker_recovery_s"] * NS > plan["lease_ns"] and trial["max_database_nodes"] >= 3,
            "recovery requires a full lease window and three database nodes")
    require(max(trial["replicas"]) <= trial["max_worker_processes_including_overlap"]
            and trial["max_worker_processes_including_overlap"] * trial["max_connections_per_process"]
            <= trial["max_worker_connections"], "trial connection budget")


def proposed_schedule(plan):
    """Offline offer specification only. No clocks, workers or network calls."""
    check_plan(plan)
    stage_s, cadence_s = 30, 5
    size = plan["count"]
    # Initial backlog is separate from the six arrivals in each stage.
    stages = []
    first = size
    for n, replicas in enumerate(plan["trial_proposal"]["replicas"]):
        start = n * stage_s
        arrivals = list(range(start, start + stage_s, cadence_s))
        stop = first + size * len(arrivals)
        stages.append(dict(start_s=start, requested_replicas=replicas, offer_times_s=arrivals,
                           first_index=first, last_index=stop - 1))
        first = stop
    expected = {q: Counter() for q in plan["queues"]}
    minor, abandoned = plan["minor_queue"], plan["abandoned"]
    for i in range(first):
        q = "minor" if i % minor["modulus"] == minor["remainder"] else "busy"
        park = i % abandoned["modulus"] == abandoned["remainder"]
        expected[q].update(offered=1, parked=int(park), eligible=int(not park))
    return dict(scope="proposal only", manifest=digest(plan), initial_backlog=dict(first_index=0, last_index=size-1),
                block_size=size, stages=stages, end_s=len(stages)*stage_s, expected=expected)


def snapshot(folder):
    # Only inspect a closed disposable database. Keep the raw biased SQL values.
    with closing(sqlite3.connect((folder / "journal.db").as_uri() + "?mode=ro", uri=True)) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity")
        require(db.execute("PRAGMA journal_mode").fetchone() == ("wal",), "WAL")
        require(dict(db.execute("SELECT * FROM schema_meta")) == PROTOCOL, "journal protocol")
        db.row_factory = sqlite3.Row
        return {name: [dict(row) for row in db.execute(f"SELECT * FROM {name} ORDER BY rowid")]
                for name in TABLES}


def capture():
    check_plan(PLAN)
    with TemporaryDirectory() as source, TemporaryDirectory() as work:
        binary, evaluated = build(Path(source))
        folder = Path(work)
        info = dict(evaluated=evaluated, binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                    blood=subprocess.check_output(["blood", "--version"], text=True).strip(),
                    python=platform.python_version(), sqlite_reader=sqlite3.sqlite_version,
                    platform=platform.platform())
        runs = []
        origin = time.monotonic_ns()
        for phase in ("seed", "drain", "reopen-1", "reopen-2"):
            owner = str(uuid.uuid4())
            seed = phase == "seed"
            # Allowlist only the local fixture control. Never inherit a URL or fault switch.
            env = {"OPS_COUNT": str(COUNT)} if seed else {"OPS_WORKER": owner}
            start = time.monotonic_ns()
            output = subprocess.check_output([binary], cwd=folder, env=env, input=b"" if seed else b"!",
                                             timeout=LIMIT["seed_timeout_s" if seed else "worker_timeout_s"])
            elapsed = time.monotonic_ns() - start
            lines = output.splitlines()
            require(not lines if seed else lines[:1] == [b"READY"], (phase, "worker protocol"))
            size = sum(p.stat().st_size for p in folder.glob("journal.db*"))
            state = snapshot(folder)
            runs.append(dict(phase=phase, owner=owner, start_ns=start-origin, elapsed_ns=elapsed, bytes=size,
                             journal=digest(state), samples=[json.loads(line) for line in lines[1:]]))
            if seed:
                before = state
            elif phase == "drain":
                after = state
        return dict(manifest=digest(PLAN), build=info, runs=runs, before=before, after=after)


def index(state, table, field):
    rows = unpack(state[table])
    keyed = {row[field]: row for row in rows}
    require(len(keyed) == len(rows), ("duplicate", table, field))
    return keyed


def check_fields(row, **expected):
    for field, value in expected.items():
        require(row[field] == value, (row["workflow_id"], field, row[field], value))


def check_journal(state, owner=None):
    """Derive identities from the offer sequence, including notifications with identical totals."""
    drained = owner is not None
    workflows = index(state, "workflows", "workflow_id")
    jobs = index(state, "intents", "workflow_id")
    timers = index(state, "timers", "workflow_id")
    signals = index(state, "signals", "signal_id")
    audit = defaultdict(list)
    for row in unpack(state["audit_log"]):
        audit[row["workflow_id"]].append(row)
    require(not any(state[name] for name in ("barriers", "barrier_children", "queues")), "extra state")
    totals = {q: Counter() for q in PLAN["queues"]}
    parked = []

    def notification(sid, wf, name, payload, malformed=False):
        require(sid in signals, (wf, "missing notification", sid))
        row = signals.pop(sid)
        claimed = drained and malformed
        done = drained and not malformed
        check_fields(row, workflow_id=wf, signal_name=name, claim_generation=int(drained),
                     status="Processed" if done else "InFlight" if claimed else "Pending",
                     lease_owner=owner if claimed else "", processed_by=owner if done else "")
        if isinstance(payload, dict):
            require(digest(json.loads(row["payload_json"])) == digest(payload), (sid, "outbox payload"))
        else:
            check_fields(row, payload_json=payload)
        if drained:
            require(0 < row["created_at_ns"] <= row["claimed_at_ns"], (sid, "claim time"))
        else:
            check_fields(row, claimed_at_ns=0)
        if done:
            require(row["claimed_at_ns"] <= row["processed_at_ns"] < row["claimed_at_ns"] + PLAN["lease_ns"],
                    (sid, "acknowledgement"))
        else:
            check_fields(row, processed_at_ns=0)
        check_fields(row, lease_expires_at_ns=row["claimed_at_ns"] + PLAN["lease_ns"] if claimed else 0)

    for i in range(COUNT):
        wf = f"work-{i}"
        key = f"{len(wf)}:{wf}/1/0/4:work"
        minor, expired = PLAN["minor_queue"], PLAN["abandoned"]
        queue = "minor" if i % minor["modulus"] == minor["remainder"] else "busy"
        abandoned = i % expired["modulus"] == expired["remainder"]
        completed = drained and not abandoned
        attempt = 1 + int(completed)
        status = ("UnknownOutcome" if abandoned else "Succeeded") if drained else (
            "InFlight" if abandoned else "Pending")
        require(all(wf in rows for rows in (workflows, jobs, timers, audit)), (wf, "incomplete workflow"))
        flow = workflows.pop(wf)
        check_fields(flow, revision=1, schema_version=1, definition_version=PLAN["definition_version"],
                     closure="Open", state_json="0", workflow_type="fixture")
        job = jobs.pop(wf)
        check_fields(job, idempotency_key=key, workflow_revision=1, cmd_index=0, queue=queue,
                     activity_name="work", payload_json=str(i), status=status, attempt=attempt, priority=0,
                     retry_profile_json="", progress_json="1" if completed else "",
                     retry_attempt=int(not abandoned), output_json=str(i) if completed else "",
                     lease_owner="abandoned" if abandoned and not drained else "")
        check_fields(job, lease_expires_at_ns=job["updated_at_ns"] + 1 if abandoned and not drained else 0)
        totals[job["queue"]].update(offered=1, committed=1, completed=int(job["status"] == "Succeeded"),
                                    parked=int(job["status"] == "UnknownOutcome"))
        timer = timers.pop(wf)
        tid = f"deadline-{i}"
        due = flow["created_at_ns"]
        check_fields(timer, timer_id=tid, kind="OneShot", event_name="wake", fire_at_ns=due,
                     status="Fired" if drained else "Scheduled", payload_json="")
        malformed = i == PLAN["malformed_input"]
        notification(f"input-{i}", wf, "input", "{broken" if malformed else str(i), malformed)
        events = sorted(audit.pop(wf), key=lambda row: row["seq"])
        kinds = ["Initialized", "TransitionAccepted"]
        if not abandoned:
            kinds.append("ActivityRetryScheduled")
            require(len(events) >= 3, (wf, "missing retry audit"))
            check_fields(job, next_attempt_at_ns=events[2]["at_ns"] + 1)
            if drained:
                require(job["updated_at_ns"] >= job["next_attempt_at_ns"], (wf, "early retry"))
        else:
            check_fields(job, next_attempt_at_ns=0)
        if drained:
            if abandoned:
                parked.append(key)
                kinds.append("LeaseRecovered")
            else:
                kinds.extend(["ActivityHeartbeated", "ActivityCompleted"])
            kinds.append("TimerFired")
            notification(f"timer:{len(tid)}:{tid}/{due}", wf, "wake", "")
            tag = "unknown_outcome" if abandoned else "succeeded"
            payload = dict(job, retry_profile=None)
            del payload["retry_profile_json"]
            notification(f"intent:{len(key)}:{key}/{attempt}/{len(tag)}:{tag}", wf, f"activity.{tag}", payload)
        require(Counter(r["kind"] for r in events) == Counter(kinds), (wf, "audit membership"))
        require([r["kind"] for r in events if r["kind"] != "TimerFired"] ==
                [kind for kind in kinds if kind != "TimerFired"], (wf, "audit order"))
        for seq, event in enumerate(events, 1):
            keyed = event["kind"].startswith("Activity") or event["kind"] == "LeaseRecovered"
            check_fields(event, seq=seq, revision=int(seq > 1), idempotency_key=key if keyed else "")
            if event["kind"] == "TimerFired":
                check_fields(event, event_name="wake", detail=f"{tid}@{due}", at_ns=timer["updated_at_ns"])
                require(event["at_ns"] >= due, (wf, "early timer"))
            if event["kind"] == "LeaseRecovered":
                check_fields(event, at_ns=job["updated_at_ns"])
    require(not any((workflows, jobs, timers, signals, audit)), "unexpected journal rows")
    return totals, parked


def verify(evidence):
    check_plan(PLAN)
    require(evidence["manifest"] == digest(PLAN), "manifest drift")
    info = evidence["build"]
    require(info["blood"].startswith("blood 0.0.28 ") and info["python"] and info["sqlite_reader"]
            and info["platform"] and all(re.fullmatch("[0-9a-f]{64}", info[k])
                                        for k in ("evaluated", "binary_sha256")), "build identity")
    runs = evidence["runs"]
    require([r["phase"] for r in runs] == ["seed", "drain", "reopen-1", "reopen-2"], "phase order")
    owners = {uuid.UUID(r["owner"]) for r in runs}
    require(len(owners) == len(runs) and all(owner.version == 4 for owner in owners), "reused process identity")
    seed, drain, *reopens = runs
    before, after = evidence["before"], evidence["after"]
    end = 0
    initial, settled = digest(before), digest(after)
    for run in runs:
        timeout = LIMIT["seed_timeout_s" if run is seed else "worker_timeout_s"]
        require(run["start_ns"] >= end, "overlapping workers")
        require(0 < run["elapsed_ns"] < timeout * NS, (run["phase"], "deadline"))
        end = run["start_ns"] + run["elapsed_ns"]
        require(0 < run["bytes"] <= LIMIT["journal_limit_bytes"], (run["phase"], "journal size"))
        require(run["journal"] == (initial if run is seed else settled), (run["phase"], "journal changed"))
    require(end - drain["start_ns"] < PLAN["lease_ns"], "reopen outside malformed input lease")
    require(not seed["samples"], "seed output")
    check_journal(before)
    totals, parked = check_journal(after, drain["owner"])
    require(totals == PLAN["queues"], "queue accounting")
    require(before["workflows"] == after["workflows"], "changed workflow")
    for table, key in (("intents", "idempotency_key"), ("signals", "signal_id"), ("timers", "timer_id")):
        current = index(after, table, key)
        for identity, row in index(before, table, key).items():
            require(row["created_at_ns"] == current[identity]["created_at_ns"], (identity, "replaced"))
            if table == "intents" and row["status"] == "InFlight":
                require(current[identity]["updated_at_ns"] >= row["lease_expires_at_ns"],
                        (identity, "recovery before expiry"))
    require(after["audit_log"][:len(before["audit_log"])] == before["audit_log"], "prior audit changed")
    for run in [drain, *reopens]:
        polls = run["samples"]
        require(len(polls) >= 2 and (run is drain or len(polls) == 2), "idle poll count")
        for turn, s in enumerate(polls):
            require(s["queue"] == ("minor" if turn % 2 else "busy"), "poll order")
            require(all(type(s[k]) is int and s[k] >= 0 for k in
                        ("recovered", "fired", "delivered", "finished_ns", "oldest_ns")), "poll values")
            if turn >= len(polls) - 2:
                require(not any(s[k] for k in ("key", "recovered", "fired", "delivered", "malformed")),
                        "unexpected idle work")
    samples = drain["samples"]
    progress = verify_operations(after, samples, COUNT)
    for queue, metrics in progress.items():
        times = [s["finished_ns"] for s in samples if s["queue"] == queue and s["key"]]
        require(0 < times[0] < LIMIT["first_progress_s"] * NS, (queue, "first progress"))
        gaps = [b-a for a, b in zip(times, times[1:])]
        require(all(0 <= gap < LIMIT["max_progress_gap_s"] * NS for gap in gaps)
                and times[-1] <= drain["elapsed_ns"], (queue, "progress gap"))
        metrics.update(max_gap_ms=round(max(gaps, default=0) / 1e6, 2), last_ms=round(times[-1] / 1e6, 2))
    # A single worker's monotonic clock spans both queues. Audit wall times
    # have different sampling points and cannot substitute for these readings.
    finishes = [s["finished_ns"] for s in samples if s["key"]]
    require(finishes == sorted(finishes), "completion clock regressed")
    return dict(scope="offline file SQLite only", manifest=evidence["manifest"], build=evidence["build"],
                phases=[{k: v for k, v in r.items() if k != "samples"} for r in runs],
                queues=totals, progress=progress, unknown_outcome=parked,
                signals=Counter(s["status"] for s in after["signals"]), timers=len(after["timers"]),
                audit_rows=len(after["audit_log"]), evidence_sha256=digest(evidence))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--schedule", action="store_true", help="print the proposed offer schedule offline")
    mode.add_argument("--save", type=Path, help="new file for full synthetic journal and poll evidence")
    mode.add_argument("--check", type=Path, help="recheck saved evidence without running a worker")
    args = parser.parse_args()
    if args.schedule:
        print(json.dumps(proposed_schedule(PLAN), indent=2, sort_keys=True))
        raise SystemExit(0)
    record = json.loads(args.check.read_text()) if args.check else capture()
    if args.save:
        with args.save.open("x") as stream:
            json.dump(record, stream, sort_keys=True, separators=(",", ":"))
    print(json.dumps(verify(record), indent=2, sort_keys=True))
