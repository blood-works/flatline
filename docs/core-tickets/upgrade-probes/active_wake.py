"""FL-07, C004 and C006. Deliver old events with fulfilment already claimed."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import runpy
import sys
import tempfile
import time

sys.path.insert(0, str(Path('scripts').resolve()))
from fault_boundaries import expire
from fault_operations import commit
from fault_race import prepared, release
from fault_transactions import Trial, unpack, build


def exercise(trial, stop):
    commit(trial, 'create')
    with prepared(trial, 'race-enter') as entering:
        release(entering, 'COMMIT')
    commit(trial, 'race-payment')
    commit(trial, 'race-timeout')
    commit(trial, 'race-claim')
    claims = commit(trial, 'race-claim')
    events = {r['signal_name']: r for r in unpack(claims['signals'])}
    assert set(events) == {'payment', 'timeout'}
    assert all(s['status'] == 'InFlight' for s in events.values())
    with prepared(trial, 'race-decide', RACE_SIGNAL=json.dumps(events['payment'])) as deciding:
        release(deciding, 'COMMIT')
    winner = trial.reopen_twice('winner')
    [wf] = unpack(winner['workflows'])
    [command] = unpack(winner['intents'])
    assert wf['revision'] == 2 and json.loads(wf['state_json'])['winner'] == 'payment'
    assert command['activity_name'] == 'fulfill' and command['status'] == 'Pending'
    key = command['idempotency_key']
    trial.env.update(FAULT_KEY=key, RACE_SIGNAL=json.dumps(events['timeout']))
    if stop:
        trial.env['FAULT_SHORT'] = 'yes'
    with trial.hold('reserve') as result:
        assert result == 'COMMIT'
        before = trial.state()
        [active] = unpack(before['intents'])
        assert active['status'] == 'InFlight' and active['attempt'] == 1
        assert trial.kill('race-payment') == 'DUPLICATE'
        assert trial.state() == before
        assert trial.kill('race-decide') == 'INELIGIBLE'
        assert trial.state() == before
        assert trial.kill('race-dispose') == 'COMMIT'
        after = trial.state()
        assert time.time_ns() < active['lease_expires_at_ns'], 'delivery missed the active lease'
        assert after['workflows'] == winner['workflows'] and after['intents'] == before['intents']
        assert after['timers'] == before['timers']
        assert len(after['signals']) == 2 and all(s['status'] == 'Processed' for s in after['signals'])
        old = sorted(unpack(before['audit_log']), key=lambda a: a['seq'])
        new = sorted(unpack(after['audit_log']), key=lambda a: a['seq'])
        assert new[:-1] == old and new[-1]['kind'] == 'TransitionIgnored'
        assert new[-1]['event_name'] == 'timeout'
        assert new[-1]['detail'] == 'superseded:' + events['timeout']['signal_id']
        if not stop:
            assert trial.kill('receipt') == 'COMMIT'
    if stop:
        assert trial.reopen_twice('lost worker') == after
        expire(active)
    final = commit(trial, 'recover')
    [intent] = unpack(final['intents'])
    assert intent['attempt'] == 1 and intent['idempotency_key'] == key
    assert intent['status'] == ('UnknownOutcome' if stop else 'Succeeded')
    assert final['workflows'] == winner['workflows']
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    assert commit(trial, 'recover') == final
    [notice] = [s for s in final['signals'] if s['status'] == 'Pending']
    assert notice['signal_name'] == ('activity.unknown_outcome' if stop else 'activity.succeeded')
    assert json.loads(notice['payload_json'])['idempotency_key'] == key
    return dict(worker='stopped' if stop else 'settled', key=key, revision=wf['revision'],
                duplicate='DUPLICATE', timeout=new[-1]['kind'], attempt=intent['attempt'],
                status=intent['status'], notification=notice['signal_name'], reclaim='NOT-CLAIMABLE')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--pg-port', type=int)
    parser.add_argument('--writer', type=Path, help='Existing executable built by fault_transactions.build')
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    postgres = runpy.run_path('scripts/test-journal-upgrade.py')['postgres']
    with tempfile.TemporaryDirectory() as root:
        binary = args.writer.resolve() if args.writer else build(Path(root))
        for backend in (['sqlite', 'pg'] if args.pg_port else ['sqlite']):
            for stop in (False, True):
                with tempfile.TemporaryDirectory() as tmp, (
                    postgres(args.pg_port) if backend == 'pg' else nullcontext(None)
                ) as url:
                    trial = Trial(Path(tmp), binary, url)
                    if url:
                        assert trial.psql('SHOW server_version').startswith('16.')
                    print(json.dumps(dict(backend=backend, **exercise(trial, stop))), flush=True)
