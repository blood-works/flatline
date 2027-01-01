"""Control and counterexamples for the streaming comparison."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from trial_history import compare, difference

OLD = dict(input='approve',tick_ns=1,state='ready',revision=1,commands=['charge'],
           payloads=[{'amount':1}],attempts={'charge':1},timers={},signals={},children={},
           receipts={'reserve':42},outcome='accepted',audit=['approved'],requests=[],
           effects=[],operator=None,schedule=['worker'],entropy=[31])


def stream(role, decisions, /, **changes):
    head = dict(role=role, steps=len(decisions), application='order', scenario='interrupted',
                revision=role+'-build', store='sqlite', flatline='0.1.1', blood='0.0.28',
                seed=31, lock_sha256='a'*64)
    head.update(changes)
    return io.StringIO(''.join(json.dumps(r)+'\n' for r in [head,*decisions]))


def check(expected, old, new, **changes):
    return compare([stream('expected',expected),stream('historical',old),
                    stream('candidate',new,**changes)])


class TrialComparison(unittest.TestCase):
    def test_boolean_unit_change_with_identical_final_state(self):
        altered = dict(OLD,payloads=[{'amount':True}])
        final = dict(OLD,state='complete')
        base = [OLD,OLD,final]
        first = check(base,base,[OLD,altered,final])['first']
        self.assertEqual(first['index'],1)
        self.assertEqual(first['prior_receipts'],{'reserve':42})
        self.assertEqual(first['field'],'payloads')

    def test_earlier_difference_beats_truncated_tail(self):
        base = [OLD,OLD,OLD]
        result = check(base,base,[dict(OLD,commands=['ship'])])
        self.assertEqual(result['first']['field'],'commands')
        self.assertEqual(result['first']['index'],0)
        for length in (0,1,4):
            first = check(base,base,[OLD]*length,steps=3)['first']
            self.assertEqual((first['index'],first['field']),(min(3,length),'decision'))

    def test_wrong_historical_baseline(self):
        bad = dict(OLD,operator='ignored')
        result = check([OLD],[bad],[bad])
        self.assertFalse(result['match'])
        self.assertEqual(result['source'],'historical')

        # FL-32. A changed input can also change the clock on the same row.
        # Preserve both decisions, even when the other writer diverges later.
        changed = dict(OLD,input='replay',tick_ns=777)
        final = dict(OLD,state='complete')
        for role in ('historical','candidate'):
            early = [OLD,changed,OLD,final]
            late = [OLD,OLD,bad,final]
            writers = (early,late) if role=='historical' else (late,early)
            result = check([OLD,OLD,OLD,final],*writers)
            self.assertEqual(result['source'],role)
            self.assertEqual(result['first']['index'],1)
            self.assertEqual(result['decisions'],{'expected':OLD,role:changed})

    def test_optional_fields_and_order(self):
        x = dict(OLD,annotation=None)
        self.assertEqual(difference([OLD],[x])['missing_from'],'expected')
        self.assertEqual(difference([x],[OLD])['missing_from'],'actual')
        self.assertIsNone(difference([OLD],[dict(reversed(list(OLD.items())))]))
        a = dict(OLD,commands=['exit','enter'])
        b = dict(OLD,commands=['enter','exit'])
        self.assertEqual(difference([a],[b])['field'],'commands')

    def test_manifest_and_record_refusals(self):
        for bad in [dict(steps=2),dict(seed=True),dict(store='pg'),dict(scenario='clean'),
                    dict(revision=''),dict(lock_sha256=''),dict(role='expected')]:
            with self.assertRaises(ValueError):
                check([OLD],[OLD],[OLD],**bad)
        for row in [dict(OLD,tick_ns=True),dict(OLD,attempts=[]),dict(OLD,commands=[]),
                    dict(OLD,entropy=[float('nan')]),dict(input='corrupt')]:
            with self.assertRaises(ValueError):
                check([OLD],[OLD],[row])
        with self.assertRaises(ValueError):
            check([],[],[])
        streams = [stream(name,[OLD]) for name in ('expected','historical','candidate')]
        streams[-1] = io.StringIO(streams[-1].getvalue().replace('"tick_ns": 1','"tick_ns": 2, "tick_ns": 1'))
        with self.assertRaisesRegex(ValueError,'duplicate field'):
            compare(streams)

        # A command value must not silently become equal through float rounding.
        for amount, rounded in [('1.0000000000000001',1.0),('1e-999',0.0)]:
            traces = [stream(role,[dict(OLD,payloads=[rounded])])
                      for role in ('expected','historical','candidate')]
            traces[-1] = io.StringIO(stream('candidate',[dict(OLD,payloads=['amount'])])
                                     .getvalue().replace('"amount"',amount))
            with self.assertRaisesRegex(ValueError,'precision'):
                compare(traces)

    def test_cli_detects_extra_effect_without_state_change(self):
        with tempfile.TemporaryDirectory() as folder:
            roles = ('expected','historical','candidate')
            paths = [Path(folder)/role for role in roles]
            command = [sys.executable,Path(__file__).with_name('trial_history.py'),*paths]
            def run(code):
                result = subprocess.run(command,capture_output=True,text=True,timeout=10)
                self.assertEqual(result.returncode,code,result.stderr)
                return json.loads(result.stdout) if code != 2 else result.stderr

            for path,role in zip(paths,roles):
                path.write_text(stream(role,[OLD,OLD,OLD]).getvalue())
            self.assertTrue(run(0)['match'])
            effect = dict(OLD,effects=[dict(operation='order-31',amount=1200)])
            paths[-1].write_text(stream('candidate',[OLD,effect,OLD]).getvalue())
            found = run(1)['first']
            self.assertEqual((found['index'],found['field'],found['prior_receipts']),
                             (1,'effects',OLD['receipts']))
            paths[-1].write_text(stream('candidate',[OLD]*3,steps=4).getvalue())
            self.assertIn('incomplete capture',run(2))

    def test_long_reconverging_history(self):
        # FL-32. Keep a three-decision counterexample after a long prefix.
        # The first row establishes a receipt, the second diverges and the last agrees.
        primary = '5:batch/1/0/7:publish'
        follow = '5:batch/3/0/6:notify'
        local = '5:batch/3/1/5:index'
        receipt = {primary:1}
        common = dict(OLD,commands=[],payloads=[],attempts={},receipts=receipt)
        prefix = [dict(common,input='wait',tick_ns=i,receipts={}) for i in range(4093)]
        before = dict(common,input='confirmed',tick_ns=4093)
        final = dict(common,input='restart',state='complete',tick_ns=4095)
        for step, field, correct, altered in (
            ('notify','commands',[follow,local],[local,follow]),
            ('exhaust','attempts',{local:['DeadLetter',2,1]},{local:['Pending',2,1]}),
            ('catchup','timers',{'cron':180_000_000_000},{'cron':240_000_000_000}),
        ):
            row = dict(common,input=step,tick_ns=4094)
            if field=='commands':
                row['payloads'] = [1,1]
            row[field] = correct
            changed = dict(row,**{field:altered})
            for start in ([],prefix):
                base = [*start,before,row,final]
                bad = [*start,before,changed,final]
                if step=='notify':
                    self.assertTrue(check(base,base,base)['match'])
                result = check(base,base,bad)
                self.assertFalse(result['match'], (step,len(base)))
                self.assertEqual(result['source'],'candidate')
                self.assertEqual(result['first'],dict(index=len(start)+1,input=step,
                                 tick_ns=4094,prior_receipts=receipt,field=field,
                                 expected=correct,actual=altered))


if __name__=='__main__':
    unittest.main()
