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


def capture(folder, kind, lost):
    folder.mkdir()
    db = folder/'synthetic'
    def provider(*args,code=0):
        result = subprocess.run([sys.executable,verifier.KIT/'provider.py',db,*args],
                                capture_output=True,text=True,timeout=10)
        if result.returncode!=code:
            raise ValueError(result.stderr)
        return json.loads(result.stdout) if result.stdout else None
    provider('init')
    value = 1200 if kind=='fulfil' else 7
    provider('issue',kind,'record',kind+'-1','1',str(value),
             *(['--lose-reply'] if lost else []),code=75 if lost else 0)
    parked = provider('ledger')
    if lost:
        save(folder/'parked.json',parked)
    receipt = parked['effects'][0]['receipt']
    reply = provider('issue',verifier.CHILD[kind],'record',kind+'-2','1',str(receipt))
    ledger = provider('ledger')
    save(folder/'final.json',ledger)
    events = checkpoints(kind,'record',value,receipt,reply['receipt'])
    if not lost:
        events = [events[7]]
    save(folder/'journal.json',events)
    records = []
    known = {}
    for index,row in enumerate(events):
        first = index==0
        end = row['phase']=='finish'
        if row['receipt'] is not None:
            known[row['command']] = row['receipt']
        if end:
            child = row['downstream']
            known[child['command']] = child['receipt']
        operator = None
        if 'decision' in row:
            operator = {k:row[k] for k in ('command','actor','reference','decision','reviewed_attempt')}
        def entries(table):
            return (ledger[table][:1] if first else [])+(ledger[table][1:] if end else [])
        requests = entries('requests')
        records.append(dict(sample['OLD'],input=row['phase'],tick_ns=index,revision=row['revision'],
                      state=row['status'],requests=requests,effects=entries('effects'),
                      commands=[r['command'] for r in requests],payloads=[r['value'] for r in requests],
                      attempts={r['command']:1 for r in requests},operator=operator,receipts=known.copy()))
    return [dict(kind=kind,operation='record',value=value)],records


def case(root, kind, store='sqlite', scenario='lost-reply'):
    folder = root/kind/store/scenario
    folder.mkdir(parents=True)
    for writer in verifier.WRITERS:
        plan, records = capture(folder/writer,kind,scenario=='lost-reply')
    save(folder/'plan.json',plan)
    for role in ('expected',*verifier.WRITERS):
        (folder/(role+'.jsonl')).write_text(sample['stream'](role,records,application=kind,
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


if __name__=='__main__':
    unittest.main()
