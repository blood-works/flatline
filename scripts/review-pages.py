"""FL-08. Verify operator listing over the actual HTTP response and display limits."""
import argparse
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

protocol = runpy.run_path(str(Path(__file__).with_name("definition-protocol.py")))
demo, postgres = protocol["demo"], protocol["postgres"]
sql, snapshot, request = protocol["sql"], protocol["snapshot"], protocol["request"]
ZERO = -(1 << 63)


def seed(db):
    # Read-only fixture. Use synthetic rows with tied update times and two
    # earlier distractions so filtering after LIMIT loses real payment rows.
    number = "printf('%04d', i)" if isinstance(db, Path) else "lpad(i::text,4,'0')"
    rows = f"""WITH RECURSIVE positions(i) AS (
        SELECT 0 UNION ALL SELECT i+1 FROM positions WHERE i<1002
    ), review AS (SELECT i, 'review-' || {number} AS id FROM positions)"""
    sql(db, rows + f""" INSERT INTO workflows
        (workflow_id,workflow_type,schema_version,revision,state_json,created_at_ns,updated_at_ns,definition_version)
        SELECT id,'inspection',1,{ZERO+1},'{{}}',{ZERO+1},{ZERO+2},1 FROM review""")
    sql(db, rows + f""" INSERT INTO intents
        (workflow_id,idempotency_key,workflow_revision,cmd_index,queue,activity_name,payload_json,
         status,attempt,retry_attempt,lease_expires_at_ns,next_attempt_at_ns,created_at_ns,updated_at_ns)
        SELECT id,'11:' || id || '/1/0/6:charge',{ZERO+1},{ZERO},
               CASE WHEN i=0 THEN 'other' ELSE 'payments' END,'charge','{{}}',
               CASE WHEN i=1 THEN 'DeadLetter' ELSE 'UnknownOutcome' END,
               {ZERO+1},{ZERO},{ZERO},{ZERO},{ZERO+1},{ZERO+2} FROM review""")


def exercise(candidate, db):
    with demo(candidate, db):
        pass
    seed(db)
    before = snapshot(db)
    expected = [f'review-{i:04d}' for i in range(2, 1003)]
    endpoint = '/intents/unknown-outcomes?'
    cursor = None
    for opening in range(3):
        with demo(candidate, db) as port:
            first = request(port, endpoint + 'queue=payments&limit=1000')
            assert first['truncated'] and first['next_cursor']
            if cursor is None:
                cursor = first['next_cursor']
            assert first['next_cursor'] == cursor
            last = request(port, endpoint + urlencode(dict(queue='payments', limit=1000, cursor=cursor)))
            assert not last['truncated'] and last['next_cursor'] is None
            assert len(first['items']) == 1000 and len(last['items']) == 1
            found = first['items'] + last['items']
            assert [i['workflow_id'] for i in found] == expected
            assert all(i['attempt'] == 1 and i['status'] == 'UnknownOutcome' and i['queue'] == 'payments'
                       and i['idempotency_key'] == f"11:{i['workflow_id']}/1/0/6:charge" for i in found)
            for index in (0, 100, 999, 1000):
                direct = request(port, '/workflows/' + expected[index])
                assert direct['intents'] == [found[index]]
                scoped = request(port, endpoint + urlencode(dict(workflow_id=expected[index], limit=1)))
                assert scoped['items'] == direct['intents'] and not scoped['truncated']
            for query in (dict(queue='other', cursor=cursor), dict(queue='payments', limit=1001)):
                request(port, endpoint + urlencode(query), expected=400)
        assert snapshot(db) == before, opening


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--pg-port', type=int, required=True)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    with TemporaryDirectory() as folder:
        exercise(args.candidate.resolve(), Path(folder) / 'review.db')
        print('PASS SQLite 1001 parked payments and two reopens', flush=True)
    with postgres(args.pg_port) as url:
        exercise(args.candidate.resolve(), url)
        print('PASS PostgreSQL 1001 parked payments and two reopens', flush=True)
