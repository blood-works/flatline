"""FL-37 local fault rehearsal. No hosted targets or actual promotion."""
from contextlib import contextmanager
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
import shutil
import sqlite3
import subprocess
import tempfile
import time

if not __debug__:
    raise RuntimeError('FL-37 requires assertions. Disable Python optimisation.')

from fault_operations import Gateway
from fault_race import marker
from fault_transactions import CHARGE, ROOT, TICK, Trial, unpack


def build(dest):
    for name in ('workspace.blood', 'package.lock', 'blood-lint.json'):
        shutil.copyfile(ROOT/name, dest/name)
    for name in ('packages', 'apps/cli', 'apps/bench', 'apps/dev-cli', 'apps/sim'):
        shutil.copytree(ROOT/name, dest/name)
    demo = dest/'apps/demo'
    demo.mkdir()
    shutil.copyfile(ROOT/'apps/demo/package.blood', demo/'package.blood')
    shutil.copyfile(ROOT/'scripts/failover.blood.in', demo/'main.blood')
    # Same test clock switch as fault_expiry.install_boundary_clock. Never
    # change server time, network configuration or the checkout's adapter.
    pg = dest/'packages/stores/pg/store.blood'
    src = pg.read_text()
    switch = 'priv injected_clock: bool = false'
    assert src.count(switch) == 1
    pg.write_text(src.replace(switch, 'priv injected_clock: bool = true'))
    for command in ('check', 'lint'):
        run = subprocess.run(['blood', '--frozen', '--json', command, 'apps/demo/main.blood'],
                             cwd=dest, stdout=subprocess.PIPE)
        result = json.loads(run.stdout)
        if run.returncode or not result.get('ok', True) or result.get('count', 0):
            raise RuntimeError(result.get('diagnostics', result))
        print(command, result.get('evaluated'), flush=True)
    binary = dest/'writer'
    subprocess.run(['blood', '--frozen', 'build', 'flatline.example.demo.main', '-o', binary],
                   cwd=dest, check=True)
    print('writer', hashlib.sha256(binary.read_bytes()).hexdigest(), flush=True)
    return binary


class Probe(Trial):
    def __init__(self, folder, binary, url):
        if url and urlsplit(url).hostname != '127.0.0.1':
            raise ValueError('Only the disposable loopback server is supported')
        super().__init__(folder, binary, url)
        self.events = []
        self.start = time.monotonic_ns()
        self.bank = Gateway(folder)

    def record(self, event, **fields):
        entry = dict(ns=time.monotonic_ns() - self.start, event=event, **fields)
        self.events.append(entry)
        # This witness is outside both the provider and workflow databases.
        with (self.folder/'witness.jsonl').open('a') as out:
            print(json.dumps(entry), file=out)
            out.flush()
            os.fsync(out.fileno())

    @contextmanager
    def worker(self, step, now, owner='old'):
        env = dict(self.env, FAULT_STEP=step, FAULT_OWNER=owner, FAULT_NOW=str(now))
        with subprocess.Popen([self.binary], env=env, cwd=self.folder, bufsize=0,
                              stdout=subprocess.PIPE, stdin=subprocess.PIPE) as child:
            self.record(step, pid=child.pid, owner=owner, clock=now)
            try:
                yield child
            finally:
                if child.poll() is None:
                    child.kill()
                child.wait(timeout=10)
                self.record('exit', pid=child.pid, code=child.returncode)
            assert child.returncode in (-9, 0)

    def expect(self, child, expected, resume=False):
        if resume:
            child.stdin.write(b'1')
        result = marker(child)
        self.record('result', pid=child.pid, result=result)
        if expected == 'BACKEND':
            assert result.startswith('BACKEND '), result
            assert ('fault-probe' in result if self.url else result == 'BACKEND Error.Constraint'), result
        else:
            assert result == expected, (result, expected)

    def op(self, name, now=100, owner='old', expected='COMMIT', *, cut=False):
        with self.worker(name, now, owner) as child:
            self.expect(child, expected)
            if not cut:
                child.stdin.close()
                assert child.wait(timeout=10) == 0
                self.record('reply', pid=child.pid, step=name, result=expected)
        if cut:
            assert child.returncode == -9

    def journal(self, label):
        before = self.state()
        assert self.reopen_twice(label) == before, label
        rows = {k: unpack(v) for k, v in before.items() if k != 'fault_log'}
        rows['audit_log'].sort(key=lambda a: a['seq'])
        self.record(label, journal=rows, ledger=self.ledger())
        return rows

    def ledger(self):
        return {t: self.bank.inspect(t) for t in ('reviews', 'requests', 'captures', 'replies')}

    def request(self, child, tick, attempt, lost=False):
        child.stdin.write(b'1')
        message = marker(child)
        assert message.startswith('REQUEST '), message
        row = json.loads(message.removeprefix('REQUEST '))
        self.record('request', pid=child.pid, tick=tick, command=row)
        check_intent(row, 'InFlight', attempt)
        assert self.bank.reserve('batch', row) == 'send'
        receipt = self.bank.capture(row, tick, lose_reply=lost)
        assert receipt == (None if lost else 42)
        check_ledger(self.ledger(), tick, attempt, lost)


def check_ledger(ledger, tick=None, attempt=1, lost=False):
    identity = ('shop', 'order-1')
    assert ledger['requests'] == ([] if tick is None else [(*identity, tick)]), 'requests'
    assert ledger['captures'] == ([] if tick is None else [(*identity, tick, 12, 42)]), 'captures'
    assert ledger['replies'] == ([] if tick is None or lost else [(42,)]), 'replies'
    assert ledger['reviews'] == ([] if tick is None else [
        (*identity, 'batch', CHARGE, attempt, 'send')]), 'reservation'


def check_intent(row, status, attempt):
    assert (row['workflow_id'], row['workflow_revision'], row['cmd_index'], row['activity_name'],
            row['idempotency_key']) == ('batch', 1, 0, 'charge', CHARGE), 'stable key'
    assert row['payload_json'] == '{"scope":"shop","operation":"order-1","amount":12}', 'payload'
    assert (row['status'], row['attempt'], row['retry_attempt']) == (status, attempt, 0), 'disposition'
    assert row['output_json'] == ('42' if status == 'Succeeded' else ''), 'receipt'
    if status != 'InFlight':
        assert (row['lease_owner'], row['lease_expires_at_ns']) == ('', 0), 'lease'


def check_lease(row, attempt, stamp):
    check_intent(row, 'InFlight', attempt)
    owner = 'old' if attempt == 1 else 'new'
    assert (row['lease_owner'], row['updated_at_ns'], row['lease_expires_at_ns']) == (
        owner, stamp, stamp + 100), 'lease witness'


def audit(rows, kinds):
    assert [(a['seq'], a['workflow_id'], a['kind']) for a in rows['audit_log']] == [
        (i, 'batch', k) for i, k in enumerate(kinds, 1)], 'audit'


def payment(rows, status, attempt, finished=False):
    [env] = rows['workflows']
    assert (env['workflow_id'], env['dedupe_key'], env['revision'], env['state_json']) == (
        'batch', 'order-1', 2 if finished else 1, '42' if finished else '1'), 'decision'
    [row] = rows['intents']
    check_intent(row, status, attempt)
    kinds = ['Initialized', 'TransitionAccepted', 'LeaseRecovered']
    notices = [('unknown_outcome', 1, '')]
    if status == 'Succeeded':
        kinds.append('ActivityReconciled')
        review = json.loads(rows['audit_log'][3]['detail'])
        reference = 'sender-retired' if attempt == 2 else 'shop/order-1/42'
        outcome = 'confirmed_not_executed' if attempt == 2 else 'confirmed_succeeded'
        assert review['expected_attempt'] == 1 and review['outcome'] == outcome, 'review decision'
        assert review['evidence'] == dict(actor='fixture-reviewer', reference=reference,
                                          late_effect_excluded=attempt == 2), 'review'
        if attempt == 2:
            kinds.append('ActivityCompleted')
        notices.append(('succeeded', attempt, '42'))
    if finished:
        kinds.append('TransitionAccepted')
    audit(rows, kinds)
    assert len(rows['signals']) == len(notices), 'notification count'
    for tag, n, output in notices:
        [signal] = [s for s in rows['signals'] if s['signal_name'] == 'activity.' + tag]
        assert (signal['workflow_id'], signal['signal_id'], signal['status']) == (
            'batch', f'intent:20:{CHARGE}/{n}/{len(tag)}:{tag}', 'Pending'), 'notification'
        body = json.loads(signal['payload_json'])
        check_intent(body, 'Succeeded' if output else 'UnknownOutcome', n)
        assert body['updated_at_ns'] == signal['created_at_ns'], 'notification time'


def timer(rows, fired, generation=0, processed=False):
    [item] = rows['timers']
    assert (item['kind'], item['cron_expr'], item['cron_missed_policy'], item['event_name'],
            item['payload_json']) == ('Cron', '* * * * *', 'CatchUp', 'wake', ''), 'schedule'
    assert (item['timer_id'], item['workflow_id'], item['status'], item['fire_at_ns']) == (
        'cron', 'batch', 'Scheduled', TICK * (2 if fired else 1)), 'deadline'
    assert len(rows['signals']) == int(fired), 'timer outbox count'
    audit(rows, ['Initialized', 'TimerFired'] if fired else ['Initialized'])
    if fired:
        firing = rows['audit_log'][-1]
        assert (firing['at_ns'], firing['event_name'], firing['detail']) == (
            TICK, 'wake', f'cron@{TICK}'), 'firing audit'
        [sig] = rows['signals']
        assert (sig['workflow_id'], sig['signal_id'], sig['signal_name'], sig['created_at_ns']) == (
            'batch', f'timer:4:cron/{TICK}', 'wake', TICK), 'occurrence'
        status = 'Processed' if processed else 'InFlight' if generation else 'Pending'
        assert (sig['status'], sig['claim_generation']) == (status, generation), 'acknowledgement'
        claimed = (0, TICK, TICK + 101)[generation]
        expires = claimed + 100 if generation and not processed else 0
        assert (sig['claimed_at_ns'], sig['lease_expires_at_ns'], sig['processed_at_ns']) == (
            claimed, expires, TICK + 103 if processed else 0), 'signal lease'
        if processed:
            assert sig['processed_by'] == 'new', 'ack owner'
        elif generation:
            assert sig['lease_owner'] == ('old' if generation == 1 else 'new'), 'claim owner'


def park(p):
    p.op('recover', 220, 'new')
    parked = p.journal('expired')
    payment(parked, 'UnknownOutcome', 1)
    p.op('claim', 221, 'new', 'NOT-CLAIMABLE')
    p.op('recover', 222, 'new')
    assert p.journal('no automatic retry') == parked
    return parked


def takeover(p):
    # C094, R02–05. Fail the last keepalive while the provider remains open.
    p.op('start')
    p.op('claim')
    p.setup()
    p.state(1)
    initial = p.journal('old claim')
    [row] = initial['intents']
    check_lease(row, 1, 100)
    p.op('send', 101, expected='BACKEND', cut=True)
    assert initial == p.journal('failed final check')
    p.state(0)
    p.op('heartbeat', 110)
    assert p.state()['fault_log'] == [{'w': 'intents'}]
    lease = p.journal('last lease')
    [row] = lease['intents']
    check_lease(row, 1, 110)
    with p.worker('cached', 111) as old:
        p.expect(old, 'CACHED 1 1 old')
        for clock, reason in [(109, 'lease clock moved backwards'), (211, 'activity lease expired')]:
            p.op('send', clock, expected='INVALID ' + reason)
            assert p.journal(reason) == lease
        park(p)
        check_ledger(p.ledger())
        # The only dispatch-capable processes exited. The suspended reader
        # can submit a stale update but cannot send to the provider.
        p.op('negative', 223, 'reviewer')
        p.op('claim', 224, 'new')
        with p.worker('send', 225, 'new') as new:
            p.expect(new, 'READY')
            p.request(new, 225, 2)
            p.expect(new, 'COMMIT', resume=True)
        # No application acknowledgement. Inspect the durable key before
        # proceeding and compare with the external operation and receipt.
        p.op('lookup', 226, 'new', f'FOUND {CHARGE} 2 42')
        paid = p.journal('ambiguous settlement')
        payment(paid, 'Succeeded', 2)
        check_ledger(p.ledger(), 225, 2)
        p.op('claim', 226, 'new', 'NOT-CLAIMABLE')
        assert p.journal('blocked resend') == paid
        p.op('finish', 227, 'new')
        winner = p.journal('winner')
        payment(winner, 'Succeeded', 2, True)
        p.expect(old, 'STALE 1 2', resume=True)
        p.expect(old, 'CONFLICT')
    assert p.journal('stale decision refused') == winner
    check_ledger(p.ledger(), 225, 2)


def late(p, mode):
    # R02/R03. Suspend immediately after the final successful heartbeat.
    p.op('start')
    p.op('claim')
    lost = mode == 'lost'
    tick = 111 if mode == 'kill' else 223
    with p.worker('send', 110) as old:
        p.expect(old, 'READY')
        if mode != 'kill':
            parked = park(p)
            check_ledger(p.ledger())
        p.request(old, tick, 1, lost)
        if mode == 'receipt':
            p.expect(old, 'INVALID intent is not in flight', resume=True)
    if mode == 'kill':
        parked = park(p)
    assert p.journal('before explicit review') == parked
    check_ledger(p.ledger(), tick, 1, lost)
    p.op('review', 224, 'reviewer')
    paid = p.journal('reviewed')
    payment(paid, 'Succeeded', 1)
    p.op('claim', 225, 'new', 'NOT-CLAIMABLE')
    assert p.journal('no resend') == paid
    check_ledger(p.ledger(), tick, 1, lost)


def occurrence(p):
    # C095, R02, R04. Abort after the outbox insert, then lose a reply
    # after COMMIT. Repeat the same tick, never the next occurrence.
    p.op('schedule')
    p.setup()
    p.state(2)
    due = p.journal('acknowledged timer')
    timer(due, False)
    p.op('fire', TICK, expected='BACKEND', cut=True)
    assert p.journal('rollback') == due
    p.state(0)
    p.op('fire', TICK, expected='FIRED 1', cut=True)
    assert sorted(r['w'] for r in p.state()['fault_log']) == ['audit_log', 'signals', 'timers']
    fired = p.journal('reply lost')
    timer(fired, True)
    p.op('fire', TICK, 'new', 'FIRED 0')
    assert p.journal('repeated tick') == fired
    p.op('receive', TICK, 'old', 'CLAIMED 1')
    old = p.journal('first claim')
    timer(old, True, 1)
    p.remember_approval(p.state(), f'timer:4:cron/{TICK}')
    p.state(1)
    p.op('ack', TICK + 1, expected='BACKEND', cut=True)
    assert p.journal('aborted ack') == old
    p.state(0)
    p.op('receive', TICK + 101, 'new', 'CLAIMED 1')
    new = p.journal('replacement claim')
    timer(new, True, 2)
    p.op('ack', TICK + 102, expected='INVALID stale signal claim')
    assert p.journal('stale ack') == new
    p.remember_approval(p.state(), f'timer:4:cron/{TICK}')
    p.state(0)
    p.op('ack', TICK + 103, 'new', cut=True)
    assert p.state()['fault_log'] == [{'w': 'signals'}]
    done = p.journal('committed ack')
    timer(done, True, 2, True)
    p.op('receive', TICK + 204, 'new', 'CLAIMED 0')
    assert p.journal('drained') == done
    check_ledger(p.ledger())


CASES = ('takeover', 'kill', 'receipt', 'lost', 'occurrence')


def exercise(binary, case, url=None):
    with tempfile.TemporaryDirectory(prefix='fl37-') as folder:
        p = Probe(Path(folder), binary, url)
        p.record('local', case=case, store='pg' if url else 'sqlite',
                 database=urlsplit(url).path[1:] if url else Path(folder).name,
                 binary=hashlib.sha256(binary.read_bytes()).hexdigest())
        p.op('create')
        if case == 'takeover':
            takeover(p)
        elif case == 'occurrence':
            occurrence(p)
        else:
            late(p, case)
        witness = [json.loads(line) for line in (p.folder/'witness.jsonl').read_text().splitlines()]
        assert witness == json.loads(json.dumps(p.events))
        return witness


@contextmanager
def postgres(socket_path, colima=False):
    """One cached image, a fresh local container and a database per case."""
    import secrets
    from unittest.mock import patch

    path = Path(socket_path).resolve(strict=True)
    if not path.is_socket():
        raise ValueError('Docker requires a local Unix socket')
    name = 'fl37-' + secrets.token_hex(6)
    password = secrets.token_hex(16)
    env = {k: v for k, v in os.environ.items() if not k.startswith(('DOCKER_', 'PG'))}

    def docker(*args):
        return subprocess.check_output(['docker', '--host', f'unix://{path}', *args],
                                       text=True, timeout=45, env=env).strip()

    container = docker('run', '--pull=never', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432',
                       '-e', f'POSTGRES_PASSWORD={password}', 'postgres:16')
    tunnel = None
    try:
        host, port = docker('port', container, '5432/tcp').split(':')
        assert host == '127.0.0.1' and port.isdecimal()
        if colima:
            # As in test-rail-pg-auditor.py, the port may only exist inside
            # the local VM. Both listeners are temporary and loopback-only.
            import socket
            assert path == (Path.home()/'.colima/default/docker.sock').resolve()
            with socket.socket() as listener:
                listener.bind((host, 0))
                local = listener.getsockname()[1]
            with tempfile.NamedTemporaryFile() as config:
                subprocess.run(['colima', 'ssh-config'], stdout=config, check=True)
                config.flush()
                tunnel = subprocess.Popen(['ssh', '-S', 'none', '-o', 'ControlMaster=no',
                    '-o', 'ControlPersist=no', '-F', config.name, '-o', 'BatchMode=yes',
                    '-o', 'ExitOnForwardFailure=yes', '-N', '-L', f'{host}:{local}:{host}:{port}',
                    'colima'])
                port = str(local)
                time.sleep(.5)
        # Wait for the host loopback mapping as well as the guest server.
        for _ in range(30):
            if tunnel and tunnel.poll() is not None:
                raise RuntimeError("Colima port unavailable")
            ready = subprocess.run(['psql', '-XAtqw', '-h', host, '-p', port, '-U', 'postgres',
                                    '-d', 'postgres', '-c', 'SHOW server_version'],
                                   env=dict(env, PGPASSWORD=password, PGSSLMODE='disable'),
                                   capture_output=True, text=True, timeout=5)
            if ready.returncode == 0:
                break
            time.sleep(.5)
        else:
            raise TimeoutError(ready.stderr)

        def sql(statement):
            return docker('exec', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
                          '-U', 'postgres', '-c', statement)

        version = sql('SHOW server_version')
        assert version.startswith('16.') and ready.stdout.strip() == version, version
        print('local', name, version, flush=True)

        def database(case):
            assert case in CASES
            db = 'fl37_' + case
            sql(f'CREATE DATABASE {db}')
            return f'postgres://postgres:{password}@127.0.0.1:{port}/{db}?sslmode=disable'

        with patch.dict(os.environ, PGPASSWORD=password):
            yield database
    finally:
        try:
            if tunnel:
                tunnel.terminate()
                tunnel.wait(timeout=10)
        finally:
            docker('stop', '-t', '5', container)


def check_order(case, events):
    """A per-PID transcript alone cannot prove the ordering of two owners."""
    park_steps = ['recover', 'expired', 'claim', 'recover', 'no automatic retry']
    if case == 'occurrence':
        expected = ['create', 'schedule', 'acknowledged timer', 'fire', 'rollback',
                    'fire', 'reply lost', 'fire', 'repeated tick', 'receive', 'first claim',
                    'ack', 'aborted ack', 'receive', 'replacement claim', 'ack', 'stale ack',
                    'ack', 'committed ack', 'receive', 'drained']
    elif case == 'takeover':
        expected = ['create', 'start', 'claim', 'old claim', 'send', 'failed final check',
                    'heartbeat', 'last lease', 'cached', 'send', 'lease clock moved backwards',
                    'send', 'activity lease expired', *park_steps, 'negative', 'claim',
                    'send', 'request', 'lookup', 'ambiguous settlement', 'claim',
                    'blocked resend', 'finish', 'winner', 'stale decision refused']
    else:
        send = ['request', *park_steps] if case == 'kill' else [*park_steps, 'request']
        expected = ['create', 'start', 'claim', 'send', *send, 'before explicit review',
                    'review', 'reviewed', 'claim', 'no resend']
    order = [e['event'] for e in events[1:] if e['event'] not in ('exit', 'result', 'reply')]
    assert order == expected, 'boundary order'

    # Only the cached reader and the late sender can remain suspended.
    # All synchronous steps must exit before the next step or observation.
    for i, e in enumerate(events):
        if 'clock' not in e:
            continue
        stream = [j for j, item in enumerate(events) if item.get('pid') == e['pid']]
        if e['event'] == 'cached':
            assert stream == [i, i + 1, len(events) - 4, len(events) - 3, len(events) - 2], 'cached return'
        elif e['event'] == 'send' and case in ('receipt', 'lost'):
            request = next(j for j, item in enumerate(events) if item['event'] == 'request')
            assert stream == [i, i + 1, *range(request, request + len(stream) - 2)], 'late return'
        else:
            assert stream == list(range(i, i + len(stream))), 'overlapping operation'


def check_processes(case, events):
    """Bind private markers, delivered replies and lost replies to their sender."""
    workers = [e for e in events if 'clock' in e]
    assert len({w['pid'] for w in workers}) == len(workers), 'ambiguous PID'
    observed = {}
    for worker in workers:
        name = worker['event']
        stream = [e for e in events if e.get('pid') == worker['pid']]
        markers = [e['result'] for e in stream if e['event'] == 'result']
        replies = [e['result'] for e in stream if e['event'] == 'reply']
        assert markers and stream[-1]['event'] == 'exit', 'incomplete operation'
        code = stream[-1]['code']
        assert code in (0, -9) and replies == ([markers[-1]] if code == 0 else []), 'reply mismatch'
        if markers[0].startswith('BACKEND '):
            assert ('fault-probe' in markers[0] if events[0]['store'] == 'pg'
                    else markers[0] == 'BACKEND Error.Constraint'), 'wrong fault'
            markers[0] = 'ABORT'
        observed.setdefault(name, []).append((worker['clock'], worker['owner'], markers, code))

    def expect(name, steps):
        assert observed.pop(name, []) == steps, f'{name} timeline'

    expect('create', [(100, 'old', ['COMMIT'], 0)])
    if case == 'occurrence':
        expect('schedule', [(100, 'old', ['COMMIT'], 0)])
        expect('fire', [(TICK, 'old', ['ABORT'], -9), (TICK, 'old', ['FIRED 1'], -9),
                        (TICK, 'new', ['FIRED 0'], 0)])
        expect('receive', [(TICK, 'old', ['CLAIMED 1'], 0), (TICK + 101, 'new', ['CLAIMED 1'], 0),
                           (TICK + 204, 'new', ['CLAIMED 0'], 0)])
        expect('ack', [(TICK + 1, 'old', ['ABORT'], -9),
                       (TICK + 102, 'old', ['INVALID stale signal claim'], 0),
                       (TICK + 103, 'new', ['COMMIT'], -9)])
    else:
        expect('start', [(100, 'old', ['COMMIT'], 0)])
        expect('recover', [(220, 'new', ['COMMIT'], 0), (222, 'new', ['COMMIT'], 0)])
        claims = [(100, 'old', ['COMMIT'], 0), (221, 'new', ['NOT-CLAIMABLE'], 0)]
        if case == 'takeover':
            expect('heartbeat', [(110, 'old', ['COMMIT'], 0)])
            expect('cached', [(111, 'old', ['CACHED 1 1 old', 'STALE 1 2', 'CONFLICT'], -9)])
            expect('send', [(101, 'old', ['ABORT'], -9),
                            (109, 'old', ['INVALID lease clock moved backwards'], 0),
                            (211, 'old', ['INVALID activity lease expired'], 0),
                            (225, 'new', ['READY', 'COMMIT'], -9)])
            expect('negative', [(223, 'reviewer', ['COMMIT'], 0)])
            expect('lookup', [(226, 'new', [f'FOUND {CHARGE} 2 42'], 0)])
            expect('finish', [(227, 'new', ['COMMIT'], 0)])
            claims.extend([(224, 'new', ['COMMIT'], 0), (226, 'new', ['NOT-CLAIMABLE'], 0)])
        else:
            late = ['INVALID intent is not in flight'] if case == 'receipt' else []
            expect('send', [(110, 'old', ['READY', *late], -9)])
            expect('review', [(224, 'reviewer', ['COMMIT'], 0)])
            claims.append((225, 'new', ['NOT-CLAIMABLE'], 0))
        expect('claim', claims)
    assert not observed, 'extra operation'
    # The receiver cannot infer a late request from its logical tick alone.
    # Bind it to a released, live sender and both durable review boundaries.
    if case != 'occurrence':
        [request] = [e for e in events if e['event'] == 'request']
        sender = [e for e in events if e.get('pid') == request['pid']]
        assert sender[1].get('result') == 'READY' and sender[2] == request, 'request before authority'
        [review] = [w for w in workers if w['event'] in ('negative', 'review')]
        [parked] = [e for e in events if e['event'] == 'no automatic retry']
        assert parked['ns'] < review['ns'], 'early review'
        if case == 'takeover':
            assert review['ns'] < sender[0]['ns'], 'early retry'
        else:
            assert sender[-1]['ns'] < review['ns'], 'review before exit'


def verify(case, events):
    """Recheck the saved witness. Recovery here ends at a local double reopen."""
    assert case in CASES
    assert events[0]['event'] == 'local' and events[0]['case'] == case
    assert all(a['ns'] <= b['ns'] for a, b in zip(events, events[1:])), 'event order'
    check_order(case, events)
    check_processes(case, events)
    snapshots = {e['event']: e for e in events if 'journal' in e}
    replies = [e['step'] for e in events if e['event'] == 'reply'
               and (e['result'] == 'COMMIT' or e['result'].startswith('FOUND '))]
    requests = [e for e in events if e['event'] == 'request']
    results = [e['result'] for e in events if e['event'] == 'result']
    final = events[-1]
    ledger = {k: list(map(tuple, v)) for k, v in final['ledger'].items()}

    def journal(name):
        return snapshots[name]['journal']

    def elapsed(start, end):
        return round((snapshots[end]['ns'] - start['ns']) / 1e6, 3)

    def cut(name, n=0):
        step = [e for e in events if e['event'] == name][n]
        [exit_event] = [e for e in events if e['event'] == 'exit' and e['pid'] == step['pid']]
        assert exit_event['code'] == -9, 'missing cut'
        return exit_event

    if case == 'occurrence':
        timer(journal('acknowledged timer'), False)
        assert journal('rollback') == journal('acknowledged timer'), 'lost schedule'
        timer(journal('reply lost'), True)
        assert journal('reply lost') == journal('repeated tick'), 'duplicate tick'
        timer(journal('first claim'), True, 1)
        assert journal('aborted ack') == journal('first claim'), 'partial ack'
        timer(journal('replacement claim'), True, 2)
        assert journal('stale ack') == journal('replacement claim'), 'stale ack'
        timer(journal('committed ack'), True, 2, True)
        assert journal('drained') == journal('committed ack'), 'lost ack'
        assert not requests
        check_ledger(ledger)
        times = dict(rollback=elapsed(cut('fire'), 'rollback'),
                     committed=elapsed(cut('fire', 1), 'reply lost'),
                     ack=elapsed(cut('ack', 2), 'committed ack'))
    else:
        payment(journal('expired'), 'UnknownOutcome', 1)
        assert journal('no automatic retry') == journal('expired'), 'premature retry'
        [request] = requests
        takeover_case = case == 'takeover'
        n = 2 if takeover_case else 1
        tick = 225 if takeover_case else 111 if case == 'kill' else 223
        check_lease(request['command'], n, 225 if takeover_case else 110)
        check_ledger(ledger, tick, n, case == 'lost')
        assert request['tick'] == tick
        assert (request['ns'] < snapshots['expired']['ns']) == (case == 'kill'), 'late send'
        if takeover_case:
            for label, stamp in [('old claim', 100), ('last lease', 110)]:
                [lease] = journal(label)['intents']
                check_lease(lease, 1, stamp)
            assert journal('failed final check') == journal('old claim'), 'unconfirmed lease'
            for label in ('lease clock moved backwards', 'activity lease expired'):
                assert 'INVALID ' + label in results and journal(label) == journal('last lease'), label
            assert results[-2:] == ['STALE 1 2', 'CONFLICT'], 'stale writer'
            assert replies.index('negative') < replies.index('lookup') < replies.index('finish')
            payment(journal('ambiguous settlement'), 'Succeeded', 2)
            assert journal('blocked resend') == journal('ambiguous settlement'), 'resend changed settlement'
            payment(journal('winner'), 'Succeeded', 2, True)
            assert journal('winner') == journal('stale decision refused'), 'overwritten winner'
            times = dict(settlement=elapsed(cut('send', 3), 'ambiguous settlement'))
        else:
            assert journal('before explicit review') == journal('expired'), 'unreviewed settlement'
            payment(journal('reviewed'), 'Succeeded', 1)
            assert journal('reviewed') == journal('no resend'), 'review changed'
            times = dict(review=elapsed(cut('send'), 'reviewed'))
    # Compare each observed cut, including the earlier immutable audit
    # prefix. Agreement at the end alone cannot rule out a lost write.
    prefix = []
    live = {}
    seen = False
    for e in events[1:]:
        if 'clock' in e:
            assert e['pid'] not in live, 'overlapping worker'
            live[e['pid']] = e
        elif e['event'] == 'exit':
            assert e['pid'] in live, 'unknown process'
            del live[e['pid']]
        elif e['event'] == 'request':
            assert live[e['pid']]['event'] == 'send' and not seen, 'unauthorised request'
            assert live[e['pid']]['owner'] == e['command']['lease_owner'], 'request owner'
            seen = True
        elif 'journal' in e:
            observed = {k: list(map(tuple, v)) for k, v in e['ledger'].items()}
            if seen:
                assert observed == ledger, 'ledger changed'
            else:
                check_ledger(observed)
            log = e['journal']['audit_log']
            assert log[:len(prefix)] == prefix, 'lost audit prefix'
            prefix = log
        else:
            assert e['event'] in ('result', 'reply') and e['pid'] in live, 'unattributed result'
            if e['event'] == 'reply':
                assert e['step'] == live[e['pid']]['event'], 'wrong reply'
    assert not live, 'unfinished process'
    assert all(value >= 0 for value in times.values())
    return dict(local_reopen_ms=times, requests=len(ledger['requests']),
                effects=len(ledger['captures']), receipts=len(ledger['replies']))


def challenge(case, events):
    """Break one observation at a time, requiring the intended rejection."""
    def corrupt(label, change=None, *, substitute=None, edit=None):
        altered = deepcopy(events)
        rows = {e['event']: e['journal'] for e in altered if 'journal' in e}
        if edit:
            edit(altered)
        elif substitute:
            old, new = substitute
            for e in altered:
                if e.get('result') == old:
                    e['result'] = new
        else:
            change(rows, altered[-1]['ledger'])
        try:
            verify(case, altered)
        except AssertionError as failure:
            assert str(failure) == label, (label, failure)
            return label
        raise AssertionError(f'{case} accepted {label}')

    if case == 'occurrence':
        return [
            corrupt('schedule', lambda r, _: r['acknowledged timer']['timers'][0].update(cron_expr='0 0 * * *')),
            corrupt('signal lease', lambda r, _: r['replacement claim']['signals'][0].update(claimed_at_ns=TICK)),
            corrupt('firing audit', lambda r, _: r['reply lost']['audit_log'][-1].update(detail='other')),
            corrupt('ack timeline', substitute=('INVALID stale signal claim', 'COMMIT')),
            corrupt('lost schedule', lambda r, _: r['rollback']['timers'].clear()),
            corrupt('deadline', lambda r, _: r['reply lost']['timers'][0].update(fire_at_ns=TICK)),
            corrupt('timer outbox count', lambda r, _: r['reply lost']['signals'].clear()),
            corrupt('timer outbox count', lambda r, _: r['reply lost']['signals'].append(
                r['reply lost']['signals'][0])),
            corrupt('stale ack', lambda r, _: r['stale ack']['signals'][0].update(status='Processed')),
            corrupt('ack owner', lambda r, _: r['committed ack']['signals'][0].update(processed_by='old')),
        ]
    if case == 'takeover':
        def early_lookup(trace):
            i = next(i for i, event in enumerate(trace) if event['event'] == 'lookup')
            trace[i-1], trace[i] = trace[i], trace[i-1]
            trace[i-1]['ns'], trace[i]['ns'] = trace[i]['ns'], trace[i-1]['ns']

        def lost_renewal(rows, _):
            for name in ('last lease', 'lease clock moved backwards', 'activity lease expired'):
                rows[name]['intents'][0]['updated_at_ns'] = 100

        def lost_prefix(rows, _):
            for name in ('ambiguous settlement', 'blocked resend'):
                rows[name]['audit_log'][0]['detail'] = 'changed'

        return [
            corrupt('overlapping operation', edit=early_lookup),
            corrupt('boundary order', edit=lambda t: t.remove(next(e for e in t if e['event'] == 'blocked resend'))),
            corrupt('lease witness', lost_renewal),
            corrupt('resend changed settlement', lambda r, _: r['blocked resend']['intents'].clear()),
            corrupt('lookup timeline', substitute=(f'FOUND {CHARGE} 2 42', f'FOUND {CHARGE} 2 99')),
            corrupt('overwritten winner', lambda r, _: r['stale decision refused']['workflows'][0].update(state_json='99')),
            corrupt('lease clock moved backwards', lambda r, _: r['lease clock moved backwards']['intents'][0].update(updated_at_ns=109)),
            corrupt('activity lease expired', lambda r, _: r['activity lease expired']['intents'][0].update(status='Succeeded')),
            corrupt('stable key', lambda r, _: r['ambiguous settlement']['intents'][0].update(idempotency_key='other')),
            corrupt('receipt', lambda r, _: r['ambiguous settlement']['intents'][0].update(output_json='99')),
            corrupt('audit', lambda r, _: r['winner']['audit_log'].pop()),
            corrupt('lost audit prefix', lost_prefix),
        ]
    def reverse_review(rows, _):
        for name in ('reviewed', 'no resend'):
            audit_row = rows[name]['audit_log'][3]
            audit_row['detail'] = audit_row['detail'].replace('confirmed_succeeded', 'confirmed_not_executed')

    checks = [corrupt('review decision', reverse_review)]
    if case == 'receipt':
        checks.append(corrupt('send timeline', substitute=('INVALID intent is not in flight', 'COMMIT')))
    return checks + [
        corrupt('premature retry', lambda r, _: r['no automatic retry']['intents'][0].update(status='Pending')),
        corrupt('requests', lambda _, l: l['requests'].append(l['requests'][0])),
        corrupt('captures', lambda _, l: l['captures'].append(l['captures'][0])),
        corrupt('replies', lambda _, l: l['replies'].append([42])),
    ]


def run_cases(binary, folder, database=None):
    store = 'pg' if database else 'sqlite'
    for case in CASES:
        events = exercise(binary, case, database(case) if database else None)
        if folder:
            with (folder/f'{store}-{case}.json').open('x') as out:
                json.dump(events, out, indent=2)
        report = verify(case, events)
        faults = challenge(case, events)
        print(json.dumps(dict(store=store, case=case, **report, rejected=faults)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--docker-socket', type=Path, help='local Docker socket for disposable PostgreSQL 16')
    group.add_argument('--colima', action='store_true', help='use a local Colima VM with a temporary loopback forward')
    group.add_argument('--replay', type=Path, help='verify a previously saved local run without building')
    parser.add_argument('--evidence', type=Path, help='new directory for raw local observations')
    args = parser.parse_args()
    if args.replay:
        if args.evidence:
            parser.error('replay cannot create evidence')
        inventory = json.loads((args.replay/'local.json').read_text())
        assert inventory['stores'] in (['sqlite'], ['sqlite', 'pg'])
        for store in inventory['stores']:
            for case in CASES:
                events = json.loads((args.replay/f'{store}-{case}.json').read_text())
                assert events[0]['store'] == store and events[0]['binary'] == inventory['binary']
                print(store, case, verify(case, events), len(challenge(case, events)))
        return
    if args.evidence:
        args.evidence.mkdir()
    with tempfile.TemporaryDirectory(prefix='fl37-build-') as root:
        binary = build(Path(root))
        if args.evidence:
            stores = ['sqlite', 'pg'] if args.colima or args.docker_socket else ['sqlite']
            (args.evidence/'local.json').write_text(json.dumps(dict(
                stores=stores, binary=hashlib.sha256(binary.read_bytes()).hexdigest())))
        print('sqlite observer', sqlite3.sqlite_version, flush=True)
        run_cases(binary, args.evidence)
        if args.colima or args.docker_socket:
            path = args.docker_socket or Path.home()/'.colima/default/docker.sock'
            with postgres(path, args.colima) as database:
                run_cases(binary, args.evidence, database)


if __name__ == '__main__':
    main()
