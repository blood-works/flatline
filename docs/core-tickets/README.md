# Flatline core implementation tickets

[Progress and sign-off history](progress.md) · [Independent recovery checks](upgrade-probes/follow-up.md)

Flatline 0.1.1 development · Blood 0.0.28 · Prepared 31 December 2026

Use the [core reliability plan](../core-reliability.md) for status, ordering and acceptance decisions. This pack turns its 43 checklist items into work assignments. The [developer register](../workflow-engine-issues.md) explains each upstream report. A ticket describes what to exercise. Only a recorded result establishes Flatline behaviour.

## Pick up next

1. [FL-32](p2.md#fl-32) · Obtain independent application histories and run the [first-divergence comparison](../p2-coverage.md#fl-32--first-divergence). Preserve inputs and clocks for each failure.
2. [FL-33](p2.md#fl-33) and [FL-34](p2.md#fl-34) · The [local trial kit](../../verify/trial-kit/README.md) passed a [clean installation rehearsal](../p2-coverage.md#clean-installation-rehearsal). Human trials need a tagged kit and two independent authors. Run the [combined ledger check](trial-review.md) and retain the independent review and clean-install reruns.
3. Keep the [hosted trial](p3.md) and [release](release.md) deferred. The [local calibration](../p2-coverage.md) defines the limits of the measurements.

The [P1 evidence](../p1-coverage.md) records the supported retention policy, workload and verification limits. The [P0 local inventory](../../verify/evidence/p0-2027-01-01.json) records the earlier snapshot. Keep [the checklist](../core-reliability.md#execution-checklist) and [progress history](progress.md) aligned. Run the full integrated checks on later changes before merge.

## Ticket index

| Ticket | Stage | Work | Responsible role | Upstream cases |
| --- | --- | --- | --- | --- |
| [FL-01](p0.md#fl-01) | P0.1 | Command identity | Workflow and stores | — |
| [FL-02](p0.md#fl-02) | P0.1 | Atomic start | Workflow and stores | 3 |
| [FL-03](p0.md#fl-03) | P0.2 | Lease authority | Runner and stores | — |
| [FL-04](p0.md#fl-04) | P0.3 | Signal identity | Workflow and stores | 1 |
| [FL-05](p0.md#fl-05) | P0.3 | Acknowledgement authority | Runner and stores | 2 |
| [FL-06](p0.md#fl-06) | P0.3 | Close and handover | Workflow and runner | 4 |
| [FL-07](p0.md#fl-07) | P0.3 | One durable winner | Runner and workflow | 8 |
| [FL-08](p0.md#fl-08) | P0.4 | Operator decisions | Workflow and operator API | 5 |
| [FL-09](p0.md#fl-09) | P0.4 | Business operation identity | Workflow and review | — |
| [FL-10](p0.md#fl-10) | P0.5 | Independent event coverage | State and verification | 2 |
| [FL-11](p0.md#fl-11) | P0.5 | Runtime invariants | State, workflow and runner | — |
| [FL-12](p0.md#fl-12) | P0.5 | Transition agreement | State and verification | 3 |
| [FL-13](p0.md#fl-13) | P0.5 | Required child membership | Workflow and stores | 9 |
| [FL-14](p0.md#fl-14) | P0.5 | Compensation authority | Patterns and workflow | 4 |
| [FL-15](p0.md#fl-15) | P0.5 | Atomic writes and common rules | Store integration | 3 |
| [FL-16](p0.md#fl-16) | P0.5 | Late effects and attempts | Runner and workflow | 8 |
| [FL-17](p0.md#fl-17) | P0.6 | Definition compatibility | Workflow and runner | 5 |
| [FL-18](p0.md#fl-18) | P0.6 | Database protocol | Store and release | 4 |
| [FL-19](p0.md#fl-19) | P0.6 | Persisted semantics | Workflow and release | 11 |
| [FL-20](p0.md#fl-20) | P0.6 | Historical journals | Store and release | 2 |
| [FL-21](p0.md#fl-21) | P0 | Required release selections | Release and integration | — |
| [FL-22](p0.md#fl-22) | P0 | Traceability review | Independent reviewer | — |
| [FL-23](p1.md#fl-23) | P1 | Worker progress | Runner | 9 |
| [FL-24](p1.md#fl-24) | P1 | Restart backlog | Runner and stores | 1 |
| [FL-25](p1.md#fl-25) | P1 | Retention and identity | Store and operator | 5 |
| [FL-26](p1.md#fl-26) | P1 | Cancelled submissions | Workflow and stores | 1 |
| [FL-27](p1.md#fl-27) | P1 | Store performance | Store maintainers | — |
| [FL-28](p1.md#fl-28) | P1 | Operational evidence | Verification and operations | 7 |
| [FL-29](p2.md#fl-29) | P2 | Capacity and endurance | Reliability reviewer | — |
| [FL-30](p2.md#fl-30) | P2 | Model scope | State and verification | — |
| [FL-31](p2.md#fl-31) | P2 | Independent accounting | Simulation and reviewer | — |
| [FL-32](p2.md#fl-32) | P2 | Long-history comparison | Release and reviewer | — |
| [FL-33](p2.md#fl-33) | P2 | Independent integrations | Two independent application authors | — |
| [FL-34](p2.md#fl-34) | P2 | Independent reconciliation | Independent reviewer | — |
| [FL-35](p3.md#fl-35) | P3 | Cluster baseline | Runner and database owners | — |
| [FL-36](p3.md#fl-36) | P3 | Scaling | Runner and operations | — |
| [FL-37](p3.md#fl-37) | P3 | Ownership and failover | PostgreSQL and runner | 2 |
| [FL-38](p3.md#fl-38) | P3 | Mixed releases | Release and operations | 1 |
| [FL-39](p3.md#fl-39) | P3 | Protocol activation | Database and release | — |
| [FL-40](p3.md#fl-40) | P3 | Independent cluster review | Independent reviewer | — |
| [FL-41](release.md#fl-41) | Release | Candidate checks | Release | — |
| [FL-42](release.md#fl-42) | Release | Upgrade verdict | Release and reviewer | — |
| [FL-43](release.md#fl-43) | Release | Readiness decision | Release and independent reviewer | — |

## Traceability

C001–C095 correspond to the 95 rows in the [regression matrix](../core-reliability.md#regression-cases-from-other-workflow-engines) at the review date. C096–C100 include the five [earlier closed examples](../workflow-engine-issues.md#closed-reports-and-published-contracts) discussed separately in the plan. This explains why the P0 ticket file contains 74 cases, P1 contains 23 and P3 contains three. The plan’s matrix alone counts 70, 22 and three respectively. Keep IDs stable when the plan changes. Identify upstream issues by repository and number together.

The two local priorities are FL-10 and FL-11. They have no upstream issue number of their own. U01–U12 identify [historical writer scenarios](p0.md#upgrade-fixtures). R01–R07 identify [cluster rehearsals](p3.md#cluster-exercises). P2 reuses those traces and the independent ledger.

## Evidence rules

- Start with a minimal deterministic counterexample and a valid control. Record the event sequence, clock, attempts, claims, which transaction committed, the exact point of interruption and the expected observations. A correctly refused unsupported operation is a useful result.
- Use a focused test first. For each change to persistence, run the same contract on Memory where applicable, file-backed SQLite and isolated live PostgreSQL 16. Reopen durable stores twice for recovery or upgrade scenarios. Include the instrumented store when touching the protocol.
- Compare state, revision, disposition, audit, signal ownership, command order, operation identity, timers, barriers and provider receipts wherever applicable. Use synthetic providers only. Keep an uncertain effect in `UnknownOutcome` until explicit reconciliation.
- Keep failures, successful controls and refusals distinct. For each listed case name the assertion that would catch a regression. If one fixture covers several cases, demonstrate that removing the relevant check breaks the corresponding assertion.
- Batch related changes for integrated verification. Keep [every release check](../core-reliability.md#every-release) mandatory. Only count matching, uncached runs of the intended source. No checklist item closes from a file name or an upstream issue status.

### Handoff record

Record the following in the owning workstream’s evidence or a linked test report. Keep ticket and case IDs with the test so another engineer can repeat the result.

| Field | Required information |
| --- | --- |
| Identity | Ticket and case, source and evaluated hashes, Flatline, Blood, store version, mode and seed |
| Observation | Minimal input, first divergence, expected and observed state, command and receipt, failure classification |
| Reproduction | File and test name, command, dependencies, synthetic data, cut point and reopen sequence |
| Repair boundary | Owner, relevant function, atomicity and compatibility constraints, deliberately broken control |
| Verification | Per-backend results, independent ledger, release job, omissions, skips, cache hits and refusals |
| Disposition | Proposed, reproduced, observed safe within stated bounds, unsupported, awaiting evidence or closed by reviewer |
