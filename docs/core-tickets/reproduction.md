# FL-10 and FL-11 · Independent reproduction

[Ticket queue](README.md) · [Event coverage](p0.md#fl-10) · [Runtime checks](p0.md#fl-11) · [Machine-readable results](evidence.json)

Two isolated development snapshots of Flatline 0.1.1 with Blood 0.0.28 on Apple silicon. Native development mode, file SQLite, PostgreSQL 16.16 and Memory. This uses a deliberately incorrect machine. No real payment, order or shipment was sent.

## Minimal sequence

State 0 means unpaid, 1 paid, 2 shipped without payment and 3 paid and shipped. Event 1 pays and event 2 ships. The independent safety rule rejects state 2. The intended shipment payload is 7.

1. Offer only Pay at state 0 and only Ship at state 1. Deliberately allow the raw handler to accept Ship at state 0. The model explores 0, 1 and 3 and reports exhaustion. The extra transition is absent from the model.
2. Change only the generator to offer Ship at state 0. The same checker reports the named violation `paid_before_ship`. This control identifies the missing input as the reason the earlier exploration missed the invalid state.
3. Omit Pay as well. With deadlock checking explicitly disabled, the model exhausts one state even though direct payment succeeds. In a separate run change the legal command from 7 to 99. Exploration still exhausts the same three states. Compare commands independently.
4. Initialise an unpaid workflow, claim its Ship signal and call `apply_event` with the claim. Inspect the revision, state, signal, audit and intents. Close the adapter and reopen twice on each database. Independently query PostgreSQL after the test.

## Observations

| Boundary | Earlier snapshot | Later snapshot |
| --- | --- | --- |
| Pure run, direct Ship | State 2 and command 7 | State 0, no commands or steps, named violation |
| Pure run, Pay then Ship | State 3 and command 7 | State 3 and command 7 |
| Memory, SQLite and PostgreSQL | Revision 1, state 2, accepted audit, one pending shipment and signal acknowledged | Revision 0, state 0, only initial audit, no intent, signal still pending delivery |
| Direct PostgreSQL observation | One workflow, `ship / Pending`, `input / Processed` | One workflow, zero intents, `input / InFlight` |
| Two SQLite and PostgreSQL reopens | Invalid state and pending intent persisted | Unchanged state, no intent and outstanding delivery persisted |
| Model controls | Omitted actions and wrong payload escape state-only checks | Same limits. The separate event and command comparison remains necessary. |
| Uncached diagnostic checks | 6 local and 1 PostgreSQL completed | 6 local and 1 PostgreSQL completed |

The earlier diagnostic assertions deliberately confirm the unwanted behaviour. A green earlier probe demonstrates the problem. Use the later fixture for the safety expectation. Each snapshot had zero skipped, refused, omitted or cached checks in the final selections. Initial fixture setup required correcting a two-error `try` expression, using the direct acknowledgement confirmation contract and establishing local PostgreSQL connectivity. Those attempts are excluded from the results.

## Repeat on a disposable copy

[Earlier diagnostic patch](before.patch) and [later safety patch](after.patch) add only test fixtures in an isolated copy. They share file names. Use one per clean copy. The [results](evidence.json) include evaluated source IDs, selected production file hashes, patch hashes and test names. The two snapshots were taken from a working tree. A release tag alone cannot reconstruct either one. Each local and database selection has its own evaluated ID. Compare the relevant source and fixture bytes before attributing a result to another build.

From the checkout root with locked packages available, run the following for the later candidate. Supply `FLATLINE_PG_URL` only for a **dedicated disposable PostgreSQL 16 database**. The test recreates the schema `flatline_side_probe`. Never use a shared database. Delete the printed temporary directory when finished.

```sh
set -eu
root="$PWD"
scratch="$(mktemp -d)"
printf '%s\n' "$scratch"
mkdir -p "$scratch/apps"
cp -R packages workspace.blood package.lock blood-lint.json "$scratch/"
cp -R apps/cli apps/bench apps/dev-cli apps/demo apps/sim "$scratch/apps/"
cd "$scratch"
git apply --check "$root/docs/core-tickets/after.patch"
git apply "$root/docs/core-tickets/after.patch"
export BLOOD_NO_VERDICT_CACHE=1
blood --frozen --json test packages/stores/conformance/side_probe_tests.blood packages/stores/sqlite/side_probe_tests.blood
: "${FLATLINE_PG_URL:?Set a disposable PostgreSQL 16 URL}"
blood --frozen --json test --tag pg packages/stores/pg/side_probe_tests.blood
```

## Extending the event catalogue

An additional [diagnostic probe](payment-bands.patch) compared the unpaid machine with its independent reference table at amounts 0 through 21 and the maximum unsigned value. The machine followed the intended bands for all 23 inputs. The reference function disagreed on 14 amounts outside its declared sample. At 2 through 8 it expected review instead of ignoring the payment. At 12 through 18 it expected review instead of booking. The current 48-case comparison does not feed those values to the table. This finding limits reuse of the test fixture and establishes no incorrect production payments.

On the later isolated copy, apply the additional patch and run `BLOOD_NO_VERDICT_CACHE=1 blood --frozen --json test packages/stores/conformance/side_bands_tests.blood`. One native observation confirmed exactly those differences with no cache hits, omissions, skips or refusals. Blood evaluated source `1d758217b3cd565055ffb3a7a76071bc56981f77dacde4475676b54265e6b99b`. The probe uses the private test fixture in the same package.

For wider testing, make [the reference table](../../packages/stores/conformance/fault_catalogue.blood) classify complete intervals independently or refuse inputs outside its sample. Keep [the machine](../../packages/stores/conformance/fault_order.blood) separate. Exercise 2 and 12 as first interior controls. Check command kind, amount and position, as well as the next state. Update the diagnostic expectation if the table expands. Do not claim exhaustive coverage of all unsigned amounts.

## Still to verify

The observed refusal covers this typed transition and two reopens. Confirm the runner’s handling after lease expiry and the diagnostic available to an operator. Check that an existing invalid snapshot with an already pending intent cannot reach an executor. Verify each machine’s event catalogue independently, especially a legal state carrying a wrong command. The [current catalogue tests](../../packages/stores/conformance/fault_catalogue_tests.blood) and [runner checks](../../packages/runner/invariant_tests.blood) are separate from these probes. This report does not certify their results, the complete release jobs or every historical definition.
