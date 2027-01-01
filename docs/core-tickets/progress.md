# Core roadmap progress

[Sign-off checklist](../core-reliability.md#execution-checklist) · [P0 tests and gaps](../p0-coverage.md) · [Ticket index](README.md#ticket-index) · [Issue register](../workflow-engine-issues.md)

**P0 closed locally on 1 January 2027.** The [original results](../../verify/evidence/p0-2027-01-01.json) cover isolated migration. The [follow-up review](../core-reliability.md#p0-follow-up) and [uncached rerun](../../verify/evidence/p0-b7cc645b264a.json) confirm both fixes on Flatline 0.1.1 with Blood 0.0.28. [P1 closed locally](../p1-coverage.md) for bounded sequential runs and lifetime retention. [Restart under competing load](../p1-coverage.md#restart-failures-under-concurrent-load) remains unresolved. [P2 local evidence](../p2-coverage.md) covers three of six tickets. See the [combined test inventory](../../verify/evidence/qualification-2027-01-01.json) for the uncached results. Independent histories and review remain open. The same implementation thread now maintains both records. The independent observations below remain dated separately. Apply the [closure checks](../core-reliability.md#closing-a-workstream) before signing off a ticket.

<!-- summary -->
| Stage | Signed off | Remaining tickets | Register cases |
| --- | ---: | --- | ---: |
| [P0](p0.md) | 22/22 | — | 74 |
| [P1](p1.md) | 6/6 | — | 23 |
| [P2](p2.md) | 3/6 | [32](p2.md#fl-32), [33](p2.md#fl-33), [34](p2.md#fl-34) | 0 |
| [P3](p3.md) | 0/6 | [35](p3.md#fl-35), [36](p3.md#fl-36), [37](p3.md#fl-37), [38](p3.md#fl-38), [39](p3.md#fl-39), [40](p3.md#fl-40) | 3 |
| [Release](release.md) | 0/3 | [41](release.md#fl-41), [42](release.md#fl-42), [43](release.md#fl-43) | 0 |
<!-- end summary -->

## P2 and P3 work log

1 January 2027 · Flatline 0.1.1 and Blood 0.0.28

All nine tickets remain open. Each evidence link below leads to the original observations and instructions for resuming work. The table records the individual trials. Only a full review can change the sign-off totals.

- [x] Confirmed all nine persistent goals and checked the final turn and blocker report for each thread.
- [x] Consolidated nine worktrees based on `95d973b` in local commit `11bc60a`. All 51 ticket files matched the originals by SHA-256. The commit also preserves both coordinator documents.
- [x] Archived the nine idle threads and verified their entries in the archive. The nine detached worktrees are no longer present. All 51 ticket files on `main` still match the pre-archive hashes.

| Ticket | Latest finding | Next check |
| --- | --- | --- |
| [FL-32](p2.md#fl-32) · [Evidence](work/FL-32.md) · History | **Blocked after offline checks.** 8 comparisons detected all 128 injected differences. All 24 retained captures matched their originals and replayed offline. | Obtain independently authored fulfilment and publication histories. All existing captures came from maintainers. |
| [FL-33](p2.md#fl-33) · [Evidence](work/FL-33.md) · Integrations | **Blocked after offline checks.** Verified all 100 archived files. Two clean installations passed 28/28 uncached native executions. The inventory rejected 14 unusable evidence cases. | Requires an authorised tagged kit and two independent engineers’ applications, setup logs and recovery records. |
| [FL-34](p2.md#fl-34) · [Evidence](work/FL-34.md) · Reconciliation | **Blocked after offline checks.** 19 harness tests and 2 native Blood tests passed, including 42 new negative cases. | Requires the authorised tagged kit, both authors’ records and an independent reviewer. |
| [FL-35](p3.md#fl-35) · [Evidence](work/FL-35.md) · Baseline | **Blocked after offline checks.** 29 invalid cases were rejected. A 960 ms drain and two reopens preserved 48 completions, 16 parked attempts and 64 timers. | Requires independent baseline review, P2 completion and infrastructure approval. |
| [FL-36](p3.md#fl-36) · [Evidence](work/FL-36.md) · Scaling | **Blocked after offline checks.** The revised scale-in verifier passed 16/16. Five hashes matched and the stalled trace failed at tick 35. | Resume after P2, independent baseline review and explicit infrastructure approval. |
| [FL-37](p3.md#fl-37) · [Evidence](work/FL-37.md) · Failover | **Blocked after offline checks.** Ten fresh scenarios passed and 76 corruptions were rejected. Raw evidence replayed after extraction. | Requires P2, an approved trial and real isolation, promotion and rollback observations. |
| [FL-38](p3.md#fl-38) · [Evidence](work/FL-38.md) · Mixed releases | **Blocked after offline checks.** Fixed the missing-backup check. 7 Blood tests, 5 SQLite scenarios and 4 mutation controls passed. | Requires P2, trial approval and observation of actual mixed releases. |
| [FL-39](p3.md#fl-39) · [Evidence](work/FL-39.md) · Activation | **Blocked after offline checks.** Fixed 3 version and timeline checks. 8 offline tests and all 4 file hashes passed. A 0.1.0 writer can still change a shared v2 journal. | Require P2 completion and approval before promotion testing. Preserve offline isolation. |
| [FL-40](p3.md#fl-40) · [Evidence](work/FL-40.md) · Cluster review | **Blocked after offline checks.** 20/20 tests passed. All 16 deliberate faults were detected and source hashes matched. | Requires approved P3 trials, raw reports and independent reproduction for each claim. |

P2 still requires genuinely independent application captures, a tagged kit where required and independent review. P3 work is limited to offline preparation until the earlier gates pass and infrastructure is authorised. A successful synthetic exercise cannot close a hosted trial.

### Combined verification on 1 January 2027

The [integrated results](../../verify/evidence/integration-11bc60a.json) cover isolated copies of `11bc60a` with Flatline 0.1.1 and Blood 0.0.28. The frozen source was `b05ad3c6ffc72a`. Selections overlap. All Blood test verdicts below were uncached.

- [x] Passed 186 offline core, 38 PostgreSQL core and 6 telemetry tests. The workspace passed 1,881 tests in each development mode, 1,859 offline underflow checks and 40 PostgreSQL 16.16 tests in each of development and release mode.
- [x] Ran all 22 seeded VM tests across 100 seeds each. The selector excluded 1,899 non-seeded tests. The explicit VM state selection passed 15/15. The combined simulation drained 323 workflows over five seeds with zero duplicate executions or violations.
- [x] Rechecked all nine local ticket exercises. Eight history comparisons detected 128 injected differences. Two clean installations agreed on 28 executions in total. Failover replay covered ten scenarios and rejected 76 corruptions. The activation control reproduced the obsolete writer hazard.
- [x] Verified 122 named upgrade results from 0.1.0, both writers and all eight historical comparisons. Passed 84 release fault scenarios across file SQLite and disposable PostgreSQL 16.16. Keep old workers isolated and require explicit review of `UnknownOutcome`.
- [x] Passed eight restart schedules at each of 128 and 256 workflows, in sequence. Both stores ran 1, 8 and 32 workers plus an interrupted 8-worker restart. Earlier failures under competing load remain open.
- [x] Verified the workspace, checklist, traceability, workflow syntax, frozen check, both lints, binaries, WASM ABI, portal, handbook, database catalogue and disposable CLI installations.

**Failures retained.** One native run timed out in SQLite memory conformance after 30 seconds. The focused test and full rerun passed with unchanged deadlines. The automatic CLI update test saw macOS `EINVAL` reading `current/sequence`. Three clean reruns passed. Neither cause is established. The inventory also records the sandboxed build failure and a history log rejected after linker warnings entered the data stream. Both checks passed on repeat.

## Restart follow-up on 1 January 2027

Flatline 0.1.1 with Blood 0.0.28 · [Build and failures](../p1-coverage.md#restart-failures-under-concurrent-load). The counts above refer to the signed builds.

- [x] Preserve the two incomplete runs and distinguish each focused rerun from a complete comparison.
- [x] Reproduce SQLite writer contention. Verify refusal, unchanged journal, recovery and a second restart with both abandoned attempts still parked.
- [x] Run eight workers against 128 workflows on both stores with the revised diagnostic worker.
- [x] Verify the [128 and 256 workflow schedules](../p1-coverage.md#sequential-rerun-on-the-reviewed-engine) in sequence with the original deadlines on worker `89e7a2c1db7b91`. The [P1 results](../../verify/evidence/p1-d455580e41f0.json) retain the failed attempts separately.
- [x] Repeat all 16 schedules on diagnostic worker `c3f992cf505578` and validate the [128](../../verify/evidence/restart-diagnostic-128.jsonl) and [256](../../verify/evidence/restart-diagnostic-256.jsonl) workflow reports.
- [x] Run [15 controlled comparisons](../p1-coverage.md#controlled-pressure-comparison) with separate lock, CPU and write loads. All passed with the same diagnostic binary and deadlines.
- [x] Repeat those three schedules under [combined pressure](../p1-coverage.md#combined-pressure-comparison) with the same binary and deadlines. All passed.
- [ ] The original [refusals and deadlines](../../verify/evidence/restart-contention-2027-01-01.json) remain unexplained. Require a reproducible workload and repeated runs before adopting a capacity limit.

## Sign-off history

Append a row for each closure or reopening. Record the date, ticket, decision, source, versions, scope and evidence. Keep earlier decisions when later tests change the result. Run `bun scripts/check-roadmap.ts --write` to refresh the summary from the plan. Run without flags to check the summary, decisions and case assignments. Run `bun test scripts/check-roadmap.test.ts` to check that missing and misassigned entries are caught.

| Date | Ticket | Decision | Evidence |
| --- | --- | --- | --- |
| 2026-12-31 | FL-01 | Closed locally | [Immutable dispatch](../core-reliability.md#p01--preserve-original-inputs-and-commands--closed-locally) on Flatline 0.1.1 and Blood 0.0.28. Original command preserved across stores. Removing the payload check at `1fa8911e595906` failed all three. Atomic creation remains separate. |
| 2026-12-31 | FL-03 | Closed locally | [Lease verification](../core-reliability.md#p02-verification-on-31-december-2026) on Flatline 0.1.1 and Blood 0.0.28 at `e4263ab79309ca`. Includes both databases, guarded runs, upgrade tests and seven deliberate faults. |
| 2026-12-31 | FL-02 | Closed locally | [Atomic starts and retries](../core-reliability.md#local-integration-log--31-december-2026) on Flatline 0.1.1 and Blood 0.0.28. A real completed order, collisions, a lost response and historical starts passed on both stores. Core at `7a272b792bd57b` passed 167 offline and 33 live. Native workspace at `595691503b6b9c` passed 1,861 offline and 35 live, uncached. |
| 2026-12-31 | FL-04 | Closed locally | Reserved IDs, duplicate content and rollback verified. Changed payment results park. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-05 | Closed locally | Expired claims and earlier generations cannot acknowledge, even under reused worker names. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-06 | Closed locally | Unsupported inputs remain recoverable. Closure drains or refuses. Reuse and handover are unsupported. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-07 | Closed locally | Six orders, five wait windows and two active outcomes per store. Wrong-wait and elapsed-clock mutations failed. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-08 | Closed locally | Reviewed attempts, atomic rollback and competing decisions passed. The operator API returned 1,001 rows in two pages. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-09 | Closed locally | Restore at ticks 1 and 11 preserved operation identity through the independent registry. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-10 | Closed locally | Four states and twelve inputs checked. Five individual changes detected. Amount domain sampled. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-11 | Closed locally | Invalid initial and restored shipment refused. The invariant mutation failed. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-12 | Closed locally | Ignored and rejected state, same-state acceptance and command order checked independently. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-13 | Closed locally | Named membership and closure required. Count-only barriers keep their separate contract. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-14 | Closed locally | Five compensation cases per store. Substituting the reservation receipt for the payment failed on both. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-15 | Closed locally | 47 current and 27 historical write interruptions per store. Committed reply loss and double reopen checked. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-16 | Closed locally | Ambiguous sends remained parked. The synthetic receiver counted one accepted payment per generation scenario. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-17 | Closed locally | Approval versions, unavailable handlers and stale migrations covered. Definition mismatch removal failed across stores. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-18 | Closed locally | Offline upgrade only. Old pools can still write if allowed access. Both stores rejected the active-protocol mutation. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2026-12-31 | FL-19 | Closed locally | Historical application bindings, schedules and retry limits verified. Substitution of worker defaults failed. [Local evidence](../core-reliability.md#local-integration-log--31-december-2026) · Flatline 0.1.1, Blood 0.0.28, `1fbc21be7962de`. |
| 2027-01-01 | FL-20 | Closed locally | Historical upgrades passed 61 named results and 42 fault scenarios per store. Reviewed U01–U12 for the isolated 0.1.0 upgrade. The shared legacy writer remains unsafe. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `54013e1d194986`. |
| 2027-01-01 | FL-21 | Closed locally | Matching source passed all required local core, workspace, guarded and explicit VM selections. Hosted CI remains due before merge. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `54013e1d194986`. |
| 2027-01-01 | FL-22 | Closed locally | Trace checks linked 74 P0 cases and 12 upgrades. Removing a mapping or just the shared C006 assertion failed. Local automated review only. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `54013e1d194986`. |
| 2027-01-01 | FL-23 | Closed locally | Bounded worker progress, late callbacks, shutdown and backoff passed. Overdue signal redelivery yielded to existing work. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `85768934f5fd21`. |
| 2027-01-01 | FL-24 | Closed locally | Both queues progressed in eight bounded restart trials. A missing schedule and a deliberately stalled queue failed validation. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `023e35f25b0dea`. |
| 2027-01-01 | FL-25 | Closed locally | Retained IDs, receipts, lease recoveries and ages survived four backup restores on writer `286c9898de22ae`. Physical deletion is unsupported. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6ecd6d3213dad0`. |
| 2027-01-01 | FL-26 | Closed locally | Queued and delayed withdrawals retained their decisions. Both adapters refused key replacement after restore. A possibly dispatched charge stays subject to review. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6ecd6d3213dad0`. |
| 2027-01-01 | FL-27 | Closed locally | Compared both stores at 1, 8 and 32 workers on `023e35f25b0dea`. Plans and latency tails are workload-specific. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6ecd6d3213dad0`. |
| 2027-01-01 | FL-28 | Closed locally | All 23 operational cases are indexed. The 15 state VM cases and seven paired mutation checks passed. Search limits and action paths are explicit. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6ecd6d3213dad0`. |
| 2027-01-01 | FL-29 | Closed locally | Bounded soaks and paired simulation replays passed. The 256-workflow trials measured both stores. Large targets remain provisional. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6d5885f76b9fca`. |
| 2027-01-01 | FL-30 | Closed locally | A shared queue model covered 42 states. An overlapping review was legal. Early retry, stale success and a claim during pause failed. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6d5885f76b9fca`. |
| 2027-01-01 | FL-31 | Closed locally | The stalled queue was detected at tick four. Four durable order histories matched the single-capture ledger through review. [Local evidence](../core-reliability.md#local-integration-log--1-january-2027) · Flatline 0.1.1, Blood 0.0.28, `6d5885f76b9fca`. |

## Local follow-up on 1 January 2027

- **FL-32 remains open.** [Both writers](../p2-coverage.md#same-backup-on-two-writers) agreed at ten decisions after restoring a common backup on each store. The new record corrects the reported clock and detects seven changes per adapter. Independent application histories are still required.
- **FL-33 and FL-34 remain open.** [Provider and review checks](../../verify/trial-kit/README.md) passed locally, including refusals for extra requests and premature review. The journal exports are constructed. Human trials and reconciliation are outstanding.

- **FL-33 installation check.** Three matching offline archives and two clean local installs passed the [public API rehearsal](../p2-coverage.md#clean-installation-rehearsal) on file SQLite and PostgreSQL 16.16. The first preview failure and correction are recorded. The two installs used the same test author and dependency cache.

- **FL-32 and FL-34 evidence check.** A [combined review](trial-review.md) now catches matching histories that omit provider effects. The [local tests](../p2-coverage.md#matching-the-histories-to-the-provider) use synthetic histories and leave both sign-offs open.

## Independent checks on 31 December 2026

Flatline 0.1.1 development with Blood 0.0.28. All observations below use file SQLite and disposable PostgreSQL 16.16. See the [fixture instructions and source hashes](upgrade-probes/follow-up.md). The boxes in this section track individual observations only.

- [x] **FL-04 · U05 and U10** Reproduce a shipment against a different queued receipt and verify the repair. Both stores now park changed and missing results once with no shipment. The original result ships once. [Before](../../verify/upgrade-probes/receipt-98b312.jsonl) · [After](../../verify/upgrade-probes/receipt-e14f6c.jsonl)
- [x] **FL-04 · U10** Check the demo's exact result comparison. Both stores parked the same payment ID with different whitespace in the nested result. [Scope and control](upgrade-probes/follow-up.md#fl-04--payment-notification-after-upgrade)
- [x] **FL-07 · C004 and C006** Deliver the duplicate payment wake and losing timeout with fulfilment in flight. Both stores retained the winning revision and one attempt. Settlement and worker loss produced the expected distinct outcomes. [Four observations](../../verify/upgrade-probes/active-wake.jsonl)
- [x] **FL-19 and FL-20 · U03 and U10** Resume a never-claimed charge. Both controls completed on attempt one. Four inconsistent inputs per store remained unbound at attempt zero with one review record. [Ten observations](../../verify/upgrade-probes/pending-98b312.jsonl)
- [x] **FL-19 · U01 and U10** Reopen a parked charge alongside a healthy order. Eight inconsistent histories per store remained unbound with a single review record. Every uncertain charge stayed parked on attempt one. [Eighteen observations](../../verify/upgrade-probes/order-98b312.jsonl)
- [x] **FL-20 · U03 and C053** Stop the historical executor before the synthetic send. Both stores retained attempt one for review after expiry. Explicit confirmation allowed attempt two and one shipment. [Two observations with controls](../../verify/upgrade-probes/pre-send.jsonl)
- [x] **FL-20 · U03** Resume a paused worker after expiry. Verify a late receipt and a retired sender separately. [Returning worker checks](upgrade-probes/follow-up.md#returning-workers-and-late-receipts)
- [x] **FL-07 · C005 and C007** The implementation team recorded five wait schedules per store, including process loss after the snapshot write and before the audit. The replacement consumed the cancellation once. [Integrated checks](../core-reliability.md#local-integration-log--31-december-2026)
- [x] **FL-07 · C010** The resumed runner fired just the overdue timer while elapsed time was frozen. Switching to elapsed time broke the first poll. [Runner evidence](../core-reliability.md#local-integration-log--31-december-2026)

## Historical order follow-up on 31 December 2026

- [x] **FL-19 · C054** Two orders shared a reservation on a changed historical copy. After the repair only the owner shipped against it. [Before](../../verify/upgrade-probes/reservations-e14f6c.jsonl) · [After](../../verify/upgrade-probes/reservations-7dac0e.jsonl)
- [x] **FL-09 and FL-19 · U10** Reproduce two successful synthetic payment instructions for one order. Verify neither can dispatch after the repair. Missing, moved, mismatched and future commands also received one diagnostic each. [Before](../../verify/upgrade-probes/commands-e14f6c.jsonl) · [After](../../verify/upgrade-probes/commands-7dac0e.jsonl)
- [x] **FL-20 · U11** Preserve the unreadable snapshot and unsupported version on isolated orders across two reopens. Other orders still completed. [Observations](../../verify/upgrade-probes/reservations-7dac0e.jsonl)
- [x] **FL-19 · U10** The paid order with a copied receipt stayed unbound and the legitimate operator review shipped once on both databases. [Before](../../verify/upgrade-probes/shipping-c0207b.jsonl) · [After](../../verify/upgrade-probes/shipping-282be9.jsonl)
- [x] **FL-04, FL-09, FL-19 and FL-20** Repeat all four historical order fixtures on one isolated revision. [Matching candidate evidence](upgrade-probes/follow-up.md#same-build-verification)

## Journal activation on 31 December 2026

- [x] **FL-18 and FL-20 · C098 and U11** At `282be957cbdefe` all 15 client interruptions on each store preserved the historical orders and the parked payment. Recovery finished the bindings once. Two further opens left the journal unchanged. [First run](../../verify/upgrade-probes/migration-282be9.jsonl) · [All 30 repeated at `826b5727604227`](../../verify/upgrade-probes/migration-826b57.jsonl) · [Scope and replay](upgrade-probes/follow-up.md#journal-activation-and-concurrent-review)
- [x] **FL-19 and FL-20 · U11** Reproduce and repair duplicate review records on concurrent import. The resumed importer wrote a second diagnostic on both stores at `282be957cbdefe`. At `826b5727604227` each of the six runs kept exactly one record, an unbound order and charge attempt zero through two further opens. [Before](../../verify/upgrade-probes/bind-race-282be9.jsonl) · [After](../../verify/upgrade-probes/bind-race-826b57.jsonl)

## Integrated evidence on 31 December 2026

The [implementation log](../core-reliability.md#local-integration-log--31-december-2026) records these separate selections on Flatline 0.1.1 and Blood 0.0.28. They overlap and use different sources. None changes the sign-off table on its own.

- [x] **FL-04 and FL-07** The historical fault matrix passed 72/72 with `2620f6456286e0` and the historical writer `5791c2a1b1f751`. This includes the occupied public approval both before and after processing.
- [x] **FL-05** At `ada4ebb99341f0` both adapters passed 4/4 after holding a lock beyond lease expiry. Substituting the earlier clock reading broke the check on each store.
- [x] **FL-06** At `1fbc21be7962de` receipt and repeated-owner tests passed 5/5 offline and 2/2 live. Only the new definition could claim the message. A duplicate did not revive it.
- [x] **FL-08** At `d964940475f760` the operator API returned 1,001 parked charges in two pages and agreed with direct reads. This checks seeded data, pagination and persistence through two opens.
- [x] **FL-16 · C030 and C034** At `22399dbeb47e96` a late timeout left the replacement lease intact and only one of two workers obtained the due retry. The selection passed 5/5 offline and 2/2 live.

## Returning workers on 31 December 2026

- [x] **FL-18 · C096** Confirm the need for offline isolation. A running 0.1.0 process resumed the queue on a shared v2 journal. A separate restored journal remained unchanged on both stores. [Four controls](../../verify/upgrade-probes/old-pool-826b57.jsonl)
- [x] **FL-16 and FL-20 · U03 and U12** The paused old sender emitted a request after lease recovery. An accepted receipt settled attempt one. Only an explicit negative review after rejection and shutdown permitted attempt two. One payment was accepted in each measured run. [Clean candidate](../../verify/upgrade-probes/late-sender-826b57.jsonl) · [Separate request counts](../../verify/upgrade-probes/late-receiver-842977.jsonl)
- [ ] **FL-16, FL-18 and FL-20** Verify isolation beyond the synthetic receiver. The legacy writer ignores new protocol markers. This test does not make shared upgrades safe or cover a changed operation key across historical versions.
