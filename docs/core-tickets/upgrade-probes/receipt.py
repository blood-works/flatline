"""FL-04/U05/U10. Stop the synthetic demo after a durable charge, before delivery."""
import argparse, json, runpy, tempfile, time
from contextlib import nullcontext
from pathlib import Path

def verify_records(case, records):
    assert len(records)==3 and records[0]==records[1]==records[2], (case, records)
    row=records[0]
    assert row['version']==1 and row['blocked']==0
    if case=='control':
        assert row['phase']=='Completed' and row['payment']=='pay-receipt'
        assert row['shipments']==['pay-receipt'] and row['delivery']=='Processed' and row['parked']==0
    else:
        assert case in ('different_result','missing_result','same_value')
        assert row['phase']=='Charging' and not row['payment'] and not row['shipments']
        assert row['delivery']=='Parked' and row['parked']==1


def probe(writer,candidate,port,verify=False):
    ops=runpy.run_path('scripts/definition-protocol.py')
    sql,demo,request=ops['sql'],ops['demo'],ops['request']
    path='/workflows/order%3Areceipt'
    def cell(db,q):
        raw=sql(db,q)
        if isinstance(raw,str):
            return raw.strip()
        assert len(raw)==1
        return raw[0][0]
    for engine in ('sqlite','pg'):
        for case in ('control','different_result','missing_result') + (('same_value',) if verify else ()):
            with tempfile.TemporaryDirectory() as tmp:
                handle=nullcontext(Path(tmp)/'db') if engine=='sqlite' else ops['postgres'](port)
                with handle as db:
                    with demo(writer,db) as p:
                        pass
                    if engine=='sqlite':
                        sql(db,"CREATE TRIGGER wait_charge BEFORE UPDATE ON signals WHEN OLD.payload_json LIKE '%charge_payment%' BEGIN SELECT RAISE(ABORT,'hold charge delivery'); END")
                    else:
                        sql(db,"CREATE FUNCTION wait_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hold charge delivery'; END $$; CREATE TRIGGER wait_charge BEFORE UPDATE ON signals FOR EACH ROW WHEN (OLD.payload_json LIKE '%charge_payment%') EXECUTE FUNCTION wait_charge()")
                    with demo(writer,db) as p:
                        ops['upgrade']['submit'](p,'receipt',False)
                        old=ops['wait_for'](p,path,lambda d:any(i['activity_name']=='charge_payment' and i['status']=='Succeeded' for i in d['intents']))
                        assert old['envelope']['status_tag']=='Charging'
                        [intent]=[x for x in old['intents'] if x['activity_name']=='charge_payment']
                        assert json.loads(intent['output_json'])=={'payment_id':'pay-receipt'}
                    sql(db,'DROP TRIGGER wait_charge' if engine=='sqlite' else 'DROP TRIGGER wait_charge ON signals; DROP FUNCTION wait_charge()')
                    where="workflow_id='order:receipt' AND payload_json LIKE '%charge_payment%'"
                    assert cell(db,'SELECT status FROM signals WHERE '+where)=='Pending'
                    signal=json.loads(cell(db,'SELECT payload_json FROM signals WHERE '+where))
                    assert signal['idempotency_key']==intent['idempotency_key'] and signal['output_json']==intent['output_json']
                    if case!='control':
                        signal['output_json']='{}' if case=='missing_result' else '{"payment_id":"different-receipt"}'
                        if case=='same_value':
                            signal['output_json']='{ "payment_id" : "pay-receipt" }'
                            assert signal['output_json']!=intent['output_json']
                            assert json.loads(signal['output_json'])==json.loads(intent['output_json'])
                        sql(db,"UPDATE signals SET payload_json='"+json.dumps(signal,separators=(',',':')).replace("'","''")+"' WHERE "+where)
                    records=[]
                    for first in (True,False,False):
                        with demo(candidate,db,upgrade=first) as p:
                            deadline=time.monotonic()+(15 if verify else (2 if first else .3))
                            while True:
                                d=request(p,path)
                                env=d['envelope']
                                parked=[a for a in d['audit_log'] if a['kind']=='SignalParked']
                                if (verify and parked) or env['definition_version']==0 or env['status_tag']=='Completed' or time.monotonic()>=deadline:
                                    break
                                time.sleep(.08)
                            [saved]=[i for i in d['intents'] if i['activity_name']=='charge_payment']
                            assert saved['output_json']==intent['output_json'] and saved['attempt']==1
                            shipments=[json.loads(i['payload_json'])['payment_id'] for i in d['intents'] if i['activity_name']=='ship_order']
                            records.append(dict(version=env['definition_version'],phase=env['status_tag'],
                                payment=json.loads(env['state_json'])['payment_id'],shipments=shipments,
                                delivery=cell(db,'SELECT status FROM signals WHERE '+where),
                                blocked=sum(a['event_name']=='legacy_input_blocked' for a in d['audit_log'])))
                            if verify:
                                row=records[-1]
                                row['parked']=len(parked)
                                assert row['version']==1 and saved['idempotency_key']==intent['idempotency_key']
                                if case!='control':
                                    assert len(parked)==1, (case, row)
                                    detail=json.loads(parked[0]['detail'])
                                    assert detail['expected_attempt']==1
                                    assert detail['signal_id']==cell(db,'SELECT signal_id FROM signals WHERE '+where)
                    if verify:
                        verify_records(case, records)
                    print(json.dumps(dict(engine=engine,case=case,records=records)),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('writer',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int,required=True)
    parser.add_argument('--verify',action='store_true',help='Require the exact stored payment result, including JSON formatting')
    args=parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    probe(args.writer.resolve(),args.candidate.resolve(),args.pg_port,args.verify)

