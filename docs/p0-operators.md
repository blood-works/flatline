# Starting and recovering a workflow

## What a successful start means

Use [start_workflow](../packages/workflow/start.blood) to accept a request with an initial event. The journal commits the winning workflow ID, business key, request identity, definition version, first decision, both audit entries and initial effects together. A rejected or ignored first event writes nothing. The [demo](../apps/demo/server.blood) derives its submit event solely from the decoded request. A client that loses a successful reply can send the same request again.

The key is unique across a store. An application serving multiple tenants must include the tenant and operation in its business key using an unambiguous encoding. A proposed workflow ID may differ on retry. A match returns the original ID and current envelope even for a closed workflow. Different input under the same key raises `AlreadyExists` and the demo returns HTTP 409. The same response applies when a legacy record has no authoritative input. Preserve that journal and investigate the original submission. A new request cannot establish what was previously submitted.

The private `request_identity` column holds the version 1 JSON encoding of the workflow type, parent ID, barrier ID, event name and encoded input. The comparison is byte-for-byte. Decode into a fixed typed structure first. Its declared field order and decoded defaults govern re-encoding. JSON object order in the transport is immaterial for the demo. Raw JSON strings, differently normalized Unicode and differently ordered arbitrary collections may compare differently. Preserve the input encoder across upgrades. Include all business parameters in the typed input and derive effects deterministically. The candidate workflow ID, timestamps and generated effect IDs do not participate. A new definition cannot overwrite an existing decision.

The request can contain sensitive data. Restrict access to journal files and backups. The public workflow envelope and decision audit do not expose this extra input column.

Use `init_workflow` or `init_workflow_deduped` only for workflows designed to wait without input. These calls allow absence of a key. An explicitly empty key is always invalid.

## Reviewing parked work

Read a page of unknown outcomes or dead letters. Supply the same workflow and queue filters with `next_cursor` while `truncated` is true. The cursor resumes strictly after the last update time and key. Each page uses current records. Refresh after concurrent changes. Compare each result to direct lookup before deciding.

Reconciliation and dead-letter replay require the key, reviewed attempt and `OperatorEvidence`. Use an authenticated operator ID and a redacted reference to a durable external record. The host application controls authentication and evidence retention. Do not put raw receipts or secrets in a replay reason. For `ConfirmedNotExecuted` the operator must also rule out delayed execution and set `late_effect_excluded`. A missing receipt is insufficient. The committed audit records the key and time, with the attempt, outcome, operator and evidence reference encoded in its detail.

The CLI accepts `--actor`, `--evidence` and `--expected-attempt`. Use `--late-effect-excluded` only after confirming that condition. For bulk replay inspect the dry run, then supply its exact `reviewed` JSON array with `--reviewed`. Each item commits independently and reports its own result. A newer attempt requires a fresh review.

Use [quarantine_workflow](../packages/workflow/definition.blood) with a durable ID, reviewed revision and evidence when the application snapshot cannot decode. It preserves the original bytes and records the prior version in the migration audit. Wait for live signal claims and all in-flight activities to clear. Quarantine revokes expired signal claims under the workflow lock and retains the messages for a compatible handler. Version zero prevents new dispatch. Only bind a verified copy to a compatible nonzero definition. Quarantine does not revoke an already-issued provider request.

## Issue coverage

These are local synthetic regressions for the failure classes in the [core plan](core-reliability.md). Their presence alone does not establish a passing release candidate.

| Upstream issue | Executable check | Required observation |
| --- | --- | --- |
| [Restate #4512](https://github.com/restatedev/restate/issues/4512) | [verify_purchase_keys](../packages/stores/conformance/suites/protocol/start.blood) | Missing and empty keys have distinct outcomes and invalid requests leave no audit or command. |
| [Temporal #8284](https://github.com/temporalio/temporal/issues/8284) | [Memory](../packages/stores/conformance/tests/start_tests.blood), [SQLite](../packages/stores/sqlite/tests/core/start_tests.blood), [PostgreSQL](../packages/stores/pg/tests/core/start_tests.blood), [demo](../apps/demo/tests/app/api_tests.blood) | Race proposed IDs and changed amounts, interrupt each SQL write with a trigger and repeat after two opens. Exactly one accepted decision survives. |
| [Airflow #76551](https://github.com/apache/airflow/issues/76551) | [Runner registration](../packages/runner/tests/registration_tests.blood) | Reject conflicting handler IDs for one scope, workflow type and version in both registration orders. The host supplies the complete startup manifest and immutable handler IDs. This check is local to that manifest. |
| [Temporal #7551](https://github.com/temporalio/temporal/issues/7551) | [SQLite](../packages/stores/sqlite/tests/faults/operator_repair_tests.blood), [PostgreSQL](../packages/stores/pg/tests/faults/operator_repair_tests.blood) | Fail the reconciliation audit write while a worker claims. An uncommitted decision cannot release the parked command. Only a complete authorised decision permits the next attempt. |
| [Camunda #55018](https://github.com/camunda/camunda/issues/55018) | [verify_operator_repair](../packages/stores/conformance/suites/faults/operator_repair.blood) | A parked workflow and a resolved workflow migrate separately. List pages, direct reads, attempts and decision evidence agree through restart. |
| [Azure #1557](https://github.com/Azure/azure-functions-durable-extension/issues/1557) | [restore_operator_copy](../packages/stores/conformance/suites/faults/operator_repair.blood) | Repair only a closed SQLite journal copy or isolated PostgreSQL schema copy. After two opens a compatible worker claims in one poll. The original remains blocked at attempt zero. |
| [Azure #2081](https://github.com/Azure/azure-functions-durable-extension/issues/2081) | [Operator isolation](../packages/stores/conformance/suites/faults/operator_repair.blood), [historical startup](../apps/demo/tests/app/recovery_tests.blood) | Preserve malformed state and audit, block claims by ID and allow unrelated work. Historical import cannot undo quarantine. |
