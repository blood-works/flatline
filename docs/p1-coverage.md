# Worker and store evidence

Flatline 0.1.1 · Blood 0.0.28 · 1 January 2027

The [roadmap](core-reliability.md#execution-checklist) records decisions. The [P1 tickets](core-tickets/p1.md) give each counterexample. This page records what each local fixture actually exercises. All service and store calls use synthetic data.

## P1 verification on 1 January 2027

[Local verification record](core-reliability.md#p1-follow-up-verification--1-january-2027) · [Uncached results and test selections](../verify/evidence/p1-d455580e41f0.json)

The three review findings are fixed. The local decision covers lifetime retention and the sequential trials below. Concurrent load can still exhaust the SQLite write timeout or delay PostgreSQL beyond the drain limit.

## Worker progress

| Cases | Fixture | Observation |
| --- | --- | --- |
| C071, C074, C084 | [AlternatingDriver](../packages/runner/tests/follow_up_tests.blood) | An injected commit failure publishes no timer or audit change. A waiting input gets the next turn. Each subsequent one-message pump commits one revision and one later wake. A second queue completes during the cycle. Over 64 turns a peer renews halfway through its lease each time. One unconsumed wake remains visible. This measures a one-item budget with controlled time. A blocked application callback can still overrun wall time. |
| C076 | [Fatal poll](../packages/runner/tests/runtime_e2e_tests.blood) | A configuration error leaves the shutdown signal alone. An injected claim failure cancels that signal, returns the first store error in under one simulated second despite minute-long maintenance intervals and leaves no work. |
| C077, C088 | [Single worker](../packages/runner/tests/backoff_tests.blood) | The worker releases a one-hour backoff, respects pause and finishes a new job at the same simulated instant on resume. One tick early the retry cannot run. At the deadline it exhausts the shared budget. A filtered dead-letter page plus the matching workflow audit show the original command, second attempt, configured dead-letter action and BudgetEmpty after each of two file SQLite restarts. |
| C079 | [Bounded signal polling](../packages/stores/conformance/suites/protocol/signal_progress.blood) | A malformed application payload at the head of a one-message global poll used to prevent healthy delivery after restart on both databases. Selection now uses the earlier of the eligible candidates, comparing creation for pending messages and the prior lease deadline for redelivery. The batch still returns in creation order. Scoped polls retain creation order. For public enqueue the store assigns its clock when creation time is zero. Four successive default-time arrivals yield to the expired delivery and then complete. Retries preserve the original time. Explicit nonzero times remain caller-controlled. Check the original ID, generation, raw bytes and lack of new audit or intent on the unhandled run. Physical database corruption remains a store error. |
| C085 | [Repeated suspension](../packages/runner/tests/suspension_tests.blood) | Each of 64 unsupported deliveries releases a single handler slot and closes its SQLite handle. On delivery 65 the driver acknowledges once. A final reopen finds no delivery. The counter measures handler slots. It is separate from process memory sampling below. |
| C092 | [Delayed callback](../packages/stores/conformance/suites/faults/fault_progress.blood) and [shutdown](../packages/runner/tests/fault_shutdown_tests.blood) | Expiry parks the abandoned attempt. Explicit review excludes a late effect before the second claim. A delayed first-attempt failure after the second success cannot change the result, its audit or the undelivered acknowledgement. Separate shutdown tests cover committed claims and ambiguous outcomes. |

[Runner diagnostics](../packages/runner/maintenance.blood) expose the first failure per sweep in `SignalPumpResult.first_failure`. On graceful shutdown `Stats.first_signal_failure` gives the first observed failure across sweeps. Each includes workflow ID, signal ID, claim generation and category. The counters include subsequent failures. Neither the payload nor driver error text is copied into the diagnostic. The [runner regression](../packages/runner/tests/driver_receipt_tests.blood) checks that the healthy peer finishes and the failed message keeps its original bytes through redelivery.

## Restart and latency

C097 covers simultaneous restart. FL-27 uses the same workload for store comparisons.

Run from the checkout root with `PGPASSWORD` supplied for a disposable local PostgreSQL 16 cluster. The harness creates randomly named databases. The interrupted schedule disconnects the worker connections in that test database only.

```sh
BLOOD_NO_VERDICT_CACHE=1 bun verify/operations/operations.ts --size 128 --pg-port "$PGPORT" > restart.jsonl
bun verify/verdicts/check-restart.ts restart.jsonl
```

[Recorded results and SQL plans](../verify/evidence/restart-128.jsonl) include all eight schedules, build hash and predeclared limits. The [supervisor](../verify/operations/operations.ts) launches one [native worker](../verify/operations/operations.blood.in) per process. All workers open their stores and wait for a start signal. The interrupted run loses all eight workers after open and before polling. PostgreSQL connections are explicitly terminated. SQLite loses its processes. The supervisor checks that the restart input is unchanged.

Each run starts from 128 workflows, 128 due timers, 128 input signals including malformed `input-0`, 32 abandoned leases and 96 overdue retries split 80 to 16. Workers alternate queues and bound a turn to two recoveries, two timers, one claim, one review page and eight deliveries. Every retry must finish on attempt two with one heartbeat checkpoint. Each abandoned attempt must remain at attempt one in UnknownOutcome. The independent SQL check expects 128 fired timers, 383 processed signals and exactly one malformed leased input. A further idle restart must preserve the logical snapshot.

The host was an Apple M5 Pro with 18 logical CPUs and 48 GiB RAM running macOS 26.5.1. SQLite used the pinned bsqlite 0.1.0. PostgreSQL 16.16 ran in local Colima through a loopback forward. Compiler activity overlapped these runs. The predeclared failure limits were 30 seconds for start, 45 for drain, 15 for first progress on either queue, 128 MiB of sampled aggregate worker RSS per worker and one application connection per worker. The observer connection is excluded. Sampling can miss short peaks. First completion uses elapsed time inside the worker after release. Drain includes process exit and observer polling.


| Store | Workers | Drain ms | Completed/s | First busy ms | First minor ms | Worker MiB | PG sessions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sqlite | 1 | 1474.97 | 65.09 | 9.36 | 16.33 | 11.8 | 0 |
| pg | 1 | 3642.41 | 26.36 | 20.74 | 62.26 | 3.6 | 1 |
| sqlite | 8 | 1526.87 | 62.87 | 7.4 | 25.07 | 77.7 | 0 |
| pg | 8 | 1207.36 | 79.51 | 52.7 | 178.93 | 28.8 | 8 |
| sqlite | 32 | 795.05 | 120.75 | 7.84 | 15.54 | 254.3 | 0 |
| pg | 32 | 493.61 | 194.49 | 93.16 | 232.28 | 114.8 | 32 |
| sqlite after loss | 8 | 1150.84 | 83.42 | 8.76 | 16.76 | 74.1 | 0 |
| pg after loss | 8 | 958.6 | 100.15 | 32.96 | 98.61 | 28.7 | 8 |

### Restart failures under concurrent load

On 1 January 2027 two new runs on Flatline 0.1.1 and Blood 0.0.28 stopped early while other verification jobs ran on the host. The [failure record](../verify/evidence/restart-contention-2027-01-01.json) keeps the attempts separate from the earlier table. Source `d455580e41f0c5` produced benchmark worker `89e7a2c1db7b91`. At 128 workflows an eight-worker SQLite process exited with only `StoreError`. At 256 workflows a single PostgreSQL 16.16 worker missed the 45-second drain deadline. That deadline failed again on a second disposable server. Four focused SQLite repeats on the original worker passed. The first SQLite error cannot be identified retrospectively.

Three instrumented runs at 256 workflows and 32 SQLite workers returned `Error.Busy` during settlement, signal acknowledgement and expired lease recovery respectively. The [worker](../verify/operations/operations.blood.in) now reports the worker, turn and operation on failure. The supervisor reports the schedule and, on timeout, the phase and per-worker line counts. No lease, retry or timeout behaviour changed. With the final worker `c3f992cf505578`, 128 workflows at eight workers drained in 3,686.76 ms on SQLite and 2,613.00 ms on PostgreSQL. Both passed full state and idle restart checks.

Run `BLOOD_NO_VERDICT_CACHE=1 bun verify/operations/test-restart-contention.ts` to hold an independent SQLite writer after worker startup. The [control](../verify/operations/test-restart-contention.ts) failed on the original reporter. The revised process identified a busy database during recovery, left the entire journal unchanged and exited unsuccessfully as required. A new worker settled six overdue retries and parked the two abandoned attempts as `UnknownOutcome`. The next reopen changed nothing. Frozen check and lint passed. The generated worker had no matching Blood test selection, so this regression runs the native binary directly in CI.

### Sequential rerun on the reviewed engine

The diagnostic worker `c3f992cf505578` ran after the original worker finished. All eight [128-workflow](../verify/evidence/restart-diagnostic-128.jsonl) and eight [256-workflow](../verify/evidence/restart-diagnostic-256.jsonl) schedules passed. The slowest drain was 11.87 seconds on one PostgreSQL worker. The 32-worker SQLite run at 256 workflows drained in 2.09 seconds. Both reports rejected missing schedules, stalled queues and truncated samples in the checker controls. All timings exclude compilation and initial backlog preparation.

With the main database checks complete, worker `89e7a2c1db7b91` passed both matrices using the original limits. The reports include SQL plans and separate active and idle latency distributions. The last completion on the slowest schedule was within the 45-second drain limit. Maximum time to first progress across both queues was 214.05 ms. These measurements use the original reporter. The newer diagnostic worker has a different hash.

| Workflows | Schedules | Maximum SQLite drain | Maximum PostgreSQL drain | Completed retries per schedule | Parked per schedule |
| --- | ---: | ---: | ---: | ---: | ---: |
| [128](../verify/evidence/p1-d455580e41f0-restart-128.jsonl) | 8 | 3,368.30 ms | 6,197.24 ms | 96 | 32 |
| [256](../verify/evidence/p1-d455580e41f0-restart-256.jsonl) | 8 | 2,484.76 ms | 10,688.90 ms | 192 | 64 |

Separate instrumented SQLite runs reproduced busy errors in 7 of 20 trials under load. Three traced failures occurred during recovery, intent update and signal acknowledgement. The original failed run did not identify the operation. This result gives no guarantee of progress under competing writers.

### Controlled pressure comparison

On 1 January 2027 the [pressure harness](../verify/operations/restart-pressure.ts) ran 15 fresh journals on the same host. The worker binary matched the archived diagnostic runs byte for byte (`c3f992cf505578` evaluated source, Flatline 0.1.1 with Blood 0.0.28). The [measurements](../verify/evidence/restart-pressure-2027-01-01.jsonl) give drain time in milliseconds, both queues' first completions, sampled memory, worker connections and p99 operation timings. Each row below used a new journal for each column, in the order shown.

| Store | Workers | Workflows | Before | One-second lock | Two CPU tasks | Separate writer | After |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SQLite | 8 | 128 | 954.62 | 1,788.59 | 896.63 | 1,099.96 | 1,185.59 |
| PostgreSQL 16.16 | 1 | 256 | 8,869.91 | 11,624.60 | 13,439.47 | 9,114.90 | 8,085.94 |
| SQLite | 32 | 256 | 2,510.80 | 3,612.54 | 2,639.10 | 2,328.44 | 2,252.45 |

Workers opened their stores before each intervention. The lock case used SQLite `BEGIN IMMEDIATE` or PostgreSQL `ACCESS EXCLUSIVE` on the intent table. First progress on the minority queue moved from 14–72 ms in the initial controls to 1,024–1,082 ms under lock. PostgreSQL recorded 22 worker samples waiting on a lock in that case and zero in the other four. Its WAL samples count observations of `WALSync` or `WALWrite`, not milliseconds spent waiting. SQLite exposes no equivalent samples here.

The CPU tasks each ran a separate host process. The extra writer committed every 10 ms plus transaction time, using a separate SQLite file on the same volume or a separate PostgreSQL table. It made 57, 681 and 111 commits respectively in table order. The PostgreSQL connection count excludes the observer and the fixture writer by PID. Every schedule passed the original limits, audit, timer, signal and attempt checks. A second restart preserved all parked attempts.

Run `BLOOD_NO_VERDICT_CACHE=1 bun verify/operations/restart-pressure.ts --pg-port "$PGPORT"` with `PGPASSWORD` for a disposable local PostgreSQL 16 server. The recorded server used Colima, synchronous commits, fsync and WAL I/O timing. The [saved evidence checks](../verify/verdicts/qualification.test.ts) reject missing and duplicate schedules, failed drains and absent pressure controls. These are single observations. Neither an isolated one-second lock nor these bounded loads reproduced the original failures. They establish no safe concurrency ceiling.

### Combined pressure comparison

Append `--combined` to the pressure command to start the two CPU tasks and extra writer before taking the one-second lock. The [three additional schedules](../verify/evidence/restart-combined-2027-01-01.jsonl) used the same binary, deadlines and workload sizes. Each passed the full journal and second restart checks.

| Store and workers | Drain ms | First minority completion ms | Separate commits |
| --- | ---: | ---: | ---: |
| SQLite, 8 | 2,269.71 | 1,020.78 | 123 |
| PostgreSQL 16.16, 1 | 14,133.60 | 1,156.33 | 1,034 |
| SQLite, 32 | 3,350.35 | 1,024.02 | 171 |

PostgreSQL recorded 22 lock observations and 21 WAL observations among 312 worker samples. No sample duration is inferred. The fixture excluded its two auxiliary PostgreSQL connections by PID and checked for leaks after both closed. The five-second SQLite refusal control remains mandatory. These trials establish behaviour at one measured load point. They do not recreate the host workload during the original failed attempts or establish a production limit.

### Active latency

Each cell gives p50 / p95 / p99 milliseconds by nearest rank. Claim includes empty polls. Heartbeat persists progress and an audit entry. Review reads up to eight unresolved attempts. Separate idle distributions and counts are in the JSONL, including 64 checkpoints on a single isolated lease. These are observed timings with no throughput target.

| Store | Workers | Claim | Heartbeat | Review |
| --- | ---: | ---: | ---: | ---: |
| sqlite | 1 | 0.348 / 0.791 / 3.179 | 0.480 / 3.070 / 196.544 | 0.060 / 0.151 / 0.280 |
| pg | 1 | 2.077 / 3.925 / 4.881 | 2.897 / 4.440 / 6.623 | 1.481 / 2.930 / 4.009 |
| sqlite | 8 | 0.469 / 0.879 / 2.374 | 0.603 / 1.096 / 107.463 | 0.101 / 0.189 / 0.304 |
| pg | 8 | 4.512 / 15.498 / 28.556 | 6.001 / 20.389 / 36.650 | 3.126 / 24.851 / 34.436 |
| sqlite | 32 | 0.106 / 0.677 / 0.816 | 0.467 / 1.478 / 300.382 | 0.056 / 0.144 / 0.202 |
| pg | 32 | 7.939 / 15.751 / 19.741 | 10.774 / 23.643 / 26.568 | 5.993 / 9.050 / 11.185 |
| sqlite after loss | 8 | 0.379 / 2.832 / 198.988 | 0.505 / 1.800 / 104.002 | 0.069 / 0.166 / 0.260 |
| pg after loss | 8 | 4.776 / 7.680 / 9.585 | 5.864 / 26.318 / 27.305 | 3.286 / 5.447 / 6.998 |

### Interpretation and limits

SQLite used a secondary index range for the claim and equality probes for the heartbeat lookup and review. Its update reported a constant-row plan, so use the separate lookup to identify the read path. PostgreSQL used both index and sequential scans in these small fixtures. The report includes EXPLAIN estimates for the adapter statements with representative literals. The bsqlite plans come from executing those statements on a detached backup using the pinned engine.

The 32-worker SQLite run finished promptly but its slowest heartbeat took over 300 ms. On the interrupted eight-worker run the 99th percentile claim took nearly 199 ms. SQLite serialises writers. The initial 64-job trial and the two 128-job runs did not rank worker counts consistently. Competing builds, the small sample, process startup, VM networking and lock waits all limit comparison. Repeat on an idle host before drawing capacity conclusions. The pre-poll disconnect exercise does not measure a network partition during an external effect.

The [result checker](../verify/verdicts/check-restart.ts) rejects a missing schedule, a stalled minor queue, mismatched claim and review counts, and impossible active or idle sample totals. Each worker alternates queues, starting with the busy queue, and finishes with two empty turns. It checks saved summaries. The supervisor verifies the underlying SQL rows while each private database is still available.

## Retention and restoration

The supported policy keeps workflow IDs, cancellation decisions, deduplication keys, processed inputs, receipts and audit entries for the entire lifetime of the journal and its restorable copies. There is no supported expiry, deletion or reuse operation. Treat an older backup as a possible live reference. Isolate the old writers and reconcile external work before activation. A dispatch deadline or provider deduplication timeout never releases a key. Retention has no finite retry cutoff within this policy. Each distinct ID can grow the journal. Size storage accordingly. Physical collection, concurrent deletion and restoring after discarding a required receipt are outside this result.

Run the [restore test](../verify/operations/test-journal-health.ts) on disposable stores. The [queue report](../verify/operations/journal-health.ts) requires schema 2. Use an observation time and completion cutoff in UTC nanoseconds. SQLite returns decoded ages. The PostgreSQL option prints a read-only transaction with the raw biased timestamp columns. The Bun adapter decodes these and computes ages. A read failure, unknown status or more than 1,024 queue groups blocks the decoded report.

```sh
BLOOD_NO_VERDICT_CACHE=1 bun verify/operations/test-journal-health.ts --pg-port "$PGPORT"
bun verify/operations/journal-health.ts --sqlite "$COPY" --at-ns "$OBSERVED" --cutoff-ns "$CUTOFF"
bun verify/operations/journal-health.ts --postgres-sql --at-ns "$OBSERVED" --cutoff-ns "$CUTOFF"
```

| Cases | Fixture | Observation |
| --- | --- | --- |
| C078 | [Restored queue report](../verify/evidence/retention-2027-01-01.jsonl) | Compare queue totals, pending age, expired leases, recoveries, reviews and oldest uncertain age against a separate row count. Only succeeded or failed work updated strictly before the cutoff is old. Check one tick each side and equality. Reversing scheduled order on a detached copy leaves the report unchanged. Advancing observation by one year preserves all parked attempts. |
| C086 | [Retained parent and child](../packages/stores/conformance/suites/protocol/retention.blood) | A worker with the original inspection result retries after both IDs refuse replacement. The duplicate returns the original barrier. No new parent wake, audit change or reopened parent follows. |
| C087, C089 | [Reference scan](../verify/operations/test-journal-health.ts) | Inspect 8 and 64 workflows eight at a time, each with a timer, signal and intent. An interruption after the first page reports incomplete. Hiding the timer table after eight reads on each 64-workflow database makes the second page fail. Restore the table and restart from the beginning. With audit unavailable, queue inspection fails. Protect every reference. This measures read-only client enumeration, including subprocess overhead. It gives no deletion rate or database memory bound. |
| C090 | [Repeated delivery](../verify/operations/operations.blood.in) | Send the same processed ID 128 times after restoring the database. The complete logical snapshot stays equal, including signal count. This bounds growth from repeated deliveries of an existing ID only. |
| C091 | [Withdrawal](../packages/stores/conformance/suites/protocol/retention.blood) and [older backup](../verify/faults/fault_submission.ts) | A claimed input blocks withdrawal until the same transaction acknowledges it. A separate withdrawal cancels the timer. Check the recorded decision at one second and resubmit at ten seconds minus one tick, exactly ten seconds, one tick later and a day later. Equal input returns the original decision and changed input fails across all four durable reopens. The older writer case retains a separate capture after a lost reply and refuses another send. A separate cancelled workflow is backed up after its signal acknowledgement. After restore, two processes in sequence submit equal then conflicting input and repeat the original signal. Both leave the full journal unchanged. A possibly dispatched charge still requires review. |

Scratch writer `286c9898de22ae` passed all four schedules. The scan found 24 and 192 references. SQLite took 1.94 and 7.72 ms. PostgreSQL took 77.91 and 455.08 ms. Peak harness allocations during the historical run were at most 335,851 bytes under the 8 MiB limit. Each scan had a 10-second limit. The restored signal totals of 25 and 193 include the extra cancelled control.

## Model evidence

The [verification regressions](../packages/state/verification_tests.blood) exercise the pure runner and Blood's verifier. The route diagram shows event names and destinations only. The replay tests separately compare ordered commands.

| Cases | Fixture | Observation |
| --- | --- | --- |
| C072, C075, C082 | Explicit routing | Direct and backup both reach Local with distinct commands. State-only reconstruction refuses an ambiguous choice. Forward reaches Remote. Finish uses the local rule once when present and otherwise the enclosing rule. Replay checks both command sequences. This is explicit application composition. |
| C073, C081 | Interrupted exploration | A complete four-state graph generates five edges. Both Finish edges disappear at depth one and the renderer labels the graph `NOT A PROOF`. A growing counter reports MaxStates at both four and eight states. |
| C080, C083 | Failed campaign | Seed 31, model `unconfirmed-v1`, eight trials of up to four steps. A two-step invariant failure replays through Finish. A single step cannot confirm it. A fresh exploration of `confirmed-v2` is required. No checkpoint resume is offered. The test exercises a model failure and bounded search. A process crash cannot supply a passing verdict to the release checker. |
