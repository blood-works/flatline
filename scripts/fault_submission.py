"""U08. A cancelled v1 submission cannot replace an earlier, unreported charge."""
import json

from fault_operations import Gateway, commit, restore, snapshot


def submission(source, branch, unpack, legacy, key, cancel):
    candidate = source.binary
    source.binary = branch.binary = legacy
    initial = commit(source, 'create')
    backup = snapshot(source)
    assert not initial['intents'] and initial['workflows'][0]['dedupe_key'] == 'order-1'
    for step in ('schedule', 'send', 'claim'):
        claimed = commit(source, step)
    source.remember_approval(claimed, 'approval')
    commit(source, 'advance')
    gateway = Gateway(source.folder)
    with source.hold('take-charge') as response:
        assert response == 'COMMIT'
        active = source.state()
        [first] = [i for i in unpack(active['intents']) if i['idempotency_key'] == key]
        assert first['attempt'] == 1 and first['status'] == 'InFlight'
        external = dict(first, payload_json=json.dumps(dict(scope='shop', operation='order-1',
                        amount=json.loads(first['payload_json'])['amount'])))
        assert gateway.reserve('original', external) == 'send'
        assert gateway.capture(external, 0, lose_reply=True) is None

    restore(backup, branch)
    assert branch.reopen_twice('partial v1') == initial
    before = commit(branch, 'cancel-submission') if cancel else initial
    if cancel:
        [receipt] = [a for a in before['audit_log'] if a['event_name'] == 'Cancel']
        assert receipt['detail'] == json.loads(before['workflows'][0]['state_json'])['cancelled'] == 'cancel-17'
    imported = branch.import_journal(candidate, before)
    assert not imported['workflows'][0]['request_identity'] and not imported['intents']
    assert gateway.dedupe_window(11) == []
    for step in ('repeat-start', 'changed-start'):
        assert branch.kill(step) == 'EXISTS'
        assert branch.reopen_twice('refused ' + step) == imported
    assert gateway.reserve('restored', external) == 'park'
    changed = dict(external, payload_json=external['payload_json'].replace('"amount": 12', '"amount": 13'))
    assert gateway.reserve('restored', changed) == 'conflict'
    assert gateway.inspect('requests') == [('shop', 'order-1', 0)]
    assert gateway.inspect('captures') == [('shop', 'order-1', 0, 12, 42)]
    assert gateway.inspect('replies') == []
    assert source.state() == active
    return dict(cancellation=cancel, captures=1, original_unchanged=True, definition=0)
