"""Read-only reconciliation of a lost-reply trial against its independent provider."""
import argparse
import json
from pathlib import Path

CHILD = {'fulfil': 'ship', 'publish': 'notify'}
PHASES = ('park','restart','restart','duplicate','stale','insufficient',
          'review','finish','restart','restart')


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def names(row, *fields):
    require(all(isinstance(row.get(k), str) and row[k].strip() for k in fields),
            f'missing identifier in {fields}')


def integer(value):
    return type(value) is int and 0 < value < 2**63


def unique(pairs):
    obj = {}
    for name, value in pairs:
        require(name not in obj, f'duplicate JSON field {name}')
        obj[name] = value
    return obj


def index(rows, label):
    result = {}
    for row in rows:
        names(row,'kind','operation')
        key = row['kind'],row['operation']
        require(key not in result, f'duplicate {label} for {key}')
        result[key] = row
    return result


def match(orders, parked, ledger, journal):
    plan = index(orders,'operation')
    require(plan and ledger.keys()=={'requests','effects'}, 'empty plan or malformed ledger')
    require(parked.keys()==ledger.keys(), 'missing pre-review ledger')
    for table in ('requests','effects'):
        early = parked[table]
        require(index(early,table).keys()==plan.keys(), f'pre-review {table} differ from plan')
        require(json.dumps(early,sort_keys=True)==json.dumps(ledger[table][:len(early)],sort_keys=True),
                f'pre-review {table} changed')
    requests = index(ledger['requests'],'provider request')
    effects = index(ledger['effects'],'provider effect')
    expected = set(plan)
    for (kind, op), item in plan.items():
        require(kind in CHILD and integer(item['value']),f'invalid operation {op}')
        expected.add((CHILD[kind],op))
    for name, actual in [('requests',requests),('effects',effects)]:
        require(expected==actual.keys(),f'{name} differ for {expected ^ actual.keys()}')
    commands, receipts = set(),set()
    for seq, req in enumerate(ledger['requests'],1):
        key = req['kind'],req['operation']
        names(req,'command')
        effect = effects[key]
        require(integer(req['seq']) and seq==req['seq'] and req['result']=='accepted',
                f'unexpected disposition for {key}')
        require(integer(req['attempt']) and req['attempt']==1 and req['command'] not in commands,
                f'reused command or replacement attempt for {key}')
        require(integer(req['receipt']) and integer(effect['receipt']) and
                effect['receipt']==req['receipt'] and req['receipt'] not in receipts,
                f'receipt mismatch for {key}')
        require(integer(req['value']) and integer(effect['value']) and
                req['value']==effect['value'],f'effect value for {key}')
        require(type(req['lost']) is int and req['lost']==int(key in plan),f'lost reply for {key}')
        commands.add(req['command'])
        receipts.add(req['receipt'])

    groups = {key:[] for key in plan}
    for record in journal:
        key = record['kind'],record['operation']
        require(key in groups, f'unplanned journal operation {key}')
        groups[key].append(record)
    matched = []
    for key, item in plan.items():
        kind, op = key
        primary = requests[key]
        child = requests[CHILD[kind],op]
        require(primary['value']==item['value'] and child['value']==primary['receipt'] and
                primary['seq']<child['seq'],f'wrong amount, parent or order for {key}')
        events = groups[key]
        require(tuple(e['phase'] for e in events)==PHASES, f'incomplete recovery for {key}')
        for i, entry in enumerate(events):
            stage = f'{key} checkpoint {i} {entry["phase"]}'
            require(entry['command']==primary['command'] and integer(entry['attempt']) and
                    entry['attempt']==primary['attempt'], f'attempt mismatch at {stage}')
            require(integer(entry['value']) and entry['value']==item['value'], f'payload at {stage}')
            require(type(entry['revision']) is int and entry['revision']>=0, f'revision at {stage}')
            if i:
                require(entry['revision']>=events[i-1]['revision'],f'revision went backwards at {stage}')
            if i < 6:
                require(entry['status']=='UnknownOutcome' and entry['receipt'] is None and
                        entry['revision']==events[0]['revision'],f'premature release at {stage}')
            else:
                require(entry['status']=='Succeeded' and integer(entry['receipt']) and
                        entry['receipt']==primary['receipt'],f'unconfirmed effect at {stage}')
            if i < 7:
                require(entry['downstream'] is None,f'early downstream receipt at {stage}')
            else:
                sent = entry['downstream']
                require(isinstance(sent,dict) and sent['command']==child['command'] and
                        integer(sent['receipt']) and sent['receipt']==child['receipt'] and
                        integer(sent['attempt']) and sent['attempt']==child['attempt'] and
                        entry['revision']==events[7]['revision'],f'downstream mismatch at {stage}')
            if entry['phase'] in ('stale','insufficient','review'):
                names(entry,'actor','reference')
                reviewed = entry['reviewed_attempt']
                target = 0 if entry['phase']=='stale' else entry['attempt']
                require(type(reviewed) is int and reviewed==target,
                        f'review authority at {stage}')
                decision = 'ConfirmedSucceeded' if entry['phase']=='review' else 'Refused'
                require(entry['decision']==decision, f'review decision at {stage}')
            else:
                require(all(entry.get(field) is None for field in
                            ('decision','actor','reference','reviewed_attempt')),
                        f'unexpected review at {stage}')
        matched.append(dict(kind=kind,operation=op,receipt=primary['receipt'],
                            downstream_receipt=child['receipt'],reference=events[6]['reference']))
    return dict(matched=matched,requests=len(requests),effects=len(effects),human_review_required=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('plan','parked','ledger','journal'):
        parser.add_argument(field,type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(match(*(json.loads(p.read_text(),object_pairs_hook=unique)
                                 for p in vars(args).values()))))
    except (KeyError,TypeError,ValueError,OSError,AttributeError) as exc:
        parser.error(str(exc))
