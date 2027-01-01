"""FL-36 offline scaling exercise. All times, identities and observations are synthetic."""
from collections import defaultdict
import argparse
import json
import sys

REPLICAS = (1, 3, 6, 1)
SPAN = 14
CUT = 3 * SPAN
LIMITS = dict(leases=3, requests_per_4_ticks=4, connections=6,
              queue_age=6, drain=17, recovery=3)
# Index is the stable per-queue operation number. Times are offsets from admission.
WORK = {
    "busy": (("retry", 0), ("timer", 1), ("signal", 2), ("ready", 0),
             ("ready", 0), ("timer", 3), ("signal", 6), ("timer", 7), ("lost_reply", 8)),
    "minor": (("retry", 0), ("timer", 2), ("signal", 5)),
}


def plan():
    return [dict(key=f"{phase}/{queue}/{i}", queue=queue, kind=kind,
                 offered=phase * SPAN, due=phase * SPAN + due)
            for phase in range(len(REPLICAS)) for queue, tasks in WORK.items()
            for i, (kind, due) in enumerate(tasks)]


def topology():
    return [dict(process=f"p{i}", replica=f"r{i}", start=start, stop=stop)
            for i, (start, stop) in enumerate([
                (0, 59), (14, CUT + 1), (14, CUT + 2), (28, CUT), (28, CUT), (28, CUT)])]


def manifest():
    return dict(mode="R01-synthetic-v1", seed=36, deployment="offline-36",
                database="model-db", build="0.1.1/0.0.28", replicas=list(REPLICAS),
                limits=LIMITS.copy(), processes=topology(), offers=plan())


def fixture(stall=False):
    # Explicit schedule separate from the checker's eligibility and ownership rules.
    slots = ("busy/0", "minor/0", "busy/1", "busy/2", "minor/1", "busy/3", "busy/4",
             "busy/0", "busy/5", "minor/0", "minor/2", "busy/6", "busy/7", "busy/8")
    journal, provider, wakes = [], [], []
    # Wake events are inputs to these activities. Observe them separately from claims.
    sources = {2: "timer", 3: "signal", 4: "timer", 8: "timer",
               10: "signal", 11: "signal", 12: "timer"}
    for phase, n in enumerate(REPLICAS):
        for slot, job in enumerate(slots):
            if stall and phase == 2 and job.startswith("minor/"):
                continue
            key = f"{phase}/{job}"
            start = phase * SPAN + slot
            owner = f"p{(slot + 2) % n}"
            attempt = 2 if slot in (7, 9) else 1
            retry = slot in (0, 1)
            lost = slot == 13
            expired = phase == 2 and lost
            if slot in sources:
                wakes.append(dict(key=key, source=sources[slot], tick=start, process=owner))
            receipt = None if retry or lost else f"ack/{key}"
            journal.append(dict(key=key, attempt=attempt, owner=owner, claim=start,
                                expires=start + (3 if expired else 4), end=start + 3,
                                writer="p0" if expired else owner, receipt=receipt,
                                state="Retry" if retry else "UnknownOutcome" if lost else "Completed"))
            provider.append(dict(key=key, attempt=attempt, process=owner, tick=start,
                                 response="rejected" if retry else "missing" if lost else "accepted",
                                 effect=None if retry else f"effect/{key}", receipt=receipt))
    # End-of-run readback is a separate stream. Preserve a pending row for
    # every stalled operation so a missing claim cannot erase its admission.
    inventory = []
    for job in plan():
        pending = stall and job["key"].startswith("2/minor/")
        state = "UnknownOutcome" if job["kind"] == "lost_reply" else "Completed"
        inventory.append(dict(key=job["key"], state="Pending" if pending else state,
                              attempt=0 if pending else 2 if job["kind"] == "retry" else 1,
                              owner=None))
    return dict(**manifest(),
                sessions=[dict(id=f"s{i}", process=p["process"], opened=p["start"], closed=p["stop"])
                          for i, p in enumerate(topology())],
                admissions=[dict(key=o["key"], committed=o["offered"]) for o in plan()],
                wakes=wakes, journal=journal, provider=provider, inventory=inventory)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def index(rows, fields, integers, nullable, identity):
    """Require typed rows and unique identities before joining observation streams."""
    result = {}
    require(type(rows) is list, "missing stream")
    for row in rows:
        require(type(row) is dict and row.keys() == set(fields.split()), f"fields {fields}")
        for name, value in row.items():
            if name in integers:
                require(type(value) is int and value >= 0, f"integer {name}")
            elif value is not None or name not in nullable:
                require(type(value) is str and value, f"text {name}")
        key = identity(row)
        require(key not in result, f"duplicate {key}")
        result[key] = row
    return result


def peaks(journal, provider, sessions):
    # All intervals are half open. Evaluate every rising edge across the entire
    # timeline, including work and rate windows carried across a change in size.
    intervals = {
        "leases": [(r["claim"], r["end"]) for r in journal],
        "requests_per_4_ticks": [(r["tick"], r["tick"] + 4) for r in provider],
        "connections": [(s["opened"], s["closed"]) for s in sessions],
    }
    result = {}
    for name, spans in intervals.items():
        edges = defaultdict(int)
        for start, end in spans:
            require(start < end, f"invalid {name} interval")
            edges[start] += 1
            edges[end] -= 1
        active = 0
        by_phase = [0] * len(REPLICAS)
        for i in range(len(REPLICAS)):
            edges[i * SPAN] += 0  # observe existing load at each boundary
        for tick, delta in sorted(edges.items()):
            active += delta
            require(active <= LIMITS[name], f"cluster {name} at {tick}: {active} > {LIMITS[name]}")
            phase = min(tick // SPAN, len(REPLICAS) - 1)
            by_phase[phase] = max(by_phase[phase], active)
        result[name] = by_phase
    return result


def verify_attempt(job, attempt, ready, row, request, processes):
    key = job["key"]
    due_by = ready + LIMITS["queue_age"]
    require(row is not None and row["claim"] <= due_by, f"stalled {key} at {due_by + 1}")
    start, end, expiry = row["claim"], row["end"], row["expires"]
    owner, writer = row["owner"], row["writer"]
    require(start >= ready, f"early claim {key}")
    require(owner in processes and processes[owner]["start"] <= start < processes[owner]["stop"]
            and (start < CUT or owner == "p0"), f"ineligible owner {key}")
    deadline = min(expiry, end, processes[owner]["stop"])
    require(request and request["process"] == owner and start <= request["tick"] < deadline,
            f"request authority {key}")

    retry = job["kind"] == "retry" and attempt == 1
    lost = job["kind"] == "lost_reply"
    expected = "Retry" if retry else "UnknownOutcome" if lost else "Completed"
    require(row["state"] == expected, f"disposition {key}")
    require(request["response"] == ("rejected" if retry else "missing" if lost else "accepted"),
            f"provider response {key}")
    receipt = None if retry or lost else f"ack/{key}"
    require(request["effect"] == (None if retry else f"effect/{key}"), f"provider effect {key}")
    require(request["receipt"] == row["receipt"] == receipt, f"receipt {key}")

    # The last request from p3 has no reply. Only the survivor can reap it,
    # after store expiry. The other departing owner drains before its deadline.
    if lost and job["offered"] == CUT - SPAN:
        require(start < CUT < expiry <= end <= CUT + LIMITS["recovery"] and
                owner == "p3" and writer == "p0", f"scale-in recovery {key}")
    else:
        require(writer == owner and end < min(expiry, processes[owner]["stop"]),
                f"stale settlement {key}")
    return start - ready


def verify(trace):
    expected = manifest()
    require(type(trace) is dict and trace.keys() == expected.keys() | {
        "admissions", "sessions", "wakes", "journal", "provider", "inventory"}, "incomplete trace")
    for name, value in expected.items():
        require(json.dumps(trace[name], sort_keys=True) == json.dumps(value, sort_keys=True),
                f"manifest {name}")

    sessions = index(trace["sessions"], "id process opened closed", {"opened", "closed"},
                     set(), lambda s: s["id"])
    commits = index(trace["admissions"], "key committed", {"committed"}, set(), lambda r: r["key"])
    inventory = index(trace["inventory"], "key state attempt owner", {"attempt"}, {"owner"},
                      lambda r: r["key"])
    wakes = index(trace["wakes"], "key source tick process", {"tick"}, set(), lambda r: r["key"])
    journal = index(trace["journal"], "key attempt owner claim expires end writer state receipt",
                    {"attempt", "claim", "expires", "end"}, {"receipt"}, lambda r: (r["key"], r["attempt"]))
    provider = index(trace["provider"], "key attempt process tick response effect receipt",
                     {"attempt", "tick"}, {"effect", "receipt"}, lambda r: (r["key"], r["attempt"]))
    peak = peaks(journal.values(), provider.values(), sessions.values())
    processes = {p["process"]: p for p in topology()}
    require(sorted((s["process"], s["opened"], s["closed"]) for s in sessions.values()) ==
            sorted((p["process"], p["start"], p["stop"]) for p in processes.values()), "session coverage")
    require(commits.keys() == {job["key"] for job in expected["offers"]}, "admission coverage")
    require(inventory.keys() == commits.keys(), "inventory coverage")

    queues, parked, participants = {}, [], defaultdict(set)
    for job in expected["offers"]:
        key, offered = job["key"], job["offered"]
        phase = offered // SPAN
        stats = queues.setdefault(f'{phase}/{job["queue"]}', dict(
            offered=0, committed=0, completed=0, parked=0, attempts=0, max_age=0, drain=0))
        stats["offered"] += 1
        require(commits[key]["committed"] == offered, f"commit time {key}")
        stats["committed"] += 1
        ready = job["due"]
        attempts = (1, 2) if job["kind"] == "retry" else (1,)
        for attempt in attempts:
            row = journal.pop((key, attempt), None)
            request = provider.pop((key, attempt), None)
            age = verify_attempt(job, attempt, ready, row, request, processes)
            if job["kind"] in ("timer", "signal"):
                wake = wakes.pop(key, None)
                require(wake and wake["source"] == job["kind"] and wake["process"] == row["owner"]
                        and ready <= wake["tick"] == row["claim"], f"wake {key}")
            if row["claim"] < offered + SPAN:
                participants[phase].add(row["owner"])
            stats["max_age"] = max(stats["max_age"], age)
            stats["attempts"] += 1
            ready = row["end"] + 2  # backoff after a known negative response
        stats["drain"] = max(stats["drain"], row["end"] - offered)
        require(stats["drain"] <= LIMITS["drain"], f"drain {key}")
        final = inventory[key]
        require(final["state"] == row["state"] and final["attempt"] == row["attempt"]
                and final["owner"] is None, f"inventory mismatch {key}")
        if final["state"] == "UnknownOutcome":
            parked.append(key)
            stats["parked"] += 1
        else:
            stats["completed"] += 1

    require(not wakes, "extra wake")
    require(not journal and not provider, "extra attempt or provider request")
    for phase, n in enumerate(REPLICAS):
        require(participants[phase] == {f"p{i}" for i in range(n)}, f"unused replica phase {phase}")
    # Seed 36 has two outstanding claims just after the tick-42 settlements
    # and before the survivor claims. Pin their original deadlines separately
    # so changing expiry and settlement together cannot authorise early recovery.
    leaving = sorted((r for r in trace["journal"] if r["claim"] < CUT < r["end"]),
                     key=lambda r: r["claim"])
    require([(r["key"], r["attempt"], r["owner"], r["claim"], r["expires"]) for r in leaving] == [
        ("2/busy/7", 1, "p2", 40, 44),
        ("2/busy/8", 1, "p3", 41, 44),
    ], "scale-in ownership coverage")
    return dict(mode=expected["mode"], seed=expected["seed"], peaks=peak, queues=queues, parked=parked,
                requests=len(trace["provider"]), effects=sum(bool(r["effect"]) for r in trace["provider"]),
                receipts=sum(bool(r["receipt"]) for r in trace["provider"]),
                scale_in=[dict(**r, ticks_after_cut=r["end"] - CUT) for r in leaving])


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate field")
    return obj


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stall", action="store_true", help="withhold phase 2 minor claims")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--emit", action="store_true", help="write the full fixture to stdout")
    mode.add_argument("--check", action="store_true", help="check a saved synthetic fixture on stdin")
    args = parser.parse_args()
    if args.check and args.stall:
        parser.error("--stall only applies to generated fixtures")
    try:
        trace = json.load(sys.stdin, object_pairs_hook=unique_object) if args.check else fixture(args.stall)
        print(json.dumps(trace if args.emit else verify(trace), sort_keys=True, indent=2))
    except ValueError as error:
        sys.exit(f"R01 synthetic refused: {error}")


if __name__ == "__main__":
    main()
