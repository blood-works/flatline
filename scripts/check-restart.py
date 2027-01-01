"""Check a full local operations trial before adding it to the evidence log."""
import copy
import json
from pathlib import Path
import re
import sys

from operations import LIMITS, require

SLOTS = {(s, w, interrupted) for s in ('sqlite', 'pg')
         for w, interrupted in [(1, False), (8, False), (32, False), (8, True)]}


def verify(report):
    metadata, *runs = report
    require(metadata['limits'] == LIMITS and metadata['compiler'].startswith('blood 0.0.28 '), 'environment')
    for field in ('evaluated', 'sha256'):
        require(re.fullmatch('[a-f0-9]{64}', metadata[field]), field)
    require(len(runs) == len(SLOTS) and
            {(r['store'], r['workers'], r['interrupted']) for r in runs} == SLOTS, 'selection')
    size = runs[0]['size']
    require(size in (64, 128, 256), 'backlog')
    for r in runs:
        n = r['workers']
        require(r['size'] == size and r['items_per_s'] > 0, 'inconsistent backlog')
        for phase in ('active', 'idle'):
            sample = r[phase]
            require(0 < sample['sampled_worker_rss_kib'] <= LIMITS['worker_rss_kib'] * n, 'memory')
            if size == 256:
                require(0 < sample['ready_worker_rss_kib'] <= sample['sampled_worker_rss_kib'], 'ready memory')
            require(0 <= sample['startup_ms'] < 1000 * LIMITS['startup_s'], 'startup')
            require(0 < sample['drain_ms'] < 1000 * LIMITS['drain_s'], 'drain')
            require(sample['peak_pg_connections'] == (n if r['store'] == 'pg' else 0), 'connections')
            plan = r['plans']['backlog' if phase == 'active' else 'idle']
            require(plan['version'].startswith('16.' if r['store'] == 'pg' else 'bsqlite 0.1.0 '), 'version')
            require(all(plan[k] for k in ('claim', 'heartbeat', 'lookup', 'review')), 'plan')
        for queue, expected in [('busy', 5*size//8), ('minor', size//8)]:
            q = r['progress'][queue]
            require(q['count'] == expected and 0 < q['first_ms'] < 1000 * LIMITS['first_progress_s'], queue)
        latency = dict(r['latency_ns'], idle_heartbeat=r['idle_heartbeat_ns'])
        for phase in ('active', 'idle'):
            # drain() samples both operations every turn and stops after two
            # empty turns per worker. Only one retry can complete per turn.
            turns = latency[f'{phase}_claim']['n']
            reviews = latency[f'{phase}_review']['n']
            require(type(turns) is int and type(reviews) is int and turns == reviews,
                    f'{phase} sample pair')
            if phase == 'active':
                completed = sum(r['progress'][q]['count'] for q in ('busy', 'minor'))
                # Each worker begins on busy, alternates queues and ends with
                # one empty poll on each. At most n busy polls are unpaired.
                minimum = max(completed + 2*n, 2*r['progress']['busy']['count'] + n)
                require(minimum <= turns <= 1024*n, 'active turns')
            else:
                require(turns == 2*n, 'idle turns')
            for op in ('claim', 'review', 'heartbeat'):
                sample = latency[f'{phase}_{op}']
                require(sample['n'] > 0 and 0 < sample['p50'] <= sample['p95'] <= sample['p99'], op)
                if size == 256:
                    require(sample['p99.9'] >= sample['p99'], 'tail latency')
                if op == 'heartbeat':
                    require(sample['n'] == (3*size//4 if phase == 'active' else 64), 'heartbeat sample')


def main(path):
    report = list(map(json.loads, path.read_text().splitlines()))
    verify(report)
    stalled = copy.deepcopy(report)
    stalled[-1]['progress']['minor']['first_ms'] = LIMITS['first_progress_s'] * 1000
    controls = [(report[:-1], 'selection'), (stalled, 'minor')]
    for phase in ('active', 'idle'):
        truncated = copy.deepcopy(report)
        samples = truncated[1]['latency_ns']
        samples[f'{phase}_review']['n'] = 1
        controls.append((copy.deepcopy(truncated), f'{phase} sample pair'))
        samples[f'{phase}_claim']['n'] = 1
        controls.append((truncated, f'{phase} turns'))
    for broken, target in controls:
        try:
            verify(broken)
        except RuntimeError as error:
            if str(error) == target:
                continue
            raise
        raise RuntimeError('Accepted ' + target)
    print('Verified eight restart schedules. Missing, stalled and truncated samples rejected.')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
