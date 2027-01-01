# Statechart catalogue

Search by the business operation or the failure you need to handle. The website at `/statecharts/catalogue` and the offline CLI share entry IDs. The CLI embeds the records and works without a running portal, database or provider credentials.

```sh
flatline --json catalogue search "" --level System
flatline catalogue show sync-stack.drawing-release
flatline catalogue show sync-stack.drawing-release --format architecture
flatline catalogue show sync-stack.drawing-release --format bundle > drawing-release.json
flatline --json catalogue show sync-stack.drawing-intake
flatline catalogue show resilience.backoff
flatline --json catalogue search "" --level Machine --evidence Specification
flatline --json catalogue search "" --level Machine --evidence Waiter
flatline --json catalogue search "" --level Machine --evidence Pagination
flatline catalogue show mirror.analytics-inventory --format bundle > inventory.json
flatline catalogue show pages.aws-dynamodb-list-tables
flatline catalogue show waiter.ec2-instance-running
flatline --json catalogue search "" --industry "API synchronisation"
flatline --json catalogue search "lost debit" --industry Payments --limit 5
flatline catalogue show payments.account-transfer
flatline --json catalogue show payments.account-transfer
flatline catalogue show payments.account-transfer --format mermaid
```

## Follow a decision through the system

Start with the engineering drawing register. A reviewer approves edition 7. The upload completes after edition 8 has superseded it. Which service can prevent the old drawing reaching production?

| Level | Start here | Decision |
| --- | --- | --- |
| System | `sync-stack.drawing-release` | The register compares the delivered edition with the current mandate before listing a drawing. A private upload receipt cannot publish a superseded edition. |
| Workflow | `sync-stack.drawing-intake` | The reader commits the completed checkpoint with the staged edition and offer. An interrupted intermediate page cannot advance that checkpoint. |
| Workflow | `sync-stack.drawing-transfer` | The transfer binds approval to immutable bytes and reconciles a lost upload reply before reporting delivery. |
| Machine | `resilience.backoff` | A confirmed pre-send failure can arm one bounded timer. A stale wake cannot issue a new claim. A possible write requires investigation. |
| Machine | `sync.microsoft-graph-delta` | The reader distinguishes page continuations from completed delta rounds and rejects obsolete results. |

Follow `components[].id` down and `usedBy[].id` up. Each component states its role and handoff contract. Inspect `composition.storage` and `composition.failure` before choosing transaction boundaries. The [integrated test](../apps/demo/tests/stacks/sync_stack_tests.blood) drives the timer, intake, transfer and register with synthetic events. Use the [SQLite restart example](../apps/demo/tests/domains/drive_sync_tests.blood) to test checkpoint persistence separately.

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/stacks/sync_stack_tests.blood -k "DrawingRelease integration"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/domains/drive_sync_tests.blood -k DriveChangeMachine
```

The integration guide at `/statecharts/catalogue/sync` covers snapshots, incremental feeds, webhook recovery, conditional writes, conflicts and retry ownership. Browse `--level Contract` for individual provider operations. Read the receipt rules before mapping any provider response to a workflow event.

## Interbank settlement and double-entry accounting

Start with the [banking catalogue](/statecharts/catalogue?industry=Banking&level=System) or the [worked example](/docs/catalogue#interbank). A correspondent has sent a $100 customer wire. Its customer bank has charged a $2 fee. The [interbank close](/statecharts/catalogue/banking.interbank-close) combines five workflows to decide whether the payments team can publish a match.

| Evidence | What the example checks | What remains open |
| --- | --- | --- |
| [Fedwire settlement](/statecharts/catalogue/fedwire.customer-settlement) | Match the business date, participants, IMAD, UETR and $100 amount. Wait for the completed status and separately obtained advice of credit. | Bilateral confirmation is a local control. It does not establish that the beneficiary has been credited. See [Operating Circular 6](https://www.frbservices.org/wp-content/uploads/010526-operating-circular-6.pdf) and the [Fedwire message FAQ](https://www.frbservices.org/resources/financial-services/wires/fedwire-services-frequently-asked-questions/fedwire-service-iso-20022-faq/format-faq/). |
| [TigerBeetle journal](/statecharts/catalogue/tigerbeetle.journal-system) | Debit the customer deposit liability by $102. Credit the nostro cash asset by $100 and fee income by $2. Link the two transfers and check each posting against isolated counters. | The bank still needs external settlement evidence. See [financial accounting](https://docs.tigerbeetle.com/coding/financial-accounting/) and [compound transfers](https://docs.tigerbeetle.com/coding/recipes/multi-debit-credit-transfers/). |
| [Nostro statement](/statecharts/catalogue/camt.statement-control) | The account at the correspondent opens at $200. After the $100 debit and a separate $25 credit it closes at $125. Pair both bookings to the appropriate journal entries by ID, direction and amount. | Use the [SEB camt.053 implementation guide](https://webapp.sebgroup.com/mb/mblib.nsf/a-u/321528F5409E8610C1257E4D0047549E/%24FILE/SEB_MIG_ISO20022XML_Camt_B2C.pdf#page=19) for field semantics. The synthetic USD channel makes no claim about a particular bank’s services. |

The $100 nostro balance immediately after the wire and the $125 end-of-day balance describe different points in time. The incoming $25 has its own journal key and bank reference. Never offset a missing fee against that receipt.

The adapter authenticates source messages, preserves complete IDs, signs off the mapping between providers and supplies immutable pre-allocation snapshots. Enforce global reference uniqueness separately. A later dispute disables the previous notice. Deduplicate by durable intent key and fence publication against the current workflow revision. The SQLite test reopens the database three times for each of three disputes. It checks the local guard, leaving atomic publication to the consuming system.

Two different cases may follow a successful close.

- A [fee correction](/statecharts/catalogue/tigerbeetle.fee-correction) reduces the charge from $2.00 to $1.25. The [correcting entry](https://docs.tigerbeetle.com/coding/recipes/correcting-transfers/) debits fee income and credits the deposit by $0.75. It preserves both original postings and leaves cash unchanged.
- A [wire return](/statecharts/catalogue/fedwire.return-case) requires a new case tied to the original payment. Distinguish the camt.056 request, a service error or participant refusal, and a separate pacs.004 payment. Only the verified returned value can support the return receipt.

```sh
flatline --json catalogue search "" --industry Banking --level System
flatline catalogue show banking.interbank-close --format bundle
flatline catalogue show fedwire.return-case --format architecture
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/fedwire*_tests.blood apps/demo/interbank_*_tests.blood apps/demo/tests/domains/statement_control_tests.blood apps/demo/tests/domains/tiger_*_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/interbank_restart_tests.blood -k InterbankRestart
```

The [late reversal trace](/catalogue/v1/banking.interbank-close.brief.json?scenario=Late%20statement%20reversal) and [full system bundle](/catalogue/v1/banking.interbank-close.bundle.json) include the decision path and test references. Use the machine-level source sections to distinguish provider rules from application policy.

## TigerBeetle banking patterns

Search [the ledger systems](/statecharts/catalogue?q=TigerBeetle&level=System) or start with the [lost receipt walkthrough](/docs/catalogue#ledger). Open a machine for the exact provider rule, application assumptions, test command and Blood implementation. The [finance index](/catalogue/v1/finance.json) groups them under TigerBeetle.

| Example | Decision to preserve | Evidence to keep |
| --- | --- | --- |
| [Bank transfer recovery](/statecharts/catalogue/tigerbeetle.transfer-recovery) | A worker loses the reply to an £87.50 book transfer. An empty lookup leaves the original claim parked. | Keep the [client ID](https://docs.tigerbeetle.com/coding/reliable-transaction-submission/), frozen request, cluster and attempt. Match the [immutable row](https://docs.tigerbeetle.com/reference/requests/lookup_transfers/) before explicit reconciliation. |
| [Card authorisation](/statecharts/catalogue/tigerbeetle.card-authorisation) | A capture of 60 against a hold of 80 releases 20. A later void cannot win. | Keep the original reservation, [post or void](https://docs.tigerbeetle.com/coding/two-phase-transfers/) and attributable balance changes. A local timer alone cannot prove expiry cleanup. |
| [Deposit to loan sweep](/statecharts/catalogue/tigerbeetle.liquidity-sweep) | A concurrent debit cuts the £2.50 forecast to £1.30. Allocate the amount posted under the £5 cap. | Keep the original mandate and both account limits. Compare the [balancing transfer](https://docs.tigerbeetle.com/reference/transfer/) with the cap, including the zero outcome. |
| [Multi-currency FX settlement](/statecharts/catalogue/tigerbeetle.fx-settlement) | Link USD 100, INR 8,242.14 and a USD 0.35 spread. Another payment in the batch has a separate outcome. | Persist the ordered [linked transfers](https://docs.tigerbeetle.com/coding/linked-events/), quote, IDs and account mapping. Check each currency separately using the [exchange recipe](https://docs.tigerbeetle.com/coding/recipes/currency-exchange/). |

```sh
flatline --json catalogue search "TigerBeetle" --level System
flatline catalogue show tigerbeetle.transfer-recovery --format bundle
flatline catalogue show tigerbeetle.fx-settlement --format architecture
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/tiger_*_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/tiger_journal_tests.blood -k TigerRecovery
```

The Blood fixtures use synthetic ledger observations. The recovery test uses a real SQLite file. It stops after the claim, after an inconclusive read and after reconciliation but before projecting the receipt. A replacement worker must never claim the debit. The fixture exercises one payment. Enforce uniqueness of both the business key and the cluster-scoped transfer ID across payments in the application store.

To check selected ledger behaviours independently, use the [official executable](https://docs.tigerbeetle.com/start/) and Bun 1.5+. The test uses the TigerBeetle 0.18.2 REPL, creates a single development replica in a temporary directory, binds an ephemeral loopback port and removes the data on exit. Allow at least 2 GiB of free disk space. It takes no provider credentials or existing cluster address.

```sh
bun apps/web/scripts/tests/ops/test-tigerbeetle.ts /path/to/tigerbeetle
```

This probe checks duplicate IDs, changed fields, balances, partial capture, a smaller sweep and linked rollback alongside an independent payment. It also tests a compound journal rollback, successful posting and a fee correction against the unchanged original transfers. The application still owns authentication, account mapping, durable dispatch and reconciliation. Check external payment finality and accounting publication separately.

## FX settlement, banking and accounting

### Trace a multi-currency supplier run

Start with [the combined reconciliation](/statecharts/catalogue/finance.batch-reconciliation). Treasury has independently assigned two payout IDs, two invoice payments, a fee expense and one posted bank line to the same run. A shared amount or a free-text reference cannot establish this mapping.

| Source | Observation | Decision |
| --- | --- | --- |
| [Airwallex batch](/statecharts/catalogue/airwallex.batch-payments) | £81 for €95 and £102 for US$125, including £1 and £2 in fees | Check each beneficiary and transfer after booking. A partial booking requires item-level investigation. |
| [Xero batch register](/statecharts/catalogue/xero.batch-register) | Two existing invoice payments with £80 and £100 bank allocations | Retain invoice amounts in their original currencies. Sum only the bank amounts. |
| [Bank funding and expense](/statecharts/catalogue/banking.batch-debit) | One TrueLayer payment-account debit of £183 and one separately authorised £3 Xero expense | Follow bank and fee changes independently. A newer expense observation cannot suppress a bank reversal. |
| [Reconciliation readback](/statecharts/catalogue/finance.batch-reconciliation) | The assigned payments and fee have current reconciliation markers in Xero | Emit one local confirmation. Withdraw it on a disputed debit, failed payout or deleted batch. |

The [Xero BatchPayments API](https://developer.xero.com/documentation/api/accounting/batchpayments/) can create batches only in the organisation's base currency. Foreign batches in this example already exist and are read by ID. [Statement reconciliation happens inside Xero](https://developer.xero.com/documentation/api/accounting/bankstatements). The model uses an independently assigned bank line and never attempts to reconcile it through the Accounting API.

Compare the [three-stream integration test](../apps/demo/tests/domains/batch_bridge_tests.blood) with the [SQLite restart histories](../apps/demo/tests/domains/batch_bridge_recovery_tests.blood). The test uses a synthetic fee allocation and a single aggregate debit. Confirm the actual funding model, available reports, fee treatment and permitted operations before adapting it.

```sh
flatline --json catalogue search "multi currency batch payments" --level System
flatline catalogue show finance.batch-reconciliation --format bundle
flatline --json catalogue search "bidirectional ERP sync" --level System
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/batch_bridge_recovery_tests.blood -k BatchRecovery
```

### Compare providers before choosing a workflow

Use `providers[].systems` in the [finance index](/catalogue/v1/finance.json) to find a provider. Follow the workflow contract to each machine's published rule, boundary and test. Check which IDs remain stable across requests, who owns the write, how unknown outcomes are resolved and which later events invalidate a success. Test the substitute adapter with those events before relying on it.

The [post-funded FX example](/statecharts/catalogue/fx.postfunded-settlement) waits for the provider's settlement status and both currency postings. Restored liquidity alone cannot close the trade. The [two-way Xero sync](/statecharts/catalogue/xero.contact-sync) models the email field on an existing ERP contact. It records webhook ranges for other contacts, suppresses echoes and preserves divergent edits for review.

### Follow one supplier invoice

Start with [the supplier payment](/statecharts/catalogue/finance.supplier-settlement). A buyer uses £80 to pay a €95 supplier bill. An approved allocation links one Plaid bank debit, one Airwallex conversion, one Airwallex payout and one Xero payment. The example assumes no deductions. Equal amounts alone cannot establish the link.

The [Blood integration test](../apps/demo/tests/domains/supplier_tests.blood) checks all 24 orders of arrival. A late payout failure keeps the original match on file and opens a review. The [SQLite restart test](../apps/demo/tests/domains/supplier_recovery_tests.blood) delivers the old match notice after the failure and checks that the hold survives. The examples use synthetic observations and issue no transfers or accounting entries.

For a trade settled through correspondent banks, use [the separate FX register](/statecharts/catalogue/fx.correspondent-settlement). It tracks exposure from loss of recall until final credit is allocated to the correct trade. The [finance index](/catalogue/v1/finance.json) links each system to its workflow bundles, published rules and Blood test commands.

| System | Decision to verify |
| --- | --- |
| [Wise transfers](/statecharts/catalogue/wise.multi-currency-transfer) | A USD 150 debit receives a USD 144.50 Swift return. Keep USD 5.50 open and prevent a same-amount credit on another transfer from clearing this one. |
| [Stripe payouts](/statecharts/catalogue/banking.stripe-reconciliation) | Compare a £100 charge, £2.50 refund and £3.10 fees against the booked £94.40 credit. Reopen a match on failure or bank return. |
| [Dynamics 365 Business Central](/statecharts/catalogue/erp.business-central-sync) | Bind the conditional edit to its invoice line and quantity. Verify the posted record mapping, follow partial and full payments and retain later cancellations. |
| [ERPNext receipts](/statecharts/catalogue/erpnext.receivable-sync) | Allocate €100 to invoices of €70 and €50. Check the remaining €20 independently of the USD bank deposit. |

In the [ERPNext integration test](../apps/demo/tests/domains/erp_receipt_tests.blood), the allocated items carry a combined value of $110. The converted gross is $112. The $1.50 fee reduces the bank deposit to $110.50 and the realised exchange gain remains $2. The [restart test](../apps/demo/tests/domains/erp_receipt_recovery_tests.blood) preserves the allocation and blocks a delayed reconciliation notice after a cancellation.

```sh
flatline --json catalogue search "treasury" --level System
flatline catalogue show finance.supplier-settlement --format bundle
flatline catalogue show erpnext.receivable-sync --format bundle
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/erp_receipt_recovery_tests.blood -k ReceiptRecovery
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/supplier_recovery_tests.blood -k SupplierRecovery
```

## Database operations

[Browse database systems](/statecharts/catalogue?industry=Database%20operations&level=System) or read the [engine index](/catalogue/v1/databases.json). Pick a system by engine and edition. Each workflow lists its machines in evaluation order with the published reference, decision and required terminal. The system and workflow boundaries are Flatline examples. The engine publisher supplies the underlying behaviour.

```sh
flatline --json catalogue search "" --industry "Database operations" --level System
flatline --json catalogue search "40001" --industry "Database operations"
flatline catalogue show db.pg-write-service --format bundle > write-service.json
flatline catalogue show db.pg-write-verdict
flatline catalogue show db.pg-commit-reply
```

### Follow a missing commit reply

A worker has saved a request key, immutable request digest, result and mutation in the same PostgreSQL transaction. It sends COMMIT and the connection closes. A transport timeout alone leaves both commit and rollback possible.

1. [Classify the reply](/statecharts/catalogue/db.pg-commit-reply). Bind the observation to the tenant, database, request, generation and source. Preserve its raw evidence. The adapter emits `CommitUnknown` on loss of the reply.
2. [Stop the workflow](/statecharts/catalogue/db.pg-write-verdict). The transaction body reported `WorkCompleted`. The commit machine reports `CommitUnknown`. The workflow closes at `StoppedAtPgCommitReply` and retains both receipts. An exact replay stays quiet. A conflicting acknowledgement cannot overwrite the original observation.
3. [Hold publication](/statecharts/catalogue/db.pg-write-service). The system cannot advance to result release. Recover the durable activity as `UnknownOutcome` under exclusive ownership. Read the authoritative primary using a fresh snapshot. Check timeline, tenant, key and digest. A missing row alone cannot rule out a late commit.
4. With conclusive evidence, reconcile the original intent. The closed journal remains evidence of the uncertainty at the time. A definitive [serialization failure](https://www.postgresql.org/docs/17/mvcc-serialization-failure-handling.html) instead requires a fresh transaction and a bounded retry of the complete decision, including application reads and calculations.

Run the [SQLite recovery fixture](../apps/demo/tests/domains/database_recovery_tests.blood) to see the application intent survive two reopens. PostgreSQL replies are synthetic in this fixture. The separate PostgreSQL probe drops the reply at the client boundary and checks the committed result by key.

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/db/db_pg_write_service_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/database_recovery_tests.blood -k DbCommitRecovery
```

### Choose a database boundary

| Concern | Systems to inspect |
| --- | --- |
| Commit, contention and retries | [Serializable commands](/statecharts/catalogue/db.pg-write-service), [two-phase resolution](/statecharts/catalogue/db.pg-prepared-coordinator), [SQLite writer](/statecharts/catalogue/db.sqlite-write-session), [CockroachDB restart](/statecharts/catalogue/db.crdb-restart-audit), [Spanner transaction](/statecharts/catalogue/db.spanner-commit-journal), [MongoDB commit](/statecharts/catalogue/db.mongo-sharded-commit), [DynamoDB conditional write](/statecharts/catalogue/db.dynamo-atomic-revision) |
| Ingestion and sync | [PostgreSQL subscriber](/statecharts/catalogue/db.pg-subscriber), [Redis stream reclaim](/statecharts/catalogue/db.redis-stream-reclaim), [MongoDB resume](/statecharts/catalogue/db.mongo-stream-resume), [Spanner change stream](/statecharts/catalogue/db.spanner-change-window), [FoundationDB watch](/statecharts/catalogue/db.fdb-selected-key-watch), [ClickHouse flush](/statecharts/catalogue/db.clickhouse-async-ingest) |
| Migration and maintenance | [Online constraints](/statecharts/catalogue/db.pg-online-migration), [MySQL online index](/statecharts/catalogue/db.mysql-online-index), [SQLite rebuild](/statecharts/catalogue/db.sqlite-table-rebuild), [SurrealDB copy](/statecharts/catalogue/db.surreal-table-copy), [Cassandra repair](/statecharts/catalogue/db.cassandra-replica-recovery), [vacuum](/statecharts/catalogue/db.pg-vacuum-service) |
| Continuity and restore | [PostgreSQL recovery drill](/statecharts/catalogue/db.pg-restore-drill), [SQL Server recovery](/statecharts/catalogue/db.mssql-point-restore), [MariaDB incremental backup](/statecharts/catalogue/db.maria-incremental-restore), [DynamoDB recovery](/statecharts/catalogue/db.dynamo-point-restore), [SQLite backup](/statecharts/catalogue/db.sqlite-online-backup) |

### Reuse the tests safely

Read `support.code` for the [shared receipt journal](../apps/demo/tests/domains/database_journal_tests.blood) and `sources[record.sourceIndex].code` for each reducer and test. Parent tests pass actual child outputs through the journal. The reducers check the case key, generation, source, code and order. They cannot authenticate engine responses or detect a changed payload with an identical classification. Store immutable evidence beside each receipt. Commit each journal and its outbound notice together. Keep each child journal so a parent stop can be traced to its cause.

A stop ends one assessment. A pending poll, lock conflict or stale snapshot needs an explicit next observation under the applicable recovery policy. Never infer dispatch permission from a passing audit. Test the adapter with the engine, driver and isolation settings used by your deployment.

```sh
bun apps/web/scripts/tests/ops/test-database-sqlite.ts
bun apps/web/scripts/tests/ops/test-database-postgres.ts
bun apps/web/scripts/tests/ops/test-database-document.ts
# Run all three with the same prerequisites
bun --cwd apps/web run test:database-engines
```

The probes use Bun 1.5+. SQLite uses temporary database files. PostgreSQL and Redis use cached Docker images `postgres:17-alpine` and `redis:7-alpine` with external networking disabled. These probes check selected event mappings. They cover neither every branch nor every engine. The offline Blood and catalogue tests require no database servers.

When adding a decision, update the engine declarations under [apps/web/src/catalogue/databases/](../apps/web/src/catalogue/databases/) ([dbPostgres.ts](../apps/web/src/catalogue/databases/dbPostgres.ts), [dbRelational.ts](../apps/web/src/catalogue/databases/dbRelational.ts), [dbDocument.ts](../apps/web/src/catalogue/databases/dbDocument.ts) or [dbDistributed.ts](../apps/web/src/catalogue/databases/dbDistributed.ts)). Cite the publication and edition. The first terminal is the passing result. Other observations can share that result only when they prove the same precondition. Run `bun --cwd apps/web run catalogue:generate`, then the relevant Blood tests, engine probe and `bun --cwd apps/web run test:catalogue`. Edit the declarations and generator to correct drift.

## Choose an integration test

Use these examples when a decision depends on more than one workflow. Each system has a test that passes outputs between its reducers. The last column identifies evidence an adapter must establish before delivering the corresponding event.

| System ID | Integration test | Evidence the system needs |
| --- | --- | --- |
| `sync-stack.drawing-release` | [Retry a read, reconcile a lost upload and reject a stale edition](../apps/demo/tests/stacks/sync_stack_tests.blood) | The release mandate still identifies the uploaded bytes at publication time |
| `retail.order-system` | [Recover a missing custody receipt or reverse an unshipped order](../apps/demo/tests/stacks/fulfilment_stack_tests.blood) | Which party has the parcel, whether reimbursement settled and whether stock may be restored |
| `aerospace.archive-publication` | [Recover a registration reply and recheck the collection version](../apps/demo/tests/stacks/service_stack_tests.blood) | The original membership role, verified product and unchanged base edition |
| `defence-logistics.requisition-desk` | [Join a cancellation decision to the receiving record](../apps/demo/tests/stacks/requisition_stack_tests.blood) | Matched line, official status and independent receiving documentation for routine supplies |
| `security.directory-exit` | [Carry the approved subject through a lost directory reply](../apps/demo/tests/stacks/directory_stack_tests.blood) | Prior suspension of access, roster replacement and verified absence of the retired subject |
| `procurement.trade-case` | [Reconcile the dispatched quantity with the invoice response](../apps/demo/tests/stacks/procurement_stack_tests.blood) | A buyer's payment report permits cash reconciliation. Actual cash settlement still requires ledger evidence |
| `banking.transfer-desk` | [Resolve a lost transfer creation reply](../apps/demo/tests/domains/banking_transfer_tests.blood) | Current consent, attributable payment ID, signatory outcome and independent creditor settlement status |
| `banking.statement-desk` | [Reconcile a booked debit with a payment](../apps/demo/tests/domains/banking_statement_tests.blood) | Current account access, transaction permissions, booking window and a matching immutable entry |
| `mirror.analytics-inventory` | [Join DynamoDB and BigQuery traversals, then switch readers](../apps/demo/tests/stacks/mirror_stack_tests.blood) | Two independently sealed manifests, the original pointer revision and proof of the committed local generation |
| `collection.mirror` | [Stage a WebDAV change report](../apps/demo/tests/stacks/collection_stack_tests.blood) | A complete sync report and conditional resource reads. A missing property alone cannot authorise deletion |
| `settlement.payment-notices` | [Merge Stripe delivery and repair before publishing SQS notices](../apps/demo/tests/stacks/settlement_stack_tests.blood) | The same payment and event identity across both inputs and a separate receipt for each batch member |
| `erp.stock-audit` | [Follow a physical stock count to a posted order](../apps/demo/tests/domains/factory_erp_tests.blood) | Unique count line, finished recording, reviewed variance and a matching posting receipt |
| `manufacturing.job-evidence` | [Archive execution and production yield](../apps/demo/tests/domains/factory_mes_tests.blood) | The same execution and output lot. A job ending alone cannot establish good quantity |
| `logistics.trace-report` | [Trace a serialised case through a corrected history](../apps/demo/tests/stacks/visibility_stack_tests.blood) | Pallet, order, location and condition evidence at a common history revision |
| `circular.register` | [Reconcile a lost mail relay reply and pair two reports](../apps/demo/tests/stacks/circular_stack_tests.blood) | Transfer acceptance, delivery status and a client display report for one recipient copy |
| `staff.notice-service` | [Follow an XMPP office notice after a lost acknowledgement](../apps/demo/tests/stacks/staff_stack_tests.blood) | Separate server handling and client receipt evidence. Neither proves a person read the notice |
| `healthcare.referral-register` | [Reconcile a scheduling assignment and appointment](../apps/demo/tests/stacks/healthcare_stack_tests.blood) | An accepted referral, the correct appointment occurrence and a verified administrative result |
| `healthcare.claim-dossier` | [Assemble a claim response file](../apps/demo/tests/stacks/healthcare_stack_tests.blood) | Eligibility evidence for the relevant date and the audited response for the submitted claim |
| `benefits.remittance-desk` | [Match a payment notice to a remittance](../apps/demo/tests/stacks/benefits_stack_tests.blood) | Two distinct allocations for one currency and revision. The file alone cannot prove bank settlement |
| `transport.departure-board` | [Prepare GTFS Realtime departure rows](../apps/demo/tests/stacks/transit_stack_tests.blood) | A valid entity, trip relationship and schedule context for each displayed departure |
| `roaming.evidence-archive` | [Join an EV charging session and billing history](../apps/demo/tests/stacks/roaming_stack_tests.blood) | Matching period history, original charge detail record and attributed credit or replacement |
| `fix.cancel-register` | [Reconstruct a trade during a pending cancellation](../apps/demo/tests/stacks/fix_stack_tests.blood) | Matching request and execution identities, status precedence, filled and remaining quantities |
| `billing.invoice-audit` | [Check five Peppol totals including a rounding adjustment](../apps/demo/tests/stacks/billing_stack_tests.blood) | One nonnegative supplier invoice, consistent currency and the sign of the payable adjustment |
| `subscriptions.access-service` | [Revoke one subscription’s contribution to a feature](../apps/demo/tests/stacks/subscriptions_stack_tests.blood) | The paid period, effective cancellation time and complete entitlement list for the customer |
| `aviation.hold-register` | [Reject an old fare and verify the issued ticket](../apps/demo/tests/stacks/airline_stack_tests.blood) | An accepted fare revision and a payment and ticket for the same booking |
| `lodging.channel-register` | [Amend both rooms before acknowledging the channel](../apps/demo/tests/stacks/lodging_stack_tests.blood) | One reservation revision, the affected room IDs and the original message token |
| `maritime.booking-register` | [Follow changed booking terms through cancellation review](../apps/demo/tests/stacks/maritime_stack_tests.blood) | A replacement booking revision and an explicit response to its cancellation request |
| `industrial.telemetry-journal` | [Journal a redelivered MQTT sample before PUBACK](../apps/demo/tests/stacks/industrial_stack_tests.blood) | The granted subscription, current session and a durable receipt for the application sample |
| `telecoms.fault-case` | [Join alarm clearance to a replayed ticket update](../apps/demo/tests/stacks/telecom_stack_tests.blood) | A verified correlation, clearance by the alarm owner and closure by the ticket owner |
| `environment.river-register` | [Decode reordered SensorThings columns](../apps/demo/tests/stacks/environment_stack_tests.blood) | A complete window, explicit column mapping and separate handling of absent times and zero values |
| `imagery.scene-release` | [Continue after a short page of STAC results](../apps/demo/tests/stacks/imagery_stack_tests.blood) | The collection identity, next link and final local commit for the staged search |
| `education.grade-exchange` | [Recover a lost grade reply without clipping extra credit](../apps/demo/tests/stacks/education_stack_tests.blood) | The assignment, learner, line item and exact revision of the reported score |
| `library.circulation-desk` | [Clear an expired hold and preserve the next pickup](../apps/demo/tests/stacks/library_stack_tests.blood) | The winning request, current item barcode and verified pickup or clearance scan |
| `preservation.deposit` | [Reconcile repository accession after a lost reply](../apps/demo/tests/stacks/preservation_stack_tests.blood) | An immutable BagIt package, validation of both manifests and the original accession request |
| `release.evidence-service` | [Invalidate the report on a retired deployment](../apps/demo/tests/stacks/release_stack_tests.blood) | Two rechecked snapshots for the same commit and deployment target |
| `tender.publication-archive` | [Compare a public contract across two releases](../apps/demo/tests/stacks/tender_stack_tests.blood) | An award linked to the contract and an amendment identifying the compared releases |
| `alerts.exercise-console` | [Clear a superseded CAP exercise preview](../apps/demo/tests/stacks/alerts_stack_tests.blood) | The isolated drill, designated audience, reference chain and effective window. No alert delivery |
| `ofbiz.receivables-file` | [Reconcile a paid invoice on a frozen account](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | Independent inbound payment evidence and a cancelled movement on the same account |
| `ofbiz.sales-close` | [Compare a completed sale to its delivery](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | A completed header and item and a delivery against the matching slot |
| `ofbiz.production-costs` | [Join a closed run to its service and materials records](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | Matching asset, accounting period, current budget and completed allocation |
| `ofbiz.reverse-desk` | [Separate refunded value from returned inventory](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | A processor credit tied to the original payment and a separate serial disposition |
| `ofbiz.outbound-audit` | [Check outbound staging before handover](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | Matching pick, pack, route and slot evidence for a single consignment |
| `ofbiz.audience-archive` | [Preserve a withdrawal across a publication change](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | The list membership, invitation and referenced content edition. This file cannot grant consent |
| `ofbiz.engagement-desk` | [Reconcile project handover with a converted quote](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | The actual order, project mandate and attributed client communication |
| `calendar.meeting-register` | [Resolve a meeting exception and order the attendee replies](../apps/demo/tests/stacks/calendar_stack_tests.blood) | A current invitation, the exact recurrence instance and a direct reply for the invited attendee |
| `absence.mailbox-planner` | [Filter automatic messages and compare the last vacation response](../apps/demo/tests/stacks/absence_stack_tests.blood) | A personal address, eligible message, configured interval and recipient history. No mail is sent |
| `ofbiz.quoted-sale` | [Trace an accepted quotation through order completion and collection](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | A single converted order, an applied invoice and an independently verified receipt |
| `ofbiz.visit-file` | [Check a delegated service visit against the asset ticket](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | A resolved successor contact, completed request and matching maintenance record |
| `ofbiz.project-hours` | [Attribute approved project hours to a reconciled period](../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood) | Active assignment, approved time, current budget and reconciled ledger account |
| `eca.requirement-report` | [Compare six published OFBiz requirement rules at commit](../apps/demo/tests/stacks/eca_stack_tests.blood) | A frozen create or update context and the same requirement revision across both rule groups |
| `sylius.checkout-register` | [Check a prepaid sale after checkout](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | The converted order and independent capture evidence for the same payment attempt |
| `sylius.dispatch-ledger` | [Reconcile a parcel discrepancy with its order](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | Matching allocation and consignment records. Dispatch alone cannot prove delivery |
| `sylius.migration-audit` | [Compare an imported order with its original payment](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | The standalone gateway history and imported allocation. An unknown void still needs reconciliation |
| `sylius.offer-page` | [Check a reviewed campaign page](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | The approved copy, active promotion and published price for the same product revision |
| `plone.release-register` | [Check a public extract and its directory listing](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | Separate publication evidence for the extract and its directory entry |
| `plone.restricted-index` | [Check withdrawal of a staff item’s public listing](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | Effective staff access and explicit withdrawal of the public entry. A hidden parent alone is insufficient |
| `helix.read-inventory` | [Check an endpoint against the partition inventory](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | Placement and schema membership from the same assignment generation |
| `helix.rebuild-journal` | [Compare a rebuild task with its successor](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | The task result and completed replica bootstrap. Replica readiness cannot resolve a timed-out task |
| `helix.retirement-file` | [Reconcile assignment removal with archive export](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | Separate removal and export receipts for the retiring generation |
| `ros.cancel-register` | [Reconcile goal cancellation with cleanup](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | A terminal cancellation result for the original goal and a separate cleanup result |
| `ros.result-library` | [File a simulation result](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) | A verified export and finalised simulation session with matching identities |
| `lending.review-desk` | [Resume a referred application at the original review stage](../apps/demo/tests/stacks/lending_review_stack_tests.blood) | The resubmitted revision, current reviewer role and committee decision for this review cycle |
| `lending.recovery-desk` | [Reconcile a historical approval with a disbursement](../apps/demo/tests/stacks/lending_recovery_stack_tests.blood) | Separate approval, durable intent and verified transaction receipts for the same application |
| `cloud.capacity-register` | [Compare hardware intake with an observed deployment](../apps/demo/tests/stacks/cloud_capacity_stack_tests.blood) | Matching inventory and installation receipts at the revision used to record capacity |
| `cloud.workload-continuity` | [Trace a workload through a maintenance incident](../apps/demo/tests/stacks/cloud_continuity_stack_tests.blood) | Workload confirmation after node recovery, bound to the same incident and node generation |
| `imaging.ups-archive` | [Audit a late cancellation request and a protected snapshot](../apps/demo/tests/stacks/imaging_ups_stack_tests.blood) | The performer’s final decision and evidence that the observer captured the record before lock removal |
| `imaging.mpps-journal` | [Separate missing references from confirmed discontinuation](../apps/demo/tests/stacks/imaging_mpps_stack_tests.blood) | The original creation, ordered updates, complete reference sets and final status for one performed step |
| `freight.register` | [Check a corrected transport document after a denied cancellation](../apps/demo/tests/stacks/freight_register_stack_tests.blood) | The carrier’s correction, explicit approval and issuance of the same document edition |
| `freight.archive` | [Trace an amended document through surrender for delivery](../apps/demo/tests/stacks/freight_archive_stack_tests.blood) | A surrender receipt identifying the successor version even when a document reference is reused |
| `repository.release-register` | [Check a major dataset release after a file addition](../apps/demo/tests/stacks/repository_release_stack_tests.blood) | The selected draft, permitted increment, complete file checks and version-specific publication evidence |
| `repository.withdrawal-register` | [Compare partial and full dataset withdrawals](../apps/demo/tests/stacks/repository_withdrawal_stack_tests.blood) | The affected versions and reason, plus a surviving source or public citation tombstone where applicable |
| `printing.queue-desk` | [Check a held job across a printer interruption](../apps/demo/tests/stacks/printing_stack_tests.blood) | The job hold, output drain, resumed printer and release for the same queue cycle |
| `printing.delivery-desk` | [Follow a subscription across sequence rollover](../apps/demo/tests/stacks/printing_stack_tests.blood) | The active lease, expected sequence and final job result. Queued output alone cannot establish delivery |

These examples use synthetic inputs. The banking machines model a historical UK Open Banking v3.1.9 profile. The defence examples cover unclassified office correspondence and routine supplies. Healthcare examples handle administration. Use each record’s source edition and scope to decide what to verify against your own provider.

To adapt a system, start with a failure in the second workflow. Delay its evidence, redeliver the first workflow’s output and change the authoritative revision. Assert that the system issues no duplicate effect and never applies a late decision to a replacement case. Repeat with a store restart between the commit and signal delivery.

## Audit a published rule

The [publication index](/catalogue/v1/publications.json) groups the cited records by publisher, title and URL. Start with a section and its record ID. Follow the workflow and system IDs to see how Flatline uses that rule. Two URLs may refer to sections of the same publication. A local orchestration carries its own integration test and assumptions.

### Four published lifecycle projects

Use [lifecycles.json](/catalogue/v1/lifecycles.json) to compare a catalogue decision with the pinned source. The [extractor](../apps/web/scripts/extract/extract-lifecycles.ts) reads 28 definitions with 220 directed transitions. These counts include repeated definitions. The catalogue exposes 23 distinct machine decisions.

| Release | Definitions | Transitions | Scope |
| --- | ---: | ---: | --- |
| [Sylius v2.3.6](https://github.com/Sylius/Sylius/tree/bb6b6eed37d8b4f2fdd42bffed591495136425cd) | 13 | 107 | Named Symfony workflow actions from bundle YAML. Check installed overrides, listeners and payment evidence separately. |
| [Plone 6.2.4](https://github.com/plone/Products.CMFPlone/tree/578f2e27642f4e7688c227ba23ee0f013b9186d1) | 6 | 37 | Default workflow XML and permission names. The adapter must establish effective access for the actor and object. |
| [Apache Helix 2.0.1](https://github.com/apache/helix/tree/300ca8435f3c958585f07fe64f21b3f9ad209ab4) | 7 | 43 | Direct transitions in built-in model builders. Controller routing, scheduling and implicit recovery are outside the projection. |
| [ROS 2 RCL 10.6.3](https://github.com/ros2/rcl/tree/35df16672b5c529bf75fc2fd243c995f987e1547) | 2 | 33 | Default node lifecycle and action goal event tables. The examples audit recorded callbacks without controlling equipment. |

Three Sylius component definitions match the core order, payment request and shipment graphs. Their source links appear in `lifecycle.aliases`. The two payment attempt graphs differ, so compare `sylius.payment` with `sylius.standalone-payment` before mapping a void. The [Blood tests](../apps/demo/tests/lifecycles/published_lifecycles_tests.blood) also check Helix’s equivalent `MasterSlave` vocabulary and the fixed Plone `one_state_workflow`, which declares no transitions.

For `sylius.promotion` and the five Plone machines, every state has an outgoing action. When `lifecycle.openEnded` is true, `terminals` is empty. Stop replay at the requested revision and keep the cursor for later changes. The `Gap` and `WrongCase` checks belong to Flatline’s importer and are excluded from the source counts.

### Industry evidence boundaries

The lending examples read [Apache Fineract Loan Origination](https://github.com/apache/fineract-loan-origination/tree/7720361cd78c7ac4116983211236cc9b3cc62724) histories without making credit decisions or moving funds. The cloud examples use [Ironic 29.0.0](https://github.com/openstack/ironic/blob/29.0.0/ironic/common/states.py) to classify recorded node transitions. A node state cannot establish workload recovery.

The imaging tests exercise all 45 cells of [DICOM PS3.4 2025d](https://dicom.nema.org/Medical/dicom/2025d/output/html/part04.html) Table CC.1.1-2 and all six cells of Table F.1-4. They use synthetic administrative records. The adapter checks identifiers, attribute completeness and source ordering. The [Dataverse 6.6](https://guides.dataverse.org/en/6.6/user/dataset-management.html) examples inspect publication and deaccession evidence without changing a repository.

The [DCSA electronic bill of lading guidelines](https://reference.dcsa.org/content/standards/guidelines/implementation-guides/ebl-technical-implementation-guidelines) inform the corrected-document and surrender paths. The adapter must distinguish amendment from delivery. For printing, compare the [IPP job state](https://www.rfc-editor.org/rfc/rfc8011.html) with the [event subscription](https://www.rfc-editor.org/rfc/rfc3995.html) before interpreting a repeated or missing notification.

### Apache OFBiz 24.09.09

Search [the source index](/statecharts/catalogue/ofbiz) by status, service, entity or action. The two pinned archives are [OFBiz Framework](https://github.com/apache/ofbiz-framework/tree/71067f24d15fb567b00af4dedba5b6a626d2051b) and [OFBiz Plugins](https://github.com/apache/ofbiz-plugins/tree/340eebfba4752ad704e49a90612611ddc7c0090d). The downloadable [ofbiz.json](/catalogue/v1/ofbiz.json) is also in the offline systems archive and the `ofbiz` field of the CLI record.

| Source | Coverage | How to interpret it |
| --- | --- | --- |
| Production seed XML | 86 types and 318 distinct status IDs | 82 IDs participate in no listed pair. Do not invent paths from sequence numbers or status names. |
| Framework and optional plugins | 330 distinct framework changes, seven Project Manager changes and 23 Scrum changes | [The Blood test](../apps/demo/tests/lifecycles/ofbiz_status_tests.blood) checks all 360 directed pairs and counts every accepted pair across the 318 × 318 vocabulary. Both optional plugins default to off. Web POS adds IDs only. |
| Service event-condition-action rules | 337 declarations in 20 registered files | Three example declarations and four declarations on a disabled component carry explicit flags. Check the target component configuration. |
| Entity event-condition-action rules | 50 declarations in seven registered files | Inspect event, operation, reader, explicit attributes and ordered steps at the linked source lines. |

Look up each `statuses.changes[].file` in `statuses.files` using a zero-based index. The model retains 19 cross-type moves. One repeated invoice pair is counted once. The extraction excludes demo status moves. A pair lets an adapter validate a reported change against published data. Custom seed rows, service code, permissions and transaction boundaries can change what a running installation permits.

For example, search [the requirement update declarations](/statecharts/catalogue/ofbiz?kind=services&q=updateRequirement) and compare their conditions with [the requirement report](/statecharts/catalogue/eca.requirement-report). The Blood example checks the selection of six order and manufacturing rules. It does not invoke the selected services. For the full rule inventory, [the eligibility machine](/statecharts/catalogue/ofbiz.rule-match) checks every registered service and entity trigger against [generated fixtures](../apps/demo/tests/lifecycles/ofbiz_rule_cases_tests.blood). One reducer handles all 387 rule bindings. It checks XML line order, short-circuiting, error and failure flags, mismatches and replay. Its output is a rule ID. The adapter supplies the actual comparison results, old entity values, active plugin set and event identity. An eligible rule alone cannot establish that a service ran.

The release's [service checks](https://github.com/apache/ofbiz-framework/blob/71067f24d15fb567b00af4dedba5b6a626d2051b/framework/service/src/main/java/org/apache/ofbiz/service/eca/ServiceEcaRule.java#L123-L151) and [entity checks](https://github.com/apache/ofbiz-framework/blob/71067f24d15fb567b00af4dedba5b6a626d2051b/framework/entityext/src/main/java/org/apache/ofbiz/entityext/eca/EntityEcaRule.java#L128-L162) define the underlying gates. XML rule selection is one part of OFBiz behaviour. Imperative service logic, customised registrations, command execution and runtime ordering across multiple rules remain outside this projection.

```sh
flatline --json catalogue show ofbiz.status-change > ofbiz-status.json
flatline catalogue show eca.requirement-report --format bundle > requirements.json
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/lifecycles/ofbiz_status_tests.blood -k ObStatusChange
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/domains/ofbiz_routing_tests.blood -k ObRuleMatch
```

## Recover an out-of-order delivery

A delivery receipt arrives before the order audit. Acknowledging it immediately would lose the only proof of delivery if the process stopped. The [SQLite example](../apps/demo/tests/domains/ofbiz_recovery_tests.blood) keeps that signal unacknowledged, records the order result and reopens the database. The next owner must wait for the lease to expire. It then commits the matching delivery and acknowledges the signal in one transaction. A changed order version is rejected and replay schedules no further closing intent.

```sh
flatline catalogue show ofbiz.sales-close --format bundle > sales-close.json
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood -k "ObSalesClose integration"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/domains/ofbiz_recovery_tests.blood -k SalesCut
```

The 29 dedicated OFBiz lifecycle machines use reachable same-type `StatusValidChange` pairs from [Apache OFBiz 24.09.09](https://github.com/apache/ofbiz-framework/tree/71067f24d15fb567b00af4dedba5b6a626d2051b/applications/datamodel/data/seed). Each record links to its exact source file. Flatline chooses a starting snapshot and adds ordering and replay checks. The workflows and systems apply local reconciliation policies to authenticated records. Before sending receipts, bind the tenant, both record IDs and their revisions to an immutable case key. Check service permissions and any custom status tables in the target installation. These examples issue no ERP writes.

## From a symptom to a test

A worker disappears after issuing a debit. Did it reach the ledger? Open `payments.account-transfer` and inspect the `DebitOutcomeUnknown` transition. The transfer stays in `Debiting`. The expired activity moves to `UnknownOutcome`. A replacement worker must leave the debit alone.

1. Match the original operation key, accounts, amount and attempt to authoritative ledger evidence. Treat an empty result on a lagging replica as inconclusive.
2. Pass the attempt you verified to `reconcile_intent(key, expected_attempt, outcome)`. A stale attempt is rejected under the store lock. If the attempt changed, investigate again before making a new decision.
3. Reconcile a confirmed debit with the original output. Only proof of non-execution that excludes a late commit permits reopening the same intent. Keep the case open if that proof is unavailable.
4. Run the [reference test](../packages/sim-core/tests/flows_e2e_tests.blood) and add a test against your adapter. Simulate a committed debit followed by a lost reply. Check for one ledger debit, zero replacement debits and one credit after reconciliation.

```sh
blood --frozen test packages/sim-core/tests/flows_e2e_tests.blood -k "payment saga e2e"
```

## Reading a record

| Evidence | What the reference exercises | What you need to supply |
| --- | --- | --- |
| Composition | A local orchestration policy with child contracts, transition tests and a system integration trace | Persistent handoffs, consistent snapshots, authentication and adapter conformance |
| Specification | A dedicated Blood reducer for selected rules in a named publication | Check the cited edition, excluded rules and operational assumptions |
| Pagination | An API field binding tested on the shared [PageRule reducer](../packages/patterns/page.blood) | Pin the source scope, validate projections, persist opaque token handles and verify durable page receipts |
| Waiter | Ordered success, failure and retry conditions from an AWS Smithy model run through the [WaitRule reducer](../packages/patterns/waiter.blood) | Authenticate the response, evaluate JMESPath, persist the observation and schedule a bounded wake |
| API contract | A versioned operation binding tested on the shared [OperationRule](../packages/patterns/operation.blood) reducer | Validate field values, authenticate receipts and prove the downstream business outcome independently |
| Simulation | A Blood workflow with synthetic effects and an exported phase graph | Provider guarantees, deployment behaviour and real recovery tests |
| Blood machine | A pure decision function and selected transition tests | Durable dispatch, storage, coordination and integrations |
| Design | An industry adaptation of a shared protocol with a related tested mechanism | Validation of domain rules and implementation of the complete workflow |

Qualification requires both a published source for the decision and passing Blood tests for the current implementation. Check `source.section`, `source.rule`, `source.boundary`, the named test and the actual executed count. Keep local coordination policy separate from published requirements. A composed system does not inherit qualification from its children. An operation binding counts once as a contract. Its scenarios, variants and reuse in other workflows do not count as independently designed machines. A passing local test does not establish provider certification or live interoperability.

A scenario is one ordered event path. An unresolved path may deliberately end in a waiting state. The graph checker verifies each path and requires coverage of every documented edge. Guards and actions are written in prose. Test them in your implementation, including effects that must never be emitted.

## HTTP access for agents

Use these read-only paths on the portal. Fetch the manifest once to discover available values, then request individual workflows by ID.

| GET path | Result |
| --- | --- |
| `/catalogue/v1/manifest.json` | Schema and toolchain versions, filter values, workflow IDs and titles |
| `/catalogue/v1/coverage.json` | Level and evidence counts by industry. Each breakdown counts the same set of entries. |
| `/catalogue/v1/lifecycles.json` | Pinned Sylius, Plone, Helix and ROS 2 RCL lifecycle definitions and transition tables |
| `/catalogue/v1/search?level=System` | All system designs, paginated |
| `/catalogue/v1/sync-stack.drawing-release.bundle.json` | The component graph, handoff rules, transition tables, scenarios, citations, Blood excerpts and test commands in one file |
| `/catalogue/v1/sync-stack.drawing-release.architecture.mmd` | Mermaid diagram of the system, workflows and constituent machines. Arrows represent composition. The JSON record includes a role and contract for each connection in `architecture.links`. |
| `/catalogue/v1/sync.md` or `/catalogue/v1/sync.json` | Integration reading paths and checkpoint restart test |
| `/catalogue/v1/resilience.backoff.brief.json?scenario=Old%20timer` | One scenario with ordered guards, expected effects, test and evidence scope |
| `/catalogue/v1/mirror.analytics-inventory.brief.json?scenario=Commit%20acknowledgement%20lost` | A system recovery trace with storage rules, failure boundaries, component handoffs and links to the complete architecture and offline command |
| `/catalogue/v1/search?q=lost+debit&industry=Payments&limit=5` | Ranked summaries with `total`, `limit`, `offset` and `results` |
| `/catalogue/v1/payments.account-transfer.json` | Full workflow, guards, scenarios, evidence and related IDs |
| `/catalogue/v1/payments.account-transfer.md` | Human-readable reference with the test command |
| `/catalogue/v1/payments.account-transfer.mmd` | Mermaid state diagram |

Search accepts up to 256 bytes of query text. Filter with `level`, `industry`, `pattern` or `evidence`. Use `limit` from 1 to 100 and a zero-based `offset`. The CLI accepts the same options with a leading `--`. Use an empty query to browse by filter.

The manifest groups records by `levelCounts`. Choose `System`, `Workflow` or `Machine` for implemented examples. The `Contract` collection holds provider bindings. The `Design` collection holds illustrative adaptations. Filter machines by `--evidence Specification` for dedicated reducers or `--evidence Waiter` for published polling rules.

### Restarting a paginated read

Read `mirror.analytics-inventory` for a complete example. DynamoDB returns a last evaluated table name. BigQuery returns a page token. Both profiles use [the same reducer](../packages/patterns/page.blood). A profile represents one distinct input and output field combination. Count the underlying decision policy once when estimating how many different algorithms the library covers.

1. Pin the tenant, source, version, filters and generation. Give each immutable run a fresh key. Bind a page budget and recoverable registry of opaque token handles.
2. Check that the response projection includes the list, continuation and partial-result indicators before accepting an omitted field. A page with no items can still have a successor. Map a confirmed end to the empty field name and handle zero.
3. Stage the bytes and pending cursor under the same page identity. Issue the next fetch only when the saved receipt matches. Reconcile an uncertain write under exclusive ownership. A late or mismatched receipt must leave the previous checkpoint intact.
4. Keep the old inventory visible on a repeated token, partial result or expired cursor. A finished traversal alone cannot establish a consistent remote snapshot or authorise deletion.

The [Smithy pagination trait](https://smithy.io/2.0/spec/behavior-traits.html#paginated-trait) and [Google pagination guidance](https://google.aip.dev/158) explain the API conventions. Each record links to the specific pinned operation model. The checkpoint and publication rules are local design decisions.

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/patterns/tests/unit/page_tests.blood -k PageRule
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/stacks/mirror_stack_tests.blood -k "InventoryMirror integration"
```

The second command exercises the two-provider join and a separate SQLite close and reopen. The restart test uses real Flatline intents and outbox signals with synthetic provider responses and staging receipts.

### Polling a remote operation

A waiter observes an operation that has already started. Evaluate its ordered conditions against one authenticated response. Use the first match. An unmatched successful response means keep waiting. An unmatched error ends the wait. Keep the original mutation out of the polling loop. Follow the [Smithy waiter specification](https://smithy.io/2.0/additional-specs/waiters.html) for the matcher types and retry calculation. The adapter supplies the jittered delay. Flatline imposes an exclusive local deadline and issues no final request at expiry. A local timeout leaves the remote business outcome unresolved.

Use `--format bundle` on any system or workflow. Join each record to its `architecture.nodes` entry by ID for ownership, invariants and storage. Read `sources[record.sourceIndex].code` for its implementation. Several reducers may share one source file. The bundle supplies examples for the pinned checkout. Run the commands there to resolve package dependencies.

For JSON, check `schema`, `flatline` and `blood` first. Follow `edgeFields` to decode each transition tuple. Replay each scenario from `initial`, matching the current state and event together. Check `end` and turn `expect` into assertions about both state and effects. Read `reference.scope` before reusing code.

## Maintaining the catalogue

Author records in [apps/web/src/catalogue](../apps/web/src/catalogue). Keep public IDs stable when editing titles. Add a workflow when the owner, decision or evidence changes. Add a scenario for another path through the same decision. Include a failed or uncertain path, replay behaviour, fencing and the precise scope of the cited Blood test.

For operation contracts the [extractor](../apps/web/scripts/extract/extract-contracts.ts) pins upstream publications by commit. It selects explicit input and response members and deduplicates guard and receipt signatures. See [source notices](../apps/web/public/catalogue-notices.txt). To check the projection from scratch use Bun 1.5+. The download reads public specification files. It makes no service calls to the operations being modelled.

```sh
cache="$(mktemp -d)"
bun apps/web/scripts/extract/extract-contracts.ts "$cache" --download --check
bun apps/web/scripts/extract/extract-waiters.ts "$cache" --check
bun apps/web/scripts/extract/extract-pagination.ts "$cache" --check
bun apps/web/scripts/extract/extract-ofbiz.ts "$cache" --download --check
bun apps/web/scripts/extract/extract-ofbiz-services.ts "$cache" --check
bun apps/web/scripts/extract/extract-lifecycles.ts "$cache" --download --check
```

Omit `--download` to reuse the cache offline. Omit `--check` to regenerate the projected records when updating publications. Review the differences and notices. Run these commands from the checkout after [setting up Blood and Vessel](vessel.md).

```sh
bun --cwd apps/web run catalogue:generate
bun --cwd apps/web run test:catalogue
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 BLOOD_TEST_VM=1 blood --frozen test --skip-tag pg
bun apps/web/scripts/tests/catalogue/test-catalogue-references.mjs
out="$(mktemp -d)"
blood --frozen build flatline.cli.main -o "$out/flatline"
bun apps/web/scripts/tests/catalogue/test-catalogue-cli.mjs "$out/flatline"
bun apps/web/scripts/tools/export-systems.ts "$out/flatline" "$out/flatline-systems.zip"
```

The reference check compares the four simulator graphs with the native export. The catalogue check decodes every embedded record, verifies the operation test vectors and exercises every documented path. The [Blood contract test](../packages/patterns/tests/unit/operation_tests.blood) iterates over every binding, including negative cases. The native CLI check runs in an empty directory. It compares every search row, documents at each block boundary and format samples covering every pattern and evidence type.

The [exporter](../apps/web/scripts/tools/export-systems.ts) builds the offline reading pack from that binary. Open `README.md` to choose a system by industry or use `index.json` to find its bundle, test selector and component IDs. Each system directory contains Markdown, JSON and two Mermaid files. The archive includes the referenced source files and test fixtures. Run the tests inside the matching checkout.
