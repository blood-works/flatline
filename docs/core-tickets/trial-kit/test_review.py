"""Real provider processes, constructed journal exports. No independent reviewer implied."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from review import match

HERE = Path(__file__).resolve().parent


def checkpoints(kind, op, value, receipt, child):
    plan = []
    for i, phase in enumerate(('park','restart','restart','duplicate','stale','insufficient',
                               'review','finish','restart','restart')):
        row = dict(phase=phase, kind=kind, operation=op, command=kind+'-1', attempt=1, value=value,
                   revision=1, status='UnknownOutcome',receipt=None,downstream=None)
        if phase in ('stale','insufficient','review'):
            row.update(actor='operator',reference=f'report-{phase}-{op}',
                       reviewed_attempt=0 if phase=='stale' else 1,
                       decision='ConfirmedSucceeded' if phase=='review' else 'Refused')
        if i>=6:
            row.update(status='Succeeded',receipt=receipt)
        if i>=7:
            row.update(revision=2,downstream=dict(command=kind+'-2',attempt=1,receipt=child))
        plan.append(row)
    return plan


class Evidence(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.folder = Path(root.name)
        self.db = self.folder/'reviewer'
        self.invoke('init')

    def invoke(self,*args,code=0):
        run = subprocess.run([sys.executable, HERE/'provider.py', self.db,*args],
                             capture_output=True,text=True,timeout=10)
        self.assertEqual(run.returncode,code,run.stderr)
        return json.loads(run.stdout) if run.stdout else None

    def record(self):
        plan, events = [], []
        for kind, child, value in [('fulfil','ship',1200),('publish','notify',7)]:
            op = 'sample'
            plan.append(dict(kind=kind,operation=op,value=value))
            self.assertIsNone(self.invoke('issue',kind,op,kind+'-1','1',str(value),'--lose-reply',code=75))
        parked = self.invoke('ledger')
        for effect, child in zip(parked['effects'],('ship','notify'),strict=True):
            kind, op, value, receipt = (effect[k] for k in ('kind','operation','value','receipt'))
            sent = self.invoke('issue',child,op,kind+'-2','1',str(receipt))
            self.assertEqual(sent['result'],'accepted')
            events.extend(checkpoints(kind,op,value,receipt,sent['receipt']))
        return plan,parked,self.invoke('ledger'),events

    def test_review_cli_and_undocumented_duplicate(self):
        plan,parked,ledger,events = self.record()
        files = [self.folder/name for name in ('plan.json','parked.json','ledger.json','journal.json')]
        for p,data in zip(files,(plan,parked,ledger,events)):
            p.write_text(json.dumps(data))
        verdict = subprocess.check_output([sys.executable,HERE/'review.py',*files],text=True,timeout=10)
        report = json.loads(verdict)
        self.assertEqual((len(report['matched']),report['requests'],report['effects']),(2,4,4))
        self.assertTrue(report['human_review_required'])
        self.assertEqual(self.invoke('ledger'),ledger)
        self.invoke('issue','publish','sample','another','2','7')
        with self.assertRaisesRegex(ValueError,'duplicate provider request'):
            match(plan,parked,self.invoke('ledger'),events)

    def test_early_or_foreign_follow_up(self):
        self.invoke('issue','ship','sample','order','1','1',code=2)
        receipt = self.invoke('issue','fulfil','sample','payment','1','1200')['receipt']
        self.invoke('issue','ship','other','changed','1',str(receipt),code=2)
        self.invoke('issue','notify','sample','foreign','1',str(receipt),code=2)
        ledger = self.invoke('ledger')
        self.assertEqual(len(ledger['effects']),1)
        self.assertEqual([r['result'] for r in ledger['requests']],['conflict','accepted','conflict','conflict'])

    def test_ledger_and_journal_mutations(self):
        original = self.record()
        alterations = [
            lambda p,b,l,j: p.pop(),
            lambda p,b,l,j: b.update(l),
            lambda p,b,l,j: b['effects'][0].update(value=13),
            lambda p,b,l,j: l['requests'].pop(),
            lambda p,b,l,j: l['effects'].pop(),
            lambda p,b,l,j: l['effects'][0].update(value=12),
            lambda p,b,l,j: l['requests'][0].update(attempt=True),
            lambda p,b,l,j: l['requests'][0].update(lost=0),
            lambda p,b,l,j: j.pop(),
            lambda p,b,l,j: j[3].update(status='Succeeded',receipt=1),
            lambda p,b,l,j: j[3].update(decision='ConfirmedSucceeded'),
            lambda p,b,l,j: j[4].update(decision='ConfirmedSucceeded'),
            lambda p,b,l,j: j[5].update(revision=2),
            lambda p,b,l,j: j[6].update(reference=''),
            lambda p,b,l,j: j[6].update(receipt=3),
            lambda p,b,l,j: j[6].update(reviewed_attempt=0),
            lambda p,b,l,j: j[7]['downstream'].update(receipt=4),
            lambda p,b,l,j: j[8].update(command='publish-1'),
            lambda p,b,l,j: j[9].update(attempt=2),
        ]
        for index, change in enumerate(alterations):
            parts = deepcopy(original)
            change(*parts)
            with self.subTest(index=index), self.assertRaises(ValueError):
                match(*parts)


if __name__ == '__main__':
    unittest.main()
