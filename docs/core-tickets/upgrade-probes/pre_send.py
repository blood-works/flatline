"""U03 / C053. Exercise a historical attempt stopped on the near side of the synthetic send."""
import argparse
from contextlib import nullcontext
import json
import os
from pathlib import Path
import re
import runpy
import select
import subprocess
import tempfile
import time

ops = runpy.run_path('scripts/definition-protocol.py')
demo, request, wait = ops['demo'], ops['request'], ops['wait_for']
upgrade = ops['upgrade']
path = '/workflows/order%3Acut'


def charge(detail):
    [intent] = [i for i in detail['intents'] if i['activity_name'] == 'charge_payment']
    return intent


def cut(writer, db, release):
    env = {k: v for k, v in os.environ.items() if k not in
           ('DATABASE_URL', 'FLATLINE_PG_URL', 'FLATLINE_SQLITE_PATH')}
    command = [writer, '--port', '0']
    if isinstance(db, Path):
        command.extend(['--sqlite', db])
    else:
        env['FLATLINE_PG_URL'] = db
    with subprocess.Popen(command, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, bufsize=0) as child:
        output = b''
        submitted = False
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if not select.select([child.stdout], [], [], 1)[0]:
                    continue
                part = child.stdout.read(4096)
                assert part, output
                output += part
                match = re.search(rb'127\.0\.0\.1:(\d+)\s', output)
                if match and not submitted:
                    upgrade['submit'](int(match[1]), 'cut', True)
                    submitted = True
                marker = re.search(rb'(?m)^BEFORE_SEND (.+)\n', output)
                if marker:
                    if release and child.stdin is not None:
                        child.stdin.close()
                        child.stdin = None
                    if not release or b'\nSENT ' in output:
                        break
            else:
                raise TimeoutError(output)
        finally:
            child.kill()
            child.wait(timeout=10)
            output += child.stdout.read()
        assert child.returncode == -9
    [key, payload] = json.loads(marker[1])
    assert json.loads(payload)['order_id'] == 'cut'
    sent = re.findall(rb'(?m)^SENT (.+)\n', output)
    assert sent == ([marker[1]] if release else []), output
    return key, payload, len(sent)


def probe(writer, candidate, db):
    key, payload, sent = cut(writer, db, False)
    with demo(candidate, db, upgrade=True) as p:
        original = request(p, path)
        active = charge(original)
        assert original['envelope']['definition_version'] == 1
        assert active['status'] == 'InFlight' and active['lease_owner'] and active['attempt'] == 1
        assert active['lease_expires_at_ns'] > time.time_ns()
        assert (active['idempotency_key'], active['payload_json']) == (key, payload)
        parked = wait(p, path, lambda d: json.loads(d['envelope']['state_json']).get('unknown_charge_key') == key)
        [recovery] = [a for a in parked['audit_log'] if a['kind'] == 'LeaseRecovered']
        assert recovery['at_ns'] >= active['lease_expires_at_ns'] and recovery['idempotency_key'] == key
        assert parked['audit_log'][:len(original['audit_log'])] == original['audit_log']
        assert charge(parked)['status'] == 'UnknownOutcome' and charge(parked)['attempt'] == 1
        assert not any(i['activity_name'] == 'ship_order' for i in parked['intents'])
    evidence = dict(actor='fixture-reviewer', reference='cut-before-send', late_effect_excluded=True)
    decision = dict(idempotency_key=key, expected_attempt=1, evidence=evidence, outcome='ConfirmedNotExecuted')
    for _ in range(2):
        with demo(candidate, db) as p:
            assert request(p, path) == parked
            assert request(p, '/intents/unknown-outcomes')['items'] == [charge(parked)]
            request(p, upgrade['RESOLVE'], dict(decision, expected_attempt=2), 409)
            request(p, upgrade['RESOLVE'], dict(decision, evidence=dict(evidence, late_effect_excluded=False)), 400)
            assert request(p, path) == parked
    with demo(candidate, db) as p:
        assert request(p, path) == parked
        assert request(p, upgrade['RESOLVE'], decision)['status'] == 'Pending'
        final = wait(p, path, upgrade['completed'])
        paid = charge(final)
        assert (paid['idempotency_key'], paid['payload_json']) == (key, payload)
        assert (paid['status'], paid['attempt']) == ('Succeeded', 2)
        assert final['audit_log'][:len(parked['audit_log'])] == parked['audit_log']
        [review] = [a for a in final['audit_log'] if a['kind'] == 'ActivityReconciled']
        assert json.loads(review['detail'])['evidence'] == evidence
        [ship] = [i for i in final['intents'] if i['activity_name'] == 'ship_order']
        assert ship['attempt'] == 1 and ship['status'] == 'Succeeded'
        assert json.loads(ship['payload_json'])['payment_id'] == 'pay-cut'
    for _ in range(2):
        with demo(candidate, db) as p:
            assert request(p, path) == final
            assert request(p, '/intents/unknown-outcomes')['items'] == []
    return dict(key=key, before_send_count=sent, before='InFlight', after_expiry='UnknownOutcome',
                lease_end=active['lease_expires_at_ns'], recovered_at=recovery['at_ns'],
                parked_reopens=2, refused_reviews_per_open=2, reviewed_attempt=1,
                successful_attempt=paid['attempt'], shipments=1, settled_reopens=2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('writer', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--pg-port', type=int)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    old, new = args.writer.resolve(), args.candidate.resolve()
    assert [subprocess.check_output([p, '--version'], text=True).strip() for p in (old, new)] == ['0.1.0', '0.1.1']
    for backend in (['sqlite', 'pg'] if args.pg_port else ['sqlite']):
        with tempfile.TemporaryDirectory() as tmp:
            def database(name):
                return nullcontext(Path(tmp)/name) if backend == 'sqlite' else ops['postgres'](args.pg_port)
            with database('control') as db:
                if backend == 'pg':
                    assert ops['sql'](db, 'SHOW server_version').startswith('16.')
                count = cut(old, db, True)[2]
            with database('test') as db:
                print(json.dumps(dict(backend=backend, released_send_count=count, **probe(old, new, db))), flush=True)
