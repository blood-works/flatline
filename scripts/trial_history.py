"""Stream independent expectations and two recorded histories. Never dispatch work."""
import argparse
from contextlib import ExitStack
from decimal import Decimal, InvalidOperation
from itertools import zip_longest
import json
from pathlib import Path
import sys

END = object()
FIELDS = ('input', 'tick_ns', 'state', 'revision', 'commands', 'payloads',
          'attempts', 'timers', 'signals', 'children', 'receipts')
EXTRA = ('outcome', 'audit', 'requests', 'effects', 'operator', 'schedule', 'entropy')


def canonical(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':'))


def mismatch(index, old, new, previous):
    row = old if old is not END else new
    context = dict(index=index, input=row['input'], tick_ns=row['tick_ns'], prior_receipts=previous)
    if old is END or new is END:
        return dict(**context, field='decision', expected=None if old is END else old,
                    actual=None if new is END else new)
    for field in dict.fromkeys((*FIELDS, *EXTRA, *sorted(old.keys() | new.keys()))):
        if field not in old and field not in new:
            continue
        if field not in old or field not in new or canonical(old[field]) != canonical(new[field]):
            result = dict(**context, field=field, expected=old.get(field), actual=new.get(field))
            if field not in old or field not in new:
                result['missing_from'] = 'expected' if field not in old else 'actual'
            return result
    return None


def difference(before, after):
    previous = {}
    for index, (old, new) in enumerate(zip_longest(before, after, fillvalue=END)):
        found = mismatch(index, old, new, previous)
        if found:
            return found
        previous = old['receipts']
    return None


def distinct(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate field {key}')
        result[key] = value
    return result


def checked_float(token):
    """Require the JSON number to survive conversion to the report format."""
    value = float(token)
    try:
        if Decimal(token) == Decimal(str(value)):
            return value
    except InvalidOperation:
        pass
    raise ValueError(f'number loses precision in history report: {token}')


def record(line):
    obj = json.loads(line, object_pairs_hook=distinct, parse_float=checked_float)
    if not isinstance(obj, dict):
        raise ValueError('expected JSON object')
    canonical(obj)  # also excludes infinities and NaN
    return obj


def manifest(stream, role):
    head = record(stream.readline())
    if head.get('role') != role or head.get('store') not in ('sqlite','pg'):
        raise ValueError(f'invalid role or store for {role}')
    for field in ('application','scenario','revision','blood','flatline','lock_sha256'):
        if not isinstance(head.get(field),str) or not head[field].strip():
            raise ValueError(f'missing {field} for {role}')
    digest = head['lock_sha256']
    if len(digest) != 64 or set(digest) - set('0123456789abcdef'):
        raise ValueError(f'invalid lock digest for {role}')
    for field in ('seed','steps'):
        if type(head.get(field)) is not int or head[field] < int(field=='steps'):
            raise ValueError(f'invalid {field} for {role}')
    return head


def rows(stream):
    for index, line in enumerate(stream):
        value = record(line)
        for field in (*FIELDS, *EXTRA):
            if field not in value:
                raise ValueError(f'missing {field} at decision {index}')
        for field in ('revision','tick_ns'):
            if type(value[field]) is not int or not 0 <= value[field] < 2**64:
                raise ValueError(f'invalid {field} at decision {index}')
        for field in ('commands','payloads','requests','effects','audit'):
            if not isinstance(value[field],list):
                raise ValueError(f'invalid {field} at decision {index}')
        for field in ('attempts','timers','signals','children','receipts'):
            if not isinstance(value[field],dict):
                raise ValueError(f'invalid {field} at decision {index}')
        if len(value['commands']) != len(value['payloads']):
            raise ValueError(f'unpaired commands and payloads at decision {index}')
        yield value


def compare(streams):
    roles = ('expected','historical','candidate')
    headers = {role:manifest(stream,role) for role,stream in zip(roles,streams,strict=True)}
    plan = headers['expected']
    for key in ('store','application','scenario','seed'):
        if any(h[key] != plan[key] for h in headers.values()):
            raise ValueError(f'mismatched {key}')
    previous = {}
    count = 0
    for index, (wanted, old, new) in enumerate(zip_longest(*map(rows,streams),fillvalue=END)):
        for role, actual in [('historical',old),('candidate',new)]:
            if wanted is END and actual is END:
                continue
            found = mismatch(index, wanted, actual, previous)
            if found:
                # One field identifies the difference. Retain both rows for replay
                # when the input, clock and consequent commands change together.
                decisions = {'expected': None if wanted is END else wanted,
                             role: None if actual is END else actual}
                return dict(match=False, source=role, manifests=headers, first=found,
                            decisions=decisions)
        previous = wanted['receipts']
        count += 1
    if not count or any(count != h['steps'] for h in headers.values()):
        raise ValueError(f'incomplete capture, observed {count} decisions')
    return dict(match=True, steps=count, manifests=headers)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for role in ('expected','historical','candidate'):
        parser.add_argument(role, type=Path)
    args = parser.parse_args()
    try:
        with ExitStack() as stack:
            result = compare([stack.enter_context(p.open(encoding='utf8')) for p in vars(args).values()])
        print(canonical(result))
        sys.exit(0 if result['match'] else 1)
    except (ValueError,OSError) as error:
        parser.error(str(error))
