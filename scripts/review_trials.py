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
CASES = tuple((kind,store,scenario) for kind in ('fulfil','publish') for store in ('sqlite','pg')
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
    else:
        clean_control(plan,ledger,journal)
    decisions = {}
    for event in journal:
        if event['phase'] in ('stale','insufficient','review'):
            decisions.setdefault(event['command'],[]).append({k:event[k] for k in
                ('command','decision','actor','reference','reviewed_attempt')})
    return ledger,decisions


def link(stream, ledger, decisions):
    """The provider arrays contain newly recorded rows at each decision."""
    counts = {'requests':0,'effects':0}
    sent, confirmed = set(),set()
    emitted, known = {},{}
    primary = {r['operation']:r for r in ledger['requests'] if r['kind'] in CHILD}
    receipts = {r['command']:r['receipt'] for r in ledger['requests']}
    for i,event in enumerate(rows(stream)):
        for table in counts:
            start = counts[table]
            counts[table] += len(event[table])
            require(canonical(event[table])==canonical(ledger[table][start:counts[table]]),
                    f'{table} differ from provider at decision {i}')
        for command,payload in zip(event['commands'],event['payloads'],strict=True):
            require(command in receipts and command not in emitted,
                    f'unknown or repeated command at decision {i}')
            emitted[command] = payload
        for req in event['requests']:
            command = req['command']
            require(canonical(emitted.get(command))==canonical(req['value']),
                    f'command or payload differs at decision {i}')
            require(canonical(event['attempts'].get(command))==canonical(req['attempt']),
                    f'attempt differs at decision {i}')
            if req['kind'] not in CHILD:
                parent = primary[req['operation']]
                require(parent['command'] in sent and (not parent['lost'] or parent['command'] in confirmed),
                        f'premature downstream request at decision {i}')
            sent.add(req['command'])
        # One synthetic provider call commits a request and effect atomically.
        require(counts['effects']==counts['requests'],f'unpaired effect at decision {i}')
        decision = event['operator']
        if decision is not None:
            key = decision['command']
            require(key in sent and decisions.get(key) and
                    canonical(decision)==canonical(decisions[key].pop(0)),
                    f'operator differs from journal at decision {i}')
            if decision['decision']=='ConfirmedSucceeded':
                confirmed.add(key)
        require(known.keys() <= event['receipts'].keys(),f'lost receipt at decision {i}')
        known = event['receipts']
        for key,value in known.items():
            require(key in sent and canonical(value)==canonical(receipts[key]),
                    f'unknown or changed receipt at decision {i}')
        for req in primary.values():
            if req['lost']:
                key = req['command']
                require((key in known)==(key in confirmed),f'unreviewed or absent receipt at decision {i}')
    require(all(counts[k]==len(ledger[k]) for k in counts),'missing provider rows in history')
    require(not any(decisions.values()),'missing operator decision in history')
    require(canonical(known)==canonical(receipts),'missing final receipt')


def check_case(folder, case):
    kind, store, scenario = case
    plan = read(folder/'plan.json')
    require(isinstance(plan,list) and plan and all(item['kind']==kind and
            review['integer'](item['value']) for item in plan),'wrong application plan')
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
        for role,stream in zip(WRITERS,streams[1:],strict=True):
            try:
                ledger, decisions = reconcile(folder/role,scenario,plan)
                stream.seek(0)
                require(manifest(stream,role)==heads[role],'writer metadata changed')
                link(stream,ledger,decisions)
            except (ValueError,KeyError,TypeError,AttributeError) as error:
                raise ValueError(f'{role} {error}') from error
    # Each writer matched the same expected request stream. Keep one account per effect.
    return dict(**result,operations=len(plan),effects_per_writer=2*len(plan),
                accepted=ledger['requests'])


def check(root):
    reports, sources = {},{}
    for case in CASES:
        label = '/'.join(case)
        try:
            result = check_case(root/label,case)
            if not result['match']:
                return dict(case=label,**result,human_review_required=True)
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
