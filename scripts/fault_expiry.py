"""U02. Observe the historical writer's actual lease on its two boundary ticks."""
import json

from fault_operations import Gateway, commit


def install_boundary_clock(dest, demo):
    # Only this disposable executable opts into the same clock as the PG tests.
    # Leave opening the DB, production SQL and recovery code untouched.
    store = dest / 'packages/stores/pg/store.blood'
    text = store.read_text()
    marker = 'priv injected_clock: bool = false'
    assert text.count(marker) == 1
    store.write_text(text.replace(marker, 'priv injected_clock: bool = true'))
    main = demo / 'main.blood'
    text = main.read_text()
    assert text.count('        std.sys.Clock.Live') == 1
    assert text.count('                fault_run()?') == 2
    text = text.replace('        std.sys.Clock.Live', '        std.sys.Clock.Test')
    main.write_text(text.replace('                fault_run()?', '''                let tick = if std.sys.Env.var("FAULT_EQUAL").is_some() { FAULT_TTL + 1 } else { FAULT_TTL }
                std.sys.Clock.Test.reset()
                std.sys.Clock.Test.advance(std.time.nanos(tick))
                fault_run()?'''))


def historical_expiry(trial, unpack, legacy, clock, key):
    candidate, trial.binary = trial.binary, legacy
    for step in ('create', 'schedule', 'send', 'claim'):
        rows = commit(trial, step)
    trial.remember_approval(rows, 'approval')
    commit(trial, 'advance')
    gateway = Gateway(trial.folder)

    def charge(rows):
        [row] = [r for r in unpack(rows['intents']) if r['idempotency_key'] == key]
        return row

    with trial.hold('take-charge') as marker:
        assert marker == 'COMMIT'
        original = trial.state()
        first = charge(original)
        deadline = first['lease_expires_at_ns']
        assert deadline == 3_600_000_000_001 and first['status'] == 'InFlight' and first['attempt'] == 1
        external = dict(first, payload_json=json.dumps(dict(scope='shop', operation='order-1-part-1',
                             amount=json.loads(first['payload_json'])['amount'])))
        assert gateway.reserve('batch', external) == 'send'
        assert gateway.capture(external, 1, lose_reply=True) is None
    trial.import_journal(candidate, original)
    mapped = commit(trial, 'migrate')
    assert all(charge(mapped)[field] == value for field, value in first.items())
    trial.env.update(FAULT_KEY=key, FAULT_REFERENCE='shop/order-1-part-1/42')
    trial.binary = clock
    assert commit(trial, 'recover') == mapped
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    assert trial.reopen_twice('last live tick') == mapped
    trial.env['FAULT_EQUAL'] = 'yes'
    expired = commit(trial, 'recover')
    row = charge(expired)
    assert row['status'] == 'UnknownOutcome' and row['updated_at_ns'] == deadline
    assert row['attempt'] == 1 and row['payload_json'] == first['payload_json']
    [audit] = [r for r in unpack(expired['audit_log']) if r['kind'] == 'LeaseRecovered']
    assert audit['at_ns'] == deadline and audit['idempotency_key'] == key
    [wake] = [s for s in expired['signals'] if s['signal_name'] == 'activity.unknown_outcome']
    assert json.loads(wake['payload_json'])['attempt'] == 1
    trial.binary = candidate
    del trial.env['FAULT_EQUAL']
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    assert commit(trial, 'recover') == expired
    assert gateway.inspect('captures') == [('shop', 'order-1-part-1', 1, 12, 42)]
    reviewed = commit(trial, 'review')
    result = charge(reviewed)
    assert (result['status'], result['attempt'], result['output_json']) == ('Succeeded', 1, '42')
    assert trial.kill('reserve') == 'NOT-CLAIMABLE'
    assert trial.reopen_twice('reviewed') == reviewed
    assert len(gateway.inspect('requests')) == 1 and not gateway.inspect('replies')
    return dict(deadline=deadline, reviewed_attempt=1, captures=1)
