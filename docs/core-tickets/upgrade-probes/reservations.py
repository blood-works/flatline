"""C054, U10 and U11. Compare a legacy reservation with a second order after upgrade."""
import argparse
from contextlib import closing, nullcontext
import json
from pathlib import Path
import runpy
import sqlite3
import subprocess
import tempfile

ops = runpy.run_path('scripts/definition-protocol.py')
request, demo, wait = ops['request'], ops['demo'], ops['wait_for']
sql, upgrade = ops['sql'], ops['upgrade']
CASES = ('donor', 'intact', 'payload', 'snapshot', 'result', 'missing', 'unreadable', 'future')


def copy_database(db, target):
    if isinstance(db, Path):
        with closing(sqlite3.connect(db)) as original, closing(sqlite3.connect(target)) as other:
            original.backup(other)
    else:
        raw = subprocess.check_output(['pg_dump', *ops['pg_args'](db)])
        raw = raw.replace(b'\nSET transaction_timeout = 0;\n', b'\n', 1)
        subprocess.run(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', *ops['pg_args'](target)],
                       input=raw, stdout=subprocess.DEVNULL, check=True)
    assert ops['snapshot'](db) == ops['snapshot'](target)


def path(case):
    return '/workflows/order%3A' + case


def activity(detail, name):
    [row] = [i for i in detail['intents'] if i['activity_name'] == name]
    return row


def seed(old, db):
    originals = {}
    # Synthetic provider for cli-v0.1.0 assigns res-<order_id>. Keep the expected
    # association outside the database and cross-check the unmodified writer.
    receipts = {case: 'res-' + case for case in CASES}
    with demo(old, db) as port:
        request(port, '/queues/payments/pause', {})
        for case in CASES:
            upgrade['submit'](port, case, False)
            row = wait(port, path(case), lambda d: any(i['activity_name'] == 'charge_payment'
                                                      for i in d['intents']))
            reservation = activity(row, 'reserve_inventory')
            charge = activity(row, 'charge_payment')
            assert reservation['status'] == 'Succeeded' and reservation['attempt'] == 1
            assert (charge['status'], charge['attempt']) == ('Pending', 0)
            assert json.loads(reservation['output_json']) == dict(reservation_id=receipts[case])
            assert json.loads(charge['payload_json'])['reservation_id'] == receipts[case]
            assert json.loads(row['envelope']['state_json'])['reservation_id'] == receipts[case]
            originals[case] = row
    return originals, receipts


def changed(raw, reservation):
    value = json.loads(raw)
    value['reservation_id'] = reservation
    return json.dumps(value, separators=(',', ':')).replace("'", "''")


def prepare(db, rows, donor):
    for case in ('payload', 'snapshot', 'result'):
        where = f"workflow_id='order:{case}'"
        payload = changed(activity(rows[case], 'charge_payment')['payload_json'], donor)
        sql(db, f"UPDATE intents SET payload_json='{payload}' WHERE {where} AND activity_name='charge_payment'")
        if case in ('snapshot', 'result'):
            state = changed(rows[case]['envelope']['state_json'], donor)
            sql(db, f"UPDATE workflows SET state_json='{state}' WHERE {where}")
        if case == 'result':
            receipt = changed(activity(rows[case], 'reserve_inventory')['output_json'], donor)
            sql(db, f"UPDATE intents SET output_json='{receipt}' WHERE {where} AND activity_name='reserve_inventory'")
    sql(db, "DELETE FROM intents WHERE workflow_id='order:missing' AND activity_name='charge_payment'")
    sql(db, "UPDATE workflows SET state_json='{' WHERE workflow_id='order:unreadable'")
    sql(db, "UPDATE workflows SET schema_version=schema_version+1 WHERE workflow_id='order:future'")


def probe(old, candidate, original, db, backend):
    rows, receipts = seed(old, original)
    preserved = ops['snapshot'](original)
    copy_database(original, db)
    prepare(db, rows, receipts['donor'])
    records = {}
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as p:
            if first:
                assert request(p, '/queues/payments')['paused']
                initial = {case: request(p, path(case)) for case in CASES}
                for case in CASES:
                    items = [i for i in initial[case]['intents'] if i['activity_name'] == 'charge_payment']
                    assert len(items) == int(case != 'missing')
                    if items:
                        assert (items[0]['status'], items[0]['attempt']) == ('Pending', 0)
                request(p, '/queues/payments/resume', {})
                for case in CASES:
                    if case != 'missing' and initial[case]['envelope']['definition_version'] == 1:
                        wait(p, path(case), upgrade['completed'])
            for case in CASES:
                detail = request(p, path(case))
                env = detail['envelope']
                entries = [a for a in detail['audit_log'] if a['event_name'] == 'legacy_input_blocked']
                shipments = [json.loads(i['payload_json'])['reservation_id'] for i in detail['intents']
                             if i['activity_name'] == 'ship_order']
                if case == 'unreadable':
                    assert env['state_json'] == '{'
                if case == 'future':
                    assert env['schema_version'] == 2
                assert detail['audit_log'][:len(rows[case]['audit_log'])] == rows[case]['audit_log']
                charges = [i for i in detail['intents'] if i['activity_name']=='charge_payment']
                attempts = [i['attempt'] for i in charges]
                if case in ('donor', 'intact'):
                    assert env['status_tag'] == 'Completed' and shipments == [receipts[case]]
                    assert attempts == [1] and not entries
                    assert charges[0]['payload_json'] == activity(rows[case], 'charge_payment')['payload_json']
                if env['definition_version'] == 0:
                    assert env['state_json'] == initial[case]['envelope']['state_json']
                    assert detail['intents'] == initial[case]['intents']
                    assert not shipments and len(entries) == 1
                summary = dict(case=case, definition=env['definition_version'], phase=env['status_tag'],
                               attempts=attempts, expected_reservation=receipts[case], shipments=shipments,
                               diagnostics=[json.loads(a['detail'])['field'] for a in entries])
                if first:
                    records[case] = summary
                else:
                    assert summary == records[case], (summary, records[case])
    assert preserved == ops['snapshot'](original)
    print(json.dumps(dict(backend=backend, original_unchanged=True, reopens=2,
                          cases=list(records.values()))), flush=True)
    return records


def verify(records):
    assert set(records) == set(CASES)
    for case in CASES[2:]:
        record = records[case]
        assert record['definition'] == 0 and len(record['diagnostics']) == 1, record
        assert record['attempts'] == ([] if case == 'missing' else [0]) and not record['shipments'], record


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('old', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--pg-port', type=int)
    parser.add_argument('--observe', action='store_true', help='Report unbound and accepted cases before repair')
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    before, after = args.old.resolve(), args.candidate.resolve()
    assert [subprocess.check_output([p, '--version'], text=True).strip() for p in (before, after)] == ['0.1.0','0.1.1']
    results = []
    for backend in (['sqlite','pg'] if args.pg_port else ['sqlite']):
        with tempfile.TemporaryDirectory() as folder:
            def database(name):
                return nullcontext(Path(folder)/name) if backend == 'sqlite' else ops['postgres'](args.pg_port)
            with database('baseline') as original, database('copy') as db:
                if backend == 'pg':
                    assert sql(db, 'SHOW server_version').startswith('16.')
                results.append(probe(before, after, original, db, backend))
    if not args.observe:
        for records in results:
            verify(records)
