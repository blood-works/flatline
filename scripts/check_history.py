"""Compare bounded 0.1.0 batch decisions and check a separate receipt ledger."""
import argparse
from contextlib import nullcontext
import copy
import hashlib
import json
from pathlib import Path
import tempfile

from fault_catalogue import catalogue
from fault_transactions import CHARGE, SHIP, TICK, Expected, Trial, build, unpack
from operations import postgres, require
from trial_history import difference
from fork_history import fork, tick_ns


def decision(step, rows):
    wf, = unpack(rows['workflows'])
    intents = sorted(unpack(rows['intents']), key=lambda i: i['cmd_index'])
    return dict(input=step, tick_ns=tick_ns(step),
                state=wf['state_json'], revision=wf['revision'],
                commands=[i['idempotency_key'] for i in intents],
                payloads=[i['payload_json'] for i in intents],
                attempts={i['idempotency_key']: [i['status'], i['attempt'], i['retry_attempt']] for i in intents},
                receipts={i['idempotency_key']: i['output_json'] for i in intents if i['status']=='Succeeded'},
                timers={t['timer_id']: [t['status'], t['fire_at_ns']] for t in unpack(rows['timers'])},
                signals={s['signal_id']: s['status'] for s in rows['signals']},
                children={c['child_workflow_id']: c['outcome'] for c in rows['barrier_children']})


def batch(t, legacy):
    candidate = t.binary
    t.binary = legacy
    expected = Expected()
    trace = []
    for name in ('create schedule send claim advance resend claim take-charge paid partial take-ship dead '
                 'upgrade migrate stale claim ack timers catchup duplicate conflict complete replay take-ship '
                 'sent converge conflict').split():
        if name == 'upgrade':
            rows = t.import_journal(candidate, rows)
            t.remember_approval(rows, 'recheck')
        else:
            marker = t.kill(name)
            require(marker.startswith('INVALID ') if name in ('stale','conflict') else marker=='COMMIT', marker)
            rows = t.reopen_twice(name)
            if name == 'claim':
                t.remember_approval(rows, 'recheck' if 'recheck' in expected.signals else 'approval')
            expected.step(name)
        expected.verify(rows)
        trace.append(decision(name, rows))
    return trace


def mutations(trace):
    require(difference(trace, copy.deepcopy(trace)) is None, 'control')
    cases = [('advance','commands', [SHIP, CHARGE]),
             ('advance','payloads', ['{"amount":1200}', '{"amount":12}']),
             ('dead','attempts', {CHARGE:['Succeeded',1,0], SHIP:['Pending',1,2]}),
             ('catchup','timers', {'cron':['Scheduled',4*TICK]}),
             ('ack','signals', {'recheck':'Pending'}),
             ('partial','children', {'charge':'Failed'}),
             ('paid','state', '2')]
    detected = []
    for name, field, change in cases:
        altered = copy.deepcopy(trace)
        index = next(i for i,r in enumerate(trace) if r['input']==name)
        value = altered[index][field]
        if isinstance(value, dict):
            value.update(change)
        else:
            altered[index][field] = change
        require(altered[-1] == trace[-1], 'different end state')
        found = difference(trace, altered)
        require(found and (found['index'],found['field']) == (index,field), 'missed '+name)
        detected.append(found)
    return detected


class ReceiptTrial(Trial):
    def __init__(self, *args):
        super().__init__(*args)
        self.checkpoints = []

    def reopen_twice(self, step):
        rows = super().reopen_twice(step)
        if step in ('park','recover','review'):
            counts = {i['activity_name']: [i['status'],i['attempt'],i['output_json']]
                      for i in unpack(rows['intents'])}
            reviewed = step == 'review'
            require(counts == {'exit':['Pending',0,''], 'enter':['Pending',0,''],
                    'book':['Succeeded' if reviewed else 'UnknownOutcome',1,'42' if reviewed else '']}, counts)
            self.checkpoints.append([step,counts])
        return rows


def exercise(candidate, legacy, port):
    reference = fork_digest = None
    for live in (False,True):
        store = 'pg' if live else 'sqlite'
        branches = fork(candidate,legacy,port if live else None)
        if fork_digest is not None:
            require(fork_digest == branches['digest'], 'historical fork differs across adapters')
        fork_digest = branches['digest']
        print(json.dumps(branches), flush=True)
        with (tempfile.TemporaryDirectory() as folder,
              postgres(port) if live else nullcontext() as url):
            trace = batch(Trial(Path(folder),candidate,url),legacy)
            if reference:
                found = difference(reference, trace)
                require(found is None, found)
            reference = trace
            result = dict(store=store, steps=len(trace), differences=mutations(trace),
                          digest=hashlib.sha256(json.dumps(trace,sort_keys=True).encode()).hexdigest())
            print(json.dumps(result), flush=True)
        for old in (None,legacy):
            with (tempfile.TemporaryDirectory() as folder,
                  postgres(port) if live else nullcontext() as url):
                trial = ReceiptTrial(Path(folder),candidate,url)
                catalogue(trial, unpack, old)
                require([p[0] for p in trial.checkpoints]==['park','recover','review'], 'missing checkpoint')
                print(json.dumps(dict(store=store, legacy=bool(old), checkpoints=trial.checkpoints)),flush=True)


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Assertions required')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-port', type=int, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        exercise(build(folder),build(folder,True),args.pg_port)
