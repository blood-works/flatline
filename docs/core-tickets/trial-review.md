# Checking two application trials

Use this [read-only tool](../../scripts/review_trials.py) in the reviewer’s checkout to compare the [trial kit](trial-kit/README.md) exports. The kit contains separate history and journal checks. Passing both separately can miss a discrepancy. For example, all three histories can omit a publication that the journal and provider recorded. This check ties the decisions to the requests, effects and reviews for each writer.

The example below covers one retained seed and one historical and candidate pair. Run it separately for each retained set. Keep the original files. Use only synthetic identifiers and values in reports.

```sh
python3 scripts/review_trials.py "$trial_directory"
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

Each comparison uses its own [frozen plan and provider exports](trial-kit/README.md#account-for-both-effects). The historical and candidate applications run against separate copies, with a fresh provider for each. Retain each writer's own evidence. The application identifier, revision, Flatline and Blood versions and lock digest for a given writer must agree across both stores and schedules of that application. Use the directory spellings for store and scenario in the [history headers](trial-kit/README.md#compare-independent-histories). Identify the historical and candidate builds distinctly.

For the lost reply, retain the parked ledger and all ten journal checkpoints. For the clean control omit `parked.json` and keep one `finish` checkpoint per planned operation with both successful receipts and no review fields. Both schedules check primary and downstream requests. A second request, including one that the provider deduplicated, fails this trial.

## Connecting a decision to the ledger

Use the following projection for these two synthetic operations. Retain the original application traces, including full command payloads, for independent inspection.

- Record newly emitted provider command keys in `commands`. Put the corresponding synthetic integers in `payloads` in the same order. These are the amount in cents, the publication revision or the parent receipt. Each provider command is emitted once. At dispatch, include its integer attempt in `attempts` under that command key.
- In `requests` and `effects` include the rows added by this decision in provider order, with the exact field names and values from the ledger. Use empty arrays when no request occurred. The synthetic provider commits each request together with its effect. Keep the two lists separate from the application's knowledge of a receipt.
- Use `receipts` for the cumulative map of command keys to integer receipts established by the application. An accepted write with a lost reply first appears here when the operator confirms it. Record the follow-up dispatch in a later decision.
- For a refused or accepted review use the same `command`, `actor`, `reference`, `reviewed_attempt` and `decision` fields in `operator` as in the journal checkpoint. Use null at other decisions. Keep all original audit entries and refusal details.

A successful report includes each accepted request once per case after matching both writers to the common expectation. It always leaves human review outstanding. It cannot establish who wrote an application, whether the stated stores or builds were used, or whether the captures are complete and authentic. Check the [trial record](trial-kit/trial-record.md), original provider records, source and lockfiles, actual restarts, interventions and clean reruns before making a decision.
