# Recovery trial record

Make one copy per application, database and fault schedule. Retain each failed run and each clean repeat separately. Use synthetic identifiers. Exclude credentials, real accounts and private documents from every attachment.

## Before starting

- Record the author, independent reviewer, date, application, source revision and fresh project directory.
- Record the kit tag and archive digest, both lockfile digests, Blood version and compiler hash, Flatline version, host, database version, durability settings, worker count, queue sizes and lease policy.
- Attach the input plan, expected effects and decision history, seed, clock readings, entropy and worker schedule. Identify the person who controls the provider directory.
- Record the start time and the time of the first working transition. List missing instructions, workarounds and all interventions, including any from maintainers.

## Evidence by operation

| Operation and command | Attempt and revision | Expected effect | Requests and receipts | Parked evidence | Review and downstream disposition |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Retain the application and database logs, redacted audit, raw journal observations, provider exports, commands and exit statuses for each restart, duplicate, refusal and review. Include the clean control and the lost-reply schedule on both stores. Preserve both original and minimised reproductions with the first divergent decision.

## Independent decision

- Identify the reviewer, date, evidence examined, expected and observed counts, unresolved work and verdict for every operation.
- Explain any skipped, repeated or missing work. Assign each discrepancy a maintainer, failing regression and repair revision.
- Link the original author's clean repeat, new evidence and independent recheck. Record any intervention or reason the trial could not finish.

## Author handoff

Use a fresh directory per run, ending in `fulfil/sqlite/clean`, `publish/pg/lost-reply` or the other combinations of those three fields. Preserve unsuccessful runs separately. At the case root retain `plan.json`, `expected.jsonl` and `candidate.jsonl`. Use the same application identifier, store, scenario and seed in both history headers. Keep the original kit ZIP alongside the evidence. It contains the kit lock and manifest.

Under `candidate/`, retain the following files.

| File | Contents |
| --- | --- |
| `run.json` | Setup details and intervention log below |
| `source.zip`, `package.lock` | Redacted application source at the recorded revision and exact application lock |
| `trial-record.md` | Completed copy of this record including expected and observed effects, unresolved items and references to any failed or repeated run |
| `application.log`, `database.log`, `audit.jsonl`, `observations.jsonl` | Application and store logs, redacted audit and original journal reads with pending and parked identities |
| `commands.jsonl`, `schedule.json` | Exact synthetic commands, exit codes, operator actions, evidence and results, plus fault timings, clocks, entropy and worker schedule |
| `final.json`, `journal.json` | Final provider export and application checkpoints. For clean controls supply only the finish checkpoint per operation with both receipts and no review fields. |
| `parked.json` | Required for a lost reply. The reviewer keeps the original provider database and both exports outside the application backup. |

Include your own Blood source files outside `vendor/` in the source ZIP. Write one nonempty JSON object per line in the audit, observations and command files. In `schedule.json`, include the integer `seed` alongside the schedule. Preserve raw logs separately.

For each journal checkpoint, record the exact command that produced the observation in `commands.jsonl`. Include the same `operation` and `phase` in observation order, the redacted command as a `command` string and the integer `exit_code`. Record each restart separately. Include the operator's evidence, actions and results for each refusal and confirmation. When one invocation produces multiple observations, repeat the command with the same invocation identifier at each checkpoint. Keep additional setup and diagnostic invocations with their commands and exit codes, omitting `phase`. Never replay commands from an evidence file automatically.

Populate `run.json` with the following fields. Use actual times with UTC offsets, a lowercase compiler SHA-256, the application revision from the candidate header and the exact archive tag from the manifest. A null tag identifies a rehearsal. Write an empty array only if there were no issues in that category. For each intervention include when it happened, who was involved and what changed.

```json
{
  "application": "", "revision": "", "author": "", "provider_owner": "",
  "project": "", "host": "", "compiler_sha256": "", "kit_tag": null, "kit_sha256": "",
  "database_version": "", "durability": "", "lease_policy": "",
  "workers": 1, "queue_size": 1, "seed": 31,
  "started": "", "first_transition": "",
  "missing_instructions": [], "workarounds": [], "interventions": []
}
```

From the extracted kit, run the inventory on each completed case with the original archive and independently retained digest. Use a fresh output path and retain the status. For a failed setup without a first transition, preserve the partial files and report the failure. Never invent a time or fill a missing log with a placeholder.

```sh
python3 scripts/trial_capture.py "$case_directory" "$archive" "$expected_sha256" > "$case_directory/inventory.json"
```

Exit 2 indicates missing or inconsistent materials. Exit 0 records hashes, setup duration and selected consistency checks. It cannot verify authorship, approval of a tag, the contents of logs or source, actual restarts or the accuracy of operator testimony. Review the originals independently. Retain the reviewer's decision and any repaired run separately so the original inventory stays reproducible.
