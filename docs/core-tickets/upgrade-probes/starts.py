"""C002 and U08. Commit observed, response never read, or first intent interrupted."""
import argparse, json, runpy, tempfile
from contextlib import nullcontext
from http.client import HTTPConnection
from pathlib import Path

ORDER=dict(order_id='first', customer_id='trial', amount_cents=12900, simulate_crash_on_charge=False)
PATH='/workflows/order%3Afirst'

def post(p,amount,read=True):
    http=HTTPConnection('127.0.0.1',p,timeout=5)
    try:
        http.request('POST','/orders',json.dumps(dict(ORDER,amount_cents=amount)),{'Content-Type':'application/json'})
        if read:
            response=http.getresponse()
            body=response.read()
            return response.status, json.loads(body) if response.status==201 else {}
        return http
    finally:
        if read:
            http.close()

def probe(writer,candidate,port):
    ops=runpy.run_path('scripts/definition-protocol.py')
    request,demo,sql=ops['request'],ops['demo'],ops['sql']
    for engine in ('sqlite','pg'):
        for case in ('lost_reply','legacy_partial','current_rollback'):
            with tempfile.TemporaryDirectory() as tmp:
                handle=nullcontext(Path(tmp)/'db') if engine=='sqlite' else ops['postgres'](port)
                with handle as db:
                    binary=writer if case=='legacy_partial' else candidate
                    with demo(binary,db) as p:
                        request(p,'/queues/inventory/pause',{})
                    if case!='lost_reply':
                        if engine=='sqlite':
                            sql(db,"CREATE TRIGGER stop_order BEFORE INSERT ON intents BEGIN SELECT RAISE(ABORT,'first intent interrupted'); END")
                        else:
                            sql(db,"CREATE FUNCTION stop_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'first intent interrupted'; END $$; CREATE TRIGGER stop_order BEFORE INSERT ON intents FOR EACH ROW EXECUTE FUNCTION stop_order()")
                    with demo(binary,db) as p:
                        if case=='lost_reply':
                            unread=post(p,12900,False)
                            # A different connection observes the durable decision before the process is stopped.
                            from time import monotonic,sleep
                            deadline=monotonic()+5
                            while True:
                                count=sql(db,"SELECT count(*) FROM intents WHERE workflow_id='order:first'")
                                if count==[(1,)] or count=='1\n':
                                    break
                                assert monotonic()<deadline
                                sleep(.02)
                            initial='unread'
                        else:
                            initial,_=post(p,12900)
                            assert initial>=400
                    if case=='lost_reply':
                        unread.close()
                    else:
                        sql(db,'DROP TRIGGER stop_order' if engine=='sqlite' else 'DROP TRIGGER stop_order ON intents; DROP FUNCTION stop_order()')
                    counts=[]
                    for table in ('workflows','audit_log','intents','signals','timers'):
                        raw=sql(db,"SELECT count(*) FROM "+table+" WHERE workflow_id='order:first'")
                        counts.append(int(raw if isinstance(raw,str) else raw[0][0]))
                    attempts=[]
                    for first in (True,False,False):
                        with demo(candidate,db,upgrade=first and case=='legacy_partial') as p:
                            same,body=post(p,12900)
                            changed,_=post(p,12901)
                            d=request(p,PATH)
                            env=d['envelope']
                            attempts.append(dict(same=same,deduplicated=body.get('deduplicated'),changed=changed,
                                                 revision=env['revision'],version=env['definition_version'],
                                                 audit=len(d['audit_log']),intents=len(d['intents'])))
                            if d['intents']:
                                [item]=d['intents']
                                assert item['attempt']==0 and item['status']=='Pending'
                                assert json.loads(item['payload_json'])['amount_cents']==12900
                    print(json.dumps(dict(engine=engine,case=case,initial=initial,counts=counts,attempts=attempts)),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('writer',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int,required=True)
    args=parser.parse_args()
    probe(args.writer.resolve(),args.candidate.resolve(),args.pg_port)

