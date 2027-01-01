"""Order input checks across transaction loss, contention and a v1 live claim."""
from concurrent.futures import ThreadPoolExecutor
import json

from fault_compensation import inject
from fault_operations import Gateway, commit


def catalogue(trial, unpack, legacy=None):
    gateway = Gateway(trial.folder)
    candidate = trial.binary
    if legacy:
        trial.binary = legacy
    commit(trial, 'order-new')
    if not legacy:
        trial.setup()
        inject(trial, 'order-ship', [1])
    assert trial.kill('order-ship') == 'rejected-shipment forbidden 0 []'
    denied = trial.reopen_twice('denied')
    assert denied['intents'] == [] and denied['signals'] == [] and not gateway.inspect('requests')
    assert unpack(denied['workflows'])[0]['revision'] == 0
    assert trial.kill('order-refresh') == 'accepted 1 []'
    accepted = trial.reopen_twice('self-transition')
    assert unpack(accepted['workflows'])[0]['revision'] == 1
    assert denied['workflows'][0]['state_json'] == accepted['workflows'][0]['state_json']
    if not legacy:
        inject(trial, 'order-pay', [1, 2, 3, 4, 5])
        assert not gateway.inspect('requests')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = sorted(pool.map(trial.kill, ('order-pay', 'order-pay')))
        [payment] = [r for r in results if r.startswith('accepted ')]
        results.remove(payment)
        assert results in (['CONFLICT'], ['ignored-already paid 2 []']), results
    else:
        payment = trial.kill('order-pay')
    keys = ['5:batch/2/0/4:exit', '5:batch/2/1/4:book', '5:batch/2/2/5:enter']
    assert payment.startswith('accepted 2 ') and json.loads(payment.split(' ', 2)[2]) == keys
    paid = trial.reopen_twice('paid')
    assert trial.kill('order-pay') == 'ignored-already paid 2 []'
    duplicate = trial.reopen_twice('duplicate')
    assert duplicate['intents'] == paid['intents'] and duplicate['workflows'] == paid['workflows']
    assert sorted((i['cmd_index'], i['payload_json'], i['idempotency_key']) for i in unpack(paid['intents'])) == [
        (0, '0', keys[0]), (1, '10', keys[1]), (2, '1', keys[2])]
    trial.env.update(FAULT_KEY=keys[1], FAULT_REFERENCE='shop/catalogue-book/42')
    pending = commit(trial, 'saga-claim')
    [book] = [r for r in unpack(pending['intents']) if r['activity_name'] == 'book']
    assert book['status'] == 'InFlight' and book['attempt'] == 1
    request = dict(book, payload_json=json.dumps(dict(scope='shop', operation='catalogue-book',
                                                      amount=int(book['payload_json']))))
    assert gateway.reserve('order', request) == 'send'
    assert gateway.capture(request, 0, lose_reply=True) is None
    if legacy:
        trial.binary = candidate
        trial.env['FAULT_UPGRADE'] = 'isolated'
        trial.read()
        del trial.env['FAULT_UPGRADE']
        before = trial.reopen_twice('import')
        assert before['workflows'][0]['definition_version'] == 0
        mapped = commit(trial, 'migrate')
        assert mapped['intents'] == before['intents']
    # Explicitly report uncertainty using the original attempt and owner.
    parked = commit(trial, 'park')
    assert trial.kill('saga-claim') == 'NOT-CLAIMABLE'
    assert commit(trial, 'recover') == parked
    assert gateway.inspect('captures') == [('shop', 'catalogue-book', 0, 10, 42)]
    reviewed = commit(trial, 'review')
    assert [x['output_json'] for x in reviewed['intents'] if x['activity_name'] == 'book'] == ['42']
    assert len(gateway.inspect('requests')) == 1 and not gateway.inspect('replies')
