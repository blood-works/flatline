"""FL-17/19/20. Exercise historical order compatibility in synthetic local journals."""
import argparse, json, runpy, tempfile
from contextlib import nullcontext
from pathlib import Path

def literal(value):
    return "'"+json.dumps(value,separators=(',',':')).replace("'","''")+"'"

def probe(root, writer, candidate, port):
    ops=runpy.run_path(str(root/'scripts/definition-protocol.py'))
    sql, demo, request=ops['sql'],ops['demo'],ops['request']
    parked, normal=ops['parked'],ops['complete']
    for engine in ('sqlite','pg'):
        for case in ('control','wrong_type','amount_cents','order_id','customer_id','reservation_id',
                     'foreign_unknown_key','missing_charge_audit','stale_receipt'):
            with tempfile.TemporaryDirectory() as tmp:
                handle=nullcontext(Path(tmp)/'db') if engine=='sqlite' else ops['postgres'](port)
                with handle as db:
                    with demo(writer,db,seed=True) as p:
                        control=ops['wait_for'](p,normal,ops['upgrade']['completed'])
                        original=ops['wait_for'](p,parked,lambda d:json.loads(d['envelope']['state_json']).get('unknown_charge_key'))
                        [charge]=request(p,'/intents/unknown-outcomes')
                        assert charge['activity_name']=='charge_payment' and charge['attempt']==1
                    state=json.loads(original['envelope']['state_json'])
                    payload=json.loads(charge['payload_json'])
                    assert all(payload[k]==state[k] for k in ('order_id','amount_cents','customer_id','reservation_id'))
                    assert state['unknown_charge_key']==charge['idempotency_key']
                    [other]=[x for x in control['intents'] if x['activity_name']=='charge_payment']
                    wf="workflow_id='order:demo-crash-1'"
                    what=wf+" AND activity_name='charge_payment'"
                    if case=='foreign_unknown_key':
                        state['unknown_charge_key']=other['idempotency_key']
                        sql(db,'UPDATE workflows SET state_json='+literal(state)+' WHERE '+wf)
                    elif case=='missing_charge_audit':
                        sql(db,"DELETE FROM audit_log WHERE "+wf+" AND idempotency_key=(SELECT idempotency_key FROM intents WHERE "+what+")")
                    elif case=='stale_receipt':
                        sql(db,'UPDATE intents SET output_json='+literal({'payment_id':'other-receipt'})+" WHERE "+what)
                    elif case!='control':
                        if case=='wrong_type':
                            payload['amount_cents']='bad'
                        elif case=='amount_cents':
                            payload[case]+=1
                        else:
                            payload[case]='different-'+payload[case]
                        sql(db,'UPDATE intents SET payload_json='+literal(payload)+' WHERE '+what)
                    versions,blocked,control_versions,attempts=[],[],[],[]
                    for first in (True,False,False):
                        with demo(candidate,db,upgrade=first) as p:
                            detail=request(p,parked)
                            good=request(p,normal)
                            versions.append(detail['envelope']['definition_version'])
                            control_versions.append(good['envelope']['definition_version'])
                            blocked.append(sum(a['event_name']=='legacy_input_blocked' for a in detail['audit_log']))
                            [payment]=[v for v in detail['intents'] if v['activity_name']=='charge_payment']
                            attempts.append([payment['attempt'],payment['status']])
                            assert json.loads(payment['payload_json'])==payload
                            assert json.loads(detail['envelope']['state_json'])==state
                            if case=='missing_charge_audit':
                                assert not any(a['idempotency_key']==charge['idempotency_key'] for a in detail['audit_log'])
                            if case=='stale_receipt':
                                assert json.loads(payment['output_json'])=={'payment_id':'other-receipt'}
                    print(json.dumps(dict(engine=engine,case=case,versions=versions,blocked=blocked,
                                          unaffected=control_versions,charge=attempts)),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('writer',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int,required=True)
    args=parser.parse_args()
    probe(Path.cwd(),args.writer.resolve(),args.candidate.resolve(),args.pg_port)

