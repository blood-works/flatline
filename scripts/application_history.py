"""FL-32 local comparison with real historical stores and the kit's synthetic provider."""
import argparse
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from fault_operations import commit, restore, snapshot
from fault_transactions import ROOT, TICK, Trial, build, unpack
from operations import postgres, require
from trial_history import canonical, compare

PROVIDER = ROOT/'docs/core-tickets/trial-kit/provider.py'
APPLICATIONS = {'fulfil': (1200, 'ship'), 'publish': (7, 'notify')}
ROLES = ('expected', 'historical', 'candidate')


def history_writer(src, legacy):
    steps = (ROOT/'scripts/history_steps.blood.in').read_text()
    # The old API lacked attempt fencing. Check attempt 1 in the isolated
    # single-worker fixture before calling either API. Never downgrade a client.
    review = ('key, outcome, 2' if legacy else
              'key, 1, outcome, 2, flatline.workflow.OperatorEvidence { actor: "fixture", reference: "ledger/1" }')
    marker = '        // Candidate operations'
    for fragment in (marker, '.Some("order-1"), fault_audit', 'accepted_activities: ["reserve"',
                     '"retry-charge" | "retry-ship" =>', 'let key = if step == "retry-charge"'):
        require(src.count(fragment)==1, f'changed writer at {fragment}')
    src = src.replace('.Some("order-1"), fault_audit', '.Some(std.sys.Env.var("FAULT_OPERATION") ?? ""), fault_audit')
    src = src.replace(marker,steps.replace('/*REVIEW*/',review)+marker)
    src = src.replace('accepted_activities: ["reserve"', 'accepted_activities: ["fulfil", "publish", "reserve"')
    src = src.replace('"retry-charge" | "retry-ship" =>', '"retry-index" | "retry-charge" | "retry-ship" =>')
    return src.replace('let key = if step == "retry-charge"',
                       'let key = if step == "retry-index" { std.sys.Env.var("FAULT_KEY") ?? "" } else if step == "retry-charge"')


def key(name, revision=1, position=0):
    return f'5:batch/{revision}/{position}/{len(name)}:{name}'


def plan(kind, lost):
    _, child = APPLICATIONS[kind]
    yield kind
    yield 'handover'
    yield 'claim-primary'
    if lost:
        yield from ('lost','reclaim','premature','confirm')
    else:
        yield 'settle'
    yield from (child,'timers','catchup','retry','exhaust','claim-child','finish','restart','restart')


def event(kind, step, index):
    # Deterministic supervisor ticks. Preserve the actual SQL clocks separately.
    request = dict(operation=kind+'-31', step=step)
    if step==kind:
        request.update(value=APPLICATIONS[kind][0], cron='* * * * *', missed='CatchUp', due_ns=TICK)
    elif step in ('timers','catchup'):
        request.update(now_ns=3*TICK)
    elif step=='confirm':
        request.update(now_ns=2, attempt=1, receipt=1)
    elif step in ('retry','exhaust'):
        request.update(limit=1, delay_ns=1, on_exhausted='SendToDeadLetter')
    return dict(input=request, tick_ns=index,
                schedule=['worker'], entropy=[0] if step in ('retry','exhaust') else [],
                children={}, operator=None, requests=[], effects=[], commands=[], payloads=[],
                outcome='COMMIT')


def expected(kind, lost):
    """Table for one isolated schedule, independent of the writer snapshots."""
    value, child = APPLICATIONS[kind]
    primary, follow, local = key(kind), key(child,3), key('index',3,1)
    audit = ['Initialized']
    attempts, receipts, signals = {}, {}, {}
    deadline = TICK
    state = revision = 1

    def wake(command, tag, attempt=1):
        signals[f'intent:{len(command)}:{command}/{attempt}/{len(tag)}:{tag}'] = ['Pending','']

    for index, step in enumerate(plan(kind,lost)):
        row = event(kind,step,index)
        if step == kind:
            row.update(commands=[primary],payloads=[value])
            attempts[primary] = ['Pending',0,0]
            audit.append('TransitionAccepted')
        elif step == 'handover':
            revision = 2
            audit.append('Handover')
        elif step in ('claim-primary','claim-child'):
            attempts[primary if step=='claim-primary' else follow] = ['InFlight',1,0]
        elif step in ('lost','settle','finish'):
            downstream = step=='finish'
            command = follow if downstream else primary
            receipt = 2 if downstream else 1
            effect = dict(operation=kind+'-31',kind=child if downstream else kind,
                          value=1 if downstream else value,receipt=receipt)
            row.update(effects=[effect],requests=[dict(effect,seq=receipt,command=command,
                       result='accepted',attempt=1,lost=int(step=='lost'))])
            if step=='lost':
                attempts[command] = ['UnknownOutcome',1,0]
                wake(command,'unknown_outcome')
                audit.append('ActivityUnknownOutcome')
            else:
                receipts[command] = receipt
                attempts[command] = ['Succeeded',1,0]
                wake(command,'succeeded')
                audit.append('ActivityCompleted')
        elif step=='reclaim':
            row['outcome'] = 'NOT-CLAIMABLE'
        elif step=='premature':
            row['outcome'] = 'NO-RECEIPT'
        elif step=='confirm':
            row['operator'] = 'confirmed_succeeded'
            receipts[primary] = 1
            attempts[primary] = ['Succeeded',1,0]
            wake(primary,'succeeded')
            audit.append('ActivityReconciled')
        elif step==child:
            state, revision = 2, 3
            row.update(commands=[follow,local],payloads=[1,1])
            attempts[follow] = attempts[local] = ['Pending',0,0]
            audit.append('TransitionAccepted')
        elif step in ('timers','catchup'):
            signals[f'timer:4:cron/{deadline}'] = ['Pending','']
            deadline += TICK
            audit.append('TimerFired')
        elif step=='retry':
            attempts[local] = ['Pending',1,1]
            audit.append('ActivityRetryScheduled')
        elif step=='exhaust':
            attempts[local] = ['DeadLetter',2,1]
            wake(local,'dead_letter',2)
            audit.append('ActivityDeadLettered')
        else:
            require(step=='restart',step)
            row['outcome'] = 'READ'
        yield deepcopy(dict(row,state=state,revision=revision,audit=audit,attempts=attempts,
                            timers={'cron':['Scheduled',deadline]},signals=signals,receipts=receipts))


def provider(folder, *args, code=0):
    result = subprocess.run([sys.executable,PROVIDER,folder,*map(str,args)],
                            capture_output=True,text=True,timeout=15)
    require(result.returncode==code, (args,result.stderr))
    if code==75:
        require(not result.stdout,'reply was not lost')
    return json.loads(result.stdout) if result.stdout else None


def project(row, rows, previous, upgraded):
    workflow, = unpack(rows['workflows'])
    require(workflow['dedupe_key']==row['input']['operation'], 'wrong operation identity')
    intents = sorted(unpack(rows['intents']),key=lambda i:(i['workflow_revision'],i['cmd_index']))
    emitted = [i for i in intents if i['idempotency_key'] not in previous]
    audit = sorted(unpack(rows['audit_log']),key=lambda a:a['seq'])
    names = [a['kind'] for a in audit]
    if len(audit)>=3:
        note = audit[2]
        if upgraded:
            require(note['kind']=='DefinitionMigrated' and workflow['definition_version']==1
                    and json.loads(note['detail'])['evidence_ref']=='fault-v1','missing migration')
        else:
            require(note['kind']=='TransitionAccepted' and note['event_name']=='handover','legacy handover')
        names[2] = 'Handover'
    if row['input']['step']=='confirm':
        detail = audit[-1]['detail']
        if upgraded:
            review = json.loads(detail)
            require(review['expected_attempt']==1 and review['evidence']['reference']=='ledger/1',
                    'wrong review authority')
            detail = review['outcome']
        row['operator'] = detail
    if row['input']['step'] in ('timers','catchup','confirm'):
        require(audit[-1]['at_ns']==row['input']['now_ns'],'unexpected decision clock')
    if row['input']['step']=='retry':
        action, = [i for i in intents if i['activity_name']=='index']
        require(action['next_attempt_at_ns']==audit[-1]['at_ns']+1,'retry delay')
    return dict(row,state=json.loads(workflow['state_json']),revision=workflow['revision'],audit=names,
                commands=[i['idempotency_key'] for i in emitted],
                payloads=[json.loads(i['payload_json']) for i in emitted],
                attempts={i['idempotency_key']:[i['status'],i['attempt'],i['retry_attempt']] for i in intents},
                receipts={i['idempotency_key']:json.loads(i['output_json']) for i in intents if i['output_json']},
                timers={t['timer_id']:[t['status'],t['fire_at_ns']] for t in unpack(rows['timers'])},
                signals={s['signal_id']:[s['status'],s['lease_owner']] for s in rows['signals']})


def observe(trial, initial, candidate, kind, lost, output):
    """Dispatch only a claimed command, once per branch, to the local kit provider."""
    child = APPLICATIONS[kind][1]
    ledger = output/'provider'
    provider(ledger,'init')
    previous = {}
    rows = initial
    for index, step in enumerate(plan(kind,lost)):
        row = event(kind,step,index)
        if step == 'handover':
            if candidate:
                imported = trial.import_journal(candidate,initial)
                (output/'import.json').write_text(canonical(imported))
            rows = commit(trial,'migrate' if candidate else 'handover')
        elif step in ('claim-primary','claim-child','reclaim','retry','exhaust'):
            if step in ('retry','exhaust'):
                trial.env['FAULT_KEY'] = key('index',3,1)
                rows = commit(trial,'retry-index')
            else:
                trial.env['FAULT_KEY'] = key(child,3) if step=='claim-child' else key(kind)
                row['outcome'] = trial.kill('saga-claim')
                rows = trial.reopen_twice(step)
        elif step in ('lost','settle','finish'):
            item, = [i for i in unpack(rows['intents']) if i['status']=='InFlight']
            require(item['attempt']==1 and item['lease_owner']=='worker','unexpected dispatch')
            reply = provider(ledger,'issue',item['activity_name'],kind+'-31',item['idempotency_key'],
                             item['attempt'],item['payload_json'],*(['--lose-reply'] if step=='lost' else []),
                             code=75 if step=='lost' else 0)
            export = provider(ledger,'ledger')
            (output/(step+'.json')).write_text(canonical(export))
            for table in ('requests','effects'):
                row[table] = export[table][int(step=='finish'):]
            if step=='lost':
                rows = commit(trial,'lost')
            else:
                trial.env['FAULT_OUTPUT'] = str(reply['receipt'])
                rows = commit(trial,'result')
        elif step=='confirm':
            entry, = provider(ledger,'ledger')['requests']
            require(entry['command']==key(kind) and entry['attempt']==1 and entry['lost']==1
                    and entry['operation']==kind+'-31' and entry['kind']==kind
                    and entry['value']==APPLICATIONS[kind][0] and entry['result']=='accepted',
                    'unmatched receipt')
            trial.env['FAULT_OUTPUT'] = str(entry['receipt'])
            rows = commit(trial,'confirm')
        elif step=='premature':
            row['outcome'] = trial.kill(child)
            rows = trial.reopen_twice(step)
        elif step=='restart':
            rows = trial.reopen_twice(step)
            row['outcome'] = 'READ'
        elif step!=kind:
            rows = commit(trial,step)
        (output/f'{index}.json').write_text(canonical(rows))
        result = project(row,rows,previous,bool(candidate))
        previous = result['attempts']
        yield result


def trace(header, records):
    return ''.join(canonical(row)+'\n' for row in [header,*records])


def mutations(kind, history):
    """Change one detached field per run. Keep the original terminal observation."""
    _, child = APPLICATIONS[kind]
    local = key('index',3,1)
    for step, field in [(kind,'payloads'), (child,'commands'), (child,'state'),
                        ('timers','signals'), ('catchup','timers'), ('retry','attempts'),
                        ('exhaust','attempts'), ('finish','effects')]:
        index = next(i for i,r in enumerate(history) if r['input']['step']==step)
        changed = deepcopy(history[index])
        if field=='payloads':
            changed[field][0] = 12 if kind=='fulfil' else 8
        elif field=='commands':
            changed[field].reverse()
        elif field=='state':
            changed[field] = 1
        elif field=='signals':
            changed[field][f'timer:4:cron/{TICK}'][0] = 'Processed'
        elif field=='timers':
            changed[field]['cron'][1] = 4*TICK
        elif field=='attempts':
            changed[field][local][0] = 'DeadLetter' if step=='retry' else 'Pending'
        else:
            changed[field] = []
        yield index, field, changed


def challenge(folder, kind, headers, histories):
    """Compare originals first. A genuine disagreement stops the exercise."""
    sources = {role: (folder/f'{role}.jsonl').read_text() for role in ROLES}
    def check(altered):
        return compare([io.StringIO(altered.get(role,sources[role])) for role in ROLES])
    control = check({})
    (folder/'comparison.json').write_text(canonical(control))
    require(control['match'],control)
    results = []
    for role in ROLES[1:]:
        original = histories[role]
        for index,field,changed in mutations(kind,original):
            altered = original.copy()
            altered[index] = changed
            require(index<len(original)-1 and altered[-1]==original[-1],'changed final record')
            report = check({role:trace(headers[role],altered)})
            first = report.get('first')
            wanted = original[index]
            expected_first = dict(index=index,field=field,
                    input=wanted['input'],tick_ns=wanted['tick_ns'],
                    prior_receipts=original[index-1]['receipts'] if index else {},
                    expected=wanted[field],actual=changed[field])
            require(report.get('source')==role and canonical(first)==canonical(expected_first)
                    and canonical(report['decisions'])==canonical({'expected':wanted,role:changed}),report)
            results.append(dict(source=role,**first))
    require(len(results)==16,'incomplete mutation suite')
    return results


def run_case(folder, legacy, candidate, kind, port, lost):
    store = 'pg' if port else 'sqlite'
    scenario = 'lost-reply' if lost else 'clean'
    output = folder/kind/store/scenario
    output.mkdir(parents=True)
    wanted = list(expected(kind,lost))
    histories = {'expected':wanted}
    headers = {}
    for role, source in zip(ROLES,(Path(__file__),legacy,candidate)):
        lock = (ROOT if role=='expected' else source.parent)/'package.lock'
        headers[role] = dict(role=role,application='maintainer-'+kind,store=store,scenario=scenario,
                             steps=len(wanted),blood='0.0.28',flatline='0.1.0' if role=='historical' else '0.1.1',
                             seed=31,revision=hashlib.sha256(source.read_bytes()).hexdigest(),
                             lock_sha256=hashlib.sha256(lock.read_bytes()).hexdigest())
    (output/'expected.jsonl').write_text(trace(headers['expected'],wanted))
    with ExitStack() as stack:
        def branch():
            url = stack.enter_context(postgres(port)) if port else None
            work = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            trial = Trial(work,legacy,url)
            if port:
                require(trial.psql('SHOW server_version').startswith('16.'),'PostgreSQL 16 required')
            return trial
        old, new = branch(), branch()
        old.env['FAULT_OPERATION'] = kind+'-31'
        commit(old,'create')
        initial = commit(old,kind)
        restore(snapshot(old),new)
        require(new.state()==initial,'backup differs')
        for role, trial, upgrade in [('historical',old,None),('candidate',new,candidate)]:
            (output/role).mkdir()
            histories[role] = list(observe(trial,initial,upgrade,kind,lost,output/role))
            (output/f'{role}.jsonl').write_text(trace(headers[role],histories[role]))
    differences = challenge(output,kind,headers,histories)
    return dict(application=kind,store=store,scenario=scenario,steps=len(wanted),
                digest=hashlib.sha256(''.join(canonical(r)+'\n' for r in histories['candidate']).encode()).hexdigest(),
                differences=differences)


def exercise(folder, legacy, candidate, port):
    for kind in APPLICATIONS:
        for lost in (False, True):
            baseline = None
            for server in (None, port):
                result = run_case(folder,legacy,candidate,kind,server,lost)
                if baseline:
                    require(result['digest']==baseline,'cross-store divergence')
                baseline = result['digest']
                print(canonical(result),flush=True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path,help='new local directory for projections and raw snapshots')
    parser.add_argument('--pg-port',type=int,required=True,help='disposable local PostgreSQL 16 only')
    args = parser.parse_args()
    if not __debug__ or not 1<=args.pg_port<=65535:
        parser.error('enable assertions and specify a valid local port')
    args.output.mkdir()
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        legacy = build(work,True,transform=history_writer)
        candidate = build(work,transform=history_writer)
        exercise(args.output,legacy,candidate,args.pg_port)
