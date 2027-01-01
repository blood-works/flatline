"""Challenge the saved local operations evidence independently of the live trials."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

from application_history import ROLES, challenge, trace
from fork_history import tick_ns
from history_verdict import verify
from trial_history import canonical, record

HERE = Path(__file__).resolve().parent
REPORTS = HERE.parent/'docs/core-tickets'
calibration = runpy.run_path(str(HERE/'check-calibration.py'))['verify']


def read(name):
    return list(map(json.loads,(REPORTS/name).read_text().splitlines()))


class Evidence(unittest.TestCase):
    def test_restart_repeats(self):
        review = json.loads((REPORTS/'restart-contention-2027-01-01.json').read_text())
        check = runpy.run_path(str(HERE/'check-restart.py'))['verify']
        self.assertEqual([(r['stop']['store'], r['stop']['size'], r['stop']['workers'])
                          for r in review['original_attempts']], [('sqlite', 128, 8), ('pg', 256, 1)])
        self.assertTrue(all(r['stop']['error'] and not r['complete'] for r in review['original_attempts']))
        for label, worker in [('original', review['workload']['evaluated']),
                              ('diagnostic', review['final_fixture']['writer'])]:
            entries = review['sequential_repeats'][label]
            self.assertEqual([entry['size'] for entry in entries], [128, 256])
            for entry in entries:
                name = entry['schedules']
                self.assertEqual(hashlib.sha256((REPORTS/name).read_bytes()).hexdigest(), entry['sha256'])
                rows = read(name)
                check(rows)
                self.assertEqual(rows[0]['evaluated'], worker)
                self.assertEqual(rows[0]['sha256'], entry['binary_sha256'])
                self.assertEqual({r['size'] for r in rows[1:]}, {entry['size']})

    def check_pressure(self, rows, *, combined=False):
        meta, *cases = rows
        reference = read('restart-diagnostic-256.jsonl')[0]
        for field in ('limits', 'evaluated', 'sha256'):
            self.assertEqual(meta[field], reference[field])
        self.assertEqual((meta['hold_s'], meta['cpu_tasks']), (1, 2))
        modes = ('combined',) if combined else ('before', 'lock', 'cpu', 'writes', 'after')
        expected = [(store, workers, size, mode)
                    for store, workers, size in [('sqlite', 8, 128), ('pg', 1, 256), ('sqlite', 32, 256)]
                    for mode in modes]
        self.assertEqual([(r['store'], r['workers'], r['size'], r['mode']) for r in cases], expected)
        for row in cases:
            self.assertNotIn('failure', row)
            pg = row['store'] == 'pg'
            self.assertTrue(row['version'].startswith('16.' if pg else 'bsqlite 0.1.0 '))
            observations = row['observed']
            self.assertEqual(observations['samples'] > 0, pg)
            self.assertLessEqual(observations['lock_samples'] + observations['wal_samples'],
                                 observations['samples'])
            if combined or row['mode'] == 'lock':
                self.assertGreaterEqual(observations['held_ms'], 1000)
                self.assertGreaterEqual(row['active']['drain_ms'], 1000)
                if pg:
                    self.assertGreater(observations['lock_samples'], 0)
            if combined or row['mode'] == 'cpu':
                self.assertEqual(len(observations['cpu_s']), 2)
                self.assertGreater(min(observations['cpu_s']), 0)
            if combined or row['mode'] == 'writes':
                self.assertGreater(observations['commits'], 1)
            for phase in ('active', 'idle'):
                stats = row[phase]
                self.assertEqual(stats['peak_pg_connections'], row['workers'] if pg else 0)
                self.assertTrue(0 < stats['ready_worker_rss_kib'] <= stats['sampled_worker_rss_kib']
                                <= 131072 * row['workers'])
                self.assertTrue(0 < stats['drain_ms'] < 45000 and 0 <= stats['startup_ms'] < 30000)
            for name, weight in [('minor', 1), ('busy', 5)]:
                queue = row['progress'][name]
                self.assertEqual(queue['count'], weight * row['size']//8)
                self.assertTrue(0 < queue['first_ms'] < 15000)

    def test_restart_pressure(self):
        rows = read('restart-pressure-2027-01-01.jsonl')
        self.check_pressure(rows)
        for bad in (rows[:-1], rows + rows[-1:], rows[:-1]+[dict(rows[-1], failure='deadline')]):
            with self.assertRaises(AssertionError):
                self.check_pressure(bad)
        for field in ('cpu_s', 'commits', 'lock_samples'):
            bad = [dict(row, observed=dict(row['observed'], **{field: [0, 0] if field == 'cpu_s' else 0}))
                   if 'observed' in row else row for row in rows]
            with self.assertRaises(AssertionError):
                self.check_pressure(bad)

    def test_combined_pressure(self):
        rows = read('restart-combined-2027-01-01.jsonl')
        self.check_pressure(rows, combined=True)
        for field, lost in [('held_ms', 0), ('commits', 1), ('cpu_s', [0, 1])]:
            bad = dict(rows[-1], observed=dict(rows[-1]['observed'], **{field: lost}))
            with self.assertRaises(AssertionError):
                self.check_pressure(rows[:-1]+[bad], combined=True)

    def test_restored_journals(self):
        rows = read('retention-2027-01-01.jsonl')
        self.assertCountEqual([(r['store'],r['workflows']) for r in rows],
                              [(s,n) for s in ('sqlite','pg') for n in (8,64)])
        self.assertEqual({r['evaluated'] for r in rows},{read('restart-256.jsonl')[0]['evaluated']})
        for row in rows:
            n = row['workflows']
            self.assertTrue(row['restored'] and row['inverted'] and row['failed_read_rejected'])
            self.assertEqual(row['signals'],3*n+1)
            self.assertEqual(row['cancelled_reopens'],2)
            self.assertEqual(row['repeated_ids'],128)
            self.assertEqual(row['checked_boundaries'],3)
            self.assertEqual(row['second_page_failure'],n>8)
            scan = row['protection']
            self.assertTrue(scan['finished'])
            self.assertEqual((scan['examined'],scan['protected'],scan['references']),(n,n,3*n))
            self.assertTrue(0 < scan['ms'] < 10000 and 0 < scan['peak_client_bytes'] < 8*1024*1024)
            for phase in ['pending','settled']:
                report = row[phase]
                queues = report['queues']
                self.assertCountEqual([q['queue'] for q in queues],['busy','minor'])
                for q in queues:
                    active = n//4 if q['queue']=='busy' else 0
                    due = 5*n//8 if q['queue']=='busy' else n//8
                    self.assertEqual(q['total'],active+due)
                    self.assertEqual(q['dead'],0)
                    self.assertEqual(q['active'],q['expired'])
                    self.assertEqual(q['pending'],q['due'])
                    self.assertEqual(q['unresolved'],q['lease_recoveries'])
                    counts = (q['pending'],q['expired'],q['unresolved'],q['older']+q['recent'])
                    self.assertEqual(counts,(due,active,0,0) if phase=='pending' else (0,0,active,due))
                    for label, count in [('oldest_unknown',q['unresolved']),('oldest_pending',q['pending'])]:
                        stamp = q[label+'_at_ns']
                        self.assertEqual(stamp is not None,count>0)
                        self.assertEqual(q[label+'_age_ns'],report['at_ns']-stamp if count else None)

    def test_historical_checkpoints(self):
        rows = read('history-27.jsonl')
        self.assertEqual(len(rows),6)
        batches = [r for r in rows if 'steps' in r]
        self.assertCountEqual([r['store'] for r in batches],['sqlite','pg'])
        self.assertEqual(batches[0]['digest'],batches[1]['digest'])
        self.assertEqual(batches[0]['differences'],batches[1]['differences'])
        self.assertEqual([r['steps'] for r in batches],[27,27])
        changes = batches[0]['differences']
        self.assertCountEqual([(c['index'],c['field']) for c in changes],[
            (4,'commands'),(4,'payloads'),(9,'children'),(11,'attempts'),(16,'signals'),(18,'timers')])
        for c in changes:
            self.assertNotEqual(c['expected'],c['actual'])
            self.assertEqual(c['prior_receipts'],{} if c['index']==4 else {'5:batch/1/0/6:charge':'42'})
        journals = [r for r in rows if 'checkpoints' in r]
        self.assertCountEqual([(r['store'],r['legacy']) for r in journals],
                              [(s,old) for s in ('sqlite','pg') for old in (False,True)])
        for row in journals:
            self.assertEqual([p[0] for p in row['checkpoints']],['park','recover','review'])
            for step, commands in row['checkpoints']:
                booking = ['Succeeded',1,'42'] if step=='review' else ['UnknownOutcome',1,'']
                self.assertEqual(commands,dict(book=booking,enter=['Pending',0,''],exit=['Pending',0,'']))

    def test_live_history_gate(self):
        builds = [dict(legacy=legacy,wait_cut=False,boundary_clock=False,
                       evaluated=c*64,sha256=c*64) for legacy,c in [(False,'a'),(True,'b')]]
        rows = builds + read('history-fork.jsonl')
        verify(rows)
        for index in range(len(rows)):
            with self.subTest(index=index), self.assertRaises(ValueError):
                verify(rows[:index]+rows[index+1:])
        for changed in (rows+[rows[-1]],rows[:-1]+[rows[-2]],
                        [rows[0],dict(rows[1],sha256='a'*64),*rows[2:]]):
            with self.assertRaises(ValueError):
                verify(changed)
        rows[2]['clocks'][1]['migration'] += 1
        verify(rows)
        for bad in (False,0):
            rows[2]['clocks'][1]['migration'] = bad
            with self.assertRaises(ValueError):
                verify(rows)
        rows[2]['clocks'][1]['migration'] = 100
        rows[3]['differences'].pop()
        with self.assertRaises(ValueError):
            verify(rows)

    def test_clock_inputs(self):
        for step in ('schedule','upgrade','migrate'):
            self.assertIsNone(tick_ns(step))
        self.assertEqual(tick_ns('resend'),0)
        self.assertEqual(tick_ns('paid'),1)
        for step in ('complete','partial','conflict','duplicate','converge'):
            self.assertEqual(tick_ns(step),5)
        for step in ('timers','catchup'):
            self.assertEqual(tick_ns(step),180_000_000_000)
        with self.assertRaises(ValueError):
            tick_ns('new-step')

    def test_same_backup_and_corrected_clocks(self):
        rows = read('history-fork.jsonl')
        self.assertEqual(len(rows),8)
        forks = [r for r in rows if 'provider' in r]
        self.assertCountEqual([r['store'] for r in forks],['sqlite','pg'])
        self.assertEqual(forks[0]['digest'],forks[1]['digest'])
        key = '5:batch/1/0/6:charge'
        for r in forks:
            self.assertEqual(r['steps'], 'timers catchup take-charge paid partial duplicate conflict take-ship dead complete'.split())
            self.assertEqual(r['receipts'],{key:'42'})
            self.assertEqual(r['provider'],dict(reviews=[['shop','order-1','branch',key,1,'send']],
                requests=[['shop','order-1',1]],captures=[['shop','order-1',1,12,42]],replies=[[42]]))
            old,new = r['clocks']
            self.assertEqual(old[key][0],1)
            self.assertGreater(new['migration'],0)
            for clock in (old,new):
                for command in (key,'5:batch/1/1/4:ship'):
                    first,last = clock[command]
                    if clock is old:
                        self.assertEqual(first,1)
                    else:
                        self.assertGreater(first,1)
                    self.assertEqual(last-first,3600000000000)
                    self.assertTrue(first<=clock[command+'/settle']<last)
        before = read('history-27.jsonl')
        self.assertEqual([r for r in rows if 'checkpoints' in r],
                         [r for r in before if 'checkpoints' in r])
        batches = [r for r in rows if r.get('steps')==27]
        self.assertCountEqual([r['store'] for r in batches],['sqlite','pg'])
        self.assertEqual(batches[0]['digest'],batches[1]['digest'])
        for batch in batches:
            previous = next(r for r in before if r['store']==batch['store'] and 'differences' in r)
            for change in previous['differences']:
                if change['input']=='partial':
                    change['tick_ns'] = 5
            self.assertEqual(batch['differences'][:-1],previous['differences'])
            self.assertEqual(batch['differences'][-1],dict(index=8,input='paid',tick_ns=1,
                             field='state',prior_receipts={},expected='1',actual='2'))

    def test_fl32_application_histories(self):
        """Replay the retained local controls and changes without either writer."""
        def saved(name):
            return [record(line) for line in (REPORTS/'work'/name).read_text().splitlines()]

        old, new, *reports = saved('FL-32.jsonl')
        self.assertIs(old['legacy'], True)
        self.assertIs(new['legacy'], False)
        self.assertNotEqual(old['sha256'], new['sha256'])
        captures = saved('FL-32-captures.jsonl')
        cases = [(kind,scenario) for kind in ('fulfil','publish') for scenario in ('clean','lost-reply')]
        self.assertCountEqual([(r['application'],r['scenario']) for r in captures],cases)
        self.assertEqual(len(reports),8)
        for capture in captures:
            kind, scenario = capture['application'], capture['scenario']
            rows = capture['decisions']
            self.assertEqual(len(rows),13 if scenario=='clean' else 16)
            self.assertEqual(set(capture['files']),{'sqlite','pg'})
            for store, files in capture['files'].items():
                report, = [r for r in reports if (r['application'],r['scenario'],r['store'])==
                           (kind,scenario,store)]
                self.assertEqual(report['steps'],len(rows))
                self.assertEqual(set(files),set(ROLES))
                heads = {role:files[role]['manifest'] for role in ROLES}
                with self.subTest(case=(kind,scenario,store)), tempfile.TemporaryDirectory() as folder:
                    root = Path(folder)
                    for role in ROLES:
                        head = heads[role]
                        self.assertEqual((head['application'],head['scenario'],head['store'],head['seed']),
                                         ('maintainer-'+kind,scenario,store,31))
                        if role!='expected':
                            build = old if role=='historical' else new
                            self.assertEqual(head['revision'],build['sha256'])
                            clock = report['clocks'][role]
                            self.assertEqual(clock['deadline_ns'],clock['retry_ns']+1)
                            self.assertGreaterEqual(clock['exhaust_ns'],clock['deadline_ns'])
                        # Only byte-identical bodies share storage. Check the original
                        # file digest including the role-specific manifest before replay.
                        data = trace(head,rows).encode()
                        self.assertEqual(hashlib.sha256(data).hexdigest(),files[role]['sha256'])
                        self.assertEqual(hashlib.sha256(data.split(b'\n',1)[1]).hexdigest(),report['digest'])
                        (root/(role+'.jsonl')).write_bytes(data)
                    found = challenge(root,kind,heads,{role:rows for role in ROLES})
                    self.assertEqual(canonical(found),canonical(report['differences']))

    def test_replay_and_negative_controls(self):
        rows = read('simfs-calibration.jsonl')
        calibration(rows)
        for bad in (rows[:-1], rows+[rows[-1]], rows[:-1]+[dict(rows[-1],sha256='0'*64)],
                    rows[:-1]+[dict(rows[-1],total_double_executions=1)]):
            with self.assertRaises(ValueError):
                calibration(bad)


if __name__ == '__main__':
    unittest.main()
