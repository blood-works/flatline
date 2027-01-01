"""Provider evidence and failure boundaries for the recovery order fixture."""
from contextlib import closing
import json
import sqlite3

from fault_operations import Gateway, commit


def order(rows):
    [workflow] = rows['workflows']
    return json.loads(workflow['state_json'])


def inject(trial, step, stops):
    for ordinal in stops:
        before = trial.state(ordinal)
        marker = trial.kill(step)
        assert ('fault-probe' in marker if trial.url else marker == 'BACKEND Error.Constraint'), (step, marker)
        assert trial.reopen_twice(step) == before
    trial.state(0)


def compensate(trial, unpack, case, legacy=None):
    gateway = Gateway(trial.folder)
    candidate = trial.binary
    if legacy:
        trial.binary = legacy
    commit(trial, 'saga-new')
    commit(trial, 'saga-start')
    if not legacy:
        trial.setup()

    def find(name):
        [row] = [i for i in unpack(trial.state()['intents']) if i['activity_name'] == name]
        return row

    def perform(name, receipt, reverses=None, uncertain=False, refused=False):
        item = find(name)
        revision = item['workflow_revision']
        assert item['idempotency_key'] == f'5:batch/{revision}/0/{len(name)}:{name}'
        assert item['status'] == 'Pending' and item['attempt'] == 0
        trial.env.update(FAULT_KEY=item['idempotency_key'], FAULT_OUTPUT=str(receipt),
                         FAULT_REFERENCE=f'shop/{name}/{receipt}')
        if uncertain and name == 'refund':
            trial.env['FAULT_SHORT'] = 'yes'
            commit(trial, 'reserve')
            del trial.env['FAULT_SHORT']
        else:
            commit(trial, 'saga-claim')
        claimed = find(name)
        assert claimed['attempt'] == 1 and claimed['status'] == 'InFlight'
        payload = json.loads(claimed['payload_json'])
        assert payload['operation'] == name
        if reverses:
            original = find(reverses)
            assert payload['reverses'] == reverses and original['status'] == 'Succeeded'
            assert str(payload['receipt']) == original['output_json']
        assert gateway.reserve('order', claimed) == 'send'
        if refused:
            with closing(sqlite3.connect(gateway.provider)) as db, db:
                db.execute('INSERT INTO requests VALUES (?,?,?)', ('shop', name, receipt))
            commit(trial, 'decline')
        elif uncertain:
            if name == 'refund':
                assert gateway.capture(claimed, receipt) == receipt
                # Interrupt a reversal write twice, then lose the worker before
                # it can report the outcome. The receipt dies with this worker.
                from fault_boundaries import expire
                inject(trial, 'result', [1, 2])
                expire(claimed)
                commit(trial, 'recover')
            else:
                assert gateway.capture(claimed, receipt, lose_reply=True) is None
                commit(trial, 'park')
            parked = trial.reopen_twice('parked')
            assert find(name)['status'] == 'UnknownOutcome'
            assert trial.kill('saga-receipt') == 'INVALID no definitive disposition'
            assert trial.kill('saga-claim') == 'NOT-CLAIMABLE'
            assert commit(trial, 'recover') == parked
            assert gateway.inspect('captures')[-1] == ('shop', name, receipt, 12, receipt)
            commit(trial, 'review')
        else:
            assert gateway.capture(claimed, receipt) == receipt
            commit(trial, 'result')
        settled = find(name)
        assert settled['attempt'] == 1
        assert settled['status'] == ('Failed' if refused else 'Succeeded')
        assert refused or settled['output_json'] == str(receipt)
        return commit(trial, 'saga-receipt')

    reserved = perform('reserve', 42, uncertain=case == 'success')
    assert order(reserved)['stage'] == 'reserved'
    assert order(reserved)['tracker']['completed_steps'] == ['reserve']
    if case == 'one-step':
        inject(trial, 'saga-reject', [1, 2])
        rejected = commit(trial, 'saga-reject')
        assert order(rejected)['tracker']['failure_reason'] == 'inspection failed'
        assert commit(trial, 'saga-reject')['intents'] == rejected['intents']
        final = perform('release', 43, 'reserve', uncertain=True)
        assert order(final)['stage'] == 'reversed'
        assert order(final)['tracker']['compensated_steps'] == ['reserve']
        assert commit(trial, 'saga-receipt')['intents'] == final['intents']
        assert gateway.inspect('requests') == [('shop', 'reserve', 42), ('shop', 'release', 43)]
        assert gateway.inspect('captures') == [('shop', 'reserve', 42, 12, 42), ('shop', 'release', 43, 12, 43)]
        assert gateway.inspect('replies') == [(42,)]
        return
    if case == 'success':
        # The first failed transaction and the restarted attempt both roll
        # back. Neither can be interpreted as the business rejection.
        inject(trial, 'saga-advance', [1, 2, 3])
        assert order(trial.state()) == order(reserved)
        assert len(trial.state()['intents']) == 1
    advance = commit(trial, 'saga-advance')
    assert order(advance)['stage'] == 'charging'
    # Replay a lost successful scheduling reply on a replacement worker.
    retry = commit(trial, 'saga-advance')
    assert advance['intents'] == retry['intents'] and order(advance) == order(retry)
    assert len(retry['intents']) == 2
    charged = perform('charge', 43)
    assert order(charged)['tracker']['completed_steps'] == ['reserve', 'charge']
    if case == 'success':
        final = commit(trial, 'saga-accept')
        assert order(final)['stage'] == 'delivered'
        assert order(final)['tracker']['failure_reason'] == ''
        assert len(final['intents']) == 2
        expected = ['reserve', 'charge']
    else:
        if not legacy:
            inject(trial, 'saga-reject', [1, 2])
            assert order(trial.state()) == order(charged)
        rejected = commit(trial, 'saga-reject')
        assert order(rejected)['stage'] == 'refunding'
        assert order(rejected)['tracker']['failure_reason'] == 'inspection failed'
        repeat = commit(trial, 'saga-reject')
        assert repeat['intents'] == rejected['intents'] and order(repeat) == order(rejected)
        refunded = perform('refund', 44, 'charge', uncertain=case == 'uncertain', refused=case == 'failed')
        assert order(refunded)['tracker']['failure_reason'] == 'inspection failed'
        if case == 'failed':
            final = refunded
            tracker = order(final)['tracker']
            assert order(final)['stage'] == 'review' and tracker['escalation_reason'] == 'refund declined'
            assert tracker['completed_steps'] == ['reserve'] and tracker['compensated_steps'] == []
            assert find('refund')['error_detail'] == 'refund declined'
            assert trial.kill('saga-claim') == 'NOT-CLAIMABLE'
            assert len(final['intents']) == 3
            expected = ['reserve', 'charge']
        else:
            assert order(refunded)['stage'] == 'releasing'
            assert order(refunded)['tracker']['compensated_steps'] == ['charge']
            if legacy:
                trial.binary = candidate
                trial.env['FAULT_UPGRADE'] = 'isolated'
                trial.read()
                del trial.env['FAULT_UPGRADE']
                old = trial.reopen_twice('upgrade')
                assert order(old) == order(refunded)
                assert old['workflows'][0]['definition_version'] == 0
                mapped = commit(trial, 'migrate')
                assert order(mapped) == order(old) and mapped['intents'] == old['intents']
            again = commit(trial, 'saga-receipt')
            assert order(again) == order(refunded)
            assert trial.kill('saga-claim') == 'NOT-CLAIMABLE'
            final = perform('release', 45, 'reserve')
            assert order(final)['stage'] == 'reversed'
            assert order(final)['tracker']['compensated_steps'] == ['charge', 'reserve']
            assert order(final)['tracker']['failure_reason'] == 'inspection failed'
            expected = ['reserve', 'charge', 'refund', 'release']
    assert trial.reopen_twice('end') == final
    assert [r[1] for r in gateway.inspect('captures')] == expected
    assert [r[1] for r in gateway.inspect('requests')] == expected + (['refund'] if case == 'failed' else [])
    assert [r[-1] for r in gateway.inspect('reviews')] == ['send'] * len(final['intents'])
