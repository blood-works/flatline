"""Ensure that missing or duplicated safety results block a release."""
import unittest

from fault_verdict import RELEASE, required_for, verify


class VerdictTests(unittest.TestCase):
    def test_remove_every_required_result(self):
        self.assertEqual(len(RELEASE), 84)
        selected = required_for(True, True, True, True)
        verify(list(RELEASE), selected, True)
        for row in RELEASE:
            with self.subTest(omitted=row), self.assertRaises(ValueError):
                verify(list(RELEASE-{row}), selected, True)

    def test_missing_backend_or_mode(self):
        for selection in ((False, True, True, True), (True, False, True, True),
                          (True, True, False, True), (True, True, True, False)):
            requested = required_for(*selection)
            verify(list(requested), requested, False)
            with self.assertRaises(ValueError):
                verify(list(requested), requested, True)

    def test_duplicate_unknown_and_empty(self):
        for rows in ([], [*RELEASE, next(iter(RELEASE))], [*RELEASE, ('pg', 'other', 0)]):
            with self.assertRaises(ValueError):
                verify(rows, RELEASE, True)


if __name__ == '__main__':
    unittest.main()
