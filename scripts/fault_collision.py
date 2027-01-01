"""FL-04 / U07. A real v1 public approval occupies the later payment result ID."""
from contextlib import closing
import json
import sqlite3

from fault_operations import commit, restore, snapshot


def legacy_collision(original, copy, unpack, status, key):
    # The historical public API still allowed the now-reserved prefix. Either
    # consume that approval in the first transition or enqueue it afterwards.
    occupied = f'intent:{len(key)}:{key}/1/9:succeeded'
    for step in ('create', 'schedule', 'occupy' if status == 'Processed' else 'send', 'claim'):
        rows = commit(original, step)
    original.remember_approval(rows, occupied if status == 'Processed' else 'approval')
    commit(original, 'advance')
    if status == 'Pending':
        commit(original, 'occupy')
    baseline = commit(original, 'take-charge')
    [approval] = [s for s in baseline['signals'] if s['signal_id'] == occupied]
    assert approval['status'] == status and approval['payload_json'] == 'prior public approval'
    [active] = [r for r in unpack(baseline['intents']) if r['idempotency_key'] == key]
    assert active['status'] == 'InFlight' and active['attempt'] == 1
    # Independent synthetic settlement. There is no second provider call.
    ledger = original.folder/'bank.db'
    with closing(sqlite3.connect(ledger)) as db, db:
        db.execute('CREATE TABLE captures(command TEXT, amount INTEGER, receipt INTEGER)')
        db.execute('INSERT INTO captures VALUES (?,?,42)', (key, json.loads(active['payload_json'])['amount']))

    restore(snapshot(original), copy)
    copy.import_journal(copy.binary, baseline)
    commit(copy, 'migrate')
    copy.env.update(FAULT_KEY=key, FAULT_OUTPUT='42', FAULT_REFERENCE='bank/42')
    parked = commit(copy, 'recover')
    [payment] = [r for r in unpack(parked['intents']) if r['idempotency_key'] == key]
    assert payment['status'] == 'UnknownOutcome' and payment['attempt'] == 1
    [prior] = [r for r in parked['signals'] if r['signal_id'] == occupied]
    assert {k: prior[k] for k in approval} == approval
    assert copy.kill('occupy') == 'INVALID signal ID reserved for workflow notifications'
    error = copy.kill('review')
    if copy.url:
        assert error == 'EXISTS', error
    else:
        assert error.startswith('BACKEND ') and 'constraint' in error.lower(), error
    assert copy.kill('reserve') == 'NOT-CLAIMABLE'
    assert copy.reopen_twice('blocked settlement') == parked

    # Offline repair on the isolated copy only. Preserve the original row and
    # its delivery history under a reviewed public ID, then settle by receipt.
    rename = "UPDATE signals SET signal_id='reviewed-approval' WHERE signal_id='" + occupied + "'"
    if copy.url:
        copy.psql(rename)
    else:
        with closing(sqlite3.connect(copy.folder/'journal.db')) as db, db:
            assert db.execute(rename).rowcount == 1
    repaired = copy.reopen_twice('reviewed approval')
    [renamed] = [r for r in repaired['signals'] if r['signal_id'] == 'reviewed-approval']
    assert renamed == dict(prior, signal_id='reviewed-approval')
    assert dict(repaired, signals=parked['signals']) == parked
    final = commit(copy, 'review')
    [success] = [r for r in unpack(final['intents']) if r['idempotency_key'] == key]
    assert (success['attempt'], success['status'], success['output_json']) == (1, 'Succeeded', '42')
    [notice] = [s for s in final['signals'] if s['signal_id'] == occupied]
    assert notice['status'] == 'Pending' and notice['signal_name'] == 'activity.succeeded'
    assert json.loads(notice['payload_json'])['output_json'] == '42'
    assert renamed in final['signals'] and len(final['signals']) == len(parked['signals']) + 1
    [review] = [a for a in final['audit_log'] if a['kind'] == 'ActivityReconciled']
    assert json.loads(review['detail'])['evidence']['reference'] == 'bank/42'
    assert copy.kill('reserve') == 'NOT-CLAIMABLE'
    assert copy.reopen_twice('no redispatch') == final
    assert original.state() == baseline
    with closing(sqlite3.connect(ledger)) as db:
        assert db.execute('SELECT * FROM captures').fetchall() == [(key, 12, 42)]
    return dict(approval=status, captures=1, reviewed_attempt=1, original_unchanged=True)
