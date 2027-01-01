# Local reliability qualification

Flatline 0.1.1 · Blood 0.0.28 · 1 January 2027

The [checklist](core-reliability.md#execution-checklist) records sign-off. The [combined test inventory](../verify/evidence/qualification-2027-01-01.json) includes source hashes, engine counts, excluded work and the forced VM refusal. Evidence here is limited to synthetic workloads. No threshold for production or comparison with other engines follows from these measurements.

## FL-29 · Load and replay

The [eight 256-workflow trials](../verify/evidence/restart-256.jsonl) used the [P1 supervisor and host](p1-coverage.md#restart-and-latency), Apple M5 Pro, 18 logical CPUs, 48 GiB, macOS 26.5.1, pinned bsqlite 0.1.0 and local PostgreSQL 16.16 in Colima. Scratch writer `286c9898de22ae` ran 256 due timers, 64 abandoned claims, 192 retries and 256 waiting inputs including one malformed message in each schedule. The supervisor checked every attempt, audit, output, timer and message, then restarted idle workers. Unknown attempts stayed parked. The busy and minor queues completed 160 and 32 retries respectively. Worker RSS was sampled at start and during execution. Database and supervisor memory are excluded.

| Store | Workers | Drain ms | First minor ms | Completed/s | Ready / peak worker KiB | p99.9 claim / heartbeat / review ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| sqlite | 1 | 2645.53 | 25.7 | 72.58 | 6688 / 18240 | 199.99 / 45.86 / 0.49 |
| pg | 1 | 33615.39 | 364.55 | 5.71 | 3376 / 3680 | 121.20 / 69.21 / 63.60 |
| sqlite | 8 | 4356.52 | 27.28 | 44.07 | 53392 / 87248 | 1211.71 / 257.13 / 4.93 |
| pg | 8 | 3561.56 | 206.7 | 53.91 | 27120 / 29488 | 136.14 / 55.77 / 64.59 |
| sqlite | 32 | 3038.91 | 80.55 | 63.18 | 212272 / 330096 | 1270.73 / 2235.09 / 5.65 |
| pg | 32 | 5291.78 | 940.52 | 36.28 | 108464 / 117504 | 169.47 / 248.47 / 133.81 |
| sqlite after loss | 8 | 5620.01 | 168.76 | 34.16 | 53312 / 86064 | 2886.17 / 73.90 / 3.66 |
| pg after loss | 8 | 6438.41 | 530.38 | 29.82 | 27056 / 29424 | 151.95 / 161.13 / 72.16 |

The JSONL contains p50, p95, p99 and p99.9 by nearest rank. At these sample counts p99.9 is often the maximum. All runs met the predeclared 30-second startup, 15-second first progress, 45-second drain and 128 MiB per worker aggregate limits. SQLite heartbeat latency reached 2.24 seconds with 32 workers. The serial PostgreSQL run took 33.62 seconds to drain. Compiler work overlapped the trials. Neither observed maximum is a steady-state ceiling. Longer isolated measurements are needed before sizing leases or adopting service targets.

The [follow-up calibration](p1-coverage.md#controlled-pressure-comparison) separately exercised a one-second lock, two CPU tasks and competing durable writes. All 15 comparisons passed, including the controls. The [combined pressure runs](p1-coverage.md#combined-pressure-comparison) passed 3/3 on the same worker. The earlier SQLite busy refusals and PostgreSQL deadline miss under mixed load remain outside this result.

### Simulation

The [paired runs](../verify/evidence/simfs-calibration.jsonl) used native simulator source `6ecd6d3213dad0`. Repeating each profile gave byte-identical JSON including per-seed results. All seeds drained with zero reported violations or duplicate executions. Counts below refer to one pass. Worker failures and disk crashes were simulated. The 100-seed run reconciled 2,621 uncertain outcomes explicitly.

| Profile | Seeds | Ticks per seed | Workflows | Transitions | Worker crashes | Disk crashes | Seconds first / repeat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Steady | 0–9 | 120 | 623 | 2,145 | 84 | 40 | 4.153 / 3.327 |
| Chaos | 0–9 | 120 | 671 | 2,341 | 411 | 50 | 3.331 / 3.811 |
| Combined | 0–9 | 240 | 653 | 2,238 | 242 | 70 | 5.406 / 7.485 |
| Combined | 0–99 | 120 | 6,624 | 22,971 | 2,621 | 400 | 63.278 / 67.381 |

Use a new temporary directory and a disposable PostgreSQL 16 cluster with PGPORT and PGPASSWORD set. The [calibration checker](../verify/verdicts/check-calibration.ts) saves per-seed output in the chosen directory. The saved summary check compares counts and digests only.

```sh
set -eu
export BLOOD_NO_VERDICT_CACHE=1
out=$(mktemp -d)
blood --frozen build flatline.sim.main -o "$out/sim"
bun verify/verdicts/check-calibration.ts --binary "$out/sim" --artifacts "$out/results" > "$out/sim.jsonl"
bun verify/operations/operations.ts --size 256 --pg-port "$PGPORT" > "$out/load.jsonl"
bun verify/verdicts/check-restart.ts "$out/load.jsonl"
```

These are short calibration runs. The proposed 72 hours, 10 million historical workflows, 128 workers, 100,000 seeds and 10,000 process kills remain unqualified. No throughput or endurance gate has been adopted.

## FL-30 · Concurrent histories

The [bounded pair model](../packages/stores/conformance/tests/history_tests.blood) uses two commands on one queue, three clients and a single linearisation key. The first command permits review and one further claim. The second permits one claim. Exhaustion covers 42 reachable combinations including queue pause. There is no fairness assumption or eventual completion claim. A separate history check uses the recorded synthetic invocation and return ticks in the test. A retry spanning review is legal. Returning at tick 19 before review starts at 20 fails even with an identical final state. A successful claim entirely during pause and an old completion accepted after reclaim are independently refused. These are finite generated calls. They do not establish linearizability for arbitrary storage operations.

## FL-31 · Stalled queue

The smallest [Memory replay](../packages/sim-core/tests/progress_tests.blood) uses seed 31 and one index request each for busy, minor and review. At tick 1 busy has a receipt, minor is pending at attempt zero and review has an external success with a lost reply. At tick 3 this is still permitted. At tick 4 minor alone misses its deadline. The external ledger shows two executions against three expected. Catching up at tick 5 restores agreement while review remains parked at attempt 1. An injected duplicate then fails the check again. The deadline uses logical ticks. The release selection requires the native test.

The [store comparison](../verify/trials/check-history.ts) also runs the same order against both databases on a candidate journal and an upgraded 0.1.0 journal. A ledger outside the workflow store records one request and one capture of 10, receipt 42 and no returned reply. The [three checkpoints](../verify/evidence/history-27.jsonl) each have two pending commands at attempt zero. The booking remains uncertain at attempt one through recovery. Only explicit review records one success at the original attempt. These store cases exercise the lost-reply accounting. The deliberate stall is a separate Memory case.

## FL-32 · First divergence

The first [comparison](../verify/trials/check-history.ts) used historical commit `4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4` and candidate fixture `10893342a4e95d22e3c8fdf53580947a041c86f6d782dd5b3eb29a398b427fa9`. The disposable writers have SHA-256 digests `d2f0c387647cfd6bd98accdb8d3bafa3ea4f90431402b4b5741e6013c7533085` and `6c74d4d375dbdfa2b972fd64875f51b2eead8b8aab4ca1c3aa7ad64e504bc996` respectively. The first candidate used the same store implementation as the combined source. The demo entry point is replaced only inside the disposable builds.

Both databases produced the same projected 27-step history. The [later run](#same-backup-on-two-writers) corrects the clock annotations and adds a seventh change. Each step is checked against the independent batch expectation after two reopens. [Recorded divergences](../verify/evidence/history-27.jsonl) include the decision index starting at zero, input, fixture clock, earlier receipts and both field values. Clock values are synthetic input times. Physical lease timestamps, server clocks and new schema columns are excluded from the cross-store equality check.

| Input | Index | Change on a detached trace |
| --- | ---: | --- |
| advance | 4 | Reverse two commands or change one amount from 12 to 1200 in separate copies |
| partial | 9 | Change the outcome recorded for the charge child |
| dead | 11 | Replace dead-letter disposition with pending work at retry exhaustion |
| ack | 16 | Leave the recheck signal pending |
| catchup | 18 | Advance cron to the fourth interval instead of the third |

The checker rejected each changed decision while the final record remained identical. The first run changed six detached traces per adapter. Neither engine was modified. The actual workload comes from the repository. Long histories from independent applications are outstanding.

### Same backup on two writers

The [second run](../verify/evidence/history-fork.jsonl) used Flatline 0.1.0 and 0.1.1, Blood 0.0.28, file SQLite and disposable PostgreSQL 16.16. The [run inventory](../verify/evidence/qualification-fork-2027-01-01.json) identifies both rebuilt writers. Their binaries matched the first run. The compiler evaluated a later candidate source snapshot. A subsequent edit to the signal progress test in the shared checkout is outside this run.

**Correction to the first report.** The earlier exporter labelled most inputs as tick 1. The historical writer supplied 5 for child reports and 0 for the second signal. Scheduling specifies a deadline without a current tick. Import and migration also have no supplied logical tick. These three inputs now report null. For the earlier six counterexamples, only the partial child report at index 9 changes its displayed time. The original file remains available. The corrected comparison also detects state 2 in place of 1 after payment at index 8, even though the final state agrees. Both adapters detected all seven changes.

The [fork test](../verify/trials/fork-history.ts) takes one backup per store after consuming approval and before dispatch. It continues the original with 0.1.0 and migrates the isolated copy with 0.1.1. At ten decisions, from timer catch-up through dead-letter shipment and barrier completion, it stops each process after the store returns and before the caller receives a reply. It reopens twice, checks a separate transition table and compares the two histories. Each branch has its own synthetic ledger with one request for 12, one capture and one reply with receipt 42. Shipment ends in the dead-letter queue. A separate set of four lost-reply runs leaves booking attempt 1 in `UnknownOutcome` through recovery. Only explicit review records success.

The comparison checks the migration audit, revision offset, default policy and membership fields, SQLite Boolean encoding, one-hour leases and receipt times before comparing common fields. The physical clocks can differ. The historical writer uses supplied time 1 and the candidate uses the store clock. The [CI check](../verify/verdicts/history-verdict.ts) requires both builds and all eight results. It compares the logical results to the saved run and validates each lease interval separately. Review any change to the baseline against the original journals.

```sh
set -eo pipefail
result=$(mktemp)
BLOOD_NO_VERDICT_CACHE=1 bun verify/trials/check-history.ts --pg-port "$PGPORT" | tee "$result"
bun verify/verdicts/history-verdict.ts < "$result"
```

The [streaming comparison](../verify/trials/trial-history.ts) checks an independent expectation against both writers. The older comparison could equate a JSON Boolean with the integer 1 and report truncation ahead of an earlier command change. [Seven tests](../verify/trials/trial-history.test.ts) include both counterexamples, a constructed 4,096-decision timer history and an extra provider effect with an unchanged terminal record. These are synthetic checks. FL-32 still needs the two independent application histories on both adapters.

## FL-33 and FL-34 · Independent use

The [local kit](../verify/trial-kit/README.md) records fulfilment and publication in a separate synthetic provider. It requires the matching primary receipt for shipment or notification. The [review tool](../verify/trial-kit/review.ts) compares a frozen plan, pre-review and final ledgers, ten journal checkpoints per operation, refused reviews and downstream receipts. It rejects a repeated request even when the provider returns the original receipt.

Five local tests passed with real provider processes and constructed journal exports. One negative control exposed an unexpected approval at the duplicate-delivery checkpoint. The checker now rejects review fields outside the three operator checkpoints. All 19 altered exports were refused. A passing report still requires a human reviewer. The tagged kit, independent applications, original operator records, separate reconciliation and clean reruns remain outstanding.

### Clean installation rehearsal

On 1 January 2027 the [offline builder](../verify/trials/build-trial-kit.ts) produced three byte-identical local archives. Each contained 99 files plus a checksum manifest. The [inventory](../verify/evidence/trial-kit-2027-01-01.json) records the digest, compiler, lockfiles, consumer source and uncached counts. The verifier rejected a replaced lockfile, manifest or provider and an extra ledger file in separate copies. These checks establish local reproducibility with a shared dependency cache. They do not authenticate a release.

The [installation test](../verify/trials/test-trial-kit.ts) extracts two builds into separate directories. The first rehearsal failed at preview because the harness generated an invalid list of test capabilities. The corrected harness reads the fields directly from the [trial instructions](../verify/trial-kit/README.md#offline-setup). Both previews left the application unchanged. Both actual installations matched their previews. Both handbook tests passed on each installation. The resulting application lockfiles matched each other and the kit lockfile.

The [public API test](../verify/trials/trial_consumer.blood.in) stays outside the archive. Each installation passed one native test on file SQLite and one on disposable PostgreSQL 16.16. Both used Flatline 0.1.1 with Blood 0.0.28. Each test starts a synthetic record, marks a lost reply and reopens the database twice. Duplicate submission, attempted reclaim, stale confirmation and an unsupported negative review leave the command and audit intact. Explicit confirmation records receipt 42 on attempt 1. Two more reopens verify one decision and two notifications, one parked and one successful.

Run the following with a disposable local PostgreSQL 16 server, its port in `PGPORT` and its test password in `PGPASSWORD`.

```sh
BLOOD_NO_VERDICT_CACHE=1 bun verify/trials/test-trial-kit.ts --pg-port "$PGPORT"
```

The PostgreSQL CI job now requires this check. Altering the two initial standalone consumer reports separately produced 18 negative controls. The checker rejected all of them, including a cached verdict, an empty selection and a change of engine on each store. The local run used the same maintainer fixture twice. It neither contacts an external provider nor implements either independent application. The separate provider tests use constructed exports. Use the [trial record](../verify/trial-kit/trial-record.md) to retain actual author, operator and reviewer observations. FL-32 through FL-34 remain open.

### Matching the histories to the provider

The history comparison previously accepted three agreeing traces that recorded no effects. Separately, the journal check accepted two operations with four provider effects. Neither tool compared the two records. The [reviewer command](../verify/trials/review-trials.ts) now joins the [eight trial cases](core-tickets/trial-review.md) to both writers' provider exports. It checks each primary and downstream request against the command key, value, attempt, review and receipt. It also checks clean runs without requiring a review of an unambiguous success.

On 1 January 2027, `bun test verify/trials/review-trials.test.ts` passed [three tests](../verify/trials/review-trials.test.ts) in an isolated copy. Real local provider processes recorded two effects on each of 16 separate ledgers in the complete control. Application histories, store labels, operator records and build identities were constructed. The first checker missed a wrong command and wrong attempt. The corrected version rejected all 15 changes shared by the three histories, 16 ledger changes and five missing, mismatched or divergent capture cases. One timer change first appeared at decision 1 of the publication lost-reply trace despite an identical terminal record.

The reviewer command runs in the source checkout. The previously measured kit archive is unchanged. The CI fixture does not launch either application or a PostgreSQL server. FL-32 through FL-34 still require independently captured histories, source and operator evidence, clean repeats and an independent human decision.
