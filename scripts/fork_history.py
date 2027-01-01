"""Fork the same v1 backup before dispatch. Continue one branch on each writer."""
from contextlib import ExitStack
import copy
import hashlib
import json
from pathlib import Path
import tempfile

from fault_operations import Gateway, commit, restore, snapshot
from fault_transactions import CHARGE, Expected, TICK, Trial, unpack
from operations import postgres, require
from trial_history import canonical, mismatch

STEPS = 'timers catchup take-charge paid partial duplicate conflict take-ship dead complete'.split()


def tick_ns(step):
    if step in ('timers','catchup'):
        return 3*TICK
    if step in ('partial','duplicate','conflict','complete','converge'):
        return 5
    if step in ('schedule','migrate','upgrade'):
        return None  # No logical clock is supplied to these operations.
    if step == 'resend':
        return 0
    if step in 'create send claim advance take-charge take-ship paid dead sent stale ack replay'.split():
        return 1
    raise ValueError(f'no fixture clock for {step}')


def project(rows, upgraded, clocks, pg):
    """Check the explicit v2 migration delta before comparing all common fields."""
    wf, = unpack(rows['workflows'])
    audit = sorted(unpack(rows['audit_log']), key=lambda row:row['seq'])
    if upgraded:
        require(wf.pop('definition_version') == 1 and wf.pop('closure') == 'Open' and
                wf.pop('request_identity') == '', 'invalid historical binding')
        note = audit.pop(2)
        detail = json.loads(note['detail'])
        require(note['kind']=='DefinitionMigrated' and note['revision']==wf['revision']==2 and
                (detail['operator'],detail['evidence_ref'],detail['target_definition'])==
                ('fixture','fault-v1',1), 'migration authority')
        require(wf['updated_at_ns']==note['at_ns']>0,'migration clock')
        require(clocks.setdefault('migration',note['at_ns'])==note['at_ns'],'changed migration')
        wf.update(revision=1,updated_at_ns=0)
        for row in audit[2:]:
            row['seq'] -= 1
            if row['kind'] in ('TimerFired','BarrierCompleted'):
                require(row['revision']==2,'wrong parent revision')
                row['revision'] = 1

    intents = sorted(unpack(rows['intents']),key=lambda x:x['cmd_index'])
    for item in intents:
        if upgraded:
            require(item.pop('retry_profile_json')=='','unexpected retry profile')
        key = item['idempotency_key']
        if item['status']=='InFlight':
            expiry = item.pop('lease_expires_at_ns')
            start = item.pop('updated_at_ns')
            require((start > 1 if upgraded else start == 1), 'wrong clock source')
            require(expiry-start==3600000000000,'wrong lease duration')
            clocks[key] = [start,expiry]
        if item['status'] in ('Succeeded','DeadLetter'):
            at = item['updated_at_ns']
            begin, end = clocks[key]
            require(begin <= at < end,'settlement outside lease')
            require(clocks.setdefault(key+'/settle',at)==at,'settlement changed')
            item['updated_at_ns'] = 1

    signals = {}
    for msg in unpack(rows['signals']):
        if upgraded:
            require((msg.pop('claim_generation'),msg.pop('claimed_at_ns'),msg.pop('processed_by'))==
                    (0,0,''),'unexpected delivery authority')
        if msg['signal_id'].startswith('intent:'):
            data = json.loads(msg['payload_json'])
            key = data['idempotency_key']
            require(data['updated_at_ns']==msg['created_at_ns']==clocks[key+'/settle'],'wrong receipt time')
            if upgraded:
                require(data.pop('retry_profile') is None,'unexpected notification policy')
            data['updated_at_ns'] = 1
            msg.update(created_at_ns=1,payload_json=canonical(data))
        elif msg['signal_name']=='joined':
            data = json.loads(msg['payload_json'])
            if upgraded:
                require(data.pop('required_children')==[],'changed child bindings')
            msg['payload_json'] = canonical(data)
        signals[msg['signal_id']] = msg
    barrier, = unpack(rows['barriers'])
    # SQLite has no Boolean storage class. Do not coerce any other fields.
    flag = barrier['completed']
    if pg:
        require(type(flag) is bool, 'invalid PostgreSQL barrier flag')
    else:
        require(type(flag) is int and flag in (0,1), 'invalid SQLite barrier flag')
        barrier['completed'] = bool(flag)
    if upgraded:
        require(json.loads(barrier.pop('required_children_json'))==[],'changed child membership')
    return dict(state=wf,commands=intents,signals=signals,audit=audit,barrier=barrier,
                children=rows['barrier_children'],timers=unpack(rows['timers']),
                receipts={i['idempotency_key']:i['output_json'] for i in intents if i['status']=='Succeeded'})


def advance(t, gateway, step, expected, clocks, upgraded):
    tick = tick_ns(step)
    if step=='paid':
        item, = [x for x in unpack(t.state()['intents']) if x['idempotency_key']==CHARGE]
        amount = json.loads(item['payload_json'])['amount']
        require(item['status']=='InFlight' and item['attempt']==1 and amount==12,'unexpected request')
        request = dict(item,payload_json=canonical(dict(scope='shop',operation='order-1',amount=amount)))
        require(gateway.reserve('branch',request)=='send','duplicate request')
        require(gateway.capture(request,tick)==42,'wrong receipt')
    marker = t.kill(step)
    require(marker.startswith('INVALID ') if step=='conflict' else marker=='COMMIT', (step,marker))
    rows = t.reopen_twice(step)
    expected.step(step)
    expected.verify(rows)
    view = project(rows,upgraded,clocks,bool(t.url))
    view.update(input=step, tick_ns=tick, outcome=marker,
                provider={k:gateway.inspect(k) for k in ('reviews','requests','captures','replies')})
    if CHARGE in view['receipts']:
        require(view['provider']['requests']==[('shop','order-1',1)] and
                view['provider']['captures']==[('shop','order-1',1,12,42)] and
                view['provider']['replies']==[(42,)] and view['receipts'][CHARGE]=='42','provider mismatch')
    else:
        require(not any(view['provider'].values()),'premature effect')
    return view


def fork(candidate,legacy,port):
    with ExitStack() as stack:
        def branch():
            work = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            url = stack.enter_context(postgres(port)) if port else None
            return Trial(work,legacy,url)
        old, new = branch(), branch()
        baseline = Expected()
        for step in 'create schedule send claim advance'.split():
            initial = commit(old,step)
            baseline.step(step)
            baseline.verify(initial)
            if step=='claim':
                old.remember_approval(initial,'approval')
        restore(snapshot(old),new)
        require(new.state()==initial,'backup differs')
        new.import_journal(candidate,initial)
        mapped = commit(new,'migrate')
        require(old.state()==initial,'branch isolation')
        migrated = copy.deepcopy(baseline)
        migrated.step('migrate')
        migrated.verify(mapped)
        left, right = Gateway(old.folder), Gateway(new.folder)
        clocks = [{},{}]
        before = project(initial,False,clocks[0],bool(port))
        require(canonical(before)==canonical(project(mapped,True,clocks[1],bool(port))),'migration changed work')
        digest = hashlib.sha256()
        for index,step in enumerate(STEPS):
            a = advance(old,left,step,baseline,clocks[0],False)
            b = advance(new,right,step,migrated,clocks[1],True)
            first = mismatch(index,a,b,before['receipts'])
            require(first is None,first)
            digest.update((canonical(a)+'\n').encode())
            before = a
        return dict(store='pg' if port else 'sqlite',steps=STEPS,digest=digest.hexdigest(),
                    clocks=clocks,provider=before['provider'],receipts=before['receipts'])
