"""Synthetic provider contract for the restore rehearsal in fault_transactions.py."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import os
import sqlite3
import subprocess
import threading
from urllib.parse import urlsplit


class Gateway:
    """The operation ledger is durable outside both workflow journals.

    The unique reservation is permanent. An ambiguous send is never retried
    here, even after provider deduplication expires. A receipt is separate
    evidence. This conservative fixture does not authorize negative decisions.
    """

    def __init__(self, folder):
        self.path = folder / 'authority.db'
        self.provider = folder / 'provider.db'
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript("""
                CREATE TABLE authority(scope TEXT, op TEXT, payload TEXT,
                    PRIMARY KEY(scope, op)) WITHOUT ROWID;
                CREATE TABLE reviews(scope TEXT, op TEXT, run TEXT, command TEXT,
                    attempt INTEGER, decision TEXT);
            """)
        with closing(sqlite3.connect(self.provider)) as db:
            db.executescript("""
                CREATE TABLE requests(scope TEXT, op TEXT, tick INTEGER);
                CREATE TABLE captures(scope TEXT, op TEXT, tick INTEGER,
                    amount INTEGER, receipt INTEGER PRIMARY KEY);
                CREATE TABLE replies(receipt INTEGER);
            """)

    def reserve(self, run, intent):
        raw = intent['payload_json']
        data = json.loads(raw)
        identity = data['scope'], data['operation']
        with closing(sqlite3.connect(self.path)) as db, db:
            inserted = db.execute("""INSERT INTO authority VALUES (?,?,?)
                ON CONFLICT(scope,op) DO NOTHING""", (*identity, raw)).rowcount
            prior, = db.execute('SELECT payload FROM authority WHERE scope=? AND op=?', identity).fetchone()
            decision = 'send' if inserted else 'park' if prior == raw else 'conflict'
            db.execute('INSERT INTO reviews VALUES (?,?,?,?,?,?)', (
                *identity, run, intent['idempotency_key'], intent['attempt'], decision))
        return decision

    def capture(self, intent, tick, lose_reply=False):
        # The payment service itself deduplicates for only ten logical ticks.
        data = json.loads(intent['payload_json'])
        identity = data['scope'], data['operation']
        with closing(sqlite3.connect(self.provider)) as db, db:
            db.execute('INSERT INTO requests VALUES (?,?,?)', (*identity, tick))
            previous = db.execute('SELECT receipt FROM captures WHERE scope=? AND op=? AND tick>?',
                                  (*identity, tick-10)).fetchone()
            if previous:
                receipt, = previous
            else:
                receipt = db.execute('SELECT coalesce(max(receipt),41)+1 FROM captures').fetchone()[0]
                db.execute('INSERT INTO captures VALUES (?,?,?,?,?)', (*identity, tick, data['amount'], receipt))
            if not lose_reply:
                db.execute('INSERT INTO replies VALUES (?)', (receipt,))
                return receipt
        return None

    def dedupe_window(self, tick):
        with closing(sqlite3.connect(self.provider)) as db:
            return db.execute('SELECT receipt FROM captures WHERE tick>?', (tick-10,)).fetchall()

    def inspect(self, table):
        path = self.path if table in ('authority', 'reviews') else self.provider
        with closing(sqlite3.connect(path)) as db:
            return db.execute(f'SELECT * FROM {table}').fetchall()


def snapshot(original):
    if not original.url:
        with (closing(sqlite3.connect(original.folder/'journal.db')) as source,
            closing(sqlite3.connect(original.folder/'backup.db')) as backup
        ):
            source.backup(backup)
        return original.folder/'backup.db'
    url = urlsplit(original.url)
    return subprocess.check_output(['pg_dump', '-w', '-h', '127.0.0.1', '-U', 'postgres',
        '-p', str(url.port), '--no-owner', '--no-acl', url.path[1:]], text=True,
        env=dict(original.env, PGPASSWORD=os.environ['PGPASSWORD'], PGSSLMODE='disable'), timeout=30)


def restore(backup, trial):
    if trial.url:
        # pg_dump >=17 emits a session setting absent from PostgreSQL 16.
        preamble, marker, data = backup.partition("CREATE TABLE ")
        trial.psql(preamble.replace("SET transaction_timeout = 0;\n", "") + marker + data)
    else:
        with (closing(sqlite3.connect(backup)) as source,
            closing(sqlite3.connect(trial.folder/'journal.db')) as dest
        ):
            source.backup(dest)


def commit(trial, step):
    result = trial.kill(step)
    assert result == 'COMMIT', (step, result)
    return trial.reopen_twice(step)


def rehearse(original, restored, unpack, tick):
    gateway = Gateway(original.folder)
    before = commit(original, 'create')
    backup = snapshot(original)
    commit(original, 'original')

    def claim(trial, index):
        key = f'5:batch/1/{index}/6:charge'
        trial.env['FAULT_KEY'] = key
        rows = commit(trial, 'reserve')
        [intent] = [r for r in unpack(rows['intents']) if r['idempotency_key'] == key]
        assert intent['attempt'] == 1 and intent['status'] == 'InFlight'
        return intent

    first = claim(original, 0)
    committed, resume = threading.Event(), threading.Event()

    def old_worker():
        assert gateway.reserve('old', first) == 'send'
        assert gateway.capture(first, 0, lose_reply=True) is None
        committed.set()
        assert resume.wait(120)
        return commit(original, 'park')

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(old_worker)
        try:
            assert committed.wait(10)
            assert gateway.dedupe_window(tick) == ([(42,)] if tick < 10 else [])
            restore(backup, restored)
            assert restored.reopen_twice('restored backup') == before
            commit(restored, 'restored')
            changed = claim(restored, 1)
            assert first['idempotency_key'] != changed['idempotency_key']
            assert first['payload_json'] == changed['payload_json']
            assert gateway.reserve('new', changed) == 'park'
            parked = commit(restored, 'park')
            assert not pending.done()
            assert gateway.inspect('replies') == []
            assert len(gateway.inspect('requests')) == len(gateway.inspect('captures')) == 1
            assert [r['status'] for r in unpack(parked['intents']) if r['cmd_index'] == 1] == ['UnknownOutcome']
            bad = dict(changed, payload_json=changed['payload_json'].replace('"amount":12', '"amount":13'))
            assert gateway.reserve('new', bad) == 'conflict'
            assert [row[-1] for row in gateway.inspect('reviews')] == ['send', 'park', 'conflict']
        finally:
            resume.set()
        old = pending.result(timeout=30)
        assert any(r['status'] == 'UnknownOutcome' for r in old['intents'])

    # Only a provider-side settlement report can resolve a lost reply here.
    assert gateway.inspect('captures') == [('shop', 'order-1-part-1', 0, 12, 42)]
    reviewed = commit(restored, 'review')
    [audit] = [x for x in reviewed['audit_log'] if x['kind'] == 'ActivityReconciled']
    detail = json.loads(audit['detail'])
    assert audit['idempotency_key'] == changed['idempotency_key']
    assert detail['expected_attempt'] == 1 and detail['outcome'] == 'confirmed_succeeded'
    assert detail['evidence']['reference'] == 'shop/order-1-part-1/42'
    second = claim(restored, 2)
    assert gateway.reserve('new', second) == 'send'
    assert gateway.capture(second, tick) == 43
    final = commit(restored, 'receipt')
    assert sorted((x['cmd_index'], x['status'], x['output_json']) for x in unpack(final['intents'])
                  if x['activity_name'] == 'charge') == [(1, 'Succeeded', '42'), (2, 'Succeeded', '43')]
    assert gateway.inspect('requests') == [('shop', 'order-1-part-1', 0), ('shop', 'order-1-part-2', tick)]
    assert gateway.inspect('captures') == [
        ('shop', 'order-1-part-1', 0, 12, 42), ('shop', 'order-1-part-2', tick, 12, 43)]
    assert gateway.inspect('replies') == [(43,)]
    return dict(requests=2, captures=2, replies=1, refused=2, reviewed=1)
