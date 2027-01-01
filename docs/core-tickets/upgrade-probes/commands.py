"""FL-09, FL-19 and U10. A historical order has one payment instruction at one position."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import tempfile
import time

from reservations import activity, copy_database, demo, ops, path, request, sql, upgrade, wait

CASES = ('control', 'missing', 'duplicate', 'moved', 'wrong-key', 'wrong-revision')
# The historical writer stores unsigned counters as order-preserving signed integers.
COLUMNS = ('idempotency_key workflow_id workflow_revision cmd_index queue priority activity_name '
           'payload_json status attempt retry_attempt lease_owner lease_expires_at_ns next_attempt_at_ns '
           'progress_json output_json error_detail created_at_ns updated_at_ns').split()


def seed(old, db):
    before = {}
    with demo(old, db) as port:
        request(port, '/queues/payments/pause', {})
        for case in CASES:
            upgrade['submit'](port, case, False)
            row = wait(port, path(case), lambda d: any(i['activity_name'] == 'charge_payment' for i in d['intents']))
            payment = activity(row, 'charge_payment')
            assert (payment['status'], payment['attempt']) == ('Pending', 0)
            assert payment['cmd_index'] == 0 and payment['workflow_revision'] == row['envelope']['revision'] == 2
            assert payment['idempotency_key'].endswith('/2/0/14:charge_payment')
            before[case] = payment
    return before


def change(db, case, payment):
    clause = f"workflow_id='order:{case}' AND activity_name='charge_payment'"
    second = payment['idempotency_key'].replace('/2/0/', '/2/1/')
    assert second != payment['idempotency_key'] and "'" not in second
    if case == 'missing':
        sql(db, f'DELETE FROM intents WHERE {clause}')
    elif case == 'duplicate':
        mapping = dict(idempotency_key=f"'{second}'", cmd_index='cmd_index+1')
        fields = ','.join(mapping.get(name, name) for name in COLUMNS)
        sql(db, f"INSERT INTO intents ({','.join(COLUMNS)}) SELECT {fields} FROM intents WHERE {clause}")
    elif case == 'moved':
        sql(db, f"UPDATE intents SET idempotency_key='{second}', cmd_index=cmd_index+1 WHERE {clause}")
    elif case == 'wrong-key':
        sql(db, f"UPDATE intents SET idempotency_key='{second}' WHERE {clause}")
    elif case == 'wrong-revision':
        sql(db, f'UPDATE intents SET workflow_revision=workflow_revision+1 WHERE {clause}')
    else:
        assert case == 'control'


def charges(row):
    return sorted((i for i in row['intents'] if i['activity_name'] == 'charge_payment'),
                  key=lambda i: i['idempotency_key'])


def probe(old, candidate, db, copied, engine):
    before = seed(old, db)
    baseline = ops['snapshot'](db)
    copy_database(db, copied)
    for case in CASES:
        change(copied, case, before[case])
    observed = {}
    for first in (True, False, False):
        with demo(candidate, copied, upgrade=first) as port:
            if first:
                assert request(port, '/queues/payments')['paused']
                initial = {case: request(port, path(case)) for case in CASES}
                for case, row in initial.items():
                    items = charges(row)
                    assert len(items) == {'missing':0,'duplicate':2}.get(case,1)
                    assert all(i['payload_json']==before[case]['payload_json'] and i['attempt']==0 for i in items)
                request(port, '/queues/payments/resume', {})
                wait(port, path('control'), upgrade['completed'])
                until = time.monotonic() + 5
                while time.monotonic() < until:
                    samples = [request(port, path(c)) for c in CASES[1:]]
                    if all(r['envelope']['definition_version']==0 or not charges(r)
                           or (all(i['status']=='Succeeded' for i in charges(r))
                               and upgrade['completed'](r)) for r in samples):
                        break
                    time.sleep(.1)
            for case in CASES:
                row = request(port, path(case))
                env = row['envelope']
                items = charges(row)
                reports = [json.loads(a['detail'])['field'] for a in row['audit_log']
                           if a['event_name']=='legacy_input_blocked']
                paid = [a['idempotency_key'] for a in row['audit_log'] if a['kind']=='ActivityCompleted'
                        and a['idempotency_key'] in {i['idempotency_key'] for i in items}]
                ships = [i['attempt'] for i in row['intents'] if i['activity_name']=='ship_order']
                if case=='control':
                    assert upgrade['completed'](row) and paid==[before[case]['idempotency_key']] and ships==[1]
                if env['definition_version']==0:
                    assert row['intents']==initial[case]['intents'] and env==initial[case]['envelope']
                observation = dict(case=case, version=env['definition_version'], phase=env['status_tag'],
                                   attempts=[i['attempt'] for i in items], statuses=[i['status'] for i in items],
                                   successful_keys=sorted(paid), shipments=ships, review=reports)
                if first:
                    observed[case]=observation
                else:
                    assert observation == observed[case], (observation, observed[case])
    assert ops['snapshot'](db) == baseline
    print(json.dumps(dict(engine=engine, original_unchanged=True, reopens=2, cases=list(observed.values()))), flush=True)
    return observed


def verify(records):
    assert set(records)==set(CASES)
    for case in CASES[1:]:
        row=records[case]
        assert row['version']==0 and len(row['review'])==1, row
        assert not row['successful_keys'] and not row['shipments'] and not any(row['attempts']), row


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('old',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int)
    args=parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    results=[]
    for engine in (['sqlite','pg'] if args.pg_port else ['sqlite']):
        with tempfile.TemporaryDirectory() as folder:
            def database(name):
                return nullcontext(Path(folder)/name) if engine=='sqlite' else ops['postgres'](args.pg_port)
            with database('old') as origin, database('trial') as target:
                if engine=='pg':
                    assert sql(target, 'SHOW server_version').startswith('16.')
                results.append(probe(args.old.resolve(), args.candidate.resolve(), origin, target, engine))
    for record in results:
        verify(record)
