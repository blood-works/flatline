"""Require complete results from both historical binaries and both databases."""
import argparse
from collections import Counter
import json
from pathlib import Path

STORES = {"sqlite": "SQLite", "pg": "PostgreSQL"}
TEXT = {
    "upgrade": ("active lease -> expiry -> review -> settlement -> reopen",
                "demo 0.1.0 -> 0.1.1 -> reopen, one charge attempt"),
    "pages": ("1001 parked payments and two reopens",),
}
REPORTS = {
    "reservations": "donor intact payload snapshot result missing unreadable future".split(),
    "commands": "control missing duplicate moved wrong-key wrong-revision".split(),
    "shipping": "paid reviewed foreign prior changed absent".split(),
}
CUTS = ("schema definition_version request_identity retry_profile_json required_children_json "
        "closure claim_generation claimed_at_ns processed_by layout remove_v1_marker "
        "insert_v2_markers check_protocol before_binding first_binding").split()
PROTOCOL = ("exercise incompatible-None incompatible-amount_cents incompatible-order_id "
            "inconsistent_history pending_charges parked_evidence receipt_delivery lost_reply "
            "current_rollback legacy_partial race").split()
CASES = {
    **TEXT, **REPORTS, "migration": CUTS, "protocol": PROTOCOL,
    "bind-race": ("sequential", "abandon", "resume"),
    "old": ("same_journal", "restored_copy"), "pre": ("pre-send",),
    "late": (1, 2), "relay": (1, 2),
}
EXPECTED = {(store, name, case) for store in STORES for name, cases in CASES.items()
            for case in cases} | {("sqlite", "protocol", "admission"), ("pg", "protocol", "worker_role")}


def require(row, **fields):
    for field, value in fields.items():
        if type(row.get(field)) is not type(value) or row[field] != value:
            raise ValueError(f"Expected {field}={value!r} in {row!r}")


def identify(name, row):
    if name == "protocol":
        return row["case"]
    if name == "migration":
        stage = CUTS.index(row["checkpoint"]) + 1
        require(row, stage=stage, schema_before_restart=1 if stage <= 13 else 2,
                bindings_before_restart=int(stage == 15), stable_reopens=2, parked_attempt=1)
        return row["checkpoint"]
    if name == "bind-race":
        require(row, review_sequences=[5], definition=0, charge_attempt=0, stable_reopens=2)
        return row["case"]
    if name == "old":
        isolated = row["target"] == "restored_copy"
        require(row, original_paused=False, upgraded_paused=isolated,
                upgraded_unchanged=isolated, stable_reopens=2)
        return row["target"]
    require(row, after_expiry="UnknownOutcome", parked_reopens=2, shipments=1)
    if not 0 < row["lease_end"] <= row["recovered_at"]:
        raise ValueError("Recovery preceded expiry")
    if name == "pre":
        require(row, before="InFlight", before_send_count=0, released_send_count=1,
                refused_reviews_per_open=2, reviewed_attempt=1, successful_attempt=2, settled_reopens=2)
        return "pre-send"
    generation = row["provider_generation"]
    if type(generation) is not int or generation not in (1, 2):
        raise ValueError("Unexpected provider generation")
    require(row, old_sends=1, old_sender_generation=1, old_accepts=2-generation,
            original_pause=True, restored_pause=False, restored_unchanged=True, final_reopens=2,
            explicit_review="confirmed_succeeded" if generation == 1 else "confirmed_not_executed",
            successful_attempt=generation, replacement_sends=generation-1 if name == "relay" else None,
            accepted_total=1 if name == "relay" else None)
    return generation


def results(folder):
    for name in CASES:
        lines = (folder / f"{name}.log").read_text().splitlines()
        if name in TEXT:
            labels = {f"PASS {label} {case}": (store, name, case)
                      for store, label in STORES.items() for case in TEXT[name]}
            for line in lines:
                yield labels[line]
            continue
        summaries = set()
        for line in lines:
            row = json.loads(line)
            store = row["backend" if name in ("pre", "reservations") else "engine"]
            if name in REPORTS:
                require(row, original_unchanged=True, reopens=2)
                if store in summaries:
                    raise ValueError(f"Repeated {name} report for {store}")
                summaries.add(store)
                for case in row["cases"]:
                    yield store, name, case["case"]
            else:
                yield store, name, identify(name, row)


def verify(observed):
    counts = Counter(observed)
    if set(counts) != EXPECTED or len(observed) != len(EXPECTED):
        raise ValueError(f"Missing {EXPECTED-counts.keys()}, unexpected {counts.keys()-EXPECTED}, "
                         f"duplicates {[k for k,v in counts.items() if v > 1]}")


def check_omissions(observed):
    # Exercise the gate against this run, including historical writer results.
    verify(observed)
    for i, item in enumerate(observed):
        for broken in (observed[:i]+observed[i+1:], [*observed, item]):
            try:
                verify(broken)
            except ValueError:
                continue
            raise RuntimeError(f"Accepted a missing or duplicate result for {item}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    observed = list(results(args.folder))
    check_omissions(observed)
    print(f"Verified {len(observed)} named upgrade results and rejected each omission and duplicate")
