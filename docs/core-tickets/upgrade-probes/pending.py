"""U03/U10. Upgrade a real never-claimed synthetic charge. No external payment service."""
import argparse, json, runpy, tempfile, time
from contextlib import nullcontext
from pathlib import Path

def charge(d):
    [c]=[v for v in d['intents'] if v['activity_name']=='charge_payment']
    return c

def probe(writer,candidate,port):
    ops=runpy.run_path('scripts/definition-protocol.py')
    request,demo,wait=ops['request'],ops['demo'],ops['wait_for']
    order='/workflows/order%3Aheld'
    for engine in ('sqlite','pg'):
        for case in ('control','wrong_type','order_id','amount_cents','missing_reserve_receipt'):
            with tempfile.TemporaryDirectory() as tmp:
                handle=nullcontext(Path(tmp)/'db') if engine=='sqlite' else ops['postgres'](port)
                with handle as db:
                    with demo(writer,db) as p:
                        request(p,'/queues/payments/pause',{})
                        ops['upgrade']['submit'](p,'held',False)
                        old=wait(p,order,lambda d:any(i['activity_name']=='charge_payment' for i in d['intents']))
                        c=charge(old)
                        assert (c['attempt'],c['status'])==(0,'Pending')
                        assert any(a['kind']=='ActivityCompleted' for a in old['audit_log'])
                        payload=json.loads(c['payload_json'])
                        assert payload['order_id']=='held' and payload['amount_cents']==12900
                    what="workflow_id='order:held' AND activity_name='charge_payment'"
                    if case=='missing_reserve_receipt':
                        ops['sql'](db,"DELETE FROM audit_log WHERE workflow_id='order:held' AND kind='ActivityCompleted'")
                    elif case!='control':
                        if case=='order_id':
                            payload['order_id']='unrelated'
                        else:
                            payload['amount_cents']=12901 if case=='amount_cents' else 'bad'
                        ops['sql'](db,"UPDATE intents SET payload_json='"+json.dumps(payload).replace("'","''")+"' WHERE "+what)
                    records=[]
                    for first in (True,False,False):
                        with demo(candidate,db,upgrade=first) as p:
                            if first:
                                before=request(p,order)
                                assert (charge(before)['attempt'],charge(before)['status'])==(0,'Pending')
                                assert request(p,'/queues/payments')['paused']
                                request(p,'/queues/payments/resume',{})
                                if before['envelope']['definition_version']==1:
                                    wait(p,order,ops['upgrade']['completed'])
                                else:
                                    time.sleep(.6)
                            d=request(p,order)
                            item=charge(d)
                            assert item['idempotency_key']==c['idempotency_key'] and json.loads(item['payload_json'])==payload
                            state=json.loads(d['envelope']['state_json'])
                            assert state['order_id']=='held' and state['amount_cents']==12900
                            records.append(dict(version=d['envelope']['definition_version'],phase=d['envelope']['status_tag'],
                                          attempt=item['attempt'],status=item['status'],payment=state['payment_id'],
                                          blocked=sum(a['event_name']=='legacy_input_blocked' for a in d['audit_log'])))
                    print(json.dumps(dict(engine=engine,case=case,records=records)),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('writer',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int,required=True)
    args=parser.parse_args()
    probe(args.writer.resolve(),args.candidate.resolve(),args.pg_port)

