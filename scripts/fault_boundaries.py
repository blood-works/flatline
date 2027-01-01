"""Result, child and recovery scenarios for the isolated durability writer."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import sqlite3
import time

from fault_operations import Gateway, commit

CHILD_KEY = '5:child/1/0/6:charge'


def short_claim(trial, key, unpack):
    trial.env.update(FAULT_KEY=key, FAULT_SHORT='yes')
    state = commit(trial, 'reserve')
    [claimed] = [r for r in unpack(state['intents']) if r['idempotency_key'] == key]
    assert claimed['status'] == 'InFlight' and claimed['attempt'] == 1
    assert claimed['lease_expires_at_ns'] > time.time_ns()
    return claimed


def expire(claimed):
    wait = (claimed['lease_expires_at_ns'] - time.time_ns()) / 1e9
    assert wait < 5, wait
    time.sleep(max(0, wait) + .05)


def limit_result(trial):
    # A permanent 256-byte output limit belongs to this deployment fixture.
    if trial.url:
        trial.psql("ALTER TABLE intents ADD CONSTRAINT result_limit CHECK(octet_length(output_json)<=256)")
    else:
        with closing(sqlite3.connect(trial.folder/'journal.db')) as db:
            db.executescript("""CREATE TRIGGER result_limit BEFORE UPDATE ON intents
                WHEN length(CAST(NEW.output_json AS BLOB)) > 256
                BEGIN SELECT RAISE(ABORT, 'result_limit'); END;""")


def completion(trial, unpack, case):
    commit(trial, 'create')
    commit(trial, 'original')
    limit_result(trial)
    gateway = Gateway(trial.folder)
    key = '5:batch/1/0/6:charge'
    claimed = short_claim(trial, key, unpack)
    assert gateway.reserve('run', claimed) == 'send'
    assert gateway.capture(claimed, 0) == 42
    size = case if isinstance(case, int) else 2
    trial.env['FAULT_OUTPUT'] = '42' if size == 2 else '"42' + 'X' * (size-4) + '"'
    assert len(trial.env['FAULT_OUTPUT'].encode()) == size
    if case == 'delayed':
        expire(claimed)
        with ThreadPoolExecutor(max_workers=2) as pool:
            result, recovered = list(pool.map(trial.kill, ('result', 'recover')))
        assert result in ('INVALID intent is not in flight', 'INVALID activity lease expired'), result
        assert recovered == 'COMMIT'
        # A PG reaper may skip the row while the late writer holds its lock.
        # Once both return, exactly one more sweep must settle the disposition.
        before = trial.reopen_twice('raced')
        [activity] = [r for r in before['intents'] if r['idempotency_key'] == key]
        if activity['status'] == 'InFlight':
            assert trial.url and not before['signals']
            commit(trial, 'recover')
        else:
            assert activity['status'] == 'UnknownOutcome'
    elif case == 'lost':
        with trial.hold('result') as marker:
            assert marker == 'COMMIT'
            assert time.time_ns() < claimed['lease_expires_at_ns']
            expire(claimed)
            commit(trial, 'recover')
    elif case == 257:
        marker = trial.kill('result')
        assert ('result_limit' in marker if trial.url else marker == 'BACKEND Error.Constraint'), marker
        assert claimed in unpack(trial.reopen_twice(case)['intents'])
        expire(claimed)
        commit(trial, 'recover')
    else:
        commit(trial, 'result')
    final = trial.reopen_twice(case)
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    assert commit(trial, 'recover') == final
    [intent] = [i for i in unpack(final['intents']) if i['idempotency_key'] == key]
    parked = case in ('delayed', 257)
    assert intent['attempt'] == 1 and intent['status'] == ('UnknownOutcome' if parked else 'Succeeded')
    assert intent['output_json'] == ('' if parked else trial.env['FAULT_OUTPUT'])
    [signal] = final['signals']
    assert signal['signal_name'] == ('activity.unknown_outcome' if parked else 'activity.succeeded')
    assert [a['kind'] for a in final['audit_log'] if a['idempotency_key'] == key] == [
        'LeaseRecovered' if parked else 'ActivityCompleted']
    assert gateway.inspect('requests') == [('shop', 'order-1-part-1', 0)]
    assert gateway.inspect('captures') == [('shop', 'order-1-part-1', 0, 12, 42)]
    assert gateway.inspect('replies') == [(42,)]


def children(trial, unpack, case):
    commit(trial, 'create')
    commit(trial, 'join')
    with ThreadPoolExecutor(max_workers=2) as pool:
        submissions = sorted(pool.map(trial.kill, ('child', 'child')))
    assert submissions == ['COMMIT', 'DUPLICATE'], submissions
    rows = trial.reopen_twice('child')
    assert len(rows['workflows']) == 2 and len(rows['audit_log']) == 2
    if case == 'conflicts':
        before = commit(trial, 'second-join')
        for step in ('changed', 'other', 'elsewhere', 'wrong-join', 'stranger'):
            reason = trial.kill(step)
            assert reason.startswith('INVALID ') or reason == 'EXISTS', (step, reason)
            assert before == trial.reopen_twice(step)
    commit(trial, 'schedule-child')
    gateway = Gateway(trial.folder)
    intent = short_claim(trial, CHILD_KEY, unpack)
    assert gateway.reserve('child', intent) == 'send'
    if case == 'late':
        expire(intent)
        parked = commit(trial, 'recover')
        assert parked['intents'][0]['status'] == 'UnknownOutcome'
        assert trial.kill('reserve') == 'NOT-CLAIMABLE'
        assert trial.kill('child-done') == 'INVALID child has no confirmed receipt'
        assert trial.kill('consume') == 'EMPTY'
        assert gateway.capture(intent, 0, lose_reply=True) is None
        assert trial.kill('result') == 'INVALID intent is not in flight'
        assert trial.reopen_twice('late') == parked
        assert gateway.inspect('captures') == [('shop', 'order-1-part-1', 0, 12, 42)]
        commit(trial, 'review')
    else:
        assert gateway.capture(intent, 0) == 42
        commit(trial, 'result')
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    # No parent runs until after a separate child process exits and both
    # journals are reopened. Each report commits once before any consumption.
    order = ('report', 'child-done') if case == 'report-first' else ('child-done', 'report')
    for index, step in enumerate(order):
        written = commit(trial, step)
        assert commit(trial, step) == written
        assert [s['status'] for s in written['signals']
                if s['workflow_id'] == 'batch' and s['status'] != 'Processed'] == ['Pending']
        consumed = commit(trial, 'consume')
        assert commit(trial, step) == consumed
        assert trial.kill('consume') == 'EMPTY'
        [parent] = [w for w in unpack(consumed['workflows']) if w['workflow_id'] == 'batch']
        assert parent['revision'] == index+1
        assert parent['state_json'] == ('3' if index else '1' if step == 'child-done' else '2')
        final = [i for i in consumed['intents'] if i['workflow_id'] == 'batch']
        assert [i['idempotency_key'] for i in final] == (['5:batch/2/0/5:final'] if index else [])
    [barrier] = [b for b in unpack(consumed['barriers']) if b['barrier_id'] == 'join']
    assert barrier['succeeded'] == barrier['total'] == barrier['revision'] == 1
    assert len(consumed['barrier_children']) == 1
    assert [s['status'] for s in consumed['signals'] if s['workflow_id'] == 'batch'] == ['Processed'] * 2
    assert len(gateway.inspect('requests')) == len(gateway.inspect('captures')) == 1


def cases():
    for item in (255, 256, 257, 'delayed', 'lost'):
        yield completion, item
    for item in ('report-first', 'completion-first', 'late', 'conflicts'):
        yield children, item
