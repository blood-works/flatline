"""Join the independent histories to both provider ledgers. Read-only reviewer tool."""
import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import runpy
import sys

from trial_history import canonical, compare, distinct, manifest, rows

KIT = Path(__file__).resolve().parents[1]/'docs/core-tickets/trial-kit'
review = runpy.run_path(str(KIT/'review.py'))
require = review['require']
CHILD = review['CHILD']
WRITERS = ('historical','candidate')
KIT_VALUES = {'fulfil':1200, 'publish':7}  # cents, document revision
CASES = tuple((kind,store,scenario) for kind in KIT_VALUES for store in ('sqlite','pg')
              for scenario in ('clean','lost-reply'))


def read(path):
    value = json.loads(path.read_text(encoding='utf8'),object_pairs_hook=distinct)
    canonical(value)  # Reject non-finite values in the original export.
    return value


def clean_control(plan, ledger, journal):
    """Check the final primary and downstream receipts independently of the history."""
    planned = review['index'](plan,'plan')
    finished = review['index'](journal,'clean finish')
    require(planned.keys()==finished.keys(), 'clean operations differ from plan')
    expected = {}
    for key, item in planned.items():
        kind, operation = key
        event = finished[key]
        require(event['phase']=='finish' and event['status']=='Succeeded' and
                canonical(event['value'])==canonical(item['value']), 'unsettled clean operation')
        require(type(event['revision']) is int and event['revision']>=0 and
                all(event.get(f) is None for f in ('actor','decision','reference','reviewed_attempt')),
                'unexpected clean review or invalid revision')
        for name, value, entry in [(kind,item['value'],event),
                                   (CHILD[kind],event['receipt'],event['downstream'])]:
            review['names'](entry,'command')
            require(review['integer'](entry['receipt']) and type(entry['attempt']) is int
                    and entry['attempt']==1, 'clean receipt or attempt')
            expected[name,operation] = dict(kind=name,operation=operation,value=value,
                command=entry['command'],receipt=entry['receipt'],attempt=1,result='accepted',lost=0)
    commands, receipts, effects = set(),set(),[]
    for seq, row in enumerate(ledger['requests'],1):
        key = row['kind'],row['operation']
        require(key in expected,'extra clean request')
        if key not in planned:
            require(row['value'] in receipts,'downstream preceded primary')
        require(canonical(row)==canonical(dict(expected.pop(key),seq=seq)), 'clean request mismatch')
        require(row['command'] not in commands and row['receipt'] not in receipts,'reused clean identity')
        commands.add(row['command'])
        receipts.add(row['receipt'])
        effects.append({f:row[f] for f in ('kind','operation','value','receipt')})
    require(not expected and canonical(ledger['effects'])==canonical(effects),'missing or changed clean effect')


def reconcile(folder, scenario, plan):
    ledger = read(folder/'final.json')
    journal = read(folder/'journal.json')
    require(set(ledger)=={'requests','effects'} and isinstance(journal,list),'malformed export')
    if scenario=='lost-reply':
        review['match'](plan,read(folder/'parked.json'),ledger,journal)
        # The kit freezes a single ledger for the case after all refusal controls.
        remaining = {item['operation'] for item in plan}
        for row in journal:
            if row['phase']=='insufficient':
                remaining.remove(row['operation'])
            if row['phase']=='review':
                require(not remaining,'receipt released before all refusal controls')
    else:
        require(not (folder/'parked.json').exists(),'unexpected parked ledger for clean run')
        clean_control(plan,ledger,journal)
    return ledger,journal


def check_operator(row, event, previous, index):
    """Compare submitted evidence, operator action and newly committed audit separately."""
    where = f'at decision {index}'
    action = None
    expected_audit = []
    phase = row['phase'] if row else None
    if phase in ('stale','insufficient','review'):
        action = {k:row[k] for k in ('command','actor','reference','reviewed_attempt','decision')}
        for field in ('actor','reference'):
            name = action[field]
            require(0<len(name)<=256 and all(33<=ord(c)<=126 for c in name),
                    f'invalid operator {field} {where}')
        submitted = dict(outcome='ConfirmedNotExecuted' if phase=='insufficient' else 'ConfirmedSucceeded',
                         late_effect_excluded=False,receipt=row['receipt'])
        require(canonical(row.get('submitted'))==canonical(submitted),f'operator evidence differs {where}')
        if phase=='review':
            evidence = dict(actor=row['actor'],reference=row['reference'],late_effect_excluded=False)
            detail = dict(expected_attempt=row['attempt'],outcome='confirmed_succeeded',
                          evidence=evidence,reason='')
            expected_audit.append(dict(kind='ActivityReconciled',idempotency_key=row['command'],detail=detail))
    elif row:
        require(row.get('submitted') is None,f'unexpected operator evidence {where}')
    require(canonical(event['operator'])==canonical(action),f'operator differs from journal {where}')
    actual, parked, completed = [], [], []
    for entry in event['audit']:
        review['names'](entry,'kind')
        kind = entry['kind']
        if kind in ('LeaseRecovered','ActivityUnknownOutcome'):
            parked.append(entry['idempotency_key'])
        elif kind=='ActivityCompleted':
            completed.append(entry['idempotency_key'])
        elif kind=='ActivityReconciled':
            actual.append({k:entry[k] for k in ('kind','idempotency_key','detail')})
        elif kind in ('ActivityRetryScheduled','ActivityFailed','ActivityDeadLettered',
                      'DeadLetterReplayed','SignalParked'):
            raise ValueError(f'unexpected {kind} {where}')
    require(parked==([row['command']] if phase=='park' else []),f'parked audit differs {where}')
    require(canonical(actual)==canonical(expected_audit),f'reconciliation audit differs {where}')
    new = event['receipts'].keys() - previous.keys()
    if phase=='review':
        new.discard(row['command'])
    require(len(completed)==len(new) and set(completed)==new,f'completion audit differs {where}')


def checkpoint(event, checkpoints, multiple, index):
    observation = event['input']
    phase = observation.get('phase') if isinstance(observation,dict) else observation
    if phase not in review['PHASES']:
        return None
    row = next(checkpoints,None)
    require(row and row['phase']==phase and row['revision']==event['revision']
            and row['status']==event['state'],f'journal checkpoint differs at decision {index}')
    if multiple or isinstance(observation,dict):
        require(isinstance(observation,dict) and observation.get('command')==row['command'],
                f'checkpoint command differs at decision {index}')
    return row


def link(stream, ledger, journal):
    """The provider arrays contain newly recorded rows at each decision."""
    counts = {'requests':0,'effects':0}
    sent, confirmed = set(),set()
    emitted, known = {},{}
    primary = {r['operation']:r for r in ledger['requests'] if r['kind'] in CHILD}
    receipts = {r['command']:r['receipt'] for r in ledger['requests']}
    followups = {r['command']:primary[r['operation']] for r in ledger['requests'] if r['kind'] not in CHILD}
    checkpoints = iter(journal)
    dispositions = {r['command']:dict(operation=r['operation'],command=r['command'],
                    attempt=r['attempt'],receipt=r['receipt'],reviews=[]) for r in primary.values()}
    for i,event in enumerate(rows(stream)):
        row = checkpoint(event,checkpoints,len(primary)>1,i)
        check_operator(row,event,known,i)
        for table in counts:
            start = counts[table]
            counts[table] += len(event[table])
            require(canonical(event[table])==canonical(ledger[table][start:counts[table]]),
                    f'{table} differ from provider at decision {i}')
        for command,payload in zip(event['commands'],event['payloads'],strict=True):
            require(command in receipts and command not in emitted,
                    f'unknown or repeated command at decision {i}')
            parent = followups.get(command)
            if parent and parent['lost']:
                require(parent['command'] in confirmed,f'premature downstream command at decision {i}')
            emitted[command] = payload
        attempts = {r['command']:r['attempt'] for r in event['requests']}
        require(canonical(event['attempts'])==canonical(attempts),f'attempts differ at decision {i}')
        for req in event['requests']:
            command = req['command']
            require(canonical(emitted.get(command))==canonical(req['value']),
                    f'command or payload differs at decision {i}')
            if req['kind'] not in CHILD:
                parent = primary[req['operation']]
                require(parent['command'] in sent and (not parent['lost'] or parent['command'] in confirmed),
                        f'premature downstream request at decision {i}')
            sent.add(req['command'])
        # Each accepted call commits its own effect, in the same transaction.
        paired = [{k:r[k] for k in ('kind','operation','value','receipt')} for r in event['requests']]
        require(canonical(event['effects'])==canonical(paired),f'unpaired effect at decision {i}')
        if row:
            key, phase = row['command'], row['phase']
            require(key in sent,f'checkpoint before dispatch at decision {i}')
            account = dispositions[key]
            if phase=='park':
                account['parked_at'] = i
            if event['operator']:
                account['reviews'].append(dict(index=i,phase=phase,submitted=row['submitted'],**event['operator']))
                if phase=='review':
                    confirmed.add(key)
            if phase=='finish':
                account.update(finished_at=i,downstream=row['downstream'])
        require(known.keys() <= event['receipts'].keys(),f'lost receipt at decision {i}')
        known = event['receipts']
        for key,value in known.items():
            require(key in sent and canonical(value)==canonical(receipts[key]),
                    f'unknown or changed receipt at decision {i}')
        if row and row['downstream']:
            require(row['downstream']['command'] in known,f'missing downstream receipt at decision {i}')
        for req in primary.values():
            if req['lost']:
                key = req['command']
                require((key in known)==(key in confirmed),f'unreviewed or absent receipt at decision {i}')
    require(all(counts[k]==len(ledger[k]) for k in counts),'missing provider rows in history')
    require(next(checkpoints,None) is None,'missing journal checkpoint in history')
    require(canonical(known)==canonical(receipts),'missing final receipt')
    return list(dispositions.values())


def check_case(folder, case):
    kind, store, scenario = case
    plan = read(folder/'plan.json')
    require(isinstance(plan,list) and plan and all(item['kind']==kind and
            review['integer'](item['value']) and item['value']==KIT_VALUES[kind] for item in plan),
            f'wrong application plan, expected {kind} value {KIT_VALUES[kind]}')
    with ExitStack() as stack:
        streams = [stack.enter_context((folder/(role+'.jsonl')).open(encoding='utf8'))
                   for role in ('expected',*WRITERS)]
        result = compare(streams)
        if not result['match']:
            return result
        heads = result['manifests']
        require(heads['expected']['store']==store and heads['expected']['scenario']==scenario,
                'wrong store or scenario')
        require(any(heads['historical'][key]!=heads['candidate'][key] for key in
                    ('revision','flatline','blood','lock_sha256')), 'identical writer manifests')
        dispositions = {}
        for role,stream in zip(WRITERS,streams[1:],strict=True):
            try:
                ledger, journal = reconcile(folder/role,scenario,plan)
                stream.seek(0)
                require(manifest(stream,role)==heads[role],'writer metadata changed')
                dispositions[role] = link(stream,ledger,journal)
            except (ValueError,KeyError,TypeError,AttributeError) as error:
                raise ValueError(f'{role} {error}') from error
    # Each writer matched the same expected request stream. Keep one account per effect.
    return dict(**result,operations=len(plan),effects_per_writer=2*len(plan),
                accepted=ledger['requests'],dispositions=dispositions)


def check(root):
    reports, sources = {},{}
    operation_cases = {}
    seed = None
    for case in CASES:
        label = '/'.join(case)
        try:
            result = check_case(root/label,case)
            if not result['match']:
                return dict(case=label,**result,human_review_required=True)
            current = result['manifests']['expected']['seed']
            require(seed is None or seed==current,'inconsistent seed across cases')
            seed = current
            # The two writers share a plan. Separate cases must exercise distinct operations.
            for account in result['dispositions']['historical']:
                op = account['operation']
                prior = operation_cases.setdefault(op,label)
                require(prior==label,f'reused operation {op!r} from {prior}')
            for role in WRITERS:
                head = result['manifests'][role]
                identity = tuple(head[key] for key in ('application','revision','flatline','blood','lock_sha256'))
                require(sources.setdefault((case[0],role),identity)==identity,'inconsistent writer across cases')
            reports[label] = result
        except (ValueError,KeyError,TypeError,AttributeError,OSError) as error:
            raise ValueError(f'{label} {error}') from error
    return dict(match=True,cases=reports,human_review_required=True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    try:
        report = check(parser.parse_args().directory)
        print(canonical(report))
        sys.exit(0 if report['match'] else 1)
    except ValueError as error:
        parser.error(str(error))
