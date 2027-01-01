"""Report queue ages and recovery counts from a v2 journal without changing it."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import time

BIAS = 1 << 63
QUEUE_LIMIT = 1024


def query(at_ns, cutoff_ns):
    if not 0 <= cutoff_ns <= at_ns < 2 * BIAS or type(at_ns) is not int or type(cutoff_ns) is not int:
        raise ValueError("Expected UTC nanosecond timestamps with cutoff <= observation")
    now, boundary = at_ns - BIAS, cutoff_ns - BIAS
    # Flatline orders unsigned timestamps by flipping the sign bit at the SQL boundary.
    # Avoid age arithmetic inside SQL so epoch differences cannot overflow signed storage.
    return f"""
WITH recovered AS (
  SELECT i.queue, COUNT(*) AS recoveries FROM audit_log a
  JOIN intents i ON i.idempotency_key=a.idempotency_key AND i.workflow_id=a.workflow_id
  WHERE a.kind='LeaseRecovered' GROUP BY i.queue
)
SELECT i.queue,
       COUNT(*) AS total,
       COUNT(CASE WHEN status='Pending' THEN 1 END) AS pending,
       COUNT(CASE WHEN status='Pending' AND next_attempt_at_ns <= {now} THEN 1 END) AS due,
       MIN(CASE WHEN status='Pending' THEN created_at_ns END) AS oldest_pending,
       COUNT(CASE WHEN status='InFlight' THEN 1 END) AS active,
       COUNT(CASE WHEN status='InFlight' AND lease_expires_at_ns <= {now} THEN 1 END) AS expired,
       COUNT(CASE WHEN status='UnknownOutcome' THEN 1 END) AS unresolved,
       MIN(CASE WHEN status='UnknownOutcome' THEN updated_at_ns END) AS oldest_unknown,
       COUNT(CASE WHEN status='DeadLetter' THEN 1 END) AS dead,
       COUNT(CASE WHEN status IN ('Failed','Succeeded') AND updated_at_ns < {boundary} THEN 1 END) AS older,
       COUNT(CASE WHEN status IN ('Failed','Succeeded') AND updated_at_ns >= {boundary} THEN 1 END) AS recent,
       COALESCE(MAX(r.recoveries),0) AS lease_recoveries
FROM intents i LEFT JOIN recovered r ON r.queue=i.queue
GROUP BY i.queue ORDER BY i.queue LIMIT {QUEUE_LIMIT+1}"""


def finish(rows, at_ns, cutoff_ns):
    if len(rows) > QUEUE_LIMIT:
        raise ValueError("Queue limit exceeded. No partial snapshot returned.")
    for row in rows:
        if row["total"] != sum(row[k] for k in ("pending", "active", "unresolved", "dead", "older", "recent")):
            raise ValueError("Unclassified work in journal")
        for field in ("oldest_pending", "oldest_unknown"):
            raw = row.pop(field)
            stamp = None if raw is None else raw + BIAS
            row[field + "_at_ns"] = stamp
            row[field + "_age_ns"] = None if stamp is None else max(0, at_ns - stamp)
    return dict(at_ns=at_ns, cutoff_ns=cutoff_ns, queues=rows)


def sqlite_report(path, at_ns, cutoff_ns):
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        if [r[0] for r in db.execute("SELECT value FROM schema_meta WHERE key='schema_version'")] != ["2"]:
            raise ValueError("Requires a schema 2 journal")
        rows = [dict(row) for row in db.execute(query(at_ns, cutoff_ns))]
    return finish(rows, at_ns, cutoff_ns)


def postgres_sql(at_ns, cutoff_ns):
    return f"""BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT json_build_object('schema',(SELECT value FROM schema_meta WHERE key='schema_version'),
                         'queues',COALESCE(json_agg(report),'[]')) FROM ({query(at_ns, cutoff_ns)}) report;
COMMIT;"""


def postgres_report(psql, at_ns, cutoff_ns):
    result = json.loads(psql(postgres_sql(at_ns, cutoff_ns)))
    if result["schema"] != "2":
        raise ValueError("Requires a schema 2 journal")
    return finish(result["queues"], at_ns, cutoff_ns)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--sqlite", type=Path)
    source.add_argument("--postgres-sql", action="store_true", help="Print the read-only query for PostgreSQL")
    parser.add_argument("--at-ns", type=int, default=time.time_ns())
    parser.add_argument("--cutoff-ns", type=int, required=True)
    args = parser.parse_args()
    if args.sqlite:
        print(json.dumps(sqlite_report(args.sqlite, args.at_ns, args.cutoff_ns)))
    else:
        print(postgres_sql(args.at_ns, args.cutoff_ns))

