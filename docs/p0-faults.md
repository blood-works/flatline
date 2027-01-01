# Core fault rehearsals

These are focused local measurements for Flatline 0.1.1 with Blood 0.0.28. [The reliability plan](core-reliability.md) tracks wider verification and release gates. Evidence here covers the listed inputs and adapter versions only.

## Reproduce

Use the locked Blood packages, Bun 1.5+, a checkout containing commit `4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4`, PostgreSQL client tools including `pg_dump`, and a **disposable** PostgreSQL 16 server on loopback. Supply `PGPASSWORD` for the test server's `postgres` user and `FLATLINE_PG_URL` for the Blood tests. The Bun harness creates and drops its own random database names. Omit both `--release` and `--pg-port` for a focused file SQLite run.

```sh
export BLOOD_NO_VERDICT_CACHE=1
blood --frozen test --skip-tag pg packages/runner/tests/fault_provider_tests.blood packages/runner/tests/fault_retry_tests.blood packages/stores/conformance/tests/fault_agreement_tests.blood packages/stores/sqlite/tests/faults/fault_agreement_tests.blood
blood --frozen test --tag pg packages/stores/pg/tests/faults/fault_agreement_tests.blood
bun test verify/verdicts/fault-verdict.test.ts
bun verify/faults/fault_transactions.ts --historical --restore --boundaries --pg-port 5432 --release
```

[The harness](../verify/faults/fault_transactions.ts) freezes the candidate sources in a temporary directory and builds a [small writer](../verify/faults/fault_writer.blood.in) in place of the demo entry point. Historical mode builds another writer from the archived release with its own store implementations. Each build reports the compiler evaluation ID and executable SHA-256. The legacy writer exits before the exclusive physical upgrade. The candidate then reopens without the upgrade flag, verifies the old columns, and maps the unversioned workflow explicitly. A real upgrade requires fencing all old writers before opting in.

The [fault verdict](../verify/verdicts/fault-verdict.ts) requires 42 named results per adapter for release. These cover two transaction histories, two occupied public IDs, two restored submissions, a historical retry and leased delivery, a historical lease boundary, two catalogue checks, three interrupted payments, five result boundaries, four child cases, five wait registrations, two active wakes, six payment race orders, five compensation cases and two restores. The checker tests remove each of the 84 results and reject incomplete modes, missing stores, duplicates and unknown results. The inventory check runs separately from the scenarios.

## What a cut proves

The SQL harness instruments every row mutation on eight domain tables. On a fresh starting state it aborts at the first affected row, restarts, verifies no changes, then repeats at each successive row until the whole operation commits. The final committed write count must equal the number of injected failures. At each boundary the writer reports to a private supervisor. The supervisor sends SIGKILL before the caller receives any reply. Two new processes open the journal, and independent SQL reads check the complete rows across those opens. A separate expected transition table checks audit order, snapshot state and revision, dedupe key, intents, claims, timers, child counts, and signals. Database sequence gaps are allowed when transactions roll back.

The ordinary SQL error cases stop the writer after failure or commit. Additional cases use separate disposable writers. None simulates a database server crash or physical power loss.

* [Wait registration](../verify/faults/fault_race.ts) stops a process inside the transaction between snapshot update and audit. The ordinary adapter must recover a pending or concurrent cancellation on its own.
* [Payment interruption](../verify/faults/fault_commit.ts) also stops a writer after command inserts while the transaction remains uncommitted. In one schedule a competing worker is already trying to pay. For a lost PostgreSQL reply, an independent session holds a deferred trigger until the client has sent COMMIT. The supervisor stops the client, releases the trigger, observes all three commands from a second connection, then kills the stopped client. SQLite has no network reply. Its supervisor withholds the committed result from the caller. Compare both stores after two reopens and an identical retry.
* [Exact expiry](../verify/faults/fault_expiry.ts) uses the 0.1.0 writer, an independent capture and a test clock provided before opening the candidate adapter. Only this temporary PostgreSQL build selects the injectable clock. Recovery one nanosecond before expiry changes no rows. At equality one attempt becomes uncertain. The ordinary adapter must refuse another claim until explicit review.
* [Restored submissions](../verify/faults/fault_submission.ts) branch a v1 backup before scheduling. A later charge loses its reply on the original. Import the partial start with and without a cancellation receipt. Even after provider lookup expires, neither a repeat nor a changed start may bind the unverified input.
* [Occupied results](../verify/faults/fault_collision.ts) use real 0.1.0 public approvals, pending and processed. A conflicting result cannot settle. Repair only a restored test copy and compare the original after reconciliation.

| Journal | Successful operations and explicit repeat or conflict checks | Injected SQL failures | Killed writers | Reopens |
| --- | ---: | ---: | ---: | ---: |
| New | 21 | 47 | 68 | 136 |
| After importing 0.1.0 | 14 | 27 | 41 | 82 |

Counts are per adapter and exclude historical preparation. The new case includes a nine-row transition with acknowledgement, ordered intents, scheduled and cancelled timers, a barrier and audit. The old case starts with a prior successful payment, cancelled timer, overdue one-shot and catch-up cron, partial barrier, dead-lettered sibling and claimed signal. The old generation-zero claim cannot acknowledge. A fresh claim can. Expected cron signals at 60 and 120 seconds are checked separately. The dead letter replays at a higher attempt, and the barrier converges once.

## Verifier agreement

[The shipping trace](../packages/stores/conformance/suites/faults/fault_agreement.blood) starts in `AwaitingApproval`. An ignored duplicate is an audited self-loop. A rejected request produces no model edge. Both consume their own claimed signal and preserve state and revision, even if a faulty machine supplies `Approved` as the returned state. A following dispatch is rejected. A real approval advances to revision 1 without commands. Dispatch from `Approved` advances to `Shipped` at revision 2 and emits `Ship` then `Notify`. The commands come from one decision on the approved input state. Their keys use the committed revision and positions 0 and 1. Emission order gives no guarantee about parallel worker completion order.

With approval disabled, the model must explore only the initial state. Enabling approval makes three states reachable. The pure run, returned transitions and three stores are checked step by step. The SQL stores are also reopened at the end to compare the journal and all audit revisions. Swapping the commands in an isolated copy left the graph check green while the pure run, Memory and file SQLite tests failed. The state graph alone cannot prove the command contract.

## Independent order catalogue

[The input table](../packages/stores/conformance/suites/faults/fault_catalogue.blood) reaches the four order states by breadth-first traversal from `Unpaid`. It does not call [the machine](../packages/stores/conformance/suites/faults/fault_order.blood) to find successors. The shortest paths to Paid, Cancelled and Shipped are Pay(10), Cancel and Pay(10) then Ship. The model enables accepted inputs only. The direct checks include ignored and rejected inputs.

The finite part covers Ship, Cancel and Refresh in every state. Pay uses nine representatives of the unsigned 64-bit amount. Zero is invalid. Values 1 and 9 are below the minimum. Values 10, 11 and 19 exercise ordinary booking. Values 20, 21 and the maximum exercise the higher-priority review guard where both thresholds match. Other amounts and syntactically malformed input bytes are outside this check. An exhaustive match covers each input variant. The assertions require four reachable states, twelve unique inputs per state, forty-eight comparisons and exhausted exploration. An interrupted comparison after 47 rows must fail.

[Negative controls](../packages/stores/conformance/tests/fault_catalogue_tests.blood) all have an empty shortest failing prefix from Unpaid. Their model searches exhaust even with the defects present.

| Mutation | Input | Expected | Actual | First difference |
| --- | --- | --- | --- | --- |
| Omitted payment | Pay(10) | Enabled and accepted to Paid | Accepted to Paid, absent from model | Missing action |
| Early shipment | Ship | Rejected with shipment forbidden | Accepted to Shipped | Command 0 Dispatch |
| Changed payload | Pay(10) | Accepted to Paid | Accepted to Paid | Command 1 Book(12) replaces Book(10) |
| Reordered commands | Pay(10) | Exit, Book(10), Enter | Book(10), Exit, Enter | Command 0 |
| Unauthorized command | Refresh | Accepted self-transition with no commands | Same state with Dispatch | Command 0 |

The thresholds, invalid input and ordered commands cover SMLang #71, #23 and #82. An injected prerequisite read or commit failure preserves the claim for subsequent successful use. Statig #70 distinguishes acceptance at the same state from an ignore and a rejection. [The interrupted order check](../verify/faults/fault_catalogue.ts) races duplicate payments for Statig #67, checks the returned revision and command keys against storage, and resumes a historical in-flight payment with an independent provider record.

## Compensation

[The order machine](../verify/faults/fault_saga.blood.in) uses `SagaTracker` and a stored rejection policy. The business events exclude storage errors. [The supervisor](../verify/faults/fault_compensation.ts) injects failures around `apply_event` and settlement and checks each forward and reversing operation against the separate provider ledger. The supervisor drives store claims and outcomes directly. The runner's final keepalive is exercised separately.

- Effect #12465 and #10200 exercise three failed attempts to save the next activity, including failures during recovery. The recorded reservation survives, one charge follows, and no reversal occurs. Replay after loss of the commit reply leaves the original intent intact.
- Effect #9843 interrupts rejection twice after a single reservation. An ambiguous release remains parked until review. Redelivery cannot produce a second release.
- Effect #10813 and SMLang #44 distinguish a declined refund from an ambiguous outcome. A definite refusal escalates with the original inspection failure, the secondary refusal and the remaining reservation. No automatic retry is permitted. After a result-write failure the operator confirms the refund from its receipt before releasing stock.
- The historical case restores a 0.1.0 saga after a refund. The recorded refund is still authoritative and only the stock release remains. Each reversal payload references its forward operation and receipt. These cover the replacement-worker portion of Effect #10787. The timer and signal cuts above cover Effect #10255.

## Business operation identity and recovery

[The synthetic gateway](../verify/faults/fault_operations.ts) implements an application contract. Before sending, it atomically inserts a permanent reservation keyed by provider scope and business operation ID, with the exact immutable payload. The reservation and decision log live outside the workflow backup. One winner may send. A repeated reservation with the same input parks the activity. A changed amount conflicts. The gateway records the journal branch, command key and reviewed attempt. The provider independently counts requests, captures and replies and deduplicates for ten logical ticks. An absent reply cannot authorize another send.

The original worker loses a charge reply and remains alive. A separate journal is restored from a SQLite backup or PostgreSQL logical dump taken before scheduling. A prior notification moves the charge from command 0 to 1. Both at tick 1 and tick 11 the gateway refuses a second send. The worker exits with the operation parked. A reviewer confirms the original capture against a provider settlement record and references it in the restored audit. A second equal-value instalment has its own ID and succeeds. Each case records two intended charges, two requests, two effects and one received reply.

Applications must persist the business ID in their immutable input and keep the reservation authority available across restore. Here the workflow ID is `batch`, branches are `old` and `new`, and the first operation is `shop/order-1-part-1`. The reservation outlives both branches. The command key, attempt and signal claim generation protect their own journal records. They cannot substitute for a business ID. A real deployment must choose a trustworthy authority, its retention and failure policy, and a verifiable provider receipt or fence. If the authority is unavailable or evidence cannot exclude a late effect, stop dispatch and reconcile. Flatline cannot infer this contract from arbitrary activity names.

## Issue evidence

[Result and child cases](../verify/faults/fault_boundaries.ts) use a separate database per scenario. The synthetic result limit is 256 UTF-8 bytes in a deployment constraint. It is not a library-wide maximum.

| Case | Checks |
| --- | --- |
| Restate #6266 | 255 and 256 bytes commit. A permanent 257-byte refusal leaves the original claim, key and provider receipt. Recovery parks exactly one uncertain activity with no second send. |
| Restate #5374 | A late writer loses to expiry. A committed writer held past timeout is read back as successful. When PostgreSQL skips a locked claim, it must have no signal and one subsequent uncontended sweep must park it. A further sweep changes nothing. |
| Restate #4462 | [The runner test](../packages/runner/tests/fault_retry_tests.blood) interleaves two commands with three retries each. Six tokens allow three retries each, three tokens allow two and one. Every dispatch reopens file SQLite and checks both counters. The shared budget stays live in the test process. Each early stop records `BudgetEmpty`. |
| Temporal #3296 | Receipt first and completion first both wait for the second input. Repeated reports before and after acknowledgement leave one child count and one final command. |
| Temporal #3258 | A child remains uncertain through parent restart. A late provider effect cannot settle an expired claim. A receipt permits explicit success reconciliation before the parent continues. |
| Temporal #10639 and XState #5892 | The parent is offline during completion. The child writer dies after commit. After two reopens the pending notification advances the parent exactly once without relaunching the charge. |
| Azure #1947 | Race two identical child submissions. Require one creation and one deduplication. Reject changed input, parent, batch, an unregistered reporter on a registered batch, and a registered child reporting elsewhere. Verify unchanged rows and subsequent convergence. |
| Effect #10124 and #10787 | [Named inspection](../packages/stores/conformance/suites/protocol/membership.blood) persists success, rejection or cancellation before parent delivery. Duplicate and foreign reports race the real one. The same worker and a replacement observe one completion. An expired claim cannot authorize the parent. Two reopens after the final decision preserve the correct closure. |
| Effect #10861, #10862 and #10838 | A named wait refuses self-dependencies, nested cycles, a second parent and missing members. Starting a child after a premature wait fails allows a fresh valid registration. An unrelated registered child cannot substitute for inspection. |
| Late provider | [The runner fixture](../packages/runner/tests/fault_provider_tests.blood) pauses after the last successful keepalive. It exercises a late receipt, lost reply and explicit attempt fence. Only a fence permits the tested negative reconciliation and retry under the original key. |

## Snapshot ledger

The following identifiers are Blood evaluation IDs. The focused Blood verdicts were uncached. SQLite used a file and PostgreSQL ran 16.16.

- Immutable command check on `e4263ab79309ca29beb8f083f2a0066f40f7aee585d1fb5d7a306755b8b5a3f5` passed all three store examples and three key checks. Removing only the payload comparison in `1fa8911e59590606b89abe8aa0f85c8369b30d01911b59ffd43a9ae2b00be777` failed all three store examples at `verify_immutable_dispatch`.
- Before normalization all five verifier agreement cases failed. Afterward `ee1b02c0004031ad20784491c0a4ad5c2946153f447b29214f32ec8c927e4d80` passed 4/4 and `5117e6c35ba8cf85eadd1a82cc543993e77d972e42aba774589f214f4a8f968d` passed PostgreSQL 1/1. The swapped-command mutant `288903a74c1ec3a76c2a254f0bf2bb25f16b44bcb43d73c6add59a120d975d20` failed three of four checks.
- The late provider check passed 1/1 on `e10a80946abb08185117fa4fd3b8ed5868d5e44434a29f8e8f7ba9668d09f8f6`. The retry check passed 1/1 on `897e009e8058ada68cdb37963e30f6afedae1103053b40fecbf6ee12fba99ef9`.
- On both adapters `e44bdb68cd053e7c804bf18b42125556dc7a07e1d832c46beb379b3386f64431` incorrectly accepted changed input and changed batch as ordinary child duplicates. The full conflict case subsequently passed both adapters on `960e4cf1f84b2589d5a9e1d3f5f3e2287f3968f7c99b2d9f1ef707b532c449de`.
- Candidate writer `ef8de15b17b569df4327db08c98e80a3fd4afc6f9349c42fcda214d50127d319` with legacy writer `9195e7d4c60a82911d3e9afe686975322b495b9ac7f55b1ff466c93e18c7a763` passed the new and opt-in historical matrix, both restore scenarios and eight result, timeout and child ordering scenarios per database. The child conflict test is separate.
- Candidate writer `3a8cb6b5a2d2faac003d6ca6d2d78d72c13dcc8b9ff11b6c55a1467c34984da6` with 0.1.0 writer `19e00a1d45e7782a07d6e4ced60f0e00d938498c1a5aaf1fb1ca36655a134101` passed all five saga cases on both databases.
- Independent catalogue `f7d96b3e09563d5684cb9cf2267a21281fbd54362baa894cc7a493e3d1c09819` passed 5/5 and PostgreSQL `e0a45bfe584478c9e96a8e062bd9389490fed22e6a5a299b2870d7eb1bee98b4` passed 1/1 before extraction of the order machine for the historical writer.
- After extraction the same evaluation ID `6e0ed8ffca16aa0377d0ab20576974b2f9f578c1bc1e028e42436a509f9ee103` passed 5/5 plus 1/1 on PostgreSQL. Candidate writer `2cbc52dfdc6331d220dafea24a9bf66b295ccd5088c250a280962bf66faa7758` and 0.1.0 writer `048b9f3eb01914e94245644434e5efaf4a5feb9ba21ab86da8bcd6307007c327` passed the interrupted order, historical order, historical saga and legacy batch matrix on both databases after explicit event and activity bindings were added.
- Named inspection on `e7131a5c9d90eac28a37c11f11917124d1eb2e7eedf7aab8a48d5abf64320b54` passed 2/2 on Memory and file SQLite. PostgreSQL `08fbf3133accceda1368c4f82f7427f8eb2fecda1c0eab9a826656b514f6a6fb` passed 1/1.
