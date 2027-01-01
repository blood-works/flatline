"""Reproduce the local SimFS calibration or validate a saved paired run."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import subprocess
import time

CASES = [('steady', 120, 10), ('chaos', 120, 10), ('combined', 240, 10), ('combined', 120, 100)]


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def run(binary, folder):
    folder.mkdir(parents=True, exist_ok=False)
    for profile, ticks, end in CASES:
        cmd = [binary, 'run', '--profile', profile, '--ticks', str(ticks),
               '--seeds', f'0:{end}', '--store', 'simfs', '--json']
        for index in (1, 2):
            name = f'sim-{profile}-{ticks}-{index}'
            started = time.monotonic()
            proc = subprocess.run(cmd, capture_output=True, timeout=900)
            elapsed = time.monotonic() - started
            (folder / (name + '.json')).write_bytes(proc.stdout)
            if proc.returncode:
                (folder / (name + '.err')).write_bytes(proc.stderr)
                proc.check_returncode()
            row = json.loads(proc.stdout)
            seeds = row.pop('results')
            require([s['seed'] for s in seeds] == list(range(end)), name)
            require(all(s['drained'] and not s['violations'] and not s['double_executions']
                        and s['ticks_executed'] == ticks for s in seeds), name)
            row.update(run=name, seconds=round(elapsed, 3), sha256=hashlib.sha256(proc.stdout).hexdigest())
            print(json.dumps(row), flush=True)
            yield row


def verify(rows):
    iterator = iter(rows)
    for profile, ticks, end in CASES:
        first = None
        for index in (1, 2):
            row = next(iterator, None)
            name = f'sim-{profile}-{ticks}-{index}'
            require(row and row['run'] == name and row['profile'] == profile and row['store'] == 'simfs', name)
            require(row['seconds'] > 0 and row['seed_start'] == 0 and row['seed_end'] == row['seeds_run'] == end,
                    'incomplete run ' + name)
            require(row['all_drained'] and row['total_workflows'] > 0 and row['total_transitions'] > 0
                    and row['total_worker_crashes'] > 0 and row['disk_crashes_survived'] > 0
                    and row['total_violations'] == row['total_double_executions'] == 0, 'trial failed ' + name)
            require(re.fullmatch('[0-9a-f]{64}', row['sha256']), 'missing digest ' + name)
            comparable = {k: v for k, v in row.items() if k not in ('seconds', 'run', 'same')}
            require(first is None or first == comparable, 'replay differs ' + name)
            first = comparable
    require(next(iterator, None) is None, 'unexpected trial')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--saved', type=Path)
    source.add_argument('--binary', type=Path)
    parser.add_argument('--artifacts', type=Path)
    args = parser.parse_args()
    if args.saved:
        verify(map(json.loads, args.saved.read_text().splitlines()))
    elif args.artifacts:
        verify(run(args.binary.resolve(), args.artifacts))
    else:
        parser.error('choose a new output folder with --artifacts')
