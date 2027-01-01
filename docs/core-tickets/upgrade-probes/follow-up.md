# Independent recovery checks

31 December 2026 · Flatline 0.1.1 development on Blood 0.0.28 · file SQLite and PostgreSQL 16.16

[Progress](../progress.md) · [Original observations](README.md) · [Build identities and source hashes](../../../verify/upgrade-probes/follow-up.json)

## FL-04 · Payment notification after upgrade

A 0.1.0 order completed a synthetic charge. A temporary trigger held back its delivery. With the writer stopped, the fixture changed only the pending message on a disposable journal. The committed charge still contained `pay-receipt`. Each row below had the same result on both stores at upgrade and two further opens.

| Queued result | [Before · 98b3124b6a3e85](../../../verify/upgrade-probes/receipt-98b312.jsonl) | [After · e14f6cac27e4b2](../../../verify/upgrade-probes/receipt-e14f6c.jsonl) |
| --- | --- | --- |
| Original payment | One shipment using the stored receipt | One shipment using the stored receipt |
| Different payment | One shipment using the wrong receipt | No shipment, one parked signal audit |
| Missing payment | Still in flight during the short observation | No shipment, one parked signal audit |
| Same payment, different whitespace in the nested JSON | Unmeasured | No shipment, one parked signal audit |

The first three rows exercise the repair. The fourth records the demo's exact result rule. The outer intent decodes, but a change to the embedded output string requires review even when the decoded payment ID matches. This was measured first and then made mandatory in [verification mode](../../../verify/upgrade-probes/receipt.ts). The stricter assertion was checked against the saved observations. A short observation of an in-flight signal cannot establish a permanent stall.

## FL-19 and FL-20 · Historical payments

The [never-claimed run](../../../verify/upgrade-probes/pending-98b312.jsonl) and [parked run](../../../verify/upgrade-probes/order-98b312.jsonl) used candidate `98b3124b6a3e85`. The intact pending order completed with attempt one. Each of four inconsistent pending inputs per store stayed at attempt zero, definition zero, with one diagnostic. All eight inconsistent parked histories per store retained the original uncertain attempt with one diagnostic while their healthy neighbours remained bound. Checks included the upgrade and two reopens. These are synthetic histories on isolated copies.

The [pre-send run](../../../verify/upgrade-probes/pre-send.jsonl) used the same candidate. A [test-only historical executor](../../../verify/upgrade-probes/pre-send.patch) stops after claim, before writing the synthetic send marker. In a separate positive control, releasing the input gate produced exactly one marker. Killing the gated writer produced none. The [replay](../../../verify/upgrade-probes/pre_send.ts) observed a live lease, then one recovery at or after expiry. Attempt one stayed in `UnknownOutcome` through two reopens. Each rejected an incorrect attempt and a review that left a late effect possible. With the writer stopped, an explicit negative review released attempt two on the original key. One shipment survived two further opens. This test counts original writer markers and candidate journal effects. It cannot establish exclusion of a returning writer or count external provider invocations.

## FL-07 · Late events during fulfilment

The [active-wake fixture](../../../verify/upgrade-probes/active_wake.ts) used the existing fault writer `4937a561f43d37`. This is a separate build of the same initial store sources. A payment and timeout were both claimed for wait one. Payment won. While the fulfilment claim was active, the duplicate payment changed no rows. The timeout could not win, received one ignored disposition and left the original command and workflow intact. The [four schedules](../../../verify/upgrade-probes/active-wake.jsonl) cover settlement and worker loss on both stores. Each retained attempt one and exactly one pending outcome notice. Settlement succeeded and worker loss parked the attempt after expiry. Neither allowed a second claim. This checks store operations in separate processes, with no real provider call or full runner loop.

## Replay

Use the [historical build instructions](../../core-reliability.md#reproduce-the-two-upgrade-paths) to extract a clean 0.1.0 tree into `$out/old` and build `$out/old-demo`. Apply only the patch below to that clean tree. Run from the corresponding isolated candidate checkout with a disposable PostgreSQL 16 server on loopback, `PGPORT` and `PGPASSWORD`. The fault writer builds inside a temporary workspace.

```sh
set -eu
export BLOOD_NO_VERDICT_CACHE=1
fixtures=verify/upgrade-probes
patch_file="$PWD/$fixtures/pre-send.patch"
(cd "$out/old" && git apply -p1 - < "$patch_file" && blood --frozen build flatline.example.demo.main -o "$out/pre-demo")
blood --frozen build flatline.example.demo.main -o "$out/demo"
bun "$fixtures/pre_send.ts" "$out/pre-demo" "$out/demo" --pg-port "$PGPORT"
bun "$fixtures/active_wake.ts" --pg-port "$PGPORT"
for name in pending order receipt
do
    bun "$fixtures/$name.ts" "$out/old-demo" "$out/demo" --pg-port "$PGPORT"
done
bun "$fixtures/receipt.ts" "$out/old-demo" "$out/demo" --pg-port "$PGPORT" --verify
```

The original diagnostic runs print observations even on disagreement. The final command asserts the repaired behaviour. The initial sandbox refused a loopback bind and the first direct Docker port was unavailable. The recorded two-store runs used a temporary loopback forward to Colima. All are fresh native subprocess runs without Blood test verdicts. No VM, guarded release, full core, telemetry or hosted CI result follows from these fixtures.

## FL-09, FL-19 and FL-20 · Which order owns the work?

The 0.1.0 demo first saved orders while the payments queue was paused. Each had a successful reservation and a pending charge. The tests preserved the original database, deliberately changed an isolated copy and checked the original logical snapshot afterwards. The donor and intact orders remained eligible. Each comparison covers SQLite and PostgreSQL 16.16, activation and two reopens. These are constructed inconsistencies. No evidence here suggests that ordinary 0.1.0 execution created them.

| Historical copy | Before · `e14f6cac27e4b2` | After · `7dac0e9365831d` |
| --- | --- | --- |
| Another order's reservation in payment input, snapshot and completed reservation output | Both orders shipped with `res-donor` | The inconsistent order stayed unbound with one review entry and no shipment |
| Charging phase without its payment instruction | Bound at definition one with no payment and no review | One missing-command diagnostic and no replacement payment |
| Two payment instructions for one order at positions zero and one | Both recorded successful completion on attempt one under separate keys. Only one shipment was created. | Both stayed pending at attempt zero with the order unbound |
| Moved command, wrong key or future command revision | Each ran once and shipped | Each stayed unbound at attempt zero |
| Truncated order state or unsupported schema version | Both held at definition zero | Both held at definition zero, original state or version retained |

The [reservation fixture](../../../verify/upgrade-probes/reservations.ts) compares the original demo's deterministic inventory receipt with the order, input and recorded result. [Before](../../../verify/upgrade-probes/reservations-e14f6c.jsonl) and [after](../../../verify/upgrade-probes/reservations-7dac0e.jsonl) include separate changes to input only and to input plus snapshot. The [command fixture](../../../verify/upgrade-probes/commands.ts) records [before](../../../verify/upgrade-probes/commands-e14f6c.jsonl) and [after](../../../verify/upgrade-probes/commands-7dac0e.jsonl) decisions using the original charge input. The missing-command example overlaps. The two successful commands are synthetic demo audit observations, with no external bank. The [strict receipt replay](../../../verify/upgrade-probes/receipts-7dac0e.jsonl) also passed all four situations on each database at this intermediate build.

### Payment already completed before migration

The [shipment fixture](../../../verify/upgrade-probes/shipping.ts) instead paused shipping. The historical executor had already returned the result. At [`c0207b4dbb6c98`](../../../verify/upgrade-probes/shipping-c0207b.jsonl), the importer refused a changed shipment alone, an earlier command origin and a missing shipment. An unmodified charge and a separately reviewed payment both completed once. The reviewed payment carried `provider-review-23` through migration.

**Reproduced on both stores.** With the same foreign payment ID in the stored result, snapshot and shipment, order `foreign` shipped against `pay-paid` instead of the original `pay-foreign`. Keep the original demo's automatic capture distinct from a successful review that legitimately supplies another payment reference. A passing rerun requires one diagnostic and zero shipments on the inconsistent order while both controls still ship once.

### Replay the order checks

Use the clean historical writer and candidate setup above. Both binaries take synthetic inputs only. The scripts print the observations for both databases before evaluating the expected repair. A failing assertion on an older build is evidence of disagreement. Use the exact [binary and source hashes](../../../verify/upgrade-probes/follow-up.json) when comparing results.

```sh
set -eu
for name in reservations commands shipping
do
    bun "verify/upgrade-probes/$name.ts" "$out/old-demo" "$out/demo" --pg-port "$PGPORT"
done
```

### Same build verification

On 31 December 2026, candidate `282be957cbdefe` with the clean historical writer passed each selection below on file SQLite and live PostgreSQL 16.16. These are independent local tests, with two subsequent opens per database and case. The counts include controls. The missing charge appears in two fixtures, so do not sum these rows as distinct cases.

| Selection | SQLite | PostgreSQL | Distinguishing outcome |
| --- | ---: | ---: | --- |
| [Shipments](../../../verify/upgrade-probes/shipping-282be9.jsonl) | 6/6 | 6/6 | A foreign receipt produced one diagnostic and no dispatch. The explicitly reviewed order shipped once using `provider-review-23`. |
| [Command identity](../../../verify/upgrade-probes/commands-282be9.jsonl) | 6/6 | 6/6 | Neither duplicate payment ran. The original control settled once. |
| [Reservations and state](../../../verify/upgrade-probes/reservations-282be9.jsonl) | 8/8 | 8/8 | Only the donor and intact control shipped. The six inconsistent histories remained unbound. |
| [Strict receipt delivery](../../../verify/upgrade-probes/receipts-282be9.jsonl) | 4/4 | 4/4 | One valid shipment. A changed, missing or reformatted nested result remained parked with one audit entry. |

The strict receipt run used `receipt.ts --verify`. The three other scripts ran with their default assertions. The [build record](../../../verify/upgrade-probes/follow-up.json) identifies `reviewed-demo` and the checked source files. These tests cover the demo's historical order contract. They do not establish a general external provider guarantee or close the full P0 gates.

## Journal activation and concurrent review

31 December 2026 · Clean candidate `282be957cbdefe` · [Build identities](../../../verify/upgrade-probes/follow-up.json)

### FL-18 and FL-20 · C098 and U11

The [30 interruption runs](../../../verify/upgrade-probes/migration-282be9.jsonl) passed. [The supervisor](../../../verify/upgrade-probes/migration.ts) killed only the instrumented migration process on a fresh copy of a 0.1.0 journal. It contained a completed order and a payment parked on attempt one. The [test patch](../../../verify/upgrade-probes/migration.patch) paused SQLite at file markers and PostgreSQL at transaction advisory locks. In PostgreSQL the supervisor observed the waiting statement before terminating the client, then waited for the migration transaction to finish.

| Last step before interruption | File SQLite | PostgreSQL 16.16 | State observed before restart |
| --- | ---: | ---: | --- |
| Schema creation, eight column changes, layout check, removal of the v1 marker, replacement markers and protocol check | 13/13 | 13/13 | The original logical snapshot and schema version 1 remained intact. |
| Commit before order binding | 1/1 | 1/1 | All five v2 markers present, no orders bound. |
| First order bound | 1/1 | 1/1 | One binding and one corresponding audit entry. |

The [repeat on the repaired candidate](../../../verify/upgrade-probes/migration-826b57.jsonl) `826b5727604227` passed all 30 checkpoints with the same observations. The clean candidate finished both bindings and preserved the original state, intent history and parked payment. Each order gained one migration entry. The recovered logical snapshot stayed identical through two more opens. The original backups were unchanged. Database server failure, power loss, restricted-role index rebuilds and a returning legacy writer remain separate checks.

### FL-19 and FL-20 · U11

On both stores [the overlap test](../../../verify/upgrade-probes/bind_race.ts) reproduced a duplicate review entry. A clean 0.1.0 writer created one pending charge with payments paused. Only a restored copy received an unreadable order snapshot. The [first importer](../../../verify/upgrade-probes/bind-race.patch) paused after schema commit and validation, immediately before recording the problem. A normal second startup recorded the problem and stopped. Resuming the first importer appended the same problem again.

| [Results on each store](../../../verify/upgrade-probes/bind-race-282be9.jsonl) | Review sequence numbers | Result |
| --- | --- | --- |
| Sequential clean starts | 5 | Pass |
| First importer stopped while paused | 5 | Pass |
| First importer resumed | 5 and 6 | Failed the one-record assertion |

The duplicates persisted through two further clean opens. Only the sequence and timestamp could differ. The workflow remained unbound, with its original revision and prior history, and the pending payment remained on attempt zero. This test held the queue paused and measured review history. It did not exercise provider dispatch.

On 31 December 2026 the [repaired candidate](../../../verify/upgrade-probes/bind-race-826b57.jsonl) `826b5727604227` passed all six schedules. For an unbound order the importer requested a single entry for the inspected revision and definition. The resumed importer retained sequence 5. The audit prefix, pending charge and unbound snapshot survived two reopens on each store. This closes the duplicate diagnostic observation only.

### Test build checks

The first demo builds ran both exercises, but a subsequent full compiler check of their instrumented trees rejected the quarantine unit test. The added checkpoints required a filesystem or standard input layer there. The patches now supply `Fs.Empty` or `Stdio.Null` to that test. Each isolated tree based on `282be957cbdefe` then passed full frozen check, lint, the uncached quarantine regression (1/1) and the demo build. The compiler reported the same executable source identities as before the test wiring change. The [manifest](../../../verify/upgrade-probes/follow-up.json) distinguishes the original patches, current patches and the clean and instrumented builds.

### Reproduce both checks

From the matching candidate root use the [clean historical executable and clean candidate](#replay), the same disposable PostgreSQL 16 settings and a fresh temporary directory for each patch. Keep the two instrumented builds separate. The race test exits with a failing assertion on the affected build after printing all six observations.

```sh
set -eu
export BLOOD_NO_VERDICT_CACHE=1
fixtures="$PWD/verify/upgrade-probes"
for patch in migration bind-race
do
    scratch="$(mktemp -d)"
    mkdir "$scratch/apps"
    cp -R packages workspace.blood package.lock blood-lint.json "$scratch/"
    cp -R apps/cli apps/bench apps/dev-cli apps/demo apps/sim "$scratch/apps/"
    (cd "$scratch" && git apply -p1 - < "$fixtures/$patch.patch" &&
        blood --frozen build flatline.example.demo.main -o "$out/$patch-demo")
done
bun "$fixtures/migration.ts" "$out/old-demo" "$out/demo" "$out/migration-demo" --pg-port "$PGPORT"
bun "$fixtures/bind_race.ts" "$out/old-demo" "$out/demo" "$out/bind-race-demo" --pg-port "$PGPORT"
```

The optional `--steps` argument to the migration script selects individual checkpoints. Omitting `--pg-port` exercises SQLite alone. Neither selection establishes the full two-store result.

## Returning workers and late receipts

31 December 2026 · FL-16, FL-18 and FL-20 · C096, U03 and U12 · Flatline 0.1.1 on Blood 0.0.28 · [Build record](../../../verify/upgrade-probes/follow-up.json)

### Can a live legacy writer still change the queue?

Yes. The [process overlap check](../../../verify/upgrade-probes/old_pool.ts) deliberately broke the offline upgrade precondition on an empty disposable journal. A 0.1.0 process paused the payments queue, kept its store open while candidate `826b5727604227` activated v2, then resumed the queue. Both candidates observed the change through two more opens. The [paired controls](../../../verify/upgrade-probes/old-pool-826b57.jsonl) activated a separate restored copy instead. Resuming the original queue left the entire logical snapshot of that copy unchanged.

This establishes the behaviour of a running process using its existing store. The test does not identify individual physical PostgreSQL connections. The negative control records a known incompatibility. It cannot certify mixed operation. Stop and isolate old writers before offline migration. A separate journal alone does not prevent an old worker contacting a provider.

### What happens if the original worker sends after recovery?

The [returning sender](../../../verify/upgrade-probes/late_sender.ts) freezes the [0.1.0 test executor](../../../verify/upgrade-probes/pre-send.patch) immediately before its synthetic send. The supervisor verifies the process is stopped, restores a separate database and checks the original payment lease is still live. After expiry one recovery parks attempt one. A negative review without evidence excluding a late effect fails. Only then does the supervisor resume the old process. It emits the original key and exact payload once. The old process can still pause its own queue. The restored queue remains active and the restored journal unchanged.

An independent, synchronously flushed ledger records the external receiver's generation before activation and its decision after the send. Each run has a fresh ledger. Generation belongs to the test receiver, independently of Flatline's attempt counter. The old process stops before reconciliation. A stale review fails. The supervisor checks the parked record through two opens, the audited decision and shipment, then two final clean opens.

The clean demo uses its normal synthetic charge implementation after a negative review. The [second build](../../../verify/upgrade-probes/relay.patch) instead waits for the receiver to record a replacement request before returning the demo payment ID. This makes a request visible independently of the workflow's eventual settlement. The receiver checks the same key, payload and attempt two before acknowledging it. Neither build routes real payments.

Both the [clean candidate](../../../verify/upgrade-probes/late-sender-826b57.jsonl) and the [instrumented receiver run](../../../verify/upgrade-probes/late-receiver-842977.jsonl) passed four schedules. The table gives the counts on each store from the instrumented run. The clean run records no independent count for the new sender.

| Receiver decision | Old requests | Replacement requests | Accepted payments | Result after explicit review |
| --- | ---: | ---: | ---: | --- |
| Keep the original sender eligible | 1 | 0 | 1 | Confirm the late receipt on attempt one. One shipment used `late-cut-receipt`. |
| Retire the original sender before activation | 1 | 1 | 1 | Confirm non-execution after the rejection and worker stop. Attempt two used the same key and payload. One shipment used `pay-cut`. |

The initial instrumentation dropped an input error detail and failed lint. The corrected fixture preserved the error. Full frozen check, lint, the two uncached executor tests and the native build passed. The corrected executable `842977b49d43c7` supplied the instrumented results above. The final two restarts used the clean executable `826b5727604227` in both runs.

This tests a receiver that can reject an old sender independently of the database. The harness assigns generations by process and observes one order on a local pipe. It does not establish provider support, cover re-keyed business operations, or implement production isolation. Real cutover still requires a verified stop and exclusion of old writers and senders.

### Replaying the late sender

Use the [historical build steps](#replay) for `old-demo`, `pre-demo` and `demo`. Run on a POSIX host with a disposable loopback PostgreSQL 16 server. Keep `out` absolute. The first script deliberately observes the unsafe behaviour on a shared database and verifies the isolated control. The second includes the real historical store and runner with the test executor. The third invocation repeats the same cases while counting replacement requests.

```sh
set -eu
export BLOOD_NO_VERDICT_CACHE=1
fixtures="$PWD/verify/upgrade-probes"
scratch="$(mktemp -d)"
mkdir "$scratch/apps"
cp -R packages workspace.blood package.lock blood-lint.json "$scratch/"
cp -R apps/cli apps/bench apps/dev-cli apps/demo apps/sim "$scratch/apps/"
(cd "$scratch" && git apply -p1 - < "$fixtures/relay.patch" &&
    blood --frozen build flatline.example.demo.main -o "$out/receiver-demo")
bun "$fixtures/old_pool.ts" "$out/old-demo" "$out/demo" --pg-port "$PGPORT"
bun "$fixtures/late_sender.ts" "$out/pre-demo" "$out/demo" --pg-port "$PGPORT"
bun "$fixtures/late_sender.ts" "$out/pre-demo" "$out/demo" --pg-port "$PGPORT" --instrumented "$out/receiver-demo"
```
