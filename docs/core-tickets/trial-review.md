# Checking two application trials

Use this [read-only tool](../../verify/trials/review-trials.ts) in the reviewer’s checkout to compare the [trial kit](../../verify/trial-kit/README.md) exports. The kit contains separate history and journal checks. Passing both separately can miss a discrepancy. For example, all three histories can omit a publication that the journal and provider recorded. This check ties the decisions to the requests, effects and reviews for each writer.

The example below covers one retained seed and one historical and candidate pair. Run it separately for each retained set. Keep the original files. Use only synthetic identifiers and values in reports.

```sh
bun verify/trials/review-trials.ts "$trial_directory"
```

Exit 0 means the supplied records agree under the checks below. Exit 1 reports the first differing decision, source, input, time, prior receipts and field values. Exit 2 identifies missing or inconsistent evidence. Retain the exit status, command, report and original inputs. Do not update an expectation to hide a difference.

## Input directories

Use the eight combinations of `fulfil` or `publish`, `sqlite` or `pg`, and `clean` or `lost-reply`. For example, the interrupted order on PostgreSQL has this layout.

```text
fulfil/pg/lost-reply/
  plan.json
  expected.jsonl
  historical.jsonl
  candidate.jsonl
  historical/
    parked.json
    final.json
    journal.json
  candidate/
    parked.json
    final.json
    journal.json
```

Each comparison uses its own [frozen plan and provider exports](../../verify/trial-kit/README.md#account-for-both-effects). The historical and candidate applications run against separate copies, with a fresh provider for each. Retain each writer's own evidence. The application identifier, revision, Flatline and Blood versions and lock digest for a given writer must agree across both stores and schedules of that application. Use the directory spellings for store and scenario in the [history headers](../../verify/trial-kit/README.md#compare-independent-histories). Identify the historical and candidate builds distinctly.

Use the [kit inputs](../../verify/trial-kit/README.md#build-independently) of 1200 cents for each order and revision 7 for each publication. Give each operation a distinct ID across the eight cases. Use that same ID in the expectation and both writer runs for its case, including the follow-up. This lets the reviewer detect a run copied under another store or schedule label when the operation ID is unchanged.

For the lost reply, retain the parked ledger and all ten journal checkpoints. For the clean control omit `parked.json` and keep one `finish` checkpoint per planned operation with both successful receipts and no review fields. Both schedules check primary and downstream requests. A second request, including one that the provider deduplicated, fails this trial.

## Connecting a decision to the ledger

Use the following projection for these two synthetic operations. Retain the original application traces, including full command payloads, for independent inspection.

- Record newly emitted provider command keys in `commands`. Put the corresponding synthetic integers in `payloads` in the same order. These are the amount in cents, the publication revision or the parent receipt. Each provider command is emitted once. Include only this decision’s dispatches in `attempts`, keyed by command. Use an empty object when nothing was sent.
- In `requests` and `effects` include the rows added by this decision in provider order, with the exact field names and values from the ledger. Use empty arrays when no request occurred. The synthetic provider commits each request together with its effect. Keep the two lists separate from the application's knowledge of a receipt.
- Use `receipts` for the cumulative map of command keys to integer receipts established by the application. An accepted write with a lost reply first appears here when the operator confirms it. Emit and dispatch its follow-up in a later decision.
- For a refused or accepted review use the same `command`, `actor`, `reference`, `reviewed_attempt` and `decision` fields in `operator` as in the journal checkpoint. Use null at other decisions. Keep all original audit entries and refusal details.

## Connecting the operator evidence

The combined check needs additional observations beyond the standalone kit. Capture them from the originals. If an older export lacks evidence, preserve that gap and obtain the missing records or repeat the trial. Never fill in what the operator should have seen.

Record each journal checkpoint in observation order in the history. Use the primary intent status for `state`, the observed workflow revision for `revision` and an object such as `{"phase":"restart","command":"order-command"}` for `input`. A single-operation case may use the phase string alone. Reserve the [checkpoint phase names](../../verify/trial-kit/README.md#account-for-both-effects) for these observations. Keep other decisions in the trace, including dispatches before a checkpoint. Retain full application inputs and state alongside this projection.

In each writer's `journal.json`, add a `submitted` object to each of the three operator checkpoints. Extract it from the recorded recovery command and evidence presented. Use the original authenticated actor ID and redacted reference, each 1–256 printable ASCII characters without spaces. The stale control attempts success against attempt 0 before release of the verified receipt.

| Phase | `submitted.outcome` | `submitted.late_effect_excluded` | `submitted.receipt` | Expected result |
| --- | --- | --- | --- | --- |
| stale | ConfirmedSucceeded | false | null | Refused |
| insufficient | ConfirmedNotExecuted | false | null | Refused |
| review | ConfirmedSucceeded | false | Primary provider receipt as an integer | ConfirmedSucceeded |

For interleaved operations, record both refusals for every operation before the reviewer freezes the parked ledger and releases the first receipt. Leave `submitted` absent or null outside the three operator checkpoints. Put newly committed audit entries in the decision’s `audit` array. Preserve `kind` and `idempotency_key`. Record a single `LeaseRecovered` or `ActivityUnknownOutcome` for the parked command at `park`. Neither refusal commits a reconciliation. Include one `ActivityCompleted` per newly recorded direct success. An explicit reconciliation has its own entry instead. Decode its [OperatorDecision](../../packages/workflow/operator.blood) detail from JSON. A projected example follows.

```json
{
  "kind": "ActivityReconciled",
  "idempotency_key": "order-command",
  "detail": {
    "expected_attempt": 1,
    "outcome": "confirmed_succeeded",
    "evidence": {"actor":"operator","reference":"report-review-order-31","late_effect_excluded":false},
    "reason": ""
  }
}
```

## Independent decision

The report lists each accepted request once per case. Under `dispositions` it shows each writer’s primary command, attempt, receipt, reviews, downstream receipt and zero-based history positions for parking and completion. The clean control has no parking position or reviews. A successful check always leaves `human_review_required` true.

The independent reviewer must verify authorship, kit tag and checksum, builds, stores, input amounts and original evidence. Compare the full pending and parked inventories to each operation. Verify actual process restarts, duplicate delivery, refused commands and unchanged journal, timing of receipt release, and resumption without maintainer assistance. Inspect the original audits and provider records for omissions. Record each verdict in the [trial record](../../verify/trial-kit/trial-record.md). Preserve every discrepancy, assign an owner and a failing regression, and require a fresh installation by the original author after repair. Recheck the new captures separately from the failures.
