"""FL-35 negative controls. Supply a saved raw capture or build one on local file SQLite."""
import argparse
from copy import deepcopy
import json
from pathlib import Path

from cluster_baseline import PLAN, NS, capture, check_plan, digest, proposed_schedule, require, verify


def exercise(record):
    summary = verify(record)
    require(len(summary["unknown_outcome"]) == 16 and summary["signals"] == {"InFlight": 1, "Processed": 191},
            "valid control")
    print("PASS valid capture")

    def reject(name, change, reason, *, rehash=True):
        altered = deepcopy(record)
        change(altered)
        # Rehash mutated observations so semantic errors cannot hide behind a checksum failure.
        if rehash:
            for run in altered["runs"]:
                run["journal"] = digest(altered["before" if run["phase"] == "seed" else "after"])
        try:
            verify(altered)
        except RuntimeError as error:
            require(reason in str(error), (name, "unexpected refusal", error))
            print("PASS rejected", name)
            return
        raise RuntimeError(f"accepted {name}")

    def unknown(e):
        return next(row for row in e["after"]["signals"] if row["workflow_id"] == "work-0"
                    and row["signal_name"] == "activity.unknown_outcome")

    def change_attempt(e):
        row = unknown(e)
        row["payload_json"] = json.dumps(dict(json.loads(row["payload_json"]), attempt=2))

    def retry(e):
        job = next(row for row in e["after"]["intents"] if row["workflow_id"] == "work-0")
        job["attempt"] += 1

    def early_recovery(e):
        job = next(row for row in e["before"]["intents"] if row["workflow_id"] == "work-0")
        job["updated_at_ns"] += PLAN["lease_ns"]
        job["lease_expires_at_ns"] += PLAN["lease_ns"]

    def reverse_time(e):
        a, b = [s for s in e["runs"][1]["samples"] if s["key"]][:2]
        b["finished_ns"] = a["finished_ns"] - 1

    def early_timer(e):
        timer = next(row for row in e["after"]["timers"] if row["workflow_id"] == "work-0")
        event = next(row for row in e["after"]["audit_log"]
                     if row["workflow_id"] == "work-0" and row["kind"] == "TimerFired")
        event["at_ns"] = timer["updated_at_ns"] = timer["fire_at_ns"] - 1

    def delay(e):
        samples = [s for s in e["runs"][1]["samples"] if s["queue"] == "minor" and s["key"]]
        samples[1]["finished_ns"] = samples[0]["finished_ns"] + PLAN["sqlite"]["max_progress_gap_s"] * NS

    def corrupt_timer(e):
        timer = next(row for row in e["after"]["signals"] if row["signal_name"] == "wake")
        timer["workflow_id"] = "absent"

    reject("misdirected unknown", lambda e: unknown(e).update(workflow_id="work-1"), "workflow_id")
    reject("misdirected timer", corrupt_timer, "workflow_id")
    reject("wrong receipt attempt", change_attempt, "outbox payload")
    reject("stale acknowledgement", lambda e: unknown(e).update(processed_by="stale"), "processed_by")
    reject("expired acknowledgement", lambda e: unknown(e).update(
        processed_at_ns=unknown(e)["claimed_at_ns"] + PLAN["lease_ns"]), "acknowledgement")
    reject("silent retry", retry, "attempt")
    reject("early recovery", early_recovery, "recovery before expiry")
    reject("premature timer", early_timer, "early timer")
    reject("backwards cross-queue time", reverse_time, "completion clock regressed")
    reject("changed command", lambda e: e["before"]["intents"][0].update(payload_json="999"), "payload_json")
    reject("duplicate signal", lambda e: e["after"]["signals"].append(unknown(e)), "duplicate")
    reject("missing signal", lambda e: e["after"]["signals"].remove(unknown(e)), "missing notification")
    reject("lost audit", lambda e: e["after"]["audit_log"].pop(), "audit membership")
    reject("queue stall", delay, "progress gap")
    reject("reused identity", lambda e: e["runs"][2].update(owner=e["runs"][1]["owner"]), "reused")
    reject("missing second reopen", lambda e: e["runs"].pop(), "phase order")
    reject("changed second reopen", lambda e: e["runs"][3].update(journal="changed"), "journal changed",
           rehash=False)
    reject("replayed work", lambda e: e["runs"][3]["samples"][0].update(fired=1), "idle work")
    reject("journal ceiling", lambda e: e["runs"][1].update(bytes=PLAN["sqlite"]["journal_limit_bytes"]+1),
           "journal size")
    reject("missed deadline", lambda e: e["runs"][3].update(elapsed_ns=PLAN["sqlite"]["worker_timeout_s"]*NS),
           "deadline")
    reject("expired observation", lambda e: e["runs"][3].update(start_ns=e["runs"][1]["start_ns"]+60*NS),
           "outside malformed input lease")
    reject("unidentified binary", lambda e: e["build"].update(binary_sha256=""), "build identity")
    reject("changed plan", lambda e: e.update(manifest=""), "manifest drift")

    for field, value, reason in [("acknowledged_writes_lost", 1, "trial safety"),
                                 ("max_request_starts_per_rolling_second", 0, "invalid trial limit"),
                                 ("max_eligible_queue_stall_s", 0, "invalid trial limit"),
                                 ("worker_recovery_s", 60, "full lease window"),
                                 ("max_database_nodes", 2, "three database nodes"),
                                 ("max_worker_connections", 23, "connection budget")]:
        altered = deepcopy(PLAN)
        altered["trial_proposal"][field] = value
        try:
            check_plan(altered)
        except RuntimeError as error:
            require(reason in str(error), error)
            print("PASS rejected", field)
        else:
            raise RuntimeError(f"accepted {field}")

    schedule = proposed_schedule(PLAN)
    stages = schedule["stages"]
    require(schedule["initial_backlog"] == {"first_index": 0, "last_index": 63}
            and schedule["block_size"] == 64 and schedule["end_s"] == 120
            and [stage["requested_replicas"] for stage in stages] == [1, 3, 6, 1]
            and [t for stage in stages for t in stage["offer_times_s"]] == list(range(0, 120, 5))
            and [(stage["first_index"], stage["last_index"]) for stage in stages]
            == [(64, 447), (448, 831), (832, 1215), (1216, 1599)], "offer schedule")
    require(schedule["expected"] == {"busy": dict(offered=1400, parked=400, eligible=1000),
                                     "minor": dict(offered=200, parked=0, eligible=200)}, "offer totals")
    print("PASS proposed workload projection")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture_file", nargs="?", type=Path)
    path = parser.parse_args().capture_file
    exercise(json.loads(path.read_text()) if path else capture())
