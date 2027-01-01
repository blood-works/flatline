"""Three-way decision fixture using real subprocesses and the independent Gateway."""
from contextlib import contextmanager, closing
from itertools import permutations
import json
import select
import signal
import sqlite3
import subprocess
import time

from fault_boundaries import expire
from fault_operations import Gateway, commit


def marker(child):
    assert select.select([child.stdout], [], [], 30)[0], "missing writer checkpoint"
    value = child.stdout.readline().decode().strip()
    assert value and child.poll() is None, value
    return value


@contextmanager
def prepared(trial, step, **extra):
    """Hold a real worker after the snapshot read and immediately before commit."""
    env = dict(trial.env, FAULT_STEP=step, **extra)
    with subprocess.Popen([trial.binary], env=env, cwd=trial.folder,
                          stdout=subprocess.PIPE, stdin=subprocess.PIPE) as child:
        try:
            assert marker(child) == 'READY'
            yield child
        finally:
            child.kill()
            child.wait(timeout=10)
        assert child.returncode == -signal.SIGKILL


def release(child, expected):
    child.stdin.write(b'1')
    child.stdin.flush()
    result = marker(child)
    assert result == expected, (result, expected)


def capture(gateway, external):
    # The bank owns the external operation. The workflow receives a payment
    # notice, which on its own does not establish that capture took place.
    assert gateway.reserve('batch/1', external) == 'send'
    assert gateway.capture(external, 11) == 42
    assert gateway.inspect('captures') == [('shop', 'order-1', 11, 12, 42)]


def three_way(trial, unpack, order):
    # Equal timestamps do not imply priority. All events for wait 1 are eligible.
    # The first successful compare-and-swap wins. Vary ingress and delivery separately.
    winner, second, third = order
    gateway = Gateway(trial.folder)
    external = dict(idempotency_key='bank-1', attempt=1,
                    payload_json=json.dumps(dict(scope='shop', operation='order-1', amount=12)))
    commit(trial, 'create')
    with prepared(trial, 'race-enter') as entering:
        commit(trial, 'race-' + second)
        release(entering, 'COMMIT')
    commit(trial, 'race-' + third)
    initial = commit(trial, 'race-' + winner)
    assert {s['created_at_ns'] for s in unpack(initial['signals'])} == {100}
    assert trial.kill('race-payment') == 'DUPLICATE'
    assert trial.kill('race-cancel') == 'DUPLICATE'
    if winner == 'payment':
        capture(gateway, external)

    # Stop one worker before it can write any part of its decision.
    trial.env.update(RACE_WORKER='abandoned', RACE_SHORT='yes')
    claimed = commit(trial, 'race-claim')
    [abandoned] = [s for s in unpack(claimed['signals']) if s['status'] == 'InFlight']
    with prepared(trial, 'race-decide', RACE_SIGNAL=json.dumps(abandoned)):
        pass
    assert trial.reopen_twice('before-decision') == claimed
    expire(abandoned)
    del trial.env['RACE_SHORT']
    for i in range(3):
        trial.env['RACE_WORKER'] = 'replacement-' + str(i)
        assert trial.kill('race-claim') == 'COMMIT'
    leased = trial.reopen_twice('replacement')
    inputs = {s['signal_name']: s for s in unpack(leased['signals'])}
    assert len(inputs) == 3 and all(s['status'] == 'InFlight' for s in inputs.values())
    assert inputs[abandoned['signal_name']]['claim_generation'] == 2
    with prepared(trial, 'race-decide', RACE_SIGNAL=json.dumps(abandoned)) as stale:
        release(stale, 'INVALID stale signal claim')
    assert trial.reopen_twice('stale') == leased

    # Both workers have read revision 1. Kill the first just after the commit,
    # without letting the client see its response. Deliver the rival next.
    with prepared(trial, 'race-decide', RACE_SIGNAL=json.dumps(inputs[second])) as rival:
        with prepared(trial, 'race-decide', RACE_SIGNAL=json.dumps(inputs[winner])) as accepted:
            release(accepted, 'COMMIT')
        durable = trial.reopen_twice('decision')
        release(rival, 'LOST')
    assert trial.reopen_twice('lost') == durable
    [env] = unpack(durable['workflows'])
    [intent] = unpack(durable['intents'])
    state = dict(run='batch', occurrence=1, winner=winner, signal_id=inputs[winner]['signal_id'])
    assert env['revision'] == 2 and json.loads(env['state_json']) == state
    assert intent['activity_name'] == ('fulfill' if winner == 'payment' else 'stop')
    assert intent['workflow_revision'] == 2 and json.loads(intent['payload_json']) == state
    [choice] = [a for a in unpack(durable['audit_log']) if a['revision'] == 2]
    assert choice['event_name'] == winner and json.loads(choice['detail']) == state
    assert [s['signal_name'] for s in durable['signals'] if s['status'] == 'Processed'] == [winner]

    # A delayed payment becomes real after a cancellation or timeout has won.
    if winner != 'payment':
        assert not gateway.inspect('captures')
        capture(gateway, external)
    waiting = commit(trial, 'race-next-wait')
    assert waiting['workflows'][0]['status_tag'] == 'waiting-release-2'
    for loser in (third, second):
        trial.env['RACE_SIGNAL'] = json.dumps(inputs[loser])
        assert trial.kill('race-decide') == 'INELIGIBLE'
        before = trial.state()
        assert trial.kill('race-next-wake') == 'WRONG-WAIT'
        assert trial.reopen_twice('old-wake') == before
        disposed = commit(trial, 'race-dispose')
        assert disposed['workflows'] == waiting['workflows']
        assert disposed['intents'] == durable['intents']
    losers = sorted((a for a in unpack(disposed['audit_log']) if a['kind'] == 'TransitionIgnored'),
                    key=lambda row: row['seq'])
    assert [a['event_name'] for a in losers] == [third, second]
    if winner != 'payment':
        assert any(a['detail'] == 'review-required:shop/order-1/42' for a in losers)

    # A genuine wake for the new occurrence must still progress after old inputs.
    commit(trial, 'race-next-send')
    current = commit(trial, 'race-claim')
    [wake] = [s for s in unpack(current['signals']) if s['status'] == 'InFlight']
    assert wake['signal_id'] == 'wait-2-release'
    trial.env['RACE_SIGNAL'] = json.dumps(wake)
    released = commit(trial, 'race-next-wake')
    assert released['workflows'][0]['status_tag'] == 'released-2'
    assert json.loads(released['workflows'][0]['state_json']) == state
    assert released['intents'] == durable['intents']
    assert all(s['status'] == 'Processed' for s in released['signals'])

    # A second external ledger records publication of the chosen branch. The
    # worker disappears after the effect and before the intent can settle.
    trial.env.update(FAULT_KEY=intent['idempotency_key'], FAULT_SHORT='yes')
    path = trial.folder / 'published.db'
    with trial.hold('reserve') as result:
        assert result == 'COMMIT'
        [active] = unpack(trial.state()['intents'])
        assert active['status'] == 'InFlight' and active['attempt'] == 1
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('CREATE TABLE published(command TEXT PRIMARY KEY, branch TEXT)')
            db.execute('INSERT INTO published VALUES (?,?)', (active['idempotency_key'], winner))
    assert trial.reopen_twice('after-publication')['workflows'] == released['workflows']
    expire(active)
    parked = commit(trial, 'recover')
    assert [row['status'] for row in parked['intents']] == ['UnknownOutcome']
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    with closing(sqlite3.connect(path)) as db:
        assert db.execute('SELECT * FROM published').fetchall() == [(intent['idempotency_key'], winner)]
    trial.env.update(FAULT_OUTPUT='1', FAULT_REFERENCE='published/1')
    reviewed = commit(trial, 'review')
    for _ in range(2):
        claimed = commit(trial, 'race-claim')
        [notice] = [s for s in unpack(claimed['signals']) if s['status'] == 'InFlight']
        trial.env['FAULT_APPROVAL'] = json.dumps(notice)
        commit(trial, 'ack')
    assert trial.kill('race-close') == 'REVIEW'
    trial.env['RACE_EVIDENCE'] = json.dumps(dict(actor='reviewer', receipt='shop/order-1/42',
                                                 result='confirmed' if winner == 'payment' else 'refund-required'))
    final = commit(trial, 'race-close')
    [closed] = unpack(final['workflows'])
    assert json.loads(closed['state_json']) == state and closed['revision'] == 5
    assert closed['closure'] == ('Completed' if winner == 'payment' else 'Cancelled')
    assert all(s['status'] == 'Processed' for s in final['signals'])
    assert final['intents'] == reviewed['intents']
    [decision] = [a for a in unpack(final['audit_log']) if a['revision'] == 5]
    assert decision['detail'] == trial.env['RACE_EVIDENCE']
    assert gateway.reserve('batch/1', external) == 'park'
    assert gateway.inspect('requests') == [('shop', 'order-1', 11)]
    assert gateway.inspect('captures') == [('shop', 'order-1', 11, 12, 42)]
    assert gateway.inspect('replies') == [(42,)]


def race_cases():
    for worker in ('settled', 'stopped'):
        yield active_wake, worker
    for order in permutations(('payment', 'cancel', 'timeout')):
        yield three_way, order


# C004 / C006. Repeat the independent active_wake.py schedules in the release gate.
def active_wake(trial, unpack, worker):
    stop = worker == "stopped"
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


def install_wait_cut(source):
    """Pause only a disposable writer after snapshot UPDATE and before audit INSERT."""
    body = source.read_text()
    anchor = '    push_audit_tx(mut tx, wf_id, req.audit)?'
    assert body.count(anchor) == 1 and body.index('UPDATE workflows SET', body.index(
        'priv fn commit_transition_tx(')) < body.index(anchor)
    if source.parent.name == 'pg':
        # The fixture's main already provides Fs. Thread it only through the
        # disposable writer, without adding capabilities to the real layer.
        for symbol in ('priv fn start_workflow_tx(', 'priv fn commit_transition_tx(', 'pub layer Store.Postgres('):
            at = body.index('needs {', body.index(symbol)) + len('needs {')
            body = body[:at] + ' std.sys.Fs,' + body[at:]
    pause = '''
    if req.intents.len() == 3 {
        std.sys.write_text("saving.order", "inserted") catch {
            _ => fail flatline.workflow.StoreError.Backend { detail: "order marker failed" }
        }
        std.sys.Clock.sleep(std.time.seconds(60))
        fail flatline.workflow.StoreError.Backend { detail: "supervisor missed order cut" }
    }
    if req.audit.event_name == "cut_wait" {
        std.sys.write_text("saving.wait", "updated") catch {
            _ => fail flatline.workflow.StoreError.Backend { detail: "wait marker failed" }
        }
        std.sys.Clock.sleep(std.time.seconds(60))
        fail flatline.workflow.StoreError.Backend { detail: "supervisor missed wait cut" }
    }
'''
    source.write_text(body.replace(anchor, pause + anchor))


def interrupt_save(trial, cut_writer, sender=None):
    # An externally observable marker is written strictly inside the transaction.
    # A return from commit (including an error) does not count as a crash.
    from copy import copy
    writer = copy(trial)
    writer.binary = cut_writer
    with prepared(writer, 'race-enter-cut') as child:
        child.stdin.write(b'1')
        child.stdin.flush()
        marker_path = trial.folder / 'saving.wait'
        deadline = time.monotonic() + 20
        while not marker_path.exists() or marker_path.read_text() != 'updated':
            assert time.monotonic() < deadline and child.poll() is None, 'no in-transaction wait marker'
            assert not select.select([child.stdout], [], [], .01)[0], 'writer returned before wait cut'
        if sender:
            release(sender, 'SENDING')
        assert child.poll() is None and not select.select([child.stdout], [], [], 0)[0]


def wait_registration(trial, unpack, case, cut_writer):
    """C005 / C007. One cancellation is itself sufficient to finish this wait."""
    original = commit(trial, 'create')
    if case in ('before', 'cut-pending'):
        pending = commit(trial, 'race-cancel')
        if case == 'cut-pending':
            interrupt_save(trial, cut_writer)
            assert trial.reopen_twice('cut with accepted cancellation') == pending
    if case == 'cut-arrival':
        # Open the sender before the writer takes the lock. Release its send
        # inside the unfinished save and kill the writer before awaiting commit.
        with prepared(trial, 'race-send-cancel') as sender:
            interrupt_save(trial, cut_writer, sender)
            assert marker(sender) == 'COMMIT'
        recovered = trial.reopen_twice('cut with concurrent cancellation')
        assert dict(recovered, signals=[]) == original
    with prepared(trial, 'race-enter') as entering:
        if case == 'during':
            commit(trial, 'race-cancel')
        release(entering, 'COMMIT')
    if case == 'after':
        commit(trial, 'race-cancel')
    waiting = trial.reopen_twice('replacement')
    [env] = unpack(waiting['workflows'])
    [wake] = unpack(waiting['signals'])
    assert env['revision'] == 1 and json.loads(env['state_json']) == {'wait': 1}
    assert wake['status'] == 'Pending' and wake['signal_id'] == 'wait-1-cancel'
    assert trial.kill('race-cancel') == 'DUPLICATE'
    assert trial.state() == waiting
    trial.env['RACE_WORKER'] = 'replacement'
    [claim] = unpack(commit(trial, 'race-claim')['signals'])
    assert claim['lease_owner'] == 'replacement' and claim['claim_generation'] == 1
    trial.env['RACE_SIGNAL'] = json.dumps(claim)
    closed = commit(trial, 'race-end-cancel')
    [env] = unpack(closed['workflows'])
    [done] = unpack(closed['signals'])
    assert env['revision'] == 2 and env['closure'] == 'Cancelled'
    assert done['status'] == 'Processed' and done['processed_by'] == 'replacement'
    assert not closed['intents'] and not closed['timers']
    history = sorted(unpack(closed['audit_log']), key=lambda row: row['seq'])
    assert [(a['revision'], a['event_name']) for a in history] == [(0, ''), (1, 'enter_wait'), (2, 'cancel')]
    assert json.loads(history[-1]['detail']) == json.loads(env['state_json']) == dict(
        run='batch', occurrence=1, winner='cancel', signal_id='wait-1-cancel')
    assert trial.kill('race-cancel') == 'DUPLICATE'
    assert trial.kill('race-claim') == 'EMPTY'
    assert trial.reopen_twice('duplicate after cancellation') == closed
