"""Require both builds and all eight historical comparison results in CI."""
from pathlib import Path
import re
import sys

from trial_history import canonical, record

BASELINE = Path(__file__).resolve().parents[1]/'docs/core-tickets/history-fork.jsonl'
COMMANDS = ('5:batch/1/0/6:charge','5:batch/1/1/4:ship')


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def logical(row):
    if 'clocks' not in row:
        return row
    old, current = row['clocks']
    for upgraded, clocks in enumerate((old,current)):
        keys = {*COMMANDS, *(key+'/settle' for key in COMMANDS)}
        if upgraded:
            keys.add('migration')
            require(type(clocks['migration']) is int and clocks['migration'] > 1,'migration clock')
        require(clocks.keys()==keys,'missing or unexpected clock')
        for key in COMMANDS:
            start, end = clocks[key]
            at = clocks[key+'/settle']
            require(all(type(x) is int for x in (start,end,at)), 'lease time type')
            require((start>1 if upgraded else start==1) and end-start==3_600_000_000_000
                    and start<=at<end,'lease interval')
    return {k:v for k,v in row.items() if k!='clocks'}


def verify(rows):
    baseline = [record(line) for line in BASELINE.read_text().splitlines()]
    require(len(rows)==10 and len(baseline)==8,'need two builds and eight results')
    for legacy, build in zip((False,True),rows[:2]):
        require(build['legacy'] is legacy and build['wait_cut'] is False
                and build['boundary_clock'] is False,'wrong writer')
        for field in ('evaluated','sha256'):
            require(re.fullmatch('[0-9a-f]{64}',build[field]),f'invalid {field}')
    for field in ('evaluated','sha256'):
        require(rows[0][field]!=rows[1][field],f'identical writers by {field}')
    for i,(expected, actual) in enumerate(zip(baseline,rows[2:],strict=True)):
        require(canonical(logical(actual))==canonical(logical(expected)),
                f'history differs at result {i} on {expected["store"]}')


def read(lines):
    # The compiler can write its success banner to the same stream.
    return [record(line) for line in lines
            if not line.startswith('ok: built flatline.example.demo.main -> ')]


if __name__=='__main__':
    verify(read(sys.stdin))
    print('Both writers and all eight historical results verified.')
