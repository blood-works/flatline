"""Restore an isolated copy and compare the queue report with typed journal rows."""
import argparse
from contextlib import closing, nullcontext
import json
import re
import tracemalloc
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

from fault_operations import restore, snapshot
from fault_transactions import Trial, unpack
from journal_health import BIAS, postgres_report, sqlite_report
from operations import build, postgres, profile, require, verify


def inspect(t, at_ns, cutoff_ns):
    if t.url:
        return postgres_report(t.psql, at_ns, cutoff_ns)
    return sqlite_report(t.folder/"journal.db", at_ns, cutoff_ns)


def check(t, at, cutoff):
    before = t.state()
    rows = unpack(before["intents"])
    report = inspect(t, at, cutoff)
    require(t.state() == before, "inspection changed the journal")
    expected = {"busy", "minor"}
    require({r["queue"] for r in report["queues"]} == expected, "missing queue")
    for row in report["queues"]:
        group = [r for r in rows if r["queue"] == row["queue"]]
        pending = [i for i in group if i["status"] == "Pending"]
        active = [i for i in group if i["status"] == "InFlight"]
        unknown = [i for i in group if i["status"] == "UnknownOutcome"]
        settled = [i for i in group if i["status"] in ("Succeeded", "Failed")]
        old = sum(i["updated_at_ns"] < cutoff for i in settled)
        require(row["total"] == len(group) and row["older"] == old and
                row["recent"] == len(settled)-old and row["dead"] == 0, "terminal cutoff")
        require(row["pending"] == row["due"] == len(pending), "ready count")
        require(row["active"] == row["expired"] == len(active), "expired count")
        require(row["lease_recoveries"] == row["unresolved"] == len(unknown), "review counts")
        for subset, field, timestamp in [(pending, "oldest_pending", "created_at_ns"),
                                         (unknown, "oldest_unknown", "updated_at_ns")]:
            oldest = min((r[timestamp] for r in subset), default=None)
            require(row[field+"_at_ns"] == oldest, field)
            require(row[field+"_age_ns"] == (at-oldest if oldest is not None else None), field)
    return report


def protected_window(t, interrupt=False, after_first=None):
    """Enumerate reference counts in bounded pages. Never derive a delete list."""
    at = time.monotonic_ns()
    tracemalloc.start()
    seen, cursor, references = 0, "", 0
    try:
        while True:
            # IDs come only from the fixed synthetic work-N namespace.
            require(not cursor or re.fullmatch(r"work-[0-9]+", cursor), "unexpected ID")
            statement = f"""SELECT w.workflow_id AS id,
                (SELECT count(*) FROM timers t WHERE t.workflow_id=w.workflow_id AND t.status='Scheduled') AS scheduled,
                (SELECT count(*) FROM signals s WHERE s.workflow_id=w.workflow_id) AS signals,
                (SELECT count(*) FROM intents i WHERE i.workflow_id=w.workflow_id) AS commands
              FROM workflows w WHERE w.workflow_id > '{cursor}' ORDER BY w.workflow_id LIMIT 8"""
            if t.url:
                page = json.loads(t.psql("BEGIN READ ONLY; SELECT COALESCE(json_agg(q),'[]') FROM (" + statement + ") q; COMMIT"))
            else:
                with closing(sqlite3.connect((t.folder/"journal.db").as_uri()+"?mode=ro", uri=True)) as db:
                    db.row_factory = sqlite3.Row
                    page = [dict(r) for r in db.execute(statement)]
            require(len(page) <= 8, "page overflow")
            if not page:
                break
            for row in page:
                require(row["id"] > cursor and row["scheduled"] == row["commands"] == row["signals"] == 1,
                        "missing ownership reference")
                references += row["scheduled"] + row["commands"] + row["signals"]
                cursor = row["id"]
                seen += 1
            if seen == 8 and after_first:
                after_first()
            if interrupt:
                return dict(finished=False, examined=seen, protected=seen)
        elapsed = (time.monotonic_ns()-at)/1e6
        peak = tracemalloc.get_traced_memory()[1]
        require(peak < 8*1024*1024 and elapsed < 10000, "client inspection limit")
        return dict(finished=True, examined=seen, protected=seen, references=references,
                    peak_client_bytes=peak, ms=round(elapsed, 2))
    finally:
        tracemalloc.stop()


def exercise(t, copied, n):
    subprocess.run([t.binary], env=dict(t.env, OPS_COUNT=str(n)), cwd=t.folder, timeout=120, check=True)
    at = time.time_ns() + 1_000_000_000
    pending = check(t, at, at)
    require(len(t.state()["timers"]) == n, "waiting timers")
    original = t.state()

    def rename(journal, src, dest):
        sql = f"ALTER TABLE {src} RENAME TO {dest}"
        if journal.url:
            journal.psql(sql)
        else:
            with closing(sqlite3.connect(journal.folder/"journal.db")) as db:
                db.execute(sql)

    if n > 8:
        hidden = False
        def hide_timers():
            nonlocal hidden
            rename(t, "timers", "unavailable")
            hidden = True
        try:
            protected_window(t, after_first=hide_timers)
        except (sqlite3.OperationalError, subprocess.CalledProcessError):
            require(hidden, "failed before second page")
        else:
            raise RuntimeError("missing second page accepted")
        finally:
            if hidden:
                rename(t, "unavailable", "timers")
    partial = protected_window(t, interrupt=True)
    require(not partial["finished"] and partial["protected"] == 8, "partial scan")
    protection = protected_window(t)
    require(protection["protected"] == n and original == t.state(), "unsafe retention scan")
    samples, metrics = profile(t, 1)
    verified = t.state()
    verify(verified, samples, n)
    def withdraw(trial, mode):
        subprocess.run([trial.binary], env=dict(trial.env, OPS_CANCEL=mode), cwd=trial.folder,
                       timeout=60, check=True)
    withdraw(t, "prepare")
    verified = t.state()
    [closed] = [w for w in verified["workflows"] if w["workflow_id"] == "withdrawn"]
    require(closed["closure"] == "Cancelled" and closed["dedupe_key"] == "original", "withdrawal")
    done = sorted(i["updated_at_ns"] for i in unpack(verified["intents"]) if i["status"] == "Succeeded")
    cutoff = done[len(done)//2]
    at = max(time.time_ns(), done[-1]) + 1_000_000_000
    # The deadlines all predate the midpoint, including the later completions.
    require(all(i["next_attempt_at_ns"] < cutoff for i in unpack(verified["intents"])), "due control")
    before = check(t, at, cutoff)
    backup = snapshot(t)
    restore(backup, copied)
    require(copied.state() == verified and check(copied, at, cutoff) == before, "restore mismatch")
    for _ in range(2):
        withdraw(copied, "replay")
        require(copied.state() == verified, "restored withdrawal changed")
    replayed = subprocess.check_output([copied.binary], cwd=copied.folder, env=dict(copied.env, OPS_REPEAT="1"), timeout=60)
    require(int(replayed) == 128 and copied.state() == verified, "duplicate grew the journal")
    year = 365*24*60*60*10**9
    later = check(copied, at+year, at)
    require(sum(x["unresolved"] for x in later["queues"]) == n//4, "lost parked outcome")
    for boundary in (cutoff-1, cutoff, cutoff+1):
        check(copied, at, boundary)
    # Construct an inverted due order on the disposable branch only.
    stamp = at - BIAS
    change = f"UPDATE intents SET next_attempt_at_ns={stamp} WHERE status='Succeeded' AND updated_at_ns<{cutoff-BIAS}"
    if copied.url:
        copied.psql(change)
    else:
        with closing(sqlite3.connect(copied.folder/"journal.db")) as db:
            db.execute(change)
            db.commit()
    require(copied.state() != verified and check(copied, at, cutoff) == before, "used scheduled time")
    # Hide the recovery history only in the copy. A read failure must not
    # produce zeroes or a successful report. Restore it and recheck.
    rename(copied, "audit_log", "unavailable")
    try:
        inspect(copied, at, cutoff)
    except (sqlite3.OperationalError, subprocess.CalledProcessError):
        pass
    else:
        raise RuntimeError("missing audit accepted")
    finally:
        rename(copied, "unavailable", "audit_log")
    require(check(copied, at, cutoff) == before and t.state() == verified, "read recovery changed source")
    return dict(protection=protection, cancelled_reopens=2, second_page_failure=n>8, repeated_ids=128, store="pg" if t.url else "sqlite", workflows=n, signals=len(verified["signals"]),
                checked_boundaries=3, restored=True, inverted=True, failed_read_rejected=True,
                pending=pending, settled=before, drain_ms=metrics["drain_ms"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-port", type=int, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        binary, evaluated = build(Path(work))
        for n in (8, 64):
            for live in (False, True):
                with (tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as dst,
                      postgres(args.pg_port) if live else nullcontext() as url,
                      postgres(args.pg_port) if live else nullcontext() as backup):
                    t, restored = Trial(Path(src), binary, url), Trial(Path(dst), binary, backup)
                    t.env = {k:v for k,v in t.env.items() if not k.startswith("OPS_")}
                    restored.env = {k:v for k,v in restored.env.items() if not k.startswith("OPS_")}
                    print(json.dumps(dict(evaluated=evaluated, **exercise(t, restored, n))), flush=True)


if __name__ == "__main__":
    main()

