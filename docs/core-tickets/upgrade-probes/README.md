# Local P0 upgrade evidence

See the [follow-up checks](follow-up.md) for the later build, including the outstanding payment receipt disagreement.

31 December 2026 · Flatline 0.1.1 and Blood 0.0.28 · file SQLite and live PostgreSQL 16.16

These observations describe a development snapshot **before the follow-up fixes**. Each section links to the replay and the original measurements. Each JSON file records the candidate binary hash and selected source hashes. The five scripts captured 27 scenarios on each database, including controls. These are independent of the release harness. A completed script records observations even when the behaviour needs repair.

The demo uses synthetic orders and local executors. The tests deliberately construct some inconsistent histories on isolated copies. They show what the candidate accepted during recovery. They do not establish that the historical writer naturally created these inconsistencies. The order-specific checks cover the reference application's import and delivery decisions. The layout checks cover the storage adapters.

## Payment results

[FL-04](../p0.md#fl-04) · U05 and U10 · [Replay](../../../verify/upgrade-probes/receipt.ts) · [Observations](../../../verify/upgrade-probes/receipt.json)

The historical writer committed a successful payment. The fixture held its notification before delivery. The committed activity recorded `pay-receipt`. With the original result, the shipment correctly referenced that payment. With a different payment reference in the queued result alone, the order and shipment both used `different-receipt`. Both databases retained the disagreement after two reopens. A missing result field left the order charging with no shipment during the short observation window. This does not establish a permanent stall.

**Required regression.** Compare the notification with the authoritative receipt for that command and attempt before allowing shipment. Retain inconsistent evidence for review. Account for legitimate old outcomes after a later attempt or reconciliation. Compare business values across encoding versions. Require one shipment on the intact control and none on inconsistent evidence.

## Payment requests

[FL-19](../p0.md#fl-19) · C100, U01, U03 and U10 · [Pending replay](../../../verify/upgrade-probes/pending.ts) · [Pending observations](../../../verify/upgrade-probes/pending.json) · [Parked replay](../../../verify/upgrade-probes/order.ts) · [Parked observations](../../../verify/upgrade-probes/order.json)

The 0.1.0 writer paused the payments queue and saved a never-claimed charge. The control ran once after upgrade and resume. An amount of the wrong type left the order at definition zero and attempt zero with one review entry. Three separate histories completed on both stores despite the following inconsistencies.

| Historical difference | Recorded consequence |
| --- | --- |
| The payment named another order | Order `held` completed using `pay-unrelated`. |
| The payment requested 12901 cents while the order recorded 12900 | The demo accepted the changed request and completed the order. |
| The previous reservation completion audit entry was absent | The payment ran despite the gap. |

The separate parked-charge test kept the original attempt in `UnknownOutcome` throughout. A different order, customer, reservation, amount, unresolved charge key, absent charge audit history or extraneous output still received definition 1. The healthy neighbour remained bound. The invalid amount type produced one review entry on every inspection, with no duplication.

**Required regression.** Compare the command with the order and its prerequisites. Check both directions of the audit relationship for outcomes the writer actually recorded. A never-claimed legacy command need not have an activity scheduling entry. On disagreement keep the affected run unbound, preserve its bytes and record one review reason. Confirm that the healthy neighbour completes and parked work still requires explicit reconciliation.

## Database layout

[FL-18](../p0.md#fl-18) · C058 · [Replay](../../../verify/upgrade-probes/schema.ts) · [Observations](../../../verify/upgrade-probes/schema.json)

These empty fixtures use the pinned historical schema declarations and version marker. The intact layout migrated. A missing progress column prevented activation and retained the original logical snapshot. Five other layouts were marked active at version 2 and served the admin query after migration and two restarts on both databases. Each lacked one required constraint or had the wrong attempt type.

| Table | Separate case |
| --- | --- |
| workflows | Missing uniqueness on dedupe_key |
| intents | Missing primary key on idempotency_key |
| barrier_children | Missing primary key on the barrier and child pair |
| audit_log | Missing primary key on workflow and sequence |
| intents | Text attempt column in place of the required integer |

**Required regression.** Check the column contracts and required single and composite keys under the migration lock before activation and on ordinary reopen. Refuse incompatible layouts without changing the journal. Retain the intact and missing-column controls. These observations establish acceptance of a layout only. The fixture did not attempt duplicate payments.

## Workflow starts

[FL-02](../p0.md#fl-02) · C002 and U08 · [Replay](../../../verify/upgrade-probes/starts.ts) · [Observations](../../../verify/upgrade-probes/starts.json)

All three sequences behaved as expected on both databases. The counts in the result file are workflows, audit entries, intents, signals and timers in that order.

- After a second connection saw the committed intent, the harness stopped the demo without reading the submit reply. Identical requests deduplicated and changed amounts returned HTTP 409. One intent and two audit entries survived. The test does not determine whether the server had already transmitted the reply.
- Interrupting the first intent write on 0.1.0 left a revision-zero workflow with one audit entry. The candidate kept it unbound and refused both retries through two further restarts.
- The same interruption on the candidate left all five counts at zero. Retrying the original request created exactly one new order. Later retries deduplicated. Changed amounts returned HTTP 409.

The demo has no initial timer or submitted signal. C002 still needs the purchase fixture's exact signal and timer comparison. U08 still needs cancellation receipts and expired provider evidence.

## Replay

Run from an isolated Flatline checkout containing the historical Git object and the repository scripts. Use the pinned compiler and locked packages. Build the unmodified historical demo from commit `4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4` and the candidate demo as described in the [upgrade instructions](../../core-reliability.md#reproduce-the-two-upgrade-paths). Set `WRITER` and `CANDIDATE` to the binary paths. Use a disposable local PostgreSQL 16 instance with `PGPASSWORD` and `PGPORT` set for the test user. Each fixture creates new databases and temporary SQLite directories. The schema case reads the original DDL from Git.

```sh
set -eu
fixtures=verify/upgrade-probes
bun "$fixtures/schema.ts" "$CANDIDATE" --pg-port "$PGPORT"
for name in starts pending order receipt
do
    bun "$fixtures/$name.ts" "$WRITER" "$CANDIDATE" --pg-port "$PGPORT"
done
```

Compare the new JSON lines with the required behaviour above. A change in the recorded observations is expected after repairs. The scripts are diagnostic fixtures kept separate from the mandatory release tests.
