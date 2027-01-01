"""Replay the local R07 observations and reject one falsified observation at a time."""
import copy
from datetime import datetime, timedelta, timezone
import json
import unittest

from r07_activation import ROOT, check_boundary, verify


class ActivationEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = ROOT/'docs/core-tickets/work/FL-39.jsonl'
        cls.records = [json.loads(line) for line in path.read_text().splitlines()]
        cls.reports = [row for row in cls.records if 'refusals' in row]
        cls.controls = [row for row in cls.records if 'mutation' in row]

    def test_local_writer_identities(self):
        self.assertEqual(len(self.records), 8)
        base, *writers = self.records[:4]
        self.assertIs(base['legacy'], False)
        self.assertEqual([row['build'] for row in writers], ['r07-v2', 'r07-startup-only', 'r07-synthetic'])
        for key in ('sha256', 'evaluated'):
            values = {row[key] for row in self.records[:4]}
            self.assertEqual(len(values), 4)
            for value in values:
                self.assertRegex(value, r'^[a-f0-9]{64}$')
        for row in self.records[1:]:
            self.assertEqual(row['scope'], 'synthetic-local-only')

    def test_both_stores_and_counterexamples(self):
        for rows in (self.reports, self.controls):
            self.assertEqual([row['engine'] for row in rows], ['sqlite', 'pg'])
        for control in self.controls:
            self.assertEqual(control['mutation'], 'obsolete claim committed')
        for report in self.reports:
            verify(report)

    def reject(self, change):
        for report in self.reports:
            with self.subTest(engine=report['engine'], change=change):
                changed = copy.deepcopy(report)
                change(changed)
                with self.assertRaises(AssertionError):
                    verify(changed)

    def test_stale_or_torn_copy_after_acknowledgement(self):
        # Artificial copies model evidence review only. No standby is promoted.
        self.reject(lambda r: r.update(reopened=r['last_v2']))
        self.reject(lambda r: r['reopened']['events'].clear())
        self.reject(lambda r: r['active']['meta'].update(migration_state='installing'))
        self.reject(lambda r: r['last_v2']['meta'].update(active_protocol='3'))
        self.reject(lambda r: r['active']['events'].append(r['active']['events'][0]))
        self.reject(lambda r: r['reopened'].update(journal=r['last_v2']['journal']))

    def test_abort_and_reply_loss_are_distinct(self):
        for report in self.reports:
            with self.subTest(engine=report['engine']):
                before, active = report['last_v2'], report['active']
                self.assertEqual(check_boundary(before, active, before, outcome='aborted'), 'v2 intact')
                self.assertEqual(check_boundary(before, active, active), 'activation retained')
                for copy_at_cut in (before, active):
                    self.assertEqual(check_boundary(before, active, copy_at_cut, outcome='reply lost'),
                                     'hold for reconciliation')
                for outcome, observed in [('aborted', active), ('reply lost', dict(active, events=[])),
                                          ('reply lost', dict(before, events=active['events'])),
                                          ('reply lost', dict(active, journal=before['journal'])),
                                          ('', active)]:
                    with self.assertRaises(AssertionError):
                        check_boundary(before, active, observed, outcome=outcome)

    def test_every_refusal_needs_a_version_and_unchanged_journal(self):
        for index in range(4):
            with self.subTest(index=index):
                self.reject(lambda r: r['refusals'].pop(index))
                self.reject(lambda r: r['refusals'][index].update(detail='INVALID blocked journal'))
                self.reject(lambda r: r['refusals'][index].update(journal=r['last_v2']['journal']))
                self.reject(lambda r: r['refusals'][index].update(
                    detail=r['refusals'][index]['detail'].replace('writer_version: 2', 'writer_version: 7')))
        self.reject(lambda r: r['refusals'][2].update(pid=r['refusals'][0]['pid']))
        self.reject(lambda r: r.update(update_probe='COMMIT'))

    def test_old_pool_really_used(self):
        [pg] = [row for row in self.reports if row['engine'] == 'pg']
        for field in ('resumed', 'pid'):
            changed = copy.deepcopy(pg)
            left, right = [row['backend'] for row in changed['refusals'][:2]]
            right[field] = right['opened'] if field == 'resumed' else left['pid']
            with self.assertRaises(AssertionError):
                verify(changed)

    def test_session_order_uses_instants(self):
        [pg] = [row for row in self.reports if row['engine'] == 'pg']
        claim, settle = [row['backend'] for row in pg['refusals'][:2]]
        resumed = datetime.fromisoformat(claim['resumed'])
        offset = timezone(timedelta(hours=1))
        early = datetime.fromisoformat(settle['opened']) - timedelta(microseconds=1)
        for invalid in ('no evidence', resumed.replace(tzinfo=None).isoformat(), early.isoformat(),
                        early.astimezone(offset).isoformat(), settle['resumed']):
            changed = copy.deepcopy(pg)
            changed['refusals'][0]['backend']['resumed'] = invalid
            with self.subTest(invalid=invalid), self.assertRaises(AssertionError):
                verify(changed)
        changed = copy.deepcopy(pg)
        changed['refusals'][0]['backend']['resumed'] = resumed.astimezone(offset).isoformat()
        verify(changed)
        changed['update_probe'] = 'COMMIT r07-write'
        with self.assertRaises(AssertionError):
            verify(changed)

    def test_progress_and_external_effects(self):
        self.reject(lambda r: r['decisions'][0].__setitem__(2, 'Pending'))
        self.reject(lambda r: r['decisions'][1].__setitem__(1, 2))
        self.reject(lambda r: r['audit'].pop())
        self.reject(lambda r: r['signals'].pop(0))
        self.reject(lambda r: r['ledger']['requests'].append(r['ledger']['requests'][0]))
        self.reject(lambda r: r['ledger']['captures'].pop())
        self.reject(lambda r: r['ledger']['replies'].append([42]))
        self.reject(lambda r: r.update(scope='qualified'))


if __name__ == '__main__':
    unittest.main()
