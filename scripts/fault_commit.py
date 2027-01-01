"""C025/C042. Cut a store writer inside its transaction and across COMMIT."""
from contextlib import contextmanager
import json
import os
import select
import signal
import subprocess
import time
from urllib.parse import urlsplit

from fault_operations import commit
from fault_race import marker, prepared, release


@contextmanager
def writer(trial, binary):
    with subprocess.Popen([binary], env=dict(trial.env, FAULT_STEP='order-pay'), cwd=trial.folder,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        try:
            yield child
        finally:
            child.kill()
            child.wait(timeout=10)
        assert child.returncode == -signal.SIGKILL


def await_condition(child, predicate):
    deadline = time.monotonic() + 20
    while not predicate():
        assert child.poll() is None and time.monotonic() < deadline, 'missed commit checkpoint'
        assert not select.select([child.stdout], [], [], .01)[0], 'early reply'


def lose_pg_reply(trial):
    # A deferred constraint trigger runs only once the worker has sent COMMIT.
    # Hold that trigger in this isolated database, stop the writer process, and
    # let another connection observe the commit before killing the stopped client.
    url = urlsplit(trial.url)
    assert url.hostname == '127.0.0.1' and url.path.startswith('/flatline_upgrade_')
    trial.psql("""CREATE FUNCTION wait_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(9321,42); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER before_reply AFTER INSERT ON intents
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_commit();""")
    args = ['psql', '-X', '-qAtw', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
            '-p', str(url.port), '-U', 'postgres', '-d', url.path[1:]]
    env = dict(trial.env, PGPASSWORD=os.environ['PGPASSWORD'], PGSSLMODE='disable')
    with subprocess.Popen(args, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as lock:
        try:
            lock.stdin.write("SELECT 'held' FROM pg_advisory_lock(9321,42);\n")
            lock.stdin.flush()
            assert select.select([lock.stdout], [], [], 10)[0] and lock.stdout.readline().strip() == 'held'
            with writer(trial, trial.binary) as child:
                await_condition(child, lambda: trial.psql("""SELECT count(*) FROM pg_locks
                    WHERE locktype='advisory' AND classid=9321 AND objid=42 AND NOT granted
                    AND database=(SELECT oid FROM pg_database WHERE datname=current_database())""") == '1')
                assert trial.psql('SELECT count(*) FROM intents') == '0'
                child.send_signal(signal.SIGSTOP)
                _, status = os.waitpid(child.pid, os.WUNTRACED)
                assert os.WIFSTOPPED(status)
                lock.stdin.close()
                assert lock.wait(timeout=10) == 0
                await_condition(child, lambda: trial.psql('SELECT count(*) FROM intents') == '3')
                assert not select.select([child.stdout], [], [], 0)[0]
        finally:
            if not lock.stdin.closed:
                lock.stdin.close()
            lock.wait(timeout=10)


def interrupted_payment(trial, unpack, case, cut_writer):
    commit(trial, 'order-new')
    assert trial.kill('order-refresh') == 'accepted 1 []'
    original = trial.reopen_twice('before payment')
    keys = ['5:batch/2/0/4:exit', '5:batch/2/1/4:book', '5:batch/2/2/5:enter']

    def accepted(reply):
        assert reply.startswith('accepted 2 ') and json.loads(reply.split(' ', 2)[2]) == keys, reply

    if case == 'lost':
        if trial.url:
            lose_pg_reply(trial)
        else:
            # SQLite has no network reply. Hide the adapter return from its caller.
            with trial.hold('order-pay') as result:
                accepted(result)
    else:
        # The cut copy pauses after all three command inserts. The second
        # worker has already opened its store before the write lock is held.
        with prepared(trial, 'race-order-pay') as rival:
            with writer(trial, cut_writer) as child:
                checkpoint = trial.folder/'saving.order'
                await_condition(child, lambda: checkpoint.exists() and checkpoint.read_text() == 'inserted')
                assert trial.state() == original
                if case == 'race':
                    release(rival, 'SENDING')
                    assert not select.select([rival.stdout], [], [], .05)[0]
            if case == 'race':
                accepted(marker(rival))
            else:
                assert trial.reopen_twice('aborted') == original
                release(rival, 'SENDING')
                accepted(marker(rival))

    paid = trial.reopen_twice('one committed payment')
    [env] = unpack(paid['workflows'])
    assert env['revision'] == 2 and not paid['signals'] and not paid['timers']
    assert len(paid['audit_log']) == len(original['audit_log']) + 1
    [decision] = [a for a in unpack(paid['audit_log']) if a['revision'] == 2]
    assert decision['kind'] == 'TransitionAccepted'
    items = sorted(unpack(paid['intents']), key=lambda i: i['cmd_index'])
    assert [i['idempotency_key'] for i in items] == keys
    assert [i['payload_json'] for i in items] == ['0','10','1']
    assert all(i['status'] == 'Pending' and i['attempt'] == 0 for i in items)
    assert trial.kill('order-pay') == 'ignored-already paid 2 []'
    again = trial.reopen_twice('retry after loss')
    assert again['intents'] == paid['intents'] and again['workflows'] == paid['workflows']
    assert len(again['audit_log']) == len(paid['audit_log']) + 1
