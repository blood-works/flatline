"""U11. Force two importers to review the same damaged v1 order."""
import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import re
import select
import subprocess
import tempfile
import time

from reservations import activity, copy_database, demo, ops, path, request, sql, upgrade, wait


def until(child, pattern):
    received = b''
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if not select.select([child.stdout], [], [], 1)[0]:
            continue
        chunk = child.stdout.read(4096)
        if not chunk:
            raise RuntimeError('import process stopped before checkpoint')
        received += chunk
        match = re.search(pattern, received)
        if match:
            return match
    raise TimeoutError('import checkpoint')


@contextmanager
def before_append(binary, db):
    env = {k: v for k, v in os.environ.items()
           if k not in {'DATABASE_URL', 'FLATLINE_PG_URL', 'FLATLINE_SQLITE_PATH'}}
    cmd = [binary, '--port', '0', '--upgrade-v1-offline']
    if isinstance(db, Path):
        cmd.extend(['--sqlite', db])
    else:
        env['FLATLINE_PG_URL'] = db
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=0) as child:
        try:
            until(child, rb'(?m)^INSPECTED\n')
            yield child
        finally:
            child.kill()
            child.wait(timeout=10)


def review(port, old):
    row = request(port, path('broken'))
    assert request(port, '/queues/payments')['paused']
    assert row['envelope'] == dict(old['envelope'], state_json='{', definition_version=0, closure='Open')
    assert row['intents'] == [dict(i, retry_profile=None) for i in old['intents']]
    prior = old['audit_log']
    assert row['audit_log'][:len(prior)] == prior
    new = row['audit_log'][len(prior):]
    assert new
    for seq, entry in enumerate(new, len(prior) + 1):
        assert entry == dict(new[0], seq=seq, at_ns=entry['at_ns'])
        assert entry['event_name'] == 'legacy_input_blocked' and entry['kind'] == 'TransitionRejected'
        assert entry['revision'] == old['envelope']['revision']
    return [e['seq'] for e in new]


def trial(candidate, instrumented, db, old, case):
    if case == 'sequential':
        with demo(candidate, db, upgrade=True) as p:
            seen = review(p, old)
        assert len(seen) == 1
    else:
        with before_append(instrumented, db) as child:
            with demo(candidate, db) as p:
                seen = review(p, old)
            assert len(seen) == 1
            if case == 'resume':
                child.stdin.write(b'1')
                child.stdin.flush()
                port = int(until(child, rb'127\.0\.0\.1:(\d+)\s')[1])
                seen = review(port, old)
    snapshot = ops['snapshot'](db)
    for _ in range(2):
        with demo(candidate, db) as p:
            assert review(p, old) == seen
        assert ops['snapshot'](db) == snapshot
    return seen


def run(old, candidate, instrumented, port):
    failures = []
    for engine in (['sqlite', 'pg'] if port else ['sqlite']):
        with tempfile.TemporaryDirectory() as root:
            def database(name):
                return nullcontext(Path(root)/name) if engine == 'sqlite' else ops['postgres'](port)
            with database('source') as source:
                if engine == 'pg':
                    assert sql(source, 'SHOW server_version').startswith('16.')
                with demo(old, source) as p:
                    request(p, '/queues/payments/pause', {})
                    upgrade['submit'](p, 'broken', False)
                    row = wait(p, path('broken'), lambda d: any(i['activity_name'] == 'charge_payment'
                                                               for i in d['intents']))
                    charge = activity(row, 'charge_payment')
                    assert (charge['status'], charge['attempt']) == ('Pending', 0)
                original = ops['snapshot'](source)
                for case in ('sequential', 'abandon', 'resume'):
                    with database(case) as db:
                        copy_database(source, db)
                        sql(db, "UPDATE workflows SET state_json='{' WHERE workflow_id='order:broken'")
                        seen = trial(candidate, instrumented, db, row, case)
                    assert ops['snapshot'](source) == original
                    result = dict(engine=engine, case=case, review_sequences=seen,
                                  definition=0, charge_attempt=charge['attempt'], stable_reopens=2)
                    print(json.dumps(result), flush=True)
                    if len(seen) != 1:
                        failures.append(result)
    assert not failures, failures


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('old', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('instrumented', type=Path)
    parser.add_argument('--pg-port', type=int)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    binaries = [f.resolve() for f in (args.old, args.candidate, args.instrumented)]
    assert [subprocess.check_output([f, '--version'], text=True).strip() for f in binaries] == ['0.1.0','0.1.1','0.1.1']
    run(*binaries, args.pg_port)
