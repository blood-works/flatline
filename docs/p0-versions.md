# Journal upgrades and execution compatibility

Flatline 0.1.1 development with Blood 0.0.28. This describes local verification. Every release candidate still requires the full release checks on its own source.

## Upgrade boundary

An empty database can install the schema. A populated journal must carry the exact five metadata values below before ordinary access. SQLite reads them inside the read snapshot or immediate write transaction. PostgreSQL reads them with row share locks in the transaction that performs the operation. An open pool cannot continue using a previous startup verdict.

| Metadata key | Required value |
| --- | --- |
| schema_version | 2 |
| reader_version | 2 |
| writer_version | 2 |
| active_protocol | 2 |
| migration_state | active |

The last qualified rollback point for the 0.1.0 writer is the intact v1 database before activation. Stop and fence legacy writers, take an isolated backup, verify its contents and test the upgrade on a copy. The old binary does not enforce these markers. Keeping it away from activated databases is an operational requirement. There is no rolling upgrade from v1. A test run or migration flag provides no proof of isolation.

Use the demo's `--upgrade-v1-offline` only for the isolated, verified order journal. Library users opt in to the isolated v1 path on the SQL store opener. DDL, layout checks and marker activation commit together. The v2 reader can be installed and a backup checked before that operation. Once activation commits, repair forward or recover the isolated backup and reconcile against provider evidence for **every** effect since the backup. Reopening an older copy without that evidence risks duplicate effects. Recovered payment leases still require explicit review.

Ordinary workers do not need schema ownership. The PostgreSQL role test grants schema usage, SELECT on metadata, SELECT/INSERT/UPDATE on the workflow tables and UPDATE(key) on schema_meta for SELECT FOR SHARE. That last grant conveys actual database authority. Treat workers as trusted and restrict access to their credentials. The test runs on PostgreSQL 16 without optional extensions. The owner performs DDL.

## SQLite startup

Use one canonical database path for each journal. Cooperating openers hold an adjacent startup lock through admission, WAL setup and schema initialisation. Leave the empty lock file in place so all waiters use the same file. A shared five-second budget bounds waiting for the lock and retrying a busy open. WAL setup and the migration transaction have their own SQLite busy timeout. The opener never repeats a migration after a lost commit reply. Check the journal on a copy before deciding how to proceed.

## Journal structure and payment evidence

Both openers check ordered primary keys, required columns, physical types, nullability and the unique constraint on workflow deduplication keys. They read the catalog inside the schema transaction. The shared [column contract](../packages/workflow/journal_shape.blood) covers nine tables. This check does not cover arbitrary triggers, defaults, custom collations or later changes by a database administrator.

The historical order importer checks business fields against the stored order. A payment must have the same order, customer, amount, reservation and simulated crash policy. The recorded activity and revision must own each activity receipt. A completed reservation must have a result and a matching completion or reconciliation record. Uncertain results cannot carry a successful output. A failed comparison retains definition zero and records the field name without copying customer data into the diagnostic.

An interrupted first submission can have no reliable original request. The demo refuses to complete a revision-zero legacy order from a later submission. Preserve the journal for review. New orders use an atomic start.

The 0.1.0 demo emitted one command at slot zero for each operation. The importer checks the canonical key, originating event and revision, and the command required by the current phase. It recognises the historical synthetic provider's order-specific reservation, payment and tracking IDs. A reviewed output can differ when the recorded reconciliation establishes its origin. Other applications must define their own provider contract.

For an incompatible input the importer uses `Store.append_audit` with `once_for_definition` set to zero. Adapters must verify the target workflow, current definition and revision under the write lock. A matching kind, event, detail and idempotency key at this revision already records the diagnostic. The sequence and observation time can differ. Ordinary two-argument appends retain repeated observations. This guard requires no new journal columns.

When the result arrives, the demo compares the decoded notice with the recorded intent before consuming it. The nested `output_json` string is part of the immutable receipt. Changing its whitespace can therefore require explicit review even when it decodes to the same payment ID. Preserve both records for comparison. Never infer permission to charge again from a parked delivery.

## What each version controls

* The snapshot schema governs state decoding. The workflow type and definition version select business rules. Revision guards the current write. A legacy or quarantined run at definition zero is fenced from dispatch.
* Bind a verified legacy run explicitly. Preserve its live leases, commands, timer deadlines, signal identities, state and audit history. A definition change requires a matching workflow, source version and revision, a target version, operator and evidence reference. An ordinary commit cannot perform this operation. The migration receipt records the request.
* For a nonzero definition, live signal leases and all in-flight activities block migration and quarantine. At or after a signal deadline the store returns that delivery to Pending in the same transaction as the definition change. It preserves identity, payload and generation. Reclaim advances the generation. A stale acknowledgement fails even if the clock rolls back. Rejected changes leave the old claims intact. An expired activity still needs normal recovery and explicit reconciliation of any unknown outcome.
* Declare the old event names and activities the target still accepts. Retain aliases until all associated work drains. Under the workflow lock, the stores check pending and leased signals, scheduled timers, barriers that can still report, unsettled commands and their possible outcomes. The application remains responsible for the declared bindings' semantics and for waits represented only inside application state.
* To freeze retry behaviour, set CommandSpec.retry_profile to a v1 RetryProfile. It records capped exponential backoff, retry ceiling, jitter family, exhaustion action and an optional exclusive absolute UTC scheduling deadline. The original next attempt is persisted. A retry already due is not cancelled by a later change in the worker defaults. A live retry budget can still exhaust earlier. Explicit terminal failures retain their terminal disposition. An unknown or malformed profile fails closed.
* An absent retry profile retains a handler-defined policy. Historical opaque schedule.Schedule instances cannot be reconstructed from a v1 journal. Map such runs only to a verified original handler and configuration. No historical elapsed-time limit can be inferred from an unversioned schedule. Arbitrary schedules and policy transformations are outside the v1 profile contract.

## Local regression evidence

The baseline allowed a connected worker to claim after the schema marker changed to 901. The corrected fixtures exercise direct and queued claims, recovery, timers, signal claim and acknowledgement, replay, queue pause, reads and stale settlement. They also cover partial metadata, malformed versions, an interrupted migration state and a missing v2 column. File-backed SQLite and live PostgreSQL 16.16 passed with uncached verdicts.

The historical demo tests used a 0.1.0 writer and a separate 0.1.0 writer with a blocking charge executor. Both the parked and interrupted lease cases passed on both databases. The DDL harness forced conflicts at each added column and rejected marker activation, checked logical state before and after refusal, restored a backup, reconciled one provider receipt, raced two migrators on an empty v1 journal, reopened twice and tested a PostgreSQL worker without schema ownership. These injected SQL errors establish transaction rollback. They do not simulate power loss at every DDL instruction.

| Developer register | Fixture and evidence |
| --- | --- |
| Restate #6322 | definition_retry_tests and verify_retry_restart. Disabled and unlimited worker defaults, budget and absolute deadline boundaries. A zero-retry replacement worker broke the unpinned baseline. Memory and both reopened databases kept three retries and then dead-lettered. |
| Temporal Go #3052 | verify_approval_setup, verify_approval_handlers and verify_approval_journal. Identical state schema, two definitions, exact command identity and audit across two reopens. |
| Airflow #79500 and #69868 | definition_schedule. A five-minute UTC schedule coalesces to the next future tick under SkipToNext. CatchUp drains one missed occurrence per poll. The one-shot fires once. Both recurring schedules were checked at the next deadline minus one nanosecond, exactly on it and one nanosecond later. Seven signals retained their escaped control characters and Unicode. |
| Airflow #67938 | Historical fault writer fixture for CatchUp and a one-shot. Use the separate fault harness verdict for this case. |
| Airflow #76551 | registration_tests rejects two conflicting handler registrations in either order. A numeric version alone cannot identify a handler implementation. |
| Statig #25 and #74 | interrupt_charge in verify/upgrades/test-journal-upgrade.ts. The original command, payment payload including reservation, key and first attempt survive termination. The provider ledger is outside the journal. The separate completed order retains its original state. |
| Camunda #56800 and Temporal Rust #443 | verify_definition_migration and verify_definition_claims. Omitting the old timer name or replacing the charge command rejects migration with unchanged state and audit. Declaring both names allows the timer and renamed event to be processed once. A pending event blocks removal of its binding. |
| Effect #6344 | definition_schedule plus the historical fault writer exercise missed occurrences. A repeated poll immediately after the nominal time yields no extra signal. |
| Effect #12442 | The runner fixture skips unsupported work, including its signal, while a compatible peer progresses. The temporary handler teardown test scopes a second driver to a different version, removes it, then delivers the retained wake once with the original driver. The registration and runner selection passed 3/3. |
| Effect #11888 | record_expired_delivery. Compare the candidate operation with the completed intent before migration. Renaming, reordering and changing the payload are rejected. Reopening leaves that completed operation at one attempt. |
| Temporal Go #3074 | verify_retry_restart. One command fails under definition 1. After an explicit switch to version 2, two subsequent retries and exhaustion retain the original profile and provider key. |
| Temporal Rust #1737 and #1749 | definition_boundaries. Commit a quiet input at 99 ns and process a 100 ns expiry at 101 ns. Restore the two decisions and two like-named operations across reopen. The second operation succeeds first. A structured timeout on the first operation preserves its cause and retry decision through the definition migration. Only that operation retries. This tests application-supplied logical event times and typed failure details. |
| Azure #619 and #3425 | definition_input_tests and incompatible_input. A missing or wrongly typed charge amount names the failed field. The upgrade fixture keeps the historical bytes at definition zero with one redacted rejection, then runs a healthy neighbour and reopens twice. The fixture also covers escaped control characters and Unicode. Other applications must define their own schema mappings. |
| Apalis PostgreSQL #45 | protocol_tests and the migration race. A historical SQLite journal containing an index of the right name over only the status column previously activated as v2. Two competing migrators now refuse this wrong index on both databases, then activation succeeds once the conflicting index is removed from the test copy. |

## Comparing a candidate before activation

Read the recorded operation with Store.load_intent. In the candidate handler, encode the proposed command without executing it. Call the opt-in helper below before Store.migrate_definition for each historical operation whose compatibility the application needs to demonstrate. The expected revision and command index come from the candidate mapping. Reusing the old values without comparing against the proposed operation cannot detect a reorder.

```blood
flatline.workflow.verify_definition_command(recorded, revision, cmd_index, proposed)?
```

The helper checks the standard key format, command position, name, original payload bytes, queue, priority and retry profile. Applications using custom provider identities need an explicit mapping. Binding checks enforce advertised names and outstanding operations. They do not infer the new handler's semantics or replay historical application code.

## Evidence and limits

* The [obsolete worker control](../verify/upgrade-probes/old_pool.ts) deliberately violates isolation on disposable data. A still-connected 0.1.0 process resumed a queue on the same activated journal on both adapters. The upgraded copy stayed paused when the old process could reach only the original. Storage isolation alone cannot prevent a delayed external request. Fence the sender at the receiving system or preserve the uncertainty for review.
* These are focused, uncached checks from isolated work snapshots. The phase with the typed timeout and command comparison ran the Memory and file SQLite definition tests (2/2) and live PostgreSQL 16.16 definition test (1/1), Blood head `3fbf570e8047`. The earlier migration and quarantine fixtures passed 4/4 offline including SQLite and runner, and 2/2 on PostgreSQL.
* The index-checking demo build passed the four historical upgrade paths and both DDL harnesses. Run `bun verify/upgrades/test-journal-upgrade.ts` with the historical writer, candidate, blocking writer and PostgreSQL port. Run `bun verify/upgrades/definition-protocol.ts` with the historical writer, candidate and the same disposable server port. The harness creates its own databases and temporary worker role.
* Index checks compare the expected column lists in the current static DDL with the catalog and probe all columns used by the codecs. These checks do not certify all possible custom constraints, triggers, collations, extensions or permissions. Rollback tests use the original worker only before activation. The future-protocol refusal uses a marker-aware worker. Never run a marker-blind legacy process against an activated database.
* The test snapshots preceded concurrent core changes. Keep the integrated core suite, historical matrix, full workspace and release safety gates open until they pass on the candidate.
