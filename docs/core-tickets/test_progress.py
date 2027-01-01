"""Challenge the roadmap inventory on temporary copies of the documentation."""
from pathlib import Path
import re
import runpy
import shutil
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
tracker = runpy.run_path(str(HERE / 'progress.py'))


class Tracking(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'core-tickets'
        self.root.mkdir()
        for name in ('README', 'p0', 'p1', 'p2', 'p3', 'release', 'progress',
                     '../core-reliability', '../workflow-engine-issues', '../p0-coverage', '../p1-coverage'):
            file = name + '.md'
            shutil.copyfile(HERE / file, self.root / file)
        self.record = (self.root / 'progress.md').read_text()
        self.assertIn(tracker['summary'](self.record, self.root), self.record)

    def replace(self, name, old, new):
        path = self.root / name
        contents = path.read_text()
        self.assertIn(old, contents)
        path.write_text(contents.replace(old, new, 1))

    def test_swapped_issue_links_preserve_totals_but_change_the_test(self):
        pattern = r'^\| C00[45] \| [^|\n]*?(' + tracker['ISSUE'] + r')'
        a, b = re.findall(pattern, (self.root / 'p0.md').read_text(), re.M)
        self.replace('p0.md', a, 'PLACEHOLDER')
        self.replace('p0.md', b, a)
        self.replace('p0.md', 'PLACEHOLDER', b)
        with self.assertRaisesRegex(SystemExit, 'stable case C004'):
            tracker['summary'](self.record, self.root)

    def test_duplicate_operations_case(self):
        self.replace('../p1-coverage.md', 'C097', 'C089')
        with self.assertRaisesRegex(SystemExit, 'P1 coverage'):
            tracker['summary'](self.record, self.root)

    def test_duplicate_coverage_entry(self):
        self.replace('../p0-coverage.md', '| C004 |', '| C005 |')
        with self.assertRaisesRegex(SystemExit, 'P0 coverage'):
            tracker['summary'](self.record, self.root)

    def test_mislabelled_upgrade_while_count_remains_twelve(self):
        self.replace('p0.md', '| U03 |', '| U04 |')
        with self.assertRaisesRegex(SystemExit, 'U fixtures'):
            tracker['summary'](self.record, self.root)

    def test_missing_upgrade_in_coverage(self):
        self.replace('../p0-coverage.md', '| U03 |', '| U04 |')
        with self.assertRaisesRegex(SystemExit, 'upgrade coverage'):
            tracker['summary'](self.record, self.root)

    def test_wrong_ticket_in_coverage(self):
        self.replace('../p0-coverage.md', '| C053 | FL-20 |', '| C053 | FL-19 |')
        with self.assertRaisesRegex(SystemExit, 'C053 belongs to FL-20'):
            tracker['summary'](self.record, self.root)

    def test_reopening_without_a_plan_change(self):
        mark = re.search(r'^- \[([ x])\] P0.1', (self.root.parent / 'core-reliability.md').read_text(), re.M)[1]
        action = 'Reopened' if mark == 'x' else 'Closed locally'
        with self.assertRaisesRegex(SystemExit, 'sign-off history for FL-01'):
            tracker['summary'](self.record + f'\n| 2026-12-31 | FL-01 | {action} | Test only |\n', self.root)

    def test_duplicate_closure_does_not_create_another_signoff(self):
        history = '| 2026-12-31 | FL-01 | Closed locally | Test only |\n' * 2
        with self.assertRaisesRegex(SystemExit, 'Repeated decision for FL-01'):
            tracker['summary'](history + self.record, self.root)

    def test_reopen_requires_a_prior_closure(self):
        with self.assertRaisesRegex(SystemExit, 'before closure'):
            tracker['summary']('| 2026-12-31 | FL-01 | Reopened | Test only |\n' + self.record, self.root)

    def test_missing_evidence_or_bad_date(self):
        for date, evidence, error in [('2026-12-31', '', 'Missing evidence'),
                                      ('2026-02-31', 'Test only', 'Invalid date')]:
            with self.subTest(date=date), self.assertRaisesRegex(SystemExit, error):
                tracker['summary'](f'| {date} | FL-01 | Closed locally | {evidence} |\n' + self.record, self.root)

    def test_reopen_and_reclose_keep_the_complete_history(self):
        history = ('| 2026-12-31 | FL-01 | Closed locally | Test only |\n'
                   '| 2026-12-31 | FL-01 | Reopened | Regression |\n')
        self.assertIn(tracker['summary'](history + self.record, self.root), self.record)


if __name__ == '__main__':
    unittest.main()
