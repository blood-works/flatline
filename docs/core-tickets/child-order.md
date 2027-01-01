# Named inspection and parent release

[FL-13](p0.md#fl-13) · P0.5 · C044, C048 and the outstanding work part of C049 · Flatline 0.1.1 with Blood 0.0.28

On the isolated 31 December 2026 snapshot, the parent could accept a successful inspection even when the same inspection later cancelled. No race or clock manipulation was necessary. The parent used the barrier's failure count to decide whether to complete the lot. The application made that decision from a real, claimed completion signal.

## What changed

The [shared reporting rule](../../packages/workflow/child.blood) now refuses reports from open named children. The [fixed regression](child-order-fixed.patch) ran all six schedules on Memory, file SQLite and live PostgreSQL 16.16. [All three native tests passed](child-order-fixed.json) on the later isolated snapshot `a1b64defa79203` without cache hits, skips or refusals. Orders 1, 3, 4 and 5 left the parent open at revision zero with no release, no change to the barrier and no extra parent audit entry. Both controls still delivered one result. The pending and uncertain activities retained their statuses and attempt counts. Direct PostgreSQL queries confirmed those outcomes.

These are local development checks on a changing checkout. The fixture hashes identify the test patches. The production file hashes cover the relevant paths. Blood's evaluated hashes also depend on the test files and selection. No full historical checkout is bundled.

## What persisted before the fix

The fixture registers one required child, verifies that closing the parent before the report fails, then exercises each sequence independently. Each durable store closes and reopens before the parent consumes its signal, and again after the final decision. Memory checks the same observations without a restart.

| Order | Sequence | Inspection | Report | Lot |
| --- | --- | --- | --- | --- |
| 0 | Cancel, refuse success, report failure | Cancelled | Failed | Cancelled |
| 1 | Report success, cancel, consume release | Cancelled | Succeeded | Completed |
| 2 | Complete inspection, report success | Completed | Succeeded | Completed |
| 3 | Report success, consume release, cancel | Cancelled | Succeeded | Completed |
| 4 | Lose assay receipt, park attempt 1, report success | Open with UnknownOutcome | Succeeded | Completed |
| 5 | Queue assay without starting it, report success | Open with Pending attempt 0 | Succeeded | Completed |

Orders 0 and 2 are controls. In 1 and 3, both a correction to failure and repetition of success were refused after cancellation. The original successful report remained immutable. Orders 4 and 5 use synthetic intents. They demonstrate premature parent release under a caller-supplied success report. They make no claim that an external provider was called, a charge duplicated or a parked intent retried.

The [results](child-order.json) include compiler verdicts, selected source hashes and PostgreSQL rows. Each test runs all six schedules. The PostgreSQL rows are grouped by order and contain workflow closure, child outcome, signal status and any assay status. The [diagnostic patch](child-order.patch) asserts the observed behaviour before the fix. A passing diagnostic reproduces the problem. A fixed engine should break these expectations at the early report.

## Regression to retain

1. For named barriers, require the recorded child to have finished compatibly before accepting success. Validate under the same transaction as the counters and signal. In orders 1, 3, 4 and 5 check refusal while open, an unchanged barrier, no release and a parent that remains blocked. Preserve count-only behaviour separately.
2. Repeat after cancellation and across both reopen boundaries. A cancelled inspection cannot authorise success. A valid failure or completed inspection must notify once. Preserve duplicate handling and the documented dead-letter recovery path.
3. Race a child closing against a report from another connection. Check that the report sees a compatible committed outcome or fails without partial writes. For orders 4 and 5 also test recovery after the assay has a definitive result. Require reviewed reconciliation for an unknown outcome.
4. Test a historical contradictory record on a copy. Surface the conflict for review without rewriting a completed parent or automatically dispatching more work.

Items 3 and 4 are further tests. The diagnostic runs serial schedules on a fresh journal.

## Reproduce on an isolated copy

From the Flatline root, use the recorded source versions for a before-fix comparison. The PostgreSQL helper recreates schemas `join_order_0` through `join_order_5`. Supply an empty disposable PostgreSQL 16 database reserved for this run. Keep the fixture out of the release suite.

```sh
set -eu
root="$PWD"
scratch=$(mktemp -d)
mkdir -p "$scratch/apps"
cp -R packages workspace.blood package.lock blood-lint.json "$scratch/"
cp -R apps/cli apps/bench apps/dev-cli apps/demo apps/sim "$scratch/apps/"
cd "$scratch"
# Choose child-order.patch instead on the original snapshot.
git apply "$root/docs/core-tickets/child-order-fixed.patch"
export BLOOD_NO_VERDICT_CACHE=1
blood --frozen --json test --skip-tag pg packages/stores/conformance/join_order.blood packages/stores/sqlite/join_order_tests.blood
: "${FLATLINE_PG_URL:?set a disposable PostgreSQL 16 URL}"
blood --frozen --json test --tag pg packages/stores/pg/join_order_tests.blood
```
