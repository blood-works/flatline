"""FL-18/20 · C098/U11. Stop test-only migrators and recover with the clean binary."""
import argparse
from contextlib import contextmanager, nullcontext
import hashlib
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import tempfile
import time

from reservations import copy_database, demo, ops, request, sql, upgrade, wait

POINTS = ('schema', 'definition_version', 'request_identity', 'retry_profile_json',
          'required_children_json', 'closure', 'claim_generation', 'claimed_at_ns', 'processed_by',
          'layout', 'remove_v1_marker', 'insert_v2_markers', 'check_protocol',
          'before_binding', 'first_binding')
ACTIVE = {'schema_version':'2', 'reader_version':'2', 'writer_version':'2',
          'active_protocol':'2', 'migration_state':'active'}


def read(db, query):
    rows = sql(db, query)
    if isinstance(rows, str):
        return [tuple(line.split('|')) for line in rows.splitlines()]
    return [tuple(str(field) for field in row) for row in rows]


@contextmanager
def hold_pg(db, step):
    # An independent session holds just this one checkpoint in the test database.
    with subprocess.Popen(['psql','-X','-qAt','-v','ON_ERROR_STOP=1',*ops['pg_args'](db)],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as lock:
        try:
            lock.stdin.write(f"SELECT 'held' FROM pg_advisory_lock(32619,{step});\n")
            lock.stdin.flush()
            assert select.select([lock.stdout], [], [], 10)[0]
            assert lock.stdout.readline().strip()=='held'
            yield
        finally:
            lock.stdin.close()
            lock.wait(timeout=10)
        assert lock.returncode==0


def interrupt(binary, db, folder, step):
    env = {k:v for k,v in os.environ.items() if k not in
           ('DATABASE_URL','FLATLINE_PG_URL','FLATLINE_SQLITE_PATH')}
    command = [binary, '--port', '0', '--upgrade-v1-offline']
    if isinstance(db, Path):
        command.extend(['--sqlite', db])
    else:
        env['FLATLINE_PG_URL'] = db
    via_pg = not isinstance(db, Path) and step <= 13
    if not via_pg:
        (folder / f'pause-{step}').touch()
    with (hold_pg(db, step) if via_pg else nullcontext()):
        with subprocess.Popen(command, cwd=folder, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE) as child:
            try:
                deadline = time.monotonic() + 20
                marker = folder / 'arrived'
                while True:
                    assert child.poll() is None, (step, 'migrator exited before checkpoint', child.returncode)
                    assert time.monotonic() < deadline, (step, 'checkpoint timeout')
                    assert not select.select([child.stdout], [], [], 0)[0], (step, 'unexpected startup')
                    if via_pg:
                        held = read(db, "SELECT count(*) FROM pg_locks WHERE locktype='advisory' "
                                    "AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) "
                                    f"AND classid=32619 AND objid={step} AND objsubid=2 AND NOT granted")
                        if held == [('1',)]:
                            break
                    elif marker.is_file() and marker.read_text() == str(step):
                        break
                    time.sleep(.01)
            finally:
                child.kill()
                child.wait(timeout=10)
            assert child.returncode == -signal.SIGKILL
    # The database server may need to finish its current SQL batch after the
    # client dies. Wait for the migration transaction to end before inspection.
    if via_pg:
        sql(db, "SET statement_timeout='10s'; SELECT pg_advisory_xact_lock(7345291042184930117)")


def seed(old, db):
    with demo(old, db, seed=True) as p:
        complete = wait(p, ops['complete'], upgrade['completed'])
        parked = wait(p, ops['parked'], lambda d: json.loads(d['envelope']['state_json']).get('unknown_charge_key'))
        [charge] = request(p, '/intents/unknown-outcomes')
        assert charge['attempt']==1 and charge['status']=='UnknownOutcome'
        assert charge['idempotency_key']==json.loads(parked['envelope']['state_json'])['unknown_charge_key']
    assert dict(read(db,'SELECT key,value FROM schema_meta'))=={'schema_version':'1'}
    return complete, parked, charge


def recover(candidate, db, before, legacy, step):
    complete, parked, charge = legacy
    if step <= 13:
        assert ops['snapshot'](db)==before, (step, 'partial pre-commit state')
        markers = {'schema_version':'1'}
        bindings = 0
    else:
        markers = ACTIVE
        bindings = step - 14
        assert read(db, 'SELECT definition_version FROM workflows ORDER BY 1') == (
            [('0',)] * (2-bindings) + [('1',)] * bindings)
        assert read(db, "SELECT count(*) FROM audit_log WHERE kind='DefinitionMigrated'")==[(str(bindings),)]
    assert dict(read(db,'SELECT key,value FROM schema_meta'))==markers
    stable = None
    for attempt in range(3):
        with demo(candidate, db, upgrade=step <= 13 and attempt == 0) as p:
            assert dict(read(db,'SELECT key,value FROM schema_meta'))==ACTIVE
            for original, path in ((complete,ops['complete']), (parked,ops['parked'])):
                upgrade['verify_binding'](original, request(p,path))
            assert request(p,'/intents/unknown-outcomes')['items']==[dict(charge, retry_profile=None)]
        current = ops['snapshot'](db)
        if stable is None:
            stable = current
        assert stable == current, (step, attempt, 'reopen changed durable rows')
    return dict(checkpoint=POINTS[step-1], stage=step, schema_before_restart=int(markers['schema_version']),
                bindings_before_restart=bindings, stable_reopens=2, parked_attempt=charge['attempt'])


def run(old, candidate, instrumented, port, steps):
    for engine in (['sqlite','pg'] if port else ['sqlite']):
        with tempfile.TemporaryDirectory() as root:
            def database(name):
                return nullcontext(Path(root)/name) if engine=='sqlite' else ops['postgres'](port)
            with database('source') as source:
                if engine=='pg':
                    assert sql(source, 'SHOW server_version').startswith('16.')
                legacy = seed(old, source)
                before = ops['snapshot'](source)
                for step in steps:
                    with database('copy-'+str(step)) as db, tempfile.TemporaryDirectory() as folder:
                        copy_database(source, db)
                        interrupt(instrumented, db, Path(folder), step)
                        result = recover(candidate, db, before, legacy, step)
                    assert ops['snapshot'](source)==before
                    print(json.dumps(dict(engine=engine, **result)),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('old',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('instrumented',type=Path)
    parser.add_argument('--pg-port',type=int)
    parser.add_argument('--steps',nargs='+',type=int,choices=range(1,len(POINTS)+1))
    args=parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    binaries = [f.resolve() for f in (args.old,args.candidate,args.instrumented)]
    assert [subprocess.check_output([f,'--version'],text=True).strip() for f in binaries]==['0.1.0','0.1.1','0.1.1']
    assert len({hashlib.sha256(f.read_bytes()).hexdigest() for f in binaries})==3
    run(*binaries,args.pg_port,args.steps or range(1,len(POINTS)+1))
