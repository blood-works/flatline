"""U04 and U05. Real 0.1.0 scheduled retries and a leased signal spanning migration."""
import json

from fault_operations import commit


def retry_and_lease(trial, unpack, legacy):
    candidate, trial.binary = trial.binary, legacy
    for step in ('create', 'schedule', 'send', 'claim'):
        initial = commit(trial, step)
    trial.remember_approval(initial, 'approval')
    for step in ('advance', 'resend', 'claim', 'retry-charge', 'retry-ship'):
        before = commit(trial, step)

    def intents(rows):
        return sorted(unpack(rows['intents']), key=lambda row: row['cmd_index'])

    def audit(rows):
        return sorted(unpack(rows['audit_log']), key=lambda row: row['seq'])

    def delivery(rows):
        [claim] = [s for s in unpack(rows['signals']) if s['signal_id'] == 'recheck']
        return claim

    def refused(step, expected, unchanged):
        marker = trial.kill(step)
        assert marker == expected, (step, marker)
        assert trial.reopen_twice(step) == unchanged, step

    # Original policy allows exactly one retry. Read the deadlines and attempt
    # counters independently, before the candidate can rewrite any bytes.
    slow, due = intents(before)
    assert [r['kind'] for r in audit(before)] == [
        'Initialized', 'TransitionAccepted', 'ActivityRetryScheduled', 'ActivityRetryScheduled']
    for row, event, delay in zip((slow, due), audit(before)[2:], (3_600_000_000_000, 1)):
        assert (row['status'], row['attempt'], row['retry_attempt']) == ('Pending', 1, 1)
        assert row['next_attempt_at_ns'] == event['at_ns'] + delay
        assert event['idempotency_key'] == row['idempotency_key']
        assert row['error_detail'] == 'synthetic retry'
    old = delivery(before)
    assert old['status'] == 'InFlight' and old['lease_owner'] == 'worker'

    imported = trial.import_journal(candidate, before)
    assert all(row['retry_profile_json'] == '' for row in intents(imported))
    stale = delivery(imported)
    assert stale['claimed_at_ns'] == stale['claim_generation'] == 0
    assert {k: stale[k] for k in old} == old
    mapped = commit(trial, 'migrate')
    assert mapped['intents'] == imported['intents'] and mapped['signals'] == imported['signals']
    assert audit(mapped)[:-1] == audit(imported) and audit(mapped)[-1]['kind'] == 'DefinitionMigrated'

    reclaimed = commit(trial, 'claim')
    fresh = delivery(reclaimed)
    assert fresh['signal_id'] == old['signal_id'] and fresh['lease_owner'] == old['lease_owner']
    assert fresh['status'] == 'InFlight'
    assert fresh['claim_generation'] == 1 and fresh['claimed_at_ns'] >= old['lease_expires_at_ns']
    trial.env['FAULT_APPROVAL'] = json.dumps(stale)
    refused('stale', 'INVALID stale signal claim', reclaimed)
    trial.remember_approval(reclaimed, 'recheck')
    acked = commit(trial, 'ack')
    assert delivery(acked)['status'] == 'Processed'
    assert delivery(acked)['processed_by'] == 'worker'
    for table in mapped.keys() - {'signals'}:
        assert mapped[table] == reclaimed[table] == acked[table], table
    assert commit(trial, 'ack') == acked
    refused('retry-charge', f"EARLY {slow['next_attempt_at_ns']}", acked)

    # The due sibling must consume the original last retry. A fresh budget
    # would have left it Pending. Only the reviewed second attempt can replay.
    dead = commit(trial, 'retry-ship')
    pending, failed = intents(dead)
    assert pending == intents(mapped)[0]
    assert failed['idempotency_key'] == due['idempotency_key']
    assert (failed['status'], failed['attempt'], failed['retry_attempt']) == ('DeadLetter', 2, 1)
    assert audit(dead)[:-1] == audit(mapped) and audit(dead)[-1]['kind'] == 'ActivityDeadLettered'
    assert len(dead['signals']) == len(acked['signals']) + 1
    assert all(row in dead['signals'] for row in acked['signals'])
    [wake] = [s for s in unpack(dead['signals']) if s['signal_name'] == 'activity.dead_letter']
    assert wake['signal_id'] == f"intent:18:{due['idempotency_key']}/2/11:dead_letter"
    assert json.loads(wake['payload_json'])['attempt'] == 2
    refused('replay', 'STALE 1 2', dead)
    replayed = commit(trial, 'retry-replay')
    assert replayed['signals'] == dead['signals']
    assert audit(replayed)[:-1] == audit(dead) and audit(replayed)[-1]['kind'] == 'DeadLetterReplayed'
    pending, ready = intents(replayed)
    assert pending == intents(mapped)[0]
    assert (ready['status'], ready['attempt'], ready['retry_attempt']) == ('Pending', 2, 0)
    assert ready['idempotency_key'] == due['idempotency_key']
    review = json.loads(audit(replayed)[-1]['detail'])
    assert review['expected_attempt'] == 2 and review['evidence']['reference'] == 'ship-2'
    return dict(deadlines=[slow['next_attempt_at_ns'], due['next_attempt_at_ns']],
                reviewed=failed['attempt'], generation=fresh['claim_generation'])
