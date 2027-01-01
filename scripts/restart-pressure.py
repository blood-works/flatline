"""Bounded restart comparisons on synthetic journals and a disposable PG16 server."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack, closing
import hashlib
import json
import os
from pathlib import Path
import select
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit

from operations import CLIENTS, LIMITS, build, require, trial

# One variable changes per trial. Keep one baseline on either side of the run.
MODES = ("before", "lock", "cpu", "writes", "after")
SCHEDULES = (("sqlite", 8, 128), ("pg", 1, 256), ("sqlite", 32, 256))
HOLD_S = 1
CPU_TASKS = 2
CPU = """
import sys, select, time
start = time.process_time()
print('ready', flush=True)
until = time.monotonic()+50
while time.monotonic() < until and not select.select([sys.stdin], [], [], 0)[0]:
    sum(range(100000))
print(time.process_time()-start)
"""


@contextmanager
def writer(t):
    """Return a private connection, never a store connection or an inherited PG URL."""
    target = urlsplit(t.url)
    env = dict(t.env, PGPASSWORD=os.environ['PGPASSWORD'], PGSSLMODE='disable')
    with subprocess.Popen(['psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
                           '-p', str(target.port), '-U', 'postgres', target.path[1:]],
                          env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        def query(sql):
            proc.stdin.write(sql + ';\n')
            proc.stdin.flush()
            require(select.select([proc.stdout], [], [], 5)[0], "pressure SQL timeout")
            result = proc.stdout.readline().strip()
            require(result, "pressure SQL failed")
            return result
        try:
            yield query, int(query("SELECT pg_backend_pid()"))
        finally:
            proc.kill()
            proc.wait(5)


class Probe:
    def __init__(self, mode):
        self.mode = mode
        self.pid = 0
        self.other_pid = 0
        self.stats = dict(lock_samples=0, wal_samples=0, samples=0)

    def clients(self, t):
        # Count every worker, including idle clients. Exclude only the
        # fixture connections identified before the starting signal.
        counts = t.psql("SELECT count(*), count(*) FILTER (WHERE wait_event_type='Lock'), "
                        "count(*) FILTER (WHERE wait_event IN ('WALSync','WALWrite')) "
                        + CLIENTS + f" AND pid NOT IN ({self.pid},{self.other_pid})")
        total, locks, wal = map(int, counts.split('|'))
        self.stats['lock_samples'] += locks
        self.stats['wal_samples'] += wal
        self.stats['samples'] += total
        return total

    def compete(self, t, armed, stop):
        # For writes, use a different file on the same disk or a separate
        # table in the scratch database. Never change the workflow tables.
        with ExitStack() as stack:
            if not t.url and self.mode == 'writes':
                db = stack.enter_context(closing(sqlite3.connect(t.folder / 'load.db', isolation_level=None)))
                db.execute('PRAGMA journal_mode=WAL')
                db.execute('PRAGMA synchronous=FULL')
                db.execute('CREATE TABLE pressure (n INTEGER)')
                db.execute('INSERT INTO pressure VALUES(0)')
            elif t.url:
                query, self.pid = stack.enter_context(writer(t))
                if self.mode == 'writes':
                    query("CREATE TABLE pressure(n int); INSERT INTO pressure VALUES(0) RETURNING n")
            if self.mode in ('lock', 'combined'):
                if t.url:
                    query("BEGIN; LOCK TABLE intents IN ACCESS EXCLUSIVE MODE; SELECT 1")
                else:
                    # A transaction begins before the workers receive the go signal.
                    db_lock = stack.enter_context(closing(sqlite3.connect(t.folder / 'journal.db')))
                    db_lock.execute('BEGIN IMMEDIATE')
                start = time.monotonic()
                armed.set()
                stop.wait(HOLD_S)
                if t.url:
                    query("ROLLBACK; SELECT 1")
                else:
                    db_lock.rollback()
                self.stats['held_ms'] = round(1000*(time.monotonic()-start), 2)
            else:
                start = time.monotonic()
                count = 0
                while not stop.is_set() and time.monotonic()-start < LIMITS['drain_s']+5:
                    if t.url:
                        count = int(query("UPDATE pressure SET n=n+1 RETURNING n"))
                    else:
                        db.execute("UPDATE pressure SET n=n+1")
                        count += 1
                    armed.set()
                    stop.wait(.01)
                self.stats['commits'] = count

    @contextmanager
    def run(self, t):
        if self.mode == 'combined':
            cpu, writes = Probe('cpu'), Probe('writes')
            try:
                # Take the timed lock last, immediately before the gate opens.
                with cpu.run(t), writes.run(t):
                    self.other_pid = writes.pid
                    with self.background(t):
                        yield
            finally:
                for source, key in [(cpu, 'cpu_s'), (writes, 'commits')]:
                    if key in source.stats:
                        self.stats[key] = source.stats[key]
        else:
            with self.background(t):
                yield

    @contextmanager
    def background(self, t):
        if self.mode == 'cpu':
            with ExitStack() as stack:
                children = []
                for _ in range(CPU_TASKS):
                    proc = subprocess.Popen([sys.executable, '-c', CPU], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
                    stack.callback(proc.wait, timeout=5)
                    stack.callback(proc.kill)
                    children.append(proc)
                    require(select.select([proc.stdout], [], [], 5)[0] and
                            proc.stdout.readline() == b'ready\n', 'CPU task startup')
                yield
                self.stats['cpu_s'] = [round(float(child.communicate(b'!', timeout=5)[0]), 3)
                                       for child in children]
                require(all(child.returncode == 0 for child in children) and min(self.stats['cpu_s']) > 0,
                        'CPU task lost')
        elif self.mode in ('lock', 'writes', 'combined'):
            armed, stop = threading.Event(), threading.Event()
            with ThreadPoolExecutor(max_workers=1) as pool:
                task = pool.submit(self.compete, t, armed, stop)
                try:
                    require(armed.wait(8), 'pressure task startup')
                    yield
                finally:
                    stop.set()
                    task.result(timeout=10)
            if self.mode in ('lock', 'combined'):
                require(self.stats['held_ms'] >= HOLD_S*1000, 'lock released early')
                require(not t.url or self.stats['lock_samples'], 'no worker observed waiting on PG lock')
            else:
                require(self.stats['commits'] > 1, 'no competing writer')
        else:
            yield


def measure(binary, evaluated, port, modes=MODES):
    print(json.dumps(dict(evaluated=evaluated, sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                          limits=LIMITS, host_cpus=os.cpu_count(), hold_s=HOLD_S, cpu_tasks=CPU_TASKS)), flush=True)
    failures = 0
    for store, workers, size in SCHEDULES:
        for mode in modes:
            probe = Probe(mode)
            item = dict(store=store, workers=workers, size=size, mode=mode, observed=probe.stats)
            try:
                result = trial(binary, store, port, workers, size, False, probe=probe)
                item.update({k: result[k] for k in ('active', 'idle', 'progress', 'items_per_s')})
                item['version'] = result['plans']['backlog']['version']
                item['p99_ns'] = {k:v['p99'] for k,v in result['latency_ns'].items() if k.startswith('active_')}
            except (RuntimeError, subprocess.SubprocessError) as error:
                failures += 1
                item['failure'] = str(error)
            print(json.dumps(item), flush=True)
    require(not failures, f'{failures} failed pressure schedules')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-port', required=True, type=int)
    parser.add_argument('--combined', action='store_true', help='run all three interventions together')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        measure(*build(Path(work)), args.pg_port, ('combined',) if args.combined else MODES)
