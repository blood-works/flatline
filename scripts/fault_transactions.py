"""Exercise real stores with one SQL fault per affected journal row and process loss."""
import argparse
import hashlib
from contextlib import closing, contextmanager, nullcontext
import json
import os
from pathlib import Path
import runpy
import select
import shutil
import signal
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
TABLES = ('workflows', 'intents', 'signals', 'audit_log', 'timers', 'barriers', 'barrier_children', 'queues')
STEPS = ('create', 'schedule', 'send', 'claim', 'advance', 'timers', 'catchup', 'take-charge', 'paid',
         'partial', 'duplicate', 'conflict', 'take-ship', 'dead', 'complete', 'replay', 'take-ship',
         'sent', 'converge', 'duplicate', 'conflict')


TICK = 60_000_000_000
CHARGE = '5:batch/1/0/6:charge'
SHIP = '5:batch/1/1/4:ship'


def unpack(rows):
    # The adapters flip bit 63 on u64 fields. Decode directly from SQL so
    # these expectations are independent of the code that made the write.
    return [{key: value + (1 << 63) if key.endswith('_ns') or key in (
        'attempt', 'retry_attempt', 'seq', 'revision', 'workflow_revision', 'cmd_index',
        'total', 'succeeded', 'failed', 'dead_lettered', 'claim_generation') else value
        for key, value in row.items()} for row in rows]


class Expected:
    """A small, independent transition table for this one batch."""
    def __init__(self):
        self.revision = 0
        self.state = '0'
        self.audit = []
        self.signals = {}
        self.timers = {}
        self.children = {}
        self.barrier = None
        self.intents = {}

    def step(self, name):
        match name:
            case 'create':
                self.audit.append('Initialized')
            case 'schedule':
                self.timers['cancel'] = ('Scheduled', TICK)
            case 'send' | 'resend':
                key = 'approval' if name == 'send' else 'recheck'
                self.signals[key] = ('approved', 'Pending')
            case 'claim':
                key = 'recheck' if 'recheck' in self.signals else 'approval'
                self.signals[key] = ('approved', 'InFlight')
            case 'ack':
                self.signals['recheck'] = ('approved', 'Processed')
            case 'advance':
                self.revision, self.state = 1, '1'
                self.signals['approval'] = ('approved', 'Processed')
                self.intents = {CHARGE: ('Pending', 0, 0), SHIP: ('Pending', 0, 0)}
                self.timers = {'cancel': ('Cancelled', TICK), 'once': ('Scheduled', TICK),
                               'cron': ('Scheduled', TICK)}
                self.barrier = (0, 0, 0, False)
                self.audit.append('TransitionAccepted')
            case 'timers':
                self.timers.update(once=('Fired', TICK), cron=('Scheduled', TICK * 2))
                self.signals['timer:4:once/60000000000'] = ('wake', 'Pending')
                self.signals['timer:4:cron/60000000000'] = ('wake', 'Pending')
                self.audit += ['TimerFired', 'TimerFired']
            case 'catchup':
                self.timers['cron'] = ('Scheduled', TICK * 3)
                self.signals['timer:4:cron/120000000000'] = ('wake', 'Pending')
                self.audit.append('TimerFired')
            case 'take-charge' | 'take-ship':
                key = CHARGE if name == 'take-charge' else SHIP
                self.intents[key] = ('InFlight', self.intents[key][1] + 1, 0)
            case 'paid':
                self.intents[CHARGE] = ('Succeeded', 1, 0)
                self.signals[f'intent:20:{CHARGE}/1/9:succeeded'] = ('activity.succeeded', 'Pending')
                self.audit.append('ActivityCompleted')
            case 'partial':
                self.children['charge'] = 'Succeeded'
                self.barrier = (1, 0, 0, False)
            case 'dead':
                self.intents[SHIP] = ('DeadLetter', 1, 2)
                self.signals[f'intent:18:{SHIP}/1/11:dead_letter'] = ('activity.dead_letter', 'Pending')
                self.audit.append('ActivityDeadLettered')
            case 'complete':
                self.children['ship'] = 'DeadLettered'
                self.barrier = (1, 1, 1, True)
                self.signals['barrier:4:join/rev/1'] = ('joined', 'Pending')
                self.audit.append('BarrierCompleted')
            case 'replay':
                self.intents[SHIP] = ('Pending', 1, 0)
                self.audit.append('DeadLetterReplayed')
            case 'sent':
                self.intents[SHIP] = ('Succeeded', 2, 0)
                self.signals[f'intent:18:{SHIP}/2/9:succeeded'] = ('activity.succeeded', 'Pending')
                self.audit.append('ActivityCompleted')
            case 'converge':
                self.children['ship'] = 'Succeeded'
                self.barrier = (2, 0, 2, True)
                self.signals['barrier:4:join/rev/2'] = ('joined', 'Pending')
                self.audit.append('BarrierUpdated')
            case 'migrate':
                self.revision += 1
                self.audit.append('DefinitionMigrated')
            case 'duplicate' | 'conflict' | 'stale':
                pass
            case _:
                raise ValueError(name)

    def verify(self, rows):
        [workflow] = unpack(rows['workflows'])
        assert (workflow['workflow_id'], workflow['dedupe_key'], workflow['revision'],
                workflow['state_json']) == ('batch', 'order-1', self.revision, self.state), workflow
        assert not rows['queues']
        audit = sorted(unpack(rows['audit_log']), key=lambda item: item['seq'])
        assert [(x['seq'], x['workflow_id'], x['kind']) for x in audit] == [
            (i, 'batch', kind) for i, kind in enumerate(self.audit, 1)], audit
        intents = unpack(rows['intents'])
        assert {x['idempotency_key']: (x['status'], x['attempt'], x['retry_attempt'])
                for x in intents} == self.intents, intents
        for x in intents:
            assert (x['workflow_id'], x['workflow_revision'], x['payload_json']) == (
                'batch', 1, '{"amount":12}'), x
            assert (x['cmd_index'], x['activity_name']) == (
                (0, 'charge') if x['idempotency_key'] == CHARGE else (1, 'ship')), x
            assert x['lease_owner'] == ('worker' if x['status'] == 'InFlight' else ''), x
            if x['status'] == 'Succeeded':
                assert x['output_json'] == '42'
        signals = unpack(rows['signals'])
        assert len(signals) == len(self.signals) and all(x['workflow_id'] == 'batch' for x in signals)
        assert {x['signal_id']: (x['signal_name'], x['status']) for x in signals} == self.signals, signals
        for x in signals:
            assert x['lease_owner'] == ('worker' if x['status'] == 'InFlight' else ''), x
            if x['signal_id'].startswith('intent:'):
                payload = json.loads(x['payload_json'])
                assert payload['idempotency_key'] in self.intents
                assert payload['payload_json'] == '{"amount":12}'
                origin, attempt, _ = x['signal_id'].rsplit('/', 2)
                assert int(attempt) == payload['attempt']
                assert origin.split(':', 2)[2] == payload['idempotency_key']
        assert {x['timer_id']: (x['status'], x['fire_at_ns']) for x in unpack(rows['timers'])} == self.timers
        assert {x['child_workflow_id']: x['outcome'] for x in rows['barrier_children']} == self.children
        if self.barrier is None:
            assert not rows['barriers']
        else:
            [barrier] = unpack(rows['barriers'])
            assert (barrier['parent_workflow_id'], barrier['total'], barrier['failed']) == ('batch', 2, 0)
            assert (barrier['succeeded'], barrier['dead_lettered'], barrier['revision'],
                    barrier['completed']) == self.barrier, barrier


class Trial:
    def __init__(self, folder, binary, url=None):
        self.folder = folder
        self.binary = binary
        self.url = url
        self.armed = False
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(('PG', 'FAULT_', 'FLATLINE_'))}
        if url:
            self.env['FLATLINE_PG_URL'] = url

    def psql(self, statement):
        target = urlsplit(self.url)
        env = dict(self.env, PGPASSWORD=os.environ['PGPASSWORD'], PGSSLMODE='disable')
        return subprocess.check_output(['psql', '-X', '-qAtw', '-v', 'ON_ERROR_STOP=1',
            '-h', '127.0.0.1', '-U', 'postgres', '-p', str(target.port), '-d', target.path[1:]],
            input=statement, text=True, env=env, timeout=20).strip()

    def setup(self):
        self.armed = True
        schema = """CREATE TABLE fault_at(n INTEGER NOT NULL);
        INSERT INTO fault_at VALUES(0);
        CREATE TABLE fault_log(w TEXT NOT NULL);
        """
        if self.url:
            schema += """
            CREATE FUNCTION fault_write() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO fault_log VALUES(TG_TABLE_NAME);
                IF (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at) THEN
                    RAISE EXCEPTION 'fault-probe';
                END IF;
                RETURN NEW;
            END;
            $$;
            """
            for table in TABLES:
                schema += f"""CREATE TRIGGER cut AFTER INSERT OR UPDATE OR DELETE ON {table}
                              FOR EACH ROW EXECUTE FUNCTION fault_write();"""
            self.psql(schema)
        else:
            for table in TABLES:
                for op in ('INSERT', 'UPDATE', 'DELETE'):
                    schema += f"""
                    CREATE TRIGGER cut_{table}_{op} AFTER {op} ON {table} BEGIN
                        INSERT INTO fault_log VALUES('{table}');
                        SELECT CASE WHEN (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at)
                            THEN RAISE(ABORT,'fault-probe') END;
                    END;"""
            with closing(sqlite3.connect(self.folder / 'journal.db')) as db:
                db.executescript(schema)

    def state(self, stop=None):
        arm = '' if stop is None else f'DELETE FROM fault_log; UPDATE fault_at SET n={stop};'
        tables = (*TABLES, 'fault_log') if self.armed else TABLES
        if self.url:
            query = ','.join(f"'{name}',(SELECT coalesce(json_agg(t), '[]') FROM {name} t)" for name in tables)
            rows = json.loads(self.psql(arm + 'SELECT json_build_object(' + query + ');'))
        else:
            with closing(sqlite3.connect(self.folder / 'journal.db')) as db:
                db.row_factory = sqlite3.Row
                db.executescript(arm)
                rows = {name: [dict(x) for x in db.execute(f'SELECT * FROM {name}')] for name in tables}
        for table in rows.values():
            table.sort(key=lambda row: json.dumps(row, sort_keys=True))
        return rows

    def read(self):
        out = subprocess.check_output([self.binary], env=dict(self.env, FAULT_STEP='read'),
                                      cwd=self.folder, text=True, timeout=30)
        assert out.startswith('READ '), out
        return out

    @contextmanager
    def hold(self, step):
        # stdout carries a private supervisor marker. The caller never gets a reply.
        with subprocess.Popen([self.binary], env=dict(self.env, FAULT_STEP=step),
                              cwd=self.folder, stdout=subprocess.PIPE, stdin=subprocess.PIPE) as child:
            try:
                if not select.select([child.stdout], [], [], 30)[0]:
                    raise TimeoutError(step)
                marker = child.stdout.readline().decode().strip()
                assert marker and child.poll() is None, (step, marker)
                yield marker
            finally:
                child.kill()
                child.wait(timeout=10)
            assert child.returncode == -signal.SIGKILL, (step, child.returncode)

    def kill(self, step):
        with self.hold(step) as marker:
            return marker

    def remember_approval(self, rows, key):
        # Simulate a caller that lost its reply. Read only persisted evidence.
        [claim] = [r for r in unpack(rows['signals']) if r['signal_id'] == key]
        assert claim['status'] == 'InFlight'
        self.env['FAULT_APPROVAL'] = json.dumps(claim, separators=(',', ':'))

    def reopen_twice(self, step):
        first = self.read()
        after = self.state()
        assert first == self.read() and after == self.state(), (step, 'second reopen')
        return after

    def run(self, legacy=None):
        expected = Expected()
        steps = STEPS
        if legacy:
            # Resume a partially completed 0.1.0 batch, including a stale
            # approval, two overdue timers and a failed child awaiting replay.
            self.historical(legacy, expected)
            steps = ('migrate', 'stale', 'claim', 'ack', 'timers', 'catchup', 'duplicate',
                     'conflict', 'complete', 'replay', 'take-ship', 'sent', 'converge', 'conflict')
        else:
            self.read()
        self.setup()
        previous = self.state()
        cuts = {}
        kills = 0
        for index, step in enumerate(steps):
            for stop in range(1, 40):
                before = self.state(stop)
                assert before == previous, step
                marker = self.kill(step)
                kills += 1
                after = self.reopen_twice(step)
                if marker.startswith('BACKEND'):
                    # bsqlite 0.0.28 reports RAISE(ABORT) as a generic constraint.
                    # The successful run must observe exactly this many writes.
                    assert ('fault-probe' in marker if self.url else marker == 'BACKEND Error.Constraint'), marker
                    assert before == after, (step, stop, 'partial write', after)
                    continue
                if step in ('conflict', 'stale'):
                    assert marker.startswith('INVALID ') and before == after, (step, marker)
                else:
                    assert marker == 'COMMIT', (step, marker)
                if step == 'claim':
                    self.remember_approval(after, 'recheck' if legacy else 'approval')
                if step == 'duplicate':
                    assert before == after, (step, stop)
                assert len(after['fault_log']) == stop-1, (step, stop, after)
                assert (stop == 1) == (step in ('conflict', 'stale', 'duplicate')), (step, stop)
                expected.step(step)
                expected.verify(after)
                cuts[f'{index}-{step}'] = stop-1
                after['fault_log'] = []
                previous = after
                break
            else:
                raise RuntimeError(f'{step} never reached commit')
        return dict(injected=sum(cuts.values()), kills=kills, reopens=2*kills, cuts=cuts)

    def historical(self, legacy, expected):
        current, self.binary = self.binary, legacy
        for step in ('create', 'schedule', 'send', 'claim', 'advance', 'resend', 'claim',
                     'take-charge', 'paid', 'partial', 'take-ship', 'dead'):
            assert self.kill(step) == 'COMMIT', step
            expected.step(step)
            before = self.reopen_twice(step)
            expected.verify(before)
            if step == 'claim' and 'recheck' not in expected.signals:
                self.remember_approval(before, 'approval')
        after = self.import_journal(current, before)
        expected.verify(after)
        self.remember_approval(after, 'recheck')
        stale = json.loads(self.env['FAULT_APPROVAL'])
        assert stale['claim_generation'] == 0 and stale['claimed_at_ns'] == 0

    def import_journal(self, current, before):
        self.binary = current
        # The legacy process is gone and these databases have no other clients.
        self.env['FAULT_UPGRADE'] = 'isolated'
        self.read()
        del self.env['FAULT_UPGRADE']
        after = self.reopen_twice('upgrade')
        assert after['workflows'][0]['definition_version'] == 0
        for table in TABLES:
            # Preserve all pre-existing fields. A schema upgrade may add columns.
            old_rows = before[table]
            fields = set(old_rows[0]) if old_rows else set()
            new_rows = [{k: r[k] for k in fields} for r in after[table]]
            assert old_rows == sorted(new_rows, key=lambda r: json.dumps(r, sort_keys=True)), table
        return after


OLD = '4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4'


def build(folder, legacy=False, *, wait_cut=False, boundary_clock=False, transform=None):
    dest = folder / ('old' if legacy else 'wait-cut' if wait_cut else 'boundary-clock' if boundary_clock else 'candidate')
    dest.mkdir()
    if legacy:
        source = subprocess.check_output(['git', 'archive', OLD, 'workspace.blood', 'package.lock',
            'state', 'workflow', 'patterns', 'stores', 'runner', 'ops', 'examples', 'bench',
            'sim-core', 'sim-wasm', 'sim'], cwd=ROOT)
        subprocess.run(['tar', '-xf', '-'], cwd=dest, input=source, check=True)
        demo = dest / 'examples/demo'
    else:
        for name in ('workspace.blood', 'package.lock', 'blood-lint.json'):
            shutil.copyfile(ROOT/name, dest/name)
        for name in ('packages', 'apps/demo', 'apps/cli', 'apps/bench', 'apps/dev-cli', 'apps/sim'):
            shutil.copytree(ROOT/name, dest/name)
        demo = dest / 'apps/demo'
    # Only the special cut writer has an extra pause in its scratch adapters.
    # Use the unmodified adapters for takeover, controls and every other test.
    if wait_cut:
        from fault_race import install_wait_cut
        for backend in ('pg', 'sqlite'):
            install_wait_cut(dest/'packages/stores'/backend/'store.blood')
    demo.rename(dest / 'unused-demo')
    demo.mkdir()
    shutil.copyfile(dest / 'unused-demo/package.blood', demo / 'package.blood')
    fixture = ROOT / 'scripts/fault_writer.blood.in'
    src = fixture.read_text()
    if transform is not None:
        src = transform(src, legacy)
    if legacy:
        src = src.replace(', std.sys.Env.var("FAULT_UPGRADE").is_some()', '')
        src = src.replace('ack_signal: .Some(approval)', 'ack_signal_id: .Some(approval.signal_id)')
        start = src.index('        // Candidate operations')
        end = src.index('        _ => fail flatline.workflow.StoreError.InvalidState { detail: "unknown fault step" }', start)
        src = src[:start] + src[end:]
    (demo / 'main.blood').write_text(src)
    if boundary_clock:
        from fault_expiry import install_boundary_clock
        install_boundary_clock(dest, demo)
    if not legacy:
        shutil.copyfile(ROOT/'scripts/fault_race.blood.in', demo/'race.blood')
    shutil.copyfile(ROOT/'scripts/fault_saga.blood.in', demo/'recovery.blood')
    machine = (ROOT/'packages/stores/conformance/fault_order.blood').read_text()
    (demo/'order.blood').write_text(machine.replace(
        'namespace flatline.store.conformance', 'namespace flatline.example.demo', 1))
    result = subprocess.run(['blood', '--frozen', '--json', 'check',
                                      (demo / 'main.blood').relative_to(dest)], cwd=dest, stdout=subprocess.PIPE)
    report = json.loads(result.stdout)
    if result.returncode:
        raise RuntimeError(report.get('diagnostics', report))
    assert report['ok'] and not report['diagnostics'], report.get('diagnostics')
    binary = dest / 'writer'
    subprocess.run(['blood', '--frozen', 'build', 'flatline.example.demo.main', '-o', binary],
                   cwd=dest, check=True)
    print(json.dumps(dict(legacy=legacy, wait_cut=wait_cut, boundary_clock=boundary_clock, evaluated=report['evaluated'],
                         sha256=hashlib.sha256(binary.read_bytes()).hexdigest())), flush=True)
    return binary


def main():
    from fault_verdict import passed, required_for, verify

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-port', type=int, help='Add a disposable local PostgreSQL 16 server via PGPASSWORD')
    parser.add_argument('--boundaries', action='store_true', help='Exercise result, timeout and child boundaries')
    parser.add_argument('--release', action='store_true', help='Require the complete two-store release selection')
    parser.add_argument('--restore', action='store_true', help='Rehearse a live sender and a restored backup')
    parser.add_argument('--historical', action='store_true', help='Also reopen 0.1.0 journals')
    args = parser.parse_args()
    if args.pg_port is not None and not 1 <= args.pg_port <= 65535:
        parser.error('--pg-port must be in 1..65535')
    if args.release and not (args.pg_port and args.historical and args.restore and args.boundaries):
        parser.error('--release requires --pg-port, --historical, --restore and --boundaries')
    requested = required_for(bool(args.pg_port), args.historical, args.boundaries, args.restore)
    observed = []
    ports = [None, args.pg_port] if args.pg_port is not None else [None]
    if not __debug__:
        raise SystemExit('Python assertions must be enabled')
    postgres = runpy.run_path(str(ROOT/'scripts/test-journal-upgrade.py'))['postgres']
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        candidate = build(folder)
        baselines = [None]
        if args.historical:
            baselines.append(build(folder, True))
        for legacy in baselines:
            for port in ports:
                with tempfile.TemporaryDirectory(dir=folder) as work, (
                    postgres(port) if port is not None else nullcontext(None)
                ) as url:
                    trial = Trial(Path(work), candidate, url)
                    if url and int(trial.psql('SHOW server_version_num')) // 10000 != 16:
                        raise RuntimeError('The live fault matrix requires PostgreSQL 16')
                    metrics = trial.run(legacy)
                    passed(observed, url, 'journal', 'historical' if legacy else 'candidate', **metrics)
        if args.historical:
            from fault_retry import retry_and_lease
            from fault_collision import legacy_collision
            from fault_expiry import historical_expiry
            from fault_submission import submission
            clock = build(folder, boundary_clock=True)
            for port in ports:
                with tempfile.TemporaryDirectory(dir=folder) as work, (
                    postgres(port) if port is not None else nullcontext(None)
                ) as url:
                    metrics = retry_and_lease(Trial(Path(work), candidate, url), unpack, baselines[1])
                    passed(observed, url, 'retry-and-lease', 'historical', **metrics)
                with tempfile.TemporaryDirectory(dir=folder) as work, (
                    postgres(port) if port is not None else nullcontext(None)
                ) as url:
                    metrics = historical_expiry(Trial(Path(work), candidate, url), unpack, baselines[1], clock, CHARGE)
                    passed(observed, url, 'lease_boundary', 'historical', **metrics)
                for status in ('Pending', 'Processed'):
                    with (
                        tempfile.TemporaryDirectory(dir=folder) as original,
                        tempfile.TemporaryDirectory(dir=folder) as copy,
                        postgres(port) if port else nullcontext(None) as old_url,
                        postgres(port) if port else nullcontext(None) as new_url,
                    ):
                        metrics = legacy_collision(Trial(Path(original), baselines[1], old_url),
                                                   Trial(Path(copy), candidate, new_url), unpack, status, CHARGE)
                        passed(observed, new_url, 'legacy_collision', status, **metrics)
                for cancel in (False, True):
                    with (
                        tempfile.TemporaryDirectory(dir=folder) as original,
                        tempfile.TemporaryDirectory(dir=folder) as copy,
                        postgres(port) if port else nullcontext(None) as old_url,
                        postgres(port) if port else nullcontext(None) as new_url,
                    ):
                        metrics = submission(Trial(Path(original), candidate, old_url),
                                             Trial(Path(copy), candidate, new_url), unpack, baselines[1], CHARGE, cancel)
                        passed(observed, new_url, 'submission', 'cancelled' if cancel else 'partial', **metrics)
        if args.boundaries:
            from fault_boundaries import cases
            from fault_race import race_cases, wait_registration
            from fault_compensation import compensate
            from fault_catalogue import catalogue
            from fault_commit import interrupted_payment
            cut_writer = build(folder, wait_cut=True)
            for port in ports:
                for case in ('aborted', 'race', 'lost'):
                    with tempfile.TemporaryDirectory(dir=folder) as work, (
                        postgres(port) if port else nullcontext(None)
                    ) as url:
                        interrupted_payment(Trial(Path(work), candidate, url), unpack, case, cut_writer)
                        passed(observed, url, 'payment_commit', case)
                for case in ('before', 'during', 'after', 'cut-pending', 'cut-arrival'):
                    with tempfile.TemporaryDirectory(dir=folder) as work, (
                        postgres(port) if port else nullcontext(None)
                    ) as url:
                        wait_registration(Trial(Path(work), candidate, url), unpack, case, cut_writer)
                        passed(observed, url, 'wait_registration', case)
                for check, case in (*cases(), *race_cases()):
                    with tempfile.TemporaryDirectory(dir=folder) as work, (
                        postgres(port) if port else nullcontext(None)
                    ) as url:
                        check(Trial(Path(work), candidate, url), unpack, case)
                        passed(observed, url, check.__name__, case)
                for legacy in baselines:
                    with tempfile.TemporaryDirectory(dir=folder) as work, (
                        postgres(port) if port else nullcontext(None)
                    ) as url:
                        catalogue(Trial(Path(work), candidate, url), unpack, legacy)
                        passed(observed, url, 'catalogue', 'historical' if legacy else 'candidate')
                orders = [('success', None), ('failed', None), ('uncertain', None), ('one-step', None)]
                if args.historical:
                    orders.append(('legacy', baselines[1]))
                for case, legacy in orders:
                    with tempfile.TemporaryDirectory(dir=folder) as work, (
                        postgres(port) if port else nullcontext(None)
                    ) as url:
                        compensate(Trial(Path(work), candidate, url), unpack, case, legacy)
                        passed(observed, url, 'compensation', case)
        if args.restore:
            from fault_operations import rehearse
            for port in ports:
                for tick in (1, 11):
                    with (
                        tempfile.TemporaryDirectory(dir=folder) as original,
                        tempfile.TemporaryDirectory(dir=folder) as restored,
                        postgres(port) if port else nullcontext(None) as old_url,
                        postgres(port) if port else nullcontext(None) as new_url,
                    ):
                        counts = rehearse(Trial(Path(original), candidate, old_url),
                                          Trial(Path(restored), candidate, new_url), unpack, tick)
                        passed(observed, new_url, 'restore', tick, **counts)
        verify(observed, requested, args.release)
        print(json.dumps(dict(release=args.release, passed=len(observed))), flush=True)


if __name__ == '__main__':
    main()
