"""Construct journal observations, use real synthetic-provider processes and no live stores."""
import copy
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

import review_trials as verifier

sys.path.insert(0,str(verifier.KIT))
from test_review import checkpoints

sample = runpy.run_path(str(Path(__file__).with_name('test-trial-history.py')))


def save(path,data):
    path.write_text(json.dumps(data))


def capture(folder, kind, lost, operations, value):
    folder.mkdir()
    db = folder/'synthetic'
    def provider(*args,code=0):
        result = subprocess.run([sys.executable,verifier.KIT/'provider.py',db,*args],
                                capture_output=True,text=True,timeout=10)
        if result.returncode!=code:
            raise ValueError(result.stderr)
        return json.loads(result.stdout) if result.stdout else None
    provider('init')
    plan = [dict(kind=kind,operation=op,value=value) for op in operations]
    for i,op in enumerate(operations):
        provider('issue',kind,op,f'{kind}-{2*i+1}','1',str(value),
                 *(['--lose-reply'] if lost else []),code=75 if lost else 0)
    parked = provider('ledger')
    if lost:
        save(folder/'parked.json',parked)
    groups = []
    for i,effect in enumerate(parked['effects']):
        op,receipt = effect['operation'],effect['receipt']
        key = f'{kind}-{2*i+2}'
        reply = provider('issue',verifier.CHILD[kind],op,key,'1',str(receipt))
        group = checkpoints(kind,op,value,receipt,reply['receipt'])
        for row in group:
            row['command'] = f'{kind}-{2*i+1}'
            if row['downstream']:
                row['downstream']['command'] = key
            if 'decision' in row:
                row['submitted'] = dict(outcome='ConfirmedNotExecuted' if row['phase']=='insufficient'
                                        else 'ConfirmedSucceeded',late_effect_excluded=False,
                                        receipt=row['receipt'])
        groups.append(group if lost else [group[7]])
    events = [row for phase in zip(*groups,strict=True) for row in phase]
    ledger = provider('ledger')
    save(folder/'final.json',ledger)
    save(folder/'journal.json',events)
    records = []
    known = {}
    for index,row in enumerate(events):
        first = row['phase']=='park' or not lost
        end = row['phase']=='finish'
        if row['receipt'] is not None:
            known[row['command']] = row['receipt']
        if end:
            child = row['downstream']
            known[child['command']] = child['receipt']
        operator = None
        audit = []
        if row['phase']=='park':
            audit.append(dict(kind='LeaseRecovered',idempotency_key=row['command']))
        if end:
            if not lost:
                audit.append(dict(kind='ActivityCompleted',idempotency_key=row['command']))
            audit.append(dict(kind='ActivityCompleted',idempotency_key=child['command']))
        if 'decision' in row:
            operator = {k:row[k] for k in ('command','actor','reference','decision','reviewed_attempt')}
        if row['phase']=='review':
            audit.append(dict(kind='ActivityReconciled',idempotency_key=row['command'],
                              detail=dict(expected_attempt=1,outcome='confirmed_succeeded',reason='',
                                          evidence=dict(actor=row['actor'],reference=row['reference'],
                                                        late_effect_excluded=False))))
        def entries(table):
            return [entry for entry in ledger[table] if entry['operation']==row['operation']
                    and (first if entry['kind']==kind else end)]
        requests = entries('requests')
        observation = row['phase'] if len(plan)==1 else dict(phase=row['phase'],command=row['command'])
        records.append(dict(sample['OLD'],input=observation,tick_ns=index,revision=row['revision'],
                      state=row['status'],audit=audit,requests=requests,effects=entries('effects'),
                      commands=[r['command'] for r in requests],payloads=[r['value'] for r in requests],
                      attempts={r['command']:1 for r in requests},operator=operator,receipts=known.copy()))
    return plan,records


def case(root, kind, store='sqlite', scenario='lost-reply', operations=None, value=None):
    folder = root/kind/store/scenario
    folder.mkdir(parents=True)
    if operations is None:
        operations = (f'{kind}-{store}-{scenario}',)
    if value is None:
        value = 1200 if kind=='fulfil' else 7
    histories = {}
    for writer in verifier.WRITERS:
        plan, histories[writer] = capture(folder/writer,kind,scenario=='lost-reply',operations,value)
    save(folder/'plan.json',plan)
    # Constructed expectation for the checker test only.
    histories['expected'] = histories['historical']
    for role in ('expected',*verifier.WRITERS):
        (folder/(role+'.jsonl')).write_text(sample['stream'](role,histories[role],application=kind,
             scenario=scenario,store=store,flatline='0.1.0' if role=='historical' else '0.1.1').getvalue())
    return folder


def change(path,alter):
    data = list(map(json.loads,path.read_text().splitlines()))
    alter(data)
    path.write_text(''.join(json.dumps(r)+'\n' for r in data))


class Review(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_all_cases_and_cli(self):
        for item in verifier.CASES:
            case(self.root,*item)
        def run(code):
            proc = subprocess.run([sys.executable,verifier.__file__,self.root],
                                  capture_output=True,text=True,timeout=10)
            self.assertEqual(proc.returncode,code,proc.stderr)
            return json.loads(proc.stdout) if code!=2 else proc.stderr
        report = run(0)
        self.assertTrue(report['match'] and report['human_review_required'])
        self.assertEqual(set(report['cases']),{f'{k}/{s}/{f}' for k in ('fulfil','publish')
                         for s in ('sqlite','pg') for f in ('clean','lost-reply')})
        self.assertEqual(sum(len(r['accepted']) for r in report['cases'].values()),16)
        for name,result in report['cases'].items():
            for role in verifier.WRITERS:
                [account] = result['dispositions'][role]
                self.assertEqual(account['receipt'],result['accepted'][0]['receipt'])
                self.assertEqual(account['downstream']['receipt'],result['accepted'][1]['receipt'])
                if name.endswith('clean'):
                    self.assertEqual(account['reviews'],[])
                    self.assertNotIn('parked_at',account)
                else:
                    self.assertEqual([r['decision'] for r in account['reviews']],
                                     ['Refused','Refused','ConfirmedSucceeded'])
        clean = self.root/'fulfil/pg/clean'
        originals = {p:p.read_bytes() for p in clean.rglob('*.json*')}
        for path in originals:
            source = self.root/'fulfil/sqlite/clean'/path.relative_to(clean)
            path.write_bytes(source.read_bytes())
            if path.suffix=='.jsonl':
                change(path,lambda t:t[0].update(store='pg'))
        self.assertIn('reused operation',run(2))
        for path,data in originals.items():
            path.write_bytes(data)
        files = list(clean.glob('*.jsonl'))
        for file in files:
            change(file,lambda t:t[0].update(seed=32))
        self.assertIn('seed',run(2))
        for file in files:
            change(file,lambda t:t[0].update(seed=31))
        path = self.root/'publish/pg/lost-reply/candidate.jsonl'
        original = path.read_bytes()
        change(path,lambda x:x[0].update(revision='wrong-build'))
        self.assertIn('inconsistent writer',run(2))
        path.write_bytes(original)
        change(path,lambda x:x[0].update(store='sqlite'))
        self.assertIn('mismatched store',run(2))
        path.write_bytes(original)
        change(path,lambda x:x[0].update(revision='historical-build',flatline='0.1.0'))
        self.assertIn('identical writer',run(2))
        path.write_bytes(original)
        change(path,lambda x:x[2].update(timers={'retry':77}))
        wrong = run(1)
        self.assertEqual((wrong['case'],wrong['source'],wrong['first']['index'],wrong['first']['field']),
                         ('publish/pg/lost-reply','candidate',1,'timers'))
        path.rename(path.with_suffix('.missing'))
        self.assertIn('publish/pg/lost-reply',run(2))

    def test_agreeing_exports_still_have_to_run_the_kit_inputs(self):
        for kind,value in [('fulfil',12),('publish',8)]:
            folder = case(self.root,kind,value=value)
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError,'wrong application plan'):
                verifier.check_case(folder,(kind,'sqlite','lost-reply'))

    def test_agreeing_traces_must_explain_provider(self):
        folder = case(self.root,'fulfil')
        traces = {p:p.read_bytes() for p in folder.glob('*.jsonl')}
        def early(x):
            for table in ('requests','effects','commands','payloads','attempts'):
                x[3][table] = x[8][table]
                x[8][table] = {} if table=='attempts' else []
        for edit in (
            lambda x:[row.update(requests=[],effects=[]) for row in x[1:]],
            lambda x:x[1]['requests'][0].update(value=1),
            lambda x:x[1]['effects'][0].update(receipt=True),
            lambda x:x[1].update(receipts={'fulfil-1':1}),
            lambda x:x[6]['operator'].update(actor='different'),
            lambda x:x[7].update(operator=None),
            lambda x:x[-1].update(receipts={}),
            lambda x:x[7].update(receipts={}),
            lambda x:x[9].update(receipts={'fulfil-1':1}),
            lambda x:x[2].update(commands=['unrecorded'],payloads=[31]),
            lambda x:x[1].update(commands=['other']),
            lambda x:x[1].update(payloads=[12]),
            lambda x:x[2].update(commands=['fulfil-1'],payloads=[1200]),
            lambda x:x[1].update(attempts={'fulfil-1':2}),
            early,
        ):
            for path,original in traces.items():
                path.write_bytes(original)
                change(path,edit)
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                verifier.check_case(folder,('fulfil','sqlite','lost-reply'))

    def test_clean_and_lost_ledgers_cannot_be_substituted(self):
        for scenario in ('clean','lost-reply'):
            folder = case(self.root,'publish',scenario=scenario)
            for writer in verifier.WRITERS:
                final = folder/writer/'final.json'
                original = json.loads(final.read_text())
                for action in (lambda r:r['requests'][0].update(lost=int(scenario=='clean')),
                               lambda r:r['effects'].pop(),
                               lambda r:r['requests'].append(r['requests'][0]),
                               lambda r:r['requests'][1].update(value=91)):
                    broken = copy.deepcopy(original)
                    action(broken)
                    save(final,broken)
                    with self.subTest(writer=writer,scenario=scenario), self.assertRaisesRegex(ValueError,writer):
                        verifier.check_case(folder,('publish','sqlite',scenario))
                save(final,original)
                if scenario=='clean':
                    parked = final.with_name('parked.json')
                    save(parked,original)
                    with self.subTest(writer=writer), self.assertRaisesRegex(ValueError,writer):
                        verifier.check_case(folder,('publish','sqlite',scenario))
                    parked.unlink()

    def test_agreement_cannot_override_parked_evidence(self):
        folder = case(self.root,'publish')
        originals = {p:p.read_bytes() for p in folder.glob('*.jsonl')}

        def early_command(trace):
            for key in ('commands','payloads'):
                trace[5][key] = trace[8][key]
                trace[8][key] = []

        def skip_restart(trace):
            trace.pop(2)
            trace[0]['steps'] -= 1

        for label,alter in {
            'missing park audit': lambda t:t[1].update(audit=[]),
            'unplanned parked key': lambda t:t[1]['audit'][0].update(idempotency_key='other'),
            'duplicate parking': lambda t:t[2].update(audit=t[1]['audit']),
            'silent retry': lambda t:t[5].update(audit=[dict(kind='ActivityRetryScheduled')]),
            'missing completion': lambda t:t[8].update(audit=[]),
            'skipped restart': skip_restart,
            'released on refusal': lambda t:t[6].update(state='Succeeded'),
            'changed parked revision': lambda t:t[4].update(revision=2),
            'unexplained attempt': lambda t:t[5].update(attempts={'publish-1':2}),
            'early follow-up command': early_command,
            'unrecorded success': lambda t:t[7].update(audit=[]),
            'wrong audit actor': lambda t:t[7]['audit'][0]['detail']['evidence'].update(actor='other'),
            'wrong audit attempt': lambda t:t[7]['audit'][0]['detail'].update(expected_attempt=True),
            'wrong audit command': lambda t:t[7]['audit'][0].update(idempotency_key='publish-2'),
            'replayed audit': lambda t:t[8].update(audit=t[7]['audit']),
            'incomplete finish': lambda t:t[8].update(receipts={'publish-1':1}),
            'parked after finish': lambda t:t[10].update(state='UnknownOutcome'),
        }.items():
            for path,data in originals.items():
                path.write_bytes(data)
                change(path,alter)
            with self.subTest(label=label), self.assertRaisesRegex(ValueError,'historical'):
                verifier.check_case(folder,('publish','sqlite','lost-reply'))

    def test_interleaved_operations_match_their_own_evidence(self):
        selection = ('fulfil','pg','lost-reply')
        folder = case(self.root,*selection,operations=('one','two'))
        report = verifier.check_case(folder,selection)
        for role in verifier.WRITERS:
            first,second = report['dispositions'][role]
            for i,account in enumerate((first,second)):
                self.assertEqual(account['parked_at'],i)
                self.assertEqual(account['finished_at'],14+i)
                self.assertEqual(account['downstream']['receipt'],3+i)
                self.assertEqual([r['submitted']['receipt'] for r in account['reviews']],[None,None,i+1])
        traces = {p:p.read_bytes() for p in folder.glob('*.jsonl')}
        for label,edit in {
            'foreign restart': lambda t:t[3].update(input=t[4]['input']),
            'foreign audit': lambda t:t[1].update(audit=t[2]['audit']),
            'foreign completion': lambda t:t[15].update(audit=t[16]['audit']),
        }.items():
            for path,data in traces.items():
                path.write_bytes(data)
                change(path,edit)
            with self.subTest(label=label), self.assertRaisesRegex(ValueError,'historical'):
                verifier.check_case(folder,selection)
        # No receipt is released until the reviewer has the pre-review ledger
        # with all operations parked and both refusals per operation.
        def premature(trace):
            trace[12],trace[13] = trace[13],trace[12]
            trace[12]['tick_ns'],trace[13]['tick_ns'] = 11,12
            trace[13]['receipts'] = trace[12]['receipts']

        for path,data in traces.items():
            path.write_bytes(data)
            change(path,premature)
        journals = {p:p.read_bytes() for p in folder.glob('*/journal.json')}
        for path,data in journals.items():
            journal = json.loads(data)
            journal[11],journal[12] = journal[12],journal[11]
            save(path,journal)
        with self.assertRaisesRegex(ValueError,'historical receipt released'):
            verifier.check_case(folder,selection)
        for path,data in journals.items():
            path.write_bytes(data)

        # Equal counts do not prove that each request committed its own effect.
        def swap(trace):
            trace[1]['effects'],trace[2]['effects'] = trace[2]['effects'],trace[1]['effects']
        for path,data in traces.items():
            path.write_bytes(data)
            change(path,swap)
        for role in verifier.WRITERS:
            for name in ('parked.json','final.json'):
                path = folder/role/name
                ledger = json.loads(path.read_text())
                ledger['effects'][:2] = reversed(ledger['effects'][:2])
                save(path,ledger)
        with self.assertRaisesRegex(ValueError,'historical unpaired effect'):
            verifier.check_case(folder,selection)

    def test_each_writer_must_show_what_was_presented(self):
        folder = case(self.root,'fulfil')
        for role in verifier.WRITERS:
            path = folder/role/'journal.json'
            original = json.loads(path.read_text())
            for label,alter in {
                'absent refusal evidence': lambda j:j[5].pop('submitted'),
                'not a negative lookup': lambda j:j[5]['submitted'].update(outcome='ConfirmedSucceeded'),
                'late effect excluded': lambda j:j[5]['submitted'].update(late_effect_excluded=True),
                'early receipt': lambda j:j[5]['submitted'].update(receipt=1),
                'wrong receipt': lambda j:j[6]['submitted'].update(receipt=2),
                'boolean receipt': lambda j:j[6]['submitted'].update(receipt=True),
                'undocumented intervention': lambda j:j[1].update(submitted=j[6]['submitted']),
            }.items():
                data = copy.deepcopy(original)
                alter(data)
                save(path,data)
                with self.subTest(role=role,label=label), self.assertRaisesRegex(ValueError,role):
                    verifier.check_case(folder,('fulfil','sqlite','lost-reply'))
            save(path,original)


if __name__=='__main__':
    unittest.main()
