"""FL-19 / U10. Recover paid orders with pending shipments and a reviewed receipt."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import subprocess
import tempfile

from reservations import activity, copy_database, demo, ops, path, request, sql, upgrade, wait

CONTROLS = ('paid', 'reviewed')
CASES = CONTROLS + ('foreign', 'prior', 'changed', 'absent')
REVIEW = 'provider-review-23'


def seed(old, db):
    rows = {}
    with demo(old, db) as port:
        request(port, '/queues/shipping/pause', {})
        for case in CASES:
            upgrade['submit'](port, case, case == 'reviewed')
            if case == 'reviewed':
                uncertain = wait(port, path(case), lambda row:
                                 json.loads(row['envelope']['state_json']).get('unknown_charge_key'))
                charge = activity(uncertain, 'charge_payment')
                assert charge['status'] == 'UnknownOutcome' and charge['attempt'] == 1
                decision = {'idempotency_key':charge['idempotency_key'], 'outcome':{
                    'ConfirmedSucceeded':{'output_json':json.dumps({'payment_id':REVIEW})}}}
                assert request(port, upgrade['RESOLVE'], decision)['status'] == 'Succeeded'
            row = wait(port, path(case), lambda d: d['envelope']['status_tag']=='Shipping')
            ship = activity(row, 'ship_order')
            paid = activity(row, 'charge_payment')
            expected = REVIEW if case == 'reviewed' else 'pay-' + case
            assert (ship['status'], ship['attempt']) == ('Pending', 0)
            assert paid['status']=='Succeeded' and paid['attempt']==1
            assert json.loads(ship['payload_json'])['payment_id'] == expected
            assert json.loads(paid['output_json']) == {'payment_id':expected}
            assert any(a['kind']==('ActivityReconciled' if case=='reviewed' else 'ActivityCompleted')
                       and a['idempotency_key']==paid['idempotency_key'] for a in row['audit_log'])
            rows[case] = row
    return rows


def edit(db, rows):
    # The completed payment evidence in the original copy is retained separately.
    for case in ('foreign', 'changed'):
        where = f"workflow_id='order:{case}'"
        def replacement(raw):
            return json.dumps(dict(json.loads(raw), payment_id='pay-paid'),
                              separators=(',', ':')).replace("'", "''")
        ship = replacement(activity(rows[case], 'ship_order')['payload_json'])
        sql(db, f"UPDATE intents SET payload_json='{ship}' WHERE {where} AND activity_name='ship_order'")
        if case=='foreign':
            result = replacement(activity(rows[case], 'charge_payment')['output_json'])
            state = replacement(rows[case]['envelope']['state_json'])
            sql(db, f"UPDATE intents SET output_json='{result}' WHERE {where} AND activity_name='charge_payment'")
            sql(db, f"UPDATE workflows SET state_json='{state}' WHERE {where}")
    ship = activity(rows['prior'], 'ship_order')
    assert ship['workflow_revision']==3 and '/3/0/' in ship['idempotency_key']
    moved = ship['idempotency_key'].replace('/3/0/', '/2/0/')
    sql(db, f"UPDATE intents SET workflow_revision=workflow_revision-1, idempotency_key='{moved}' "
            "WHERE workflow_id='order:prior' AND activity_name='ship_order'")
    sql(db, "DELETE FROM intents WHERE workflow_id='order:absent' AND activity_name='ship_order'")


def probe(old, candidate, original, db, engine):
    rows = seed(old, original)
    snapshot = ops['snapshot'](original)
    copy_database(original, db)
    edit(db, rows)
    observations = {}
    for first in (True, False, False):
        with demo(candidate, db, upgrade=first) as port:
            if first:
                assert request(port, '/queues/shipping')['paused']
                before = {case: request(port, path(case)) for case in CASES}
                request(port, '/queues/shipping/resume', {})
                for case, row in before.items():
                    if case!='absent' and row['envelope']['definition_version']==1:
                        wait(port, path(case), upgrade['completed'])
            for case in CASES:
                detail = request(port, path(case))
                env = detail['envelope']
                charge = activity(detail, 'charge_payment')
                assert charge['status']=='Succeeded' and charge['attempt']==1
                assert detail['audit_log'][:len(rows[case]['audit_log'])] == rows[case]['audit_log']
                ships = [i for i in detail['intents'] if i['activity_name']=='ship_order']
                used = [json.loads(i['payload_json'])['payment_id'] for i in ships if i['attempt']]
                blocked = [json.loads(a['detail'])['field'] for a in detail['audit_log']
                           if a['event_name']=='legacy_input_blocked']
                if env['definition_version']==0:
                    assert detail['intents']==before[case]['intents'] and env==before[case]['envelope']
                if case in CONTROLS and env['definition_version']==1:
                    assert charge['output_json']==activity(rows[case], 'charge_payment')['output_json']
                    assert activity(detail, 'ship_order')['payload_json']==activity(rows[case], 'ship_order')['payload_json']
                result = dict(case=case, version=env['definition_version'], phase=env['status_tag'],
                              original_receipt=json.loads(activity(rows[case], 'charge_payment')['output_json'])['payment_id'],
                              dispatched=used, attempts=[i['attempt'] for i in ships], review=blocked)
                if first:
                    observations[case]=result
                else:
                    assert observations[case]==result, (observations[case], result)
    assert ops['snapshot'](original)==snapshot
    print(json.dumps(dict(engine=engine, original_unchanged=True, reopens=2, cases=list(observations.values()))),flush=True)
    return observations


def verify(observations):
    assert set(observations)==set(CASES)
    for case, row in observations.items():
        if case in CONTROLS:
            assert row['phase']=='Completed' and row['version']==1 and not row['review'], row
            assert row['attempts']==[1] and row['dispatched']==[row['original_receipt']], row
        else:
            assert row['version']==0 and len(row['review'])==1, row
            assert not row['dispatched'] and not any(row['attempts']), row


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('old',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int)
    args=parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    old, new = args.old.resolve(), args.candidate.resolve()
    assert [subprocess.check_output([p,'--version'],text=True).strip() for p in (old,new)] == ['0.1.0','0.1.1']
    results=[]
    for engine in (['sqlite','pg'] if args.pg_port else ['sqlite']):
        with tempfile.TemporaryDirectory() as folder:
            def database(name):
                return nullcontext(Path(folder)/name) if engine=='sqlite' else ops['postgres'](args.pg_port)
            with database('original') as origin, database('trial') as target:
                if engine=='pg':
                    assert sql(target,'SHOW server_version').startswith('16.')
                results.append(probe(old, new, origin, target, engine))
    for result in results:
        verify(result)
