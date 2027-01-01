"""FL-16/18/20. Resume a legacy sender after restoring an isolated backup."""
import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import tempfile
import time

from pre_send import charge, path
from reservations import activity, copy_database, demo, ops, request, sql, upgrade, wait


def read_to(child, pattern):
    data = b''
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if not select.select([child.stdout], [], [], 1)[0]:
            continue
        part = child.stdout.read(4096)
        if not part:
            raise RuntimeError('legacy writer exited before marker')
        data += part
        match = re.search(pattern, data)
        if match:
            return match[1], data
    raise TimeoutError('legacy writer checkpoint')


@contextmanager
def suspended(writer, source):
    env = {k: v for k, v in os.environ.items()
           if k not in {'DATABASE_URL', 'FLATLINE_PG_URL', 'FLATLINE_SQLITE_PATH'}}
    cmd = [writer, '--port', '0']
    if isinstance(source, Path):
        cmd.extend(['--sqlite', source])
    else:
        env['FLATLINE_PG_URL'] = source
    with subprocess.Popen(cmd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as child:
        try:
            port, _ = read_to(child, rb'127\.0\.0\.1:(\d+)\s')
            upgrade['submit'](int(port), 'cut', True)
            marker, data = read_to(child, rb'(?m)^BEFORE_SEND (.+)\n')
            assert b'\nSENT ' not in data
            child.send_signal(signal.SIGSTOP)
            pid, status = os.waitpid(child.pid, os.WUNTRACED)
            assert pid == child.pid and os.WIFSTOPPED(status) and os.WSTOPSIG(status) == signal.SIGSTOP
            assert not select.select([child.stdout], [], [], 0)[0]
            yield child, marker, int(port)
        finally:
            child.kill()
            child.wait(timeout=10)
            rest = child.stdout.read()
            assert child.returncode == -signal.SIGKILL and not re.search(rb'(?m)^SENT ', rest)


def record(ledger, entry):
    with ledger.open('a') as stream:
        stream.write(json.dumps(entry) + '\n')
        stream.flush()
        os.fsync(stream.fileno())


def receive(ledger, key, payload):
    # A test receiver observes the original pipe. Its sender generation is
    # independent of the workflow's claim counter and the restored database.
    [gate] = [json.loads(line) for line in ledger.read_text().splitlines()]
    assert gate['key'] == key and gate['payload'] == payload
    accepted = gate['generation'] == 1
    entry = dict(key=key, payload=payload, sender_generation=1, accepted=accepted,
                 receipt={'payment_id': 'late-cut-receipt'} if accepted else None)
    record(ledger, entry)


@contextmanager
def monitored(candidate, db, receiver, upgrade=False):
    if receiver is None:
        with demo(candidate, db, upgrade=upgrade) as p:
            yield p, None
        return
    env = {k: v for k, v in os.environ.items()
           if k not in {'DATABASE_URL', 'FLATLINE_PG_URL', 'FLATLINE_SQLITE_PATH'}}
    cmd = [receiver, '--port', '0']
    if isinstance(db, Path):
        cmd.extend(['--sqlite', db])
    else:
        env['FLATLINE_PG_URL'] = db
    if upgrade:
        cmd.append('--upgrade-v1-offline')
    with subprocess.Popen(cmd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as child:
        try:
            port, banner = read_to(child, rb'127\.0\.0\.1:(\d+)\s')
            assert b'REPLACEMENT ' not in banner
            yield int(port), child
        finally:
            child.kill()
            child.wait(timeout=10)
            assert child.returncode == -signal.SIGKILL
            assert b'REPLACEMENT ' not in child.stdout.read(), 'unexpected replacement request'


def confirm_replacement(worker, ledger):
    raw, output = read_to(worker, rb'(?m)^REPLACEMENT (.+)\n')
    assert re.findall(rb'(?m)^REPLACEMENT (.+)\n', output) == [raw]
    key, payload, attempt = json.loads(raw)
    gate, prior = [json.loads(line) for line in ledger.read_text().splitlines()]
    assert gate['generation'] == 2 and prior['accepted'] is False
    assert (key, payload, attempt) == (gate['key'], gate['payload'], '2')
    record(ledger, dict(key=key, payload=payload, sender_generation=2, accepted=True,
                        receipt={'payment_id': 'pay-cut'}))
    assert worker.stdin.write(b'1') == 1
    worker.stdin.flush()


def probe(writer, candidate, source, target, ledger, revoke, receiver):
    with suspended(writer, source) as (child, marker, port):
        key, payload = json.loads(marker)
        assert json.loads(payload)['order_id'] == 'cut'
        copy_database(source, target)
        record(ledger, dict(key=key, payload=payload, generation=2 if revoke else 1))
        with monitored(candidate, target, receiver, upgrade=True) as (p, _):
            initial = request(p, path)
            first = charge(initial)
            assert (first['idempotency_key'], first['payload_json']) == (key, payload)
            assert initial['envelope']['definition_version'] == 1
            assert (first['status'], first['attempt']) == ('InFlight', 1)
            assert first['lease_expires_at_ns'] > time.time_ns()
            parked = wait(p, path, lambda d: json.loads(d['envelope']['state_json']).get('unknown_charge_key') == key)
            [recovery] = [a for a in parked['audit_log'] if a['kind'] == 'LeaseRecovered']
            assert recovery['at_ns'] >= first['lease_expires_at_ns'] and recovery['idempotency_key'] == key
            assert (charge(parked)['status'], charge(parked)['attempt']) == ('UnknownOutcome', 1)
            assert not any(i['activity_name'] == 'ship_order' for i in parked['intents'])
            uncertain = dict(actor='fixture-reviewer', reference='no-receipt-yet', late_effect_excluded=False)
            decision = dict(idempotency_key=key, expected_attempt=1, outcome='ConfirmedNotExecuted',
                            evidence=uncertain)
            request(p, upgrade['RESOLVE'], decision, 400)
            assert request(p, path) == parked
            assert len(ledger.read_text().splitlines()) == 1
            before = ops['snapshot'](target)
            assert child.poll() is None
            child.send_signal(signal.SIGCONT)
            child.stdin.close()
            sent, output = read_to(child, rb'(?m)^SENT (.+)\n')
            assert sent == marker and re.findall(rb'(?m)^SENT (.+)\n', output) == [marker]
            receive(ledger, *json.loads(sent))
            # Confirm that the returning process can still write its old database.
            request(port, '/queues/payments/pause', {})
            assert request(port, '/queues/payments')['paused']
            assert not request(p, '/queues/payments')['paused']
            assert request(p, path) == parked
            assert ops['snapshot'](target) == before
    gate, delivery = [json.loads(line) for line in ledger.read_text().splitlines()]
    assert delivery['accepted'] == (not revoke)
    assert (delivery['key'], delivery['payload']) == (key, payload)
    assert gate['generation'] == (2 if revoke else 1)
    for _ in range(2):
        with monitored(candidate, target, receiver) as (p, worker):
            assert request(p, path) == parked
            assert request(p, '/intents/unknown-outcomes')['items'] == [charge(parked)]
            request(p, upgrade['RESOLVE'], decision, 400)
            assert request(p, path) == parked
        assert ops['snapshot'](target) == before
    evidence = dict(actor='fixture-reviewer', reference='generation-2-denial' if revoke else 'late-cut-receipt',
                    late_effect_excluded=revoke)
    verdict = dict(decision, evidence=evidence)
    if not revoke:
        verdict['outcome'] = dict(ConfirmedSucceeded=dict(output_json=json.dumps(delivery['receipt'])))
    with monitored(candidate, target, receiver) as (p, worker):
        request(p, upgrade['RESOLVE'], dict(verdict, expected_attempt=2), 409)
        assert request(p, path) == parked
        result = request(p, upgrade['RESOLVE'], verdict)
        assert result['status'] == ('Pending' if revoke else 'Succeeded')
        if revoke and receiver:
            confirm_replacement(worker, ledger)
        done = wait(p, path, upgrade['completed'])
        assert done['envelope']['closure'] == 'Completed'
        assert done['audit_log'][:len(parked['audit_log'])] == parked['audit_log']
        [review] = [a for a in done['audit_log'] if a['kind'] == 'ActivityReconciled']
        reviewed = json.loads(review['detail'])
        assert reviewed['evidence'] == evidence and reviewed['expected_attempt'] == 1
        paid, shipped = charge(done), activity(done, 'ship_order')
        assert (paid['idempotency_key'], paid['payload_json']) == (key, payload)
        assert (paid['status'], paid['attempt']) == ('Succeeded', 2 if revoke else 1)
        receipt = 'pay-cut' if revoke else 'late-cut-receipt'
        assert json.loads(paid['output_json'])['payment_id'] == receipt
        assert (shipped['status'], shipped['attempt']) == ('Succeeded', 1)
        assert json.loads(shipped['payload_json'])['payment_id'] == receipt
    for _ in range(2):
        with demo(candidate, target) as p:
            assert request(p, path) == done
            assert request(p, '/intents/unknown-outcomes')['items'] == []
    entries = [json.loads(line) for line in ledger.read_text().splitlines()]
    assert entries[:2] == [gate, delivery]
    assert len(entries) == 2 + int(revoke and receiver is not None)
    if receiver:
        [accepted] = [r for r in entries[1:] if r['accepted']]
        assert accepted['receipt']['payment_id'] == receipt and accepted['key'] == key
    return dict(provider_generation=gate['generation'], old_sender_generation=delivery['sender_generation'],
                replacement_sends=len(entries)-2 if receiver else None,
                accepted_total=sum(r['accepted'] for r in entries[1:]) if receiver else None,
                key=key, lease_end=first['lease_expires_at_ns'], recovered_at=recovery['at_ns'],
                after_expiry='UnknownOutcome', old_sends=1, old_accepts=int(delivery['accepted']),
                original_pause=True, restored_pause=False, restored_unchanged=True, parked_reopens=2,
                explicit_review=reviewed['outcome'], successful_attempt=paid['attempt'],
                shipment_receipt=receipt, shipments=1, final_reopens=2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('writer', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--pg-port', type=int)
    parser.add_argument('--instrumented', type=Path, help='Observe replacement requests via relay.patch')
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    binaries = [args.writer.resolve(), args.candidate.resolve()]
    assert [subprocess.check_output([b,'--version'],text=True).strip() for b in binaries] == ['0.1.0','0.1.1']
    receiver = args.instrumented.resolve() if args.instrumented else None
    if receiver:
        assert receiver != binaries[1]
        assert subprocess.check_output([receiver, '--version'], text=True).strip() == '0.1.1'
    for backend in (['sqlite', 'pg'] if args.pg_port else ['sqlite']):
        for revoke in (False, True):
            with tempfile.TemporaryDirectory() as tmp:
                def database(name):
                    return nullcontext(Path(tmp)/name) if backend == 'sqlite' else ops['postgres'](args.pg_port)
                with database('source') as source, database('copy') as target:
                    if backend == 'pg':
                        assert sql(source, 'SHOW server_version').startswith('16.')
                    result = probe(*binaries, source, target, Path(tmp)/'ledger', revoke, receiver)
                print(json.dumps(dict(engine=backend, **result)), flush=True)
