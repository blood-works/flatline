"""Independent, closed list of required release scenarios in the fault harness."""
import json

# Do not generate this list from the test loops. A dropped case must be visible.
REQUIRED = {
    'journal': ('candidate', 'historical'),
    'legacy_collision': ('Pending', 'Processed'),
    'submission': ('partial', 'cancelled'),
    'lease_boundary': ('historical',),
    'retry-and-lease': ('historical',),
    'catalogue': ('candidate', 'historical'),
    'payment_commit': ('aborted', 'race', 'lost'),
    'completion': (255, 256, 257, 'delayed', 'lost'),
    'children': ('report-first', 'completion-first', 'late', 'conflicts'),
    'wait_registration': ('before', 'during', 'after', 'cut-pending', 'cut-arrival'),
    'active_wake': ('settled', 'stopped'),
    'three_way': (
        'payment/cancel/timeout', 'payment/timeout/cancel',
        'cancel/payment/timeout', 'cancel/timeout/payment',
        'timeout/payment/cancel', 'timeout/cancel/payment',
    ),
    'compensation': ('success', 'one-step', 'uncertain', 'failed', 'legacy'),
    'restore': (1, 11),
}
RELEASE = frozenset((store, group, case) for store in ('sqlite', 'pg')
                    for group, cases in REQUIRED.items() for case in cases)


def required_for(live, historical, boundaries, restore):
    return {row for row in RELEASE
            if (live or row[0] != 'pg')
            and (historical or (row[1] not in ('legacy_collision', 'submission') and row[2] not in ('historical', 'legacy')))
            and (restore or row[1] != 'restore')
            and (boundaries or row[1] in ('journal', 'submission', 'lease_boundary', 'retry-and-lease', 'legacy_collision', 'restore'))}


def verify(observed, requested, release):
    if release and requested != RELEASE:
        raise ValueError('A release requires both stores and every scenario')
    if not requested or not requested <= RELEASE:
        raise ValueError('Empty or unknown selection')
    seen = set(observed)
    if len(seen) != len(observed):
        raise ValueError('Duplicate result in fault verdict')
    if seen != requested:
        raise ValueError(f'Incomplete fault verdict. Missing {requested-seen}. Unexpected {seen-requested}.')


def passed(observed, url, group, case, **evidence):
    store = 'pg' if url else 'sqlite'
    if isinstance(case, tuple):
        case = '/'.join(case)
    observed.append((store, group, case))
    print(json.dumps(dict(store=store, scenario=group, case=case, **evidence)), flush=True)
