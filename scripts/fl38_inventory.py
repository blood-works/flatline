"""FL-38 offline evidence checks. Use fixed backups and a synthetic SQLite journal."""
from contextlib import closing
from dataclasses import dataclass, fields
from hashlib import sha256
import sqlite3

from journal_health import BIAS

ACTIVE = dict(schema_version="2", reader_version="2", writer_version="2",
              active_protocol="2", migration_state="active")


@dataclass(frozen=True)
class Summary:
    handler: tuple  # workflow type, definition version within this fixture
    phase: str
    claims: tuple  # kind, workflow, key, owner, attempt or generation
    retained: tuple  # source, workflow, revision, closure and unresolved work


def backup_digest(path):
    """Record the fixed SQLite image at backup creation, before the drain report."""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        return sha256(db.serialize()).hexdigest()


def _read(path, label, handler, expected):
    """Read ALL rows in one snapshot. Expiry alone never removes a claim."""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        if dict(db.execute("SELECT key,value FROM schema_meta")) != ACTIVE:
            raise ValueError(f"{label}: unsupported journal")
        if label != "current" and sha256(db.serialize()).hexdigest() != expected:
            raise ValueError(f"{label}: restore image changed")
        workflows = {}
        for wid, kind, version, revision, closure in db.execute(
                "SELECT workflow_id,workflow_type,definition_version,revision,closure FROM workflows"):
            if (not wid or not kind or closure not in ("Open", "Completed", "Cancelled")
                    or type(version) is not int or not 0 < version < 2**32):
                raise ValueError(f"{label}: ambiguous workflow {wid}")
            workflows[wid] = ((kind, version), revision + BIAS, closure, [])

        claims = []
        for kind, query, terminal, outstanding in (
            ("intent", "SELECT workflow_id,idempotency_key,status,lease_owner,attempt FROM intents",
             ("Succeeded", "Failed"), ("Pending", "InFlight", "UnknownOutcome", "DeadLetter")),
            ("signal", "SELECT workflow_id,signal_id,status,lease_owner,claim_generation FROM signals",
             ("Processed",), ("Pending", "InFlight", "Parked")),
            ("timer", "SELECT workflow_id,timer_id,status,'',fire_at_ns FROM timers",
             ("Cancelled", "Fired"), ("Scheduled",)),
            ("barrier", f"""SELECT parent_workflow_id,barrier_id,
                CASE WHEN completed=1 AND dead_lettered={-BIAS} THEN 'Complete' ELSE 'Review' END,
                '',revision FROM barriers""", ("Complete",), ("Review",)),
        ):
            for wid, key, state, owner, generation in db.execute(query):
                if wid not in workflows or state not in terminal + outstanding:
                    raise ValueError(f"{label}: unclassified {kind} {key}")
                if bool(owner) != (state == "InFlight"):
                    raise ValueError(f"{label}: inconsistent lease {key}")
                binding, _, _, work = workflows[wid]
                if binding == handler and state in outstanding:
                    work.append((kind, key, state, generation + BIAS))
                    if owner and label == "current":
                        claims.append((kind, wid, key, owner, generation + BIAS))

        retained = [(label, wid, rev, closure, tuple(sorted(work)))
                    for wid, (binding, rev, closure, work) in workflows.items()
                    if binding == handler and (closure == "Open" or work)]
        return claims, retained


def inventory(current, backups, handler, *, manifest):
    """Match the presented copies to the separately recorded restore set."""
    if (type(handler) is not tuple or len(handler) != 2 or type(handler[0]) is not str
            or not handler[0].strip() or type(handler[1]) is not int or not 0 < handler[1] < 2**32):
        raise ValueError("expected a bound definition")
    if backups.keys() != manifest.keys():
        raise ValueError(f"restore set differs: expected {sorted(manifest)}, found {sorted(backups)}")
    claims, retained = _read(current, "current", handler, None)
    for label, path in backups.items():
        if not label or label == "current" or path.samefile(current):
            raise ValueError("expected a distinct backup")
        _, older = _read(path, label, handler, manifest[label])
        retained.extend(older)
    return Summary(handler, "draining" if claims else "drained",
                   tuple(sorted(claims)), tuple(sorted(retained)))


def discrepancies(reported, actual):
    if reported is None:
        return ("missing summary",)
    return tuple(f.name for f in fields(Summary)
                 if getattr(reported, f.name) != getattr(actual, f.name))


def check_retirement(reported, current, backups, handler, *, manifest):
    """A diagnostic for the named copies only. Never change a handler or a journal."""
    actual = inventory(current, backups, handler, manifest=manifest)
    mismatch = discrepancies(reported, actual)
    if mismatch or actual.claims or actual.retained:
        raise ValueError(f"keep handler: discrepancies={mismatch}, inventory={actual}")
