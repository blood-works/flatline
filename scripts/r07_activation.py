"""FL-39 / R07. Local negative controls and synthetic activation only."""
import argparse
from contextlib import closing, nullcontext
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import subprocess
import tempfile

from fault_operations import Gateway
from fault_race import marker, prepared
from fault_transactions import ROOT, Trial, build, unpack

PROBE = runpy.run_path(str(ROOT / 'scripts/definition-protocol.py'))
FIRST = '5:batch/1/0/6:charge'
SECOND = '5:batch/1/1/6:charge'
VERSION = 'Flatline 0.1.1 / protocol 2'
SCOPE = 'synthetic-local-only'
if not __debug__:
    raise SystemExit('Enable Python assertions for the R07 probe')


def replace_once(path, old, new):
    source = path.read_text()
    assert source.count(old) == 1, (path, old)
    path.write_text(source.replace(old, new))


def writers(folder):
    """Use the existing isolated fault writer. Never patch the checkout."""
    base = build(folder)
    source = base.parent
    demo = source / 'apps/demo'
    assert 'version: "0.1.1"' in (demo/'package.blood').read_text()
    shutil.copyfile(ROOT/'scripts/r07_worker.blood.in', demo/'activation.blood')
    main = demo/'main.blood'
    replace_once(main, '        // Candidate operations',
                 '        _ if step.starts_with("r07-") => return activation_step(step)?')
    # Diagnostics are fixture instrumentation. Keep the underlying store error.
    replace_once(main, '=> "INVALID $detail"', f'=> "INVALID {VERSION} $detail"')
    for backend in ('pg', 'sqlite'):
        end = f')?\n            defer flatline.store.{backend}.Store.close'
        handler = ''') catch {
                flatline.workflow.StoreError.InvalidState { detail } => {
                    std.sys.Stdio.eprintln("INVALID VERSION $detail")
                    fail flatline.workflow.StoreError.InvalidState { detail }
                }
                err => fail err
            }'''
        replace_once(main, end, handler.replace('VERSION', VERSION) + end[2:])

    def compile_worker(name):
        check = subprocess.run(['blood', '--frozen', '--json', 'check', 'apps/demo/main.blood',
                                'apps/demo/activation.blood', 'packages/workflow/protocol.blood',
                                'packages/stores/pg/protocol.blood', 'packages/stores/sqlite/protocol.blood'],
                               cwd=source, stdout=subprocess.PIPE)
        report = json.loads(check.stdout)
        assert check.returncode == 0 and report['ok'] and not report['diagnostics'], report
        path = source/name
        subprocess.run(['blood', '--frozen', 'build', 'flatline.example.demo.main', '-o', path],
                       cwd=source, check=True)
        print(json.dumps(dict(scope=SCOPE, build=name, evaluated=report['evaluated'],
                              sha256=hashlib.sha256(path.read_bytes()).hexdigest())), flush=True)
        return path

    old = compile_worker('r07-v2')
    # Deliberately broken control. Startup still checks the marker, later
    # operations wrongly accept 3. Restore each file before building the reader.
    originals = {}
    for backend, handle in [('pg', 'conn'), ('sqlite', 'db')]:
        path = source/'packages/stores'/backend/'protocol.blood'
        originals[path] = path.read_text()
        line = f'    let _ = flatline.workflow.needs_journal_install(read_protocol(mut {handle})?, false)?'
        replace_once(path, line, f'    if read_protocol(mut {handle})?.active_protocol == "3" {{ return }}\n' + line)
    broken = compile_worker('r07-startup-only')
    for path, original in originals.items():
        path.write_text(original)

    # Experimental reader only. Underlying storage layout remains exactly v2.
    replace_once(source/'packages/workflow/protocol.blood', '    if isolated_v1 &&',
                 '''    if info == (JournalProtocol {
        schema_version: "2", reader_version: "2", writer_version: "2",
        active_protocol: "3", migration_state: "active"
    }) {
        return false
    }
    if isolated_v1 &&''')
    main.write_text(main.read_text().replace(VERSION, 'R07 synthetic 2+3'))
    return old, broken, compile_worker('r07-synthetic')


def activation(trial, commit):
    # One compare-and-swap plus the first new-format notification. A competing
    # activation must not enqueue a second notification. Never flip back to 2.
    sql = """
    UPDATE schema_meta SET value='3' WHERE key='active_protocol' AND value='2'
        AND (SELECT count(*) FROM schema_meta WHERE
            (key IN ('schema_version','reader_version','writer_version') AND value='2')
            OR (key='migration_state' AND value='active'))=4
    """
    insert = """INSERT INTO signals
        (signal_id,workflow_id,signal_name,payload_json,status,lease_expires_at_ns,created_at_ns,processed_at_ns)
        SELECT 'r07','batch','activate','{"protocol":3}','Pending',
               -9223372036854775808,-9223372036854775807,-9223372036854775808"""
    end = 'COMMIT' if commit else 'ROLLBACK'
    if trial.url:
        return int(trial.psql(f"""BEGIN;
            WITH switched AS ({sql} RETURNING key), sent AS ({insert} FROM switched RETURNING signal_id)
            SELECT count(*) FROM sent; {end};"""))
    with closing(sqlite3.connect(trial.folder/'journal.db')) as db:
        db.execute('BEGIN IMMEDIATE')
        count = db.execute(sql).rowcount
        if count:
            db.execute(insert)
        db.execute(end)
        return count


def sessions(trial):
    if not trial.url:
        return {}
    return json.loads(trial.psql("""
        SELECT coalesce(json_object_agg(pid,query_start),'{}') FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend';
    """))


def arm_update_probe(trial):
    # Detect reaching the first modifying statement, even if it would roll
    # back. The compatible worker must actually trip this before the ack.
    pending = "EXISTS(SELECT 1 FROM signals WHERE signal_id='r07' AND status='Pending')"
    if trial.url:
        trial.psql(f"""
            CREATE FUNCTION detect_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF {pending} THEN RAISE EXCEPTION 'r07-write'; END IF;
                RETURN NEW;
            END; $$;
            CREATE TRIGGER detect BEFORE UPDATE ON intents FOR EACH ROW EXECUTE FUNCTION detect_attempt();
        """)
    else:
        PROBE['sql'](trial.folder/'journal.db', f"""CREATE TRIGGER detect BEFORE UPDATE ON intents
            WHEN {pending} BEGIN SELECT RAISE(ABORT,'r07-write'); END""")


def release(child):
    child.stdin.write(b'1')
    child.stdin.flush()
    return marker(child)


def digest(snapshot):
    return hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()


def checkpoint(trial):
    # Compare raw metadata with the independently observed event, even when
    # the dual reader would accept a stale copy of the pre-activation database.
    if trial.url:
        meta = json.loads(trial.psql('SELECT json_object_agg(key,value) FROM schema_meta'))
    else:
        meta = dict(PROBE['sql'](trial.folder/'journal.db', 'SELECT key,value FROM schema_meta'))
    return dict(meta=meta, events=[[row['signal_id'], row['payload_json'], row['status']]
                                  for row in trial.state()['signals']],
                journal=digest(PROBE['snapshot'](trial.url or trial.folder/'journal.db')))


def check_boundary(before, active, observed, *, outcome='acknowledged'):
    """Compare a quiescent copy with the two reference cuts, never authorise writes."""
    expected = dict(schema_version='2', reader_version='2', writer_version='2',
                    active_protocol='2', migration_state='active')
    assert before['meta'] == expected and before['events'] == [], 'invalid rollback point'
    assert active['meta'] == dict(expected, active_protocol='3'), 'incomplete activation'
    assert active['events'] == [['r07', '{"protocol":3}', 'Pending']], 'torn activation record'
    for row in (before, active):
        assert re.fullmatch('[a-f0-9]{64}', row['journal'])
    assert active['journal'] != before['journal'], 'no durable change'
    if outcome == 'aborted':
        assert observed == before, 'aborted activation left a change'
        return 'v2 intact'
    if outcome == 'reply lost':
        # A stale copy can look exactly like a clean abort. Neither copy
        # establishes primary authority or the outcome of external sends.
        assert observed in (before, active), 'unrecognised activation state'
        return 'hold for reconciliation'
    assert outcome == 'acknowledged', 'missing activation outcome'
    assert observed == active, 'stale or divergent journal after activation'
    return 'activation retained'


def refusal(detail):
    assert detail.startswith(
        f'INVALID {VERSION} blocked journal JournalProtocol {{ schema_version: 2, reader_version: 2, '
        'writer_version: 2, active_protocol: 3, migration_state: active }. '
        'Requires schema 2, reader 2, writer 2 and active protocol 2. '
    ), detail


def query_time(raw):
    try:
        stamp = datetime.fromisoformat(raw)
    except (ValueError, TypeError) as error:
        raise AssertionError('invalid PostgreSQL query time') from error
    assert stamp.tzinfo is not None, 'missing PostgreSQL time zone'
    return stamp


def restart(old, step):
    with subprocess.Popen([old.binary], env=dict(old.env, FAULT_STEP=step), cwd=old.folder,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
        try:
            out, err = process.communicate(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            raise
        assert process.returncode == 1 and not out, (process.returncode, out, err)
        return process.pid, err.splitlines()[0]


def intent(rows, key):
    [item] = [r for r in unpack(rows['intents']) if r['idempotency_key'] == key]
    return item


def exercise(folder, url, old_binary, reader_binary, *, mutation=False):
    old, current = (Trial(folder, binary, url) for binary in (old_binary, reader_binary))
    db = url or folder/'journal.db'
    store = old.psql('SHOW server_version') if url else sqlite3.sqlite_version
    if url:
        assert store.startswith('16.'), store
    report = dict(scope=SCOPE, engine='pg' if url else 'sqlite', version=store,
                  database=url.split('/')[-1].split('?')[0] if url else folder.name,
                  refusals=[])
    gateway = Gateway(folder)
    for step in ('create', 'original'):
        assert old.kill(step) == 'COMMIT'
    # A new reader can read the old decisions. An aborted activation still
    # permits an ordinary v2 restart. No external action is replayed here.
    previous = checkpoint(old)
    assert current.read() == old.read()
    assert activation(old, False) == 1
    old.reopen_twice('aborted activation')
    assert checkpoint(old) == previous
    old.env['FAULT_KEY'] = FIRST
    assert old.kill('reserve') == 'COMMIT'
    initial = old.state()
    first = intent(initial, FIRST)
    assert (first['status'], first['attempt']) == ('InFlight', 1)
    assert intent(initial, SECOND)['status'] == 'Pending'
    assert gateway.reserve('batch/1', first) == 'send'
    assert gateway.capture(first, 1, lose_reply=True) is None
    assert current.read() == old.read()
    if not mutation:
        arm_update_probe(old)
    report['last_v2'] = checkpoint(old)
    with prepared(current, 'r07-reader') as reader:
        report['reader'] = reader.pid
        prior = sessions(old)
        with prepared(old, 'r07-claim') as claim:
            claiming = sessions(old)
            with prepared(old, 'r07-settle') as settle:
                settling = sessions(old)
                assert activation(old, True) == 1
                boundary = PROBE['snapshot'](db)
                report['active'] = checkpoint(old)
                assert activation(old, True) == 0
                assert PROBE['snapshot'](db) == boundary
                switched = current.reopen_twice('activated')
                report['reopened'] = checkpoint(current)
                check_boundary(report['last_v2'], report['active'], report['reopened'])
                [notice] = switched['signals']
                assert notice['status'] == 'Pending' and notice['signal_id'] == 'r07'
                assert dict(switched, signals=[]) == initial
                for step, child, before, opened in (
                    ('claim', claim, prior, claiming), ('settle', settle, claiming, settling)
                ):
                    detail = release(child)
                    after = PROBE['snapshot'](db)
                    if mutation:
                        # An open writer that ignores activation can steal
                        # the pending command even though cold startup refuses.
                        assert step == 'claim' and detail == 'COMMIT' and after != boundary
                        assert intent(old.state(), SECOND)['lease_owner'] == 'obsolete'
                        _, reason = restart(old, 'reserve')
                        refusal(reason)
                        return dict(scope=SCOPE, engine=report['engine'], mutation='obsolete claim committed')
                    refusal(detail)
                    assert after == boundary, (step, 'obsolete writer changed the journal')
                    backend = None
                    if url:
                        [backend] = opened.keys() - before.keys()
                        resumed = sessions(old)
                        assert resumed.keys() == settling.keys() and resumed[backend] != opened[backend]
                        backend = dict(pid=backend, opened=opened[backend], resumed=resumed[backend])
                    report['refusals'].append(dict(step=step, pid=child.pid, backend=backend,
                                                    detail=detail, journal=digest(after)))
        old.env['FAULT_KEY'] = SECOND
        for step in ('reserve', 'r07-settle'):
            pid, detail = restart(old, step)
            refusal(detail)
            after = PROBE['snapshot'](db)
            assert after == boundary
            report['refusals'].append(dict(step='restart-' + step, pid=pid, detail=detail,
                                            journal=digest(after)))
        current.env['FAULT_KEY'] = SECOND
        control = current.kill('reserve')
        assert ('r07-write' in control if url else control == 'BACKEND Error.Constraint'), control
        assert PROBE['snapshot'](db) == boundary
        report['update_probe'] = control
        assert release(reader) == 'COMMIT'

    current.env['FAULT_KEY'] = FIRST
    assert current.kill('park') == 'COMMIT'
    parked = current.reopen_twice('unknown')
    assert intent(parked, FIRST)['status'] == 'UnknownOutcome'
    assert current.kill('reserve') == 'NOT-CLAIMABLE'
    assert current.state() == parked
    current.env['FAULT_KEY'] = SECOND
    assert current.kill('reserve') == 'COMMIT'
    second = intent(current.state(), SECOND)
    assert gateway.reserve('batch/2', second) == 'send'
    assert gateway.capture(second, 12) == 43
    assert current.kill('receipt') == 'COMMIT'
    final = current.reopen_twice('continued work')
    assert intent(final, FIRST) == intent(parked, FIRST)
    assert final['workflows'] == initial['workflows']
    report['decisions'] = [[r['idempotency_key'], r['attempt'], r['status'], r['output_json']]
                           for r in sorted(unpack(final['intents']), key=lambda r: r['cmd_index'])]
    report['audit'] = [r['kind'] for r in sorted(unpack(final['audit_log']), key=lambda r: r['seq'])]
    report['signals'] = sorted([[s['signal_name'], s['status'], s['processed_by']]
                                for s in final['signals']])
    report['ledger'] = {name: [list(row) for row in gateway.inspect(name)]
                        for name in ('requests', 'captures', 'replies')}
    return report


def verify(report):
    """Check the fixed local trace. This cannot issue a cluster verdict."""
    assert report['scope'] == SCOPE and report['engine'] in ('pg', 'sqlite')
    assert report['database'] and report['version']
    check_boundary(report['last_v2'], report['active'], report['reopened'])
    rows = report['refusals']
    assert [row['step'] for row in rows] == ['claim', 'settle', 'restart-reserve', 'restart-r07-settle']
    pids = [report['reader'], *(row['pid'] for row in rows)]
    assert all(type(pid) is int and pid > 0 for pid in pids) and len(set(pids)) == 5
    for row in rows:
        refusal(row['detail'])
        assert row['journal'] == report['active']['journal'], row['step']
    backends = [row['backend'] for row in rows[:2]]
    if report['engine'] == 'pg':
        assert report['version'].startswith('16.') and report['database'].startswith('flatline_upgrade_')
        assert report['update_probe'] == 'BACKEND pg server error [P0001] r07-write'
        assert len({item['pid'] for item in backends}) == 2
        for item in backends:
            assert re.fullmatch('[1-9][0-9]*', item['pid'])
        # Both old workers are held before either is released. These are
        # query timestamps from the same server, not clocks across promotion.
        claim, settle = backends
        assert (query_time(claim['opened']) < query_time(settle['opened'])
                < query_time(claim['resumed']) < query_time(settle['resumed'])), 'inconsistent gate order'
    else:
        assert backends == [None, None] and report['update_probe'] == 'BACKEND Error.Constraint'
    expected = dict(
        decisions=[[FIRST, 1, 'UnknownOutcome', ''], [SECOND, 1, 'Succeeded', '43']],
        audit=['Initialized', 'TransitionAccepted', 'ActivityUnknownOutcome', 'ActivityCompleted'],
        signals=[['activate', 'Processed', 'reader'], ['activity.succeeded', 'Pending', ''],
                 ['activity.unknown_outcome', 'Pending', '']],
        ledger=dict(requests=[['shop', 'order-1-part-1', 1], ['shop', 'order-1-part-2', 12]],
                    captures=[['shop', 'order-1-part-1', 1, 12, 42], ['shop', 'order-1-part-2', 12, 12, 43]],
                    replies=[[43]]))
    for key, value in expected.items():
        assert json.dumps(report[key], sort_keys=True) == json.dumps(value, sort_keys=True), (key, report[key])


def run(binaries, pg_port):
    old, broken, reader = binaries
    for port in ([None, pg_port] if pg_port is not None else [None]):
        for mutation in (True, False):
            with tempfile.TemporaryDirectory() as tmp, (
                PROBE['postgres'](port) if port is not None else nullcontext(None)
            ) as url:
                result = exercise(Path(tmp), url, broken if mutation else old, reader, mutation=mutation)
                if not mutation:
                    verify(result)
                print(json.dumps(result), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-port', type=int, help='Also use disposable loopback PostgreSQL 16 with PGPASSWORD')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        run(writers(Path(tmp)), args.pg_port)
