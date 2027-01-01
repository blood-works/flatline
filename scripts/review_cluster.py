"""FL-40 offline consistency check for a bounded synthetic plan, reports and provider ledger."""
import argparse
from itertools import product
from pathlib import Path
import re
import sys

from trial_history import canonical, record


EXERCISES = tuple(f"R{i:02d}" for i in range(1, 8))
ISSUES = {"C093": "temporalio/temporal#14013", "C094": "temporalio/temporal#13833",
          "C095": "temporalio/temporal#11932"}
CUTS = tuple(product(("kill", "pause", "restart"), ("before-send", "after-effect", "during-ack")))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fields(obj, names, label):
    require(isinstance(obj, dict), f"{label} must be an object")
    missing, extra = set(names) - obj.keys(), obj.keys() - set(names)
    require(not missing and not extra, f"{label} missing {sorted(missing)}, extra {sorted(extra)}")


def same(observed, expected, label):
    # JSON booleans, floats and integers must not compare interchangeably.
    if isinstance(expected, dict):
        fields(observed, expected, label)
        for key, value in expected.items():
            same(observed[key], value, f"{label}.{key}")
    elif isinstance(expected, list):
        require(isinstance(observed, list) and len(observed) == len(expected),
                f"{label} expected {len(expected)} rows")
        for i, value in enumerate(expected):
            same(observed[i], value, f"{label}[{i}]")
    else:
        require(type(observed) is type(expected) and observed == expected,
                f"{label} expected {expected!r}, found {observed!r}")


def number(n, label, minimum=1, maximum=2**64 - 1):
    require(type(n) is int and minimum <= n <= maximum, f"{label} outside [{minimum}, {maximum}]")
    return n


def identity(value, label):
    require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", value),
            f"invalid {label}")
    return value


def index(rows, field, label):
    require(isinstance(rows, list), f"missing {label} list")
    result = {}
    for row in rows:
        require(isinstance(row, dict) and isinstance(row.get(field), str), f"invalid {label} {field}")
        name = row[field]
        require(name not in result, f"duplicate {label} {name}")
        result[name] = row
    return result


def validate_plan(plan):
    fields(plan, ("format", "claims"), "plan")
    same(plan["format"], "FL-40-synthetic-v1", "synthetic format")
    require(isinstance(plan["claims"], list) and plan["claims"], "empty claims")
    claims = {}
    for i, claim in enumerate(plan["claims"]):
        fields(claim, ("topology", "old", "new", "seed", "workload", "limits"), "claim")
        top = claim["topology"]
        fields(top, ("region", "postgres", "nodes", "synchronous_commit", "promotion", "endpoint"),
               "topology")
        identity(top["region"], "region")
        require(re.fullmatch(r"16\.\d+", identity(top["postgres"], "postgres")), "expected PostgreSQL 16")
        number(top["nodes"], "database nodes", 2)
        require(top["endpoint"] == "private-primary" and top["synchronous_commit"] == "on"
                and top["promotion"] == "synchronous-only", "unverified durability profile")
        for writer in ("old", "new"):
            build = claim[writer]
            fields(build, ("flatline", "blood", "source"), writer)
            for name in ("flatline", "blood"):
                require(re.fullmatch(r"\d+\.\d+\.\d+([-+].+)?", identity(build[name], name)),
                        f"missing exact {name} version")
            require(re.fullmatch(r"[0-9a-f]{64}", identity(build["source"], "source")), "bad source")
        require(claim["old"]["source"] != claim["new"]["source"], "identical builds")
        number(claim["seed"], "seed", 0)
        load = claim["workload"]
        fields(load, ("hot", "cold", "timers", "signals", "retries"), "workload")
        for key, count in load.items():
            number(count, key)
        require(load["hot"] > load["cold"], "R01 missing skew")
        limits = claim["limits"]
        fields(limits, ("recovery_ms", "concurrency", "rate_per_s", "connections", "skew_ms"), "limits")
        for name, limit in limits.items():
            number(limit, name)
        key = canonical([top, claim["old"], claim["new"]])
        require(key not in claims, "duplicate topology and version pair")
        claims[key] = i
    return claims


def check_scale(stages, limits, load):
    require(isinstance(stages, list) and len(stages) == 4, "R01 missing scale stage")
    for stage, count in zip(stages, (1, 3, 6, 1)):
        fields(stage, ("workers", "hot", "cold", "concurrency", "connections", "rate_per_s",
                       "abandoned_leases", "timers", "signals", "retries"), "R01")
        same(stage["workers"], count, "R01 workers")
        same(stage["abandoned_leases"], 0, "R01 leases")
        for k in ("concurrency", "connections", "rate_per_s"):
            number(stage[k], "R01 " + k, 1, limits[k])
        for k in ("timers", "signals", "retries"):
            same(stage[k], load[k], "R01 " + k)
        # This control offers only internal work during scaling. No parked provider calls.
        for name in ("hot", "cold"):
            queue = stage[name]
            offered = load[name]
            age = number(queue["age_ms"], "R01 age", 0, limits["recovery_ms"])
            drain = number(queue["drain_ms"], "R01 drain", age, limits["recovery_ms"])
            same(queue, dict(offered=offered, committed=offered, completed=offered, parked=0,
                             age_ms=age, drain_ms=drain), "R01 " + name)


def reconcile(run, ledger):
    """Account from the prescribed cuts, never from either export's own totals."""
    fields(ledger, ("run", "context", "database", "acknowledged", "requests", "effects", "receipts"),
           "ledger")
    same(ledger["context"], {k: run[k] for k in ("role", "installation", "claim")}, "ledger context")
    capture = run["run"]
    journal = index(run["journal"], "key", "journal")
    parked = index(run["parked"], "key", "parked")
    requests = index(ledger["requests"], "key", "request")
    effects = index(ledger["effects"], "key", "effect")
    receipts = index(ledger["receipts"], "key", "receipt")
    seen = set()
    sent_keys = []

    def operation(key, *, sent=True, lost=False, pending=False, arrival=None):
        command = dict(run=capture, key=key, attempt=1, payload="value-" + key)
        receipt = None
        if sent:
            sent_keys.append(key)
            request = dict(command, arrived=arrival) if arrival is not None else command
            same(requests.pop(key, None), request, "request " + key)
            effect = effects.pop(key, None)
            require(effect is not None, "missing effect " + key)
            receipt = identity(effect["receipt"], "receipt")
            require(receipt not in seen, "reused receipt " + receipt)
            seen.add(receipt)
            same(effect, dict(run=capture, key=key, payload=command["payload"], receipt=receipt),
                 "effect " + key)
            same(receipts.pop(key, None), dict(run=capture, key=key, receipt=receipt, delivered=not lost),
                 "receipt " + key)
        review = None
        if pending:
            same(parked.pop(key, None), dict(run=capture, key=key, attempt=1, reason="receipt uncertain"),
                 "parked " + key)
        elif lost:
            review = dict(actor="operator", reviewed_attempt=1, decision="ConfirmedSucceeded",
                          reference=receipt)
        history = ["InFlight"]
        if lost or not sent:
            history.append("UnknownOutcome")
        if review:
            history.append("ConfirmedSucceeded")
        if not pending:
            history.append("Completed")
        same(journal.pop(key, None), dict(**command, history=history,
             state="UnknownOutcome" if pending else "Completed", receipt=None if pending else receipt,
             review=review), "journal " + key)
        return receipt

    for fault, cut in CUTS:
        sent = cut != "before-send"
        operation(f"{fault}/{cut}", sent=sent, lost=sent, pending=not sent)
    winner = operation("winner")
    operation("late", lost=True, pending=True, arrival=run["exercises"]["R03"]["arrived"])
    operation("commit")
    operation("skew", sent=False, pending=True)
    for name, rows in (("journal", journal), ("parked", parked), ("requests", requests),
                       ("effects", effects), ("receipts", receipts)):
        require(not rows, f"unaccounted {name} {sorted(rows)}")
    # The synthetic cuts run serially, so each provider stream must also
    # preserve that schedule. Indexing by key alone loses this information.
    for table in ("requests", "effects", "receipts"):
        same([row["key"] for row in ledger[table]], sent_keys, table + " order")
    return winner


def check_protocol(rows, old, promoted):
    modes = index(rows, "mode", "R07")
    fields(modes, ("normal", "promotion"), "R07")
    for mode, row in modes.items():
        times = {key: number(row[key], "R07 " + key) for key in (
            "readers_at", "isolated_at", "rollback_at", "activated_at", "first_write_at")}
        require(list(times.values()) == sorted(set(times.values())), "R07 unsafe activation order")
        refused = [dict(connection=connection, build=old, observed_protocol=2, writes=0,
                        decision="rejected") for connection in ("existing", "restart")]
        same(row, dict(**times, mode=mode, durable_protocol=2, current_writer=2,
                       paused_claim="rejected", stale_settlement="rejected",
                       promoted=promoted if mode == "promotion" else None,
                       promoted_at=times["activated_at"] if mode == "promotion" else None,
                       rollback_after="refused", refused=refused), "R07 " + mode)


def check_cases(run, old, new, promoted, winner):
    cases = run["cases"]
    fields(cases, ISSUES, "register cases")
    # The summary remains "draining" through the dropped update. Compare both
    # the live inventory and the empty inventory before accepting correction.
    inventory = run["inventory"]
    same(inventory, dict(claims=["claim-1"], retained=["run-1"],
                         after_drain=dict(claims=[], retained=[])), "C093 inventory")
    same(cases["C093"], dict(issue=ISSUES["C093"], process=old, dropped=True, summary="draining",
         claims=inventory["claims"], retained=inventory["retained"], handler="kept", retirement="refused",
         discrepancy=True, stale_after_drain="draining", corrected="drained"), "C093")
    current = dict(state="Completed", revision=2, attempt=1)
    row = cases["C094"]
    require(row["view"] in ("flagged", "refreshed"), "C094 stale view")
    same(row, dict(issue=ISSUES["C094"], key="winner", former=old, owner=new,
         timeline=["cached", "transfer", "complete", "locked", "reject"],
         cached=dict(state="Running", revision=1, attempt=0), locked=current, after=current,
         receipt=winner, view=row["view"], decision="rejected", emitted=[]), "C094")
    same(cases["C095"], dict(issue=ISSUES["C095"], database=promoted, deadline=100,
         before=dict(due=100, outbox=[]), lost_reply=dict(due=None, outbox=["timer@100"])), "C095")


def check_run(run, ledger, identities):
    fields(run, ("run", "role", "claim", "cached", "status", "installation", "processes", "databases",
                 "journal", "parked", "inventory", "exercises", "cases", "recovery_ms"), "run")
    require(run["cached"] is False and run["status"] == "complete", "cached or incomplete run")
    claim = run["claim"]
    limits = claim["limits"]

    def fresh(value, label):
        identity(value, label)
        require(value not in identities, f"reused {label} {value}")
        identities.add(value)
        return value

    fresh(run["installation"], "installation")
    require(isinstance(run["databases"], list)
            and len(run["databases"]) == claim["topology"]["nodes"], "database node count")
    primary, promoted, *_ = [fresh(db, "database") for db in run["databases"]]
    require(isinstance(run["processes"], list) and len(run["processes"]) == 2, "process pair")
    for worker, version in zip(run["processes"], ("old", "new")):
        fields(worker, ("process", "deployment", "replica", "build"), "worker")
        for key in ("process", "deployment", "replica"):
            fresh(worker[key], key)
        same(worker["build"], claim[version]["source"], "process build")
    old, new = [worker["process"] for worker in run["processes"]]
    ex = run["exercises"]
    fields(ex, EXERCISES, "exercises")
    fields(run["recovery_ms"], EXERCISES, "recovery")
    for key, elapsed in run["recovery_ms"].items():
        number(elapsed, key + " recovery", 0, limits["recovery_ms"])

    check_scale(ex["R01"], limits, claim["workload"])
    cuts = [dict(fault=fault, cut=cut, key=f"{fault}/{cut}", stale_write="rejected",
                 stale_ack="rejected", survivor="drained") for fault, cut in CUTS]
    same(ex["R02"], dict(cuts=cuts, winner="winner", loser="ignored", redelivery="same-receipt"), "R02")

    late = ex["R03"]
    check, expiry, arrival = [number(late[k], "R03 " + k) for k in ("last_check", "expired", "arrived")]
    require(check < expiry < arrival, "R03 missing late request")
    same(late, dict(isolated=True, provider_reachable=True, new_dispatches=0, last_check=check,
                    expired=expiry, arrived=arrival, key="late", settlement="rejected"), "R03")

    same(ledger["database"], primary, "R04 ledger database")
    same(ledger["acknowledged"], ["acked"], "R04 external acknowledgements")
    same(ex["R04"], dict(primary=primary, promoted=promoted, endpoint=claim["topology"]["endpoint"],
         synchronous=[promoted], under_load=True, committed=ledger["acknowledged"] + ["commit"],
         lost_reply="commit", lookup="commit", resumed_after_lookup=True), "R04")

    clock = ex["R05"]
    write, expires, behind, beyond = [number(clock[k], "R05 " + k)
                                     for k in ("written", "expires", "behind", "beyond")]
    # The two independent cuts sample the previous primary at write and expiry.
    require(behind < write < expires < beyond and write - behind <= limits["skew_ms"]
            and beyond - expires <= limits["skew_ms"], "R05 missing or out-of-bound clock cuts")
    same(clock, dict(written=write, expires=expires, behind=behind, beyond=beyond, regression="rejected",
         stale="rejected", parked="skew", monitor="store samples",
         blind_spot="between durable samples"), "R05")

    grace = number(ex["R06"]["grace_ms"], "R06 grace")
    same(ex["R06"], dict(overlap=[old, new], grace_ms=grace, drain_claims=0, forced_kill=True,
         in_flight=dict(handler=old, replacement=new, decision="refused"),
         incompatible_dispatches=0, incompatible_acks=0, rollback="compatible-copy"), "R06")
    check_protocol(ex["R07"], claim["old"]["source"], promoted)
    winner = reconcile(run, ledger)
    check_cases(run, old, new, promoted, winner)
    return dict(run=run["run"], installation=run["installation"], recovery_ms=run["recovery_ms"],
                requests=len(ledger["requests"]), effects=len(ledger["effects"]),
                receipts=len(ledger["receipts"]), parked=[row["key"] for row in run["parked"]])


def check(plan, evidence, provider):
    claims = validate_plan(plan)
    fields(evidence, ["runs"], "evidence")
    fields(provider, ["ledgers"], "provider")
    runs = index(evidence["runs"], "run", "run")
    ledgers = index(provider["ledgers"], "run", "ledger")
    fields(ledgers, runs, "provider runs")
    reports = [dict(claim=claim, runs={}) for claim in plan["claims"]]
    identities = set()
    for name, run in runs.items():
        identity(name, "run")
        try:
            claim = run["claim"]
            key = canonical([claim["topology"], claim["old"], claim["new"]])
            require(key in claims, "undeclared topology or version pair")
            report = reports[claims[key]]
            same(claim, report["claim"], "frozen claim")
            role = run["role"]
            require(role in ("initial", "repeat") and role not in report["runs"], "invalid or repeated role")
            report["runs"][role] = check_run(run, ledgers[name], identities)
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError(f"run {name}: {error}") from error
    for i, report in enumerate(reports):
        fields(report["runs"], ("initial", "repeat"), f"claim[{i}]")
    return dict(scope="synthetic-only", qualified=False, independent_review_required=True,
                claims=reports, exercises=EXERCISES, cases=ISSUES)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("plan", "evidence", "provider"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        print(canonical(check(*(record(path.read_text(encoding="utf8"))
                                for path in (args.plan, args.evidence, args.provider)))))
    except (OSError, ValueError, TypeError, KeyError) as error:
        sys.exit(f"FL-40 rejected: {error}")
