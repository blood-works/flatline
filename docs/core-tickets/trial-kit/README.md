# Independent recovery trial

This local draft needs two independent application authors and a separate reviewer. No one has signed it off. Use [the handbook](../../handbook.md), [recovery procedure](../../p0-operators.md) and [upgrade guidance](../../p0-versions.md). Use synthetic inputs only. Never pass a real payment, document or credential to the trial.

## Offline setup

Maintainers build the development archive from the Flatline checkout with Blood 0.0.28, its pinned dependencies already cached, Clang 16+ and Python 3.10+. The build uses the developer installer and selects the locked dependencies of the six supplied libraries. It never creates a release tag. Save the printed SHA-256 separately for the reviewer. If Blood ignores a read-only cache, set `BLOOD_PKG_CACHE` to its populated `blood/v1/pkgs` directory before building or testing.

```sh
work=$(mktemp -d)
archive="$work/trial.zip"
python3 scripts/build-trial-kit.py "$archive"
```

Give each author the same approved archive when the tagged trial is authorised. Before setup, start the [trial record](trial-record.md) outside the kit. Record any missing instruction or intervention as it happens. Set `archive` to the absolute path of the supplied ZIP and `expected_sha256` to the independently retained digest. For a local rehearsal use the values from your own trusted build. Start in a fresh directory outside a Blood workspace. Keep Python bytecode out of the extracted kit.

```sh
export PYTHONDONTWRITEBYTECODE=1 BLOOD_NO_VERDICT_CACHE=1
work=$(mktemp -d) || exit 1
python3 - "$archive" "$expected_sha256" <<'PY' || exit 1
import hashlib, pathlib, sys
if hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest() != sys.argv[2]:
    sys.exit("Trial archive digest mismatch")
PY
python3 -m zipfile -e "$archive" "$work/kit" || exit 1
cd "$work/kit" || exit 1
blood --version
blood --frozen check
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/workflow/handbook_tests.blood
python3 scripts/test-trial-history.py
```

Expect both handbook cases and all seven comparison cases to run. The kit contains the Blood libraries and lockfile. It requires a separate compiler and populated dependency cache. A fresh machine needs the locked packages provisioned before offline use. The handbook and operations references also describe the full checkout. Portal commands, links to other fixtures and the hosted installer are outside this exercise.

Create a separate application in the fresh parent directory. Preview and then apply the vendored libraries. Use the application name assigned to the author in place of `trial`.

```sh
kit=$PWD
cd "$work"
blood new trial --lib
```

For a local test package using both databases, add the following fields inside the generated `Package` in `trial/package.blood` before preview. The test connects to a disposable PostgreSQL 16 database on loopback. The FFI-free harness provides `crypto.Unaudited` and `tls.Disabled` for that test only. The test uses `.Process` to invoke the local synthetic provider. Omit it if a separate harness runs the provider. Keep real credentials and traffic out of this exercise.

```blood
test_caps: [.Env, .Fs, .Clock, .Scheduler, .Net, .Random, .Stdio, .Process]
test_deps: [
    Dep { name: "crypto", source: .Blood }
    Dep { name: "tls", source: .Blood, caps: [.Fs] }
]
```

Continue from the application's parent directory.

```sh
python3 "$kit/tools/agents/install.py" init --project trial --profile sqlite,runner,pg --dry-run
python3 "$kit/tools/agents/install.py" init --project trial --profile sqlite,runner,pg
(cd trial && blood --frozen check)
cd "$kit"
```

Keep the application outside the kit and the provider outside both. Record the two lockfiles and the kit manifest. The installer checks one pure decision. Each author must still wire and test their own application and store. Use [the record template](trial-record.md) for every run.

## Freeze the materials

Start from the same immutable source and lockfile in two clean repositories. Record the source digest, Flatline 0.1.1, Blood 0.0.28, compiler hash, operating system, database version, concurrency settings and checksums of this directory. The trial requires a tagged kit for human sign-off. This draft is untagged. Use fresh private file SQLite and disposable PostgreSQL 16 journals. Store the provider directory separately from application backups. The provider uses Python 3 and the standard SQLite module. Each invocation opens a new process.

```sh
python3 -m unittest discover -s docs/core-tickets/trial-kit
root=$(mktemp -d)
provider=docs/core-tickets/trial-kit/provider.py
python3 "$provider" "$root/ledger" init
```

## Build independently

Use one fresh ledger per application, store and schedule. Keep clean controls in separate directories from lost replies. The first author implements order fulfilment. Charge a synthetic order for 1200 cents before shipping once. The second implements publication. Publish revision 7 once before notifying its subscriber. Use public APIs. Each author records time to the first working transition and every question, workaround and intervention.

Replace the sample command key below with the actual durable command and supply its attempt number. The operation ID persists across workers, attempts and recovery. Use a distinct operation per case. Each accepted operation commits both a request and an effect atomically. A duplicate with the same value records another request but returns the original receipt. A conflicting value records the refusal and exits 2. All invocations requesting a lost reply exit 75 after committing and print nothing. An absent reply never establishes non-execution.

```sh
python3 "$provider" "$root/order-smoke" init
python3 "$provider" "$root/order-smoke" issue fulfil order-31 order-command 1 1200 --lose-reply
python3 "$provider" "$root/publication-smoke" init
python3 "$provider" "$root/publication-smoke" issue publish publication-31 publication-command 1 7 --lose-reply
```

Each issue command deliberately exits with status 75. Run them separately. For a clean control use a different operation ID and omit the final flag. The application should invoke the provider at dispatch. Running these examples manually is a provider smoke test only.

## Recover and review

1. Start with seed 31. Interrupt the application after dispatch and before settlement. Restart twice, deliver duplicate events and inspect the original key, attempt, lease and workflow revision. The possibly dispatched operation must remain in review.
2. Give the operator an inconclusive report first. Try a stale attempt and a negative decision without proof excluding a late effect. Check that neither changes the journal or starts another send.
3. The reviewer runs `python3 "$provider" "$root/ledger" ledger` and matches kind, operation, value, command, attempt and receipt against the journal. The provider never edits the workflow. Release a matching receipt only after the earlier refusals. Reconcile the reviewed attempt explicitly. Verify one downstream shipment or notification, two further restarts and no replacement request.
4. Save the application revision and lockfile, setup times, fault schedule, provider ledger, redacted audit, pending and parked keys, evidence supplied, attempted recovery commands, return codes and actual results. Preserve the original failure before minimising its replay.

The reviewer records expected and observed requests, accepted effects, receipts and downstream actions per key. Reject any missing explanation, silent skip, duplicate or undocumented intervention. Record reviewer, date, decision, discrepancy owner and regression. Each author repeats the repaired exercise from a fresh installation. Provider self-tests alone cannot close either trial ticket.

## Account for both effects

Use `fulfil` for the first charge and `publish` for the first publication. For the downstream action use `ship` or `notify` with the original operation ID, its own durable command key and attempt, and the **primary provider receipt** as the value. A missing or foreign parent receipt records a refused request. A successful follow-up records a separate effect and receipt. The application must wait for explicit review before invoking it. Provider acceptance by itself does not verify that review occurred.

Freeze the plan before dispatch. Each row in `plan.json` represents an expected primary effect. For example, an order trial uses the following array.

```json
[{"kind":"fulfil","operation":"order-31","value":1200}]
```

Save the first ledger after all planned primary effects are parked and both refusals are recorded. Give the reviewer control over this export. Save the second ledger after the two final restarts. Use fresh paths to preserve earlier evidence.

```sh
python3 "$provider" "$root/ledger" ledger > "$root/parked.json"
# Complete the reviewed operations and reopen twice before this next command.
python3 "$provider" "$root/ledger" ledger > "$root/final.json"
python3 docs/core-tickets/trial-kit/review.py "$root/plan.json" "$root/parked.json" "$root/final.json" "$root/journal.json"
```

The application exports `journal.json` as an array. For each operation include these checkpoints in observation order. Different operations may interleave. Use actual journal reads and the operator audit, retaining the unmodified evidence separately.

| Phase | Observations |
| --- | --- |
| park, restart, restart, duplicate | Same command and attempt in UnknownOutcome. No receipt or downstream action. |
| stale, insufficient | Refused reviews with reviewed attempts 0 and 1 respectively. The stale control uses an older attempt. The second control supplies no proof excluding a late effect. |
| review | Explicit ConfirmedSucceeded for attempt 1 with the matched primary receipt. |
| finish, restart, restart | One downstream success. The final two snapshots match the completed revision and both receipts. |

Each checkpoint includes `phase`, `kind`, `operation`, `value`, `command`, `attempt`, `revision`, `status`, `receipt` and `downstream`. Use null for a missing receipt or downstream record. A completed downstream record has `command`, `attempt` and `receipt`. The two refusals and review also include `actor`, `reference`, `reviewed_attempt` and `decision` (Refused or ConfirmedSucceeded). Leave these four review fields absent or null at every other checkpoint. Use [the test exports](test_review.py) as format examples. These fixtures are constructed.

The read-only checker expects one initial attempt per effect in this scenario. It rejects extra requests even if the provider deduplicated them. It cannot authenticate the author, prove process restarts, validate the content of a reference or certify how a ledger was captured. An independent reviewer must verify those facts against original records.

## Compare independent histories

Use Python 3.10 or newer for the kit and [the streaming checker](../../../scripts/trial_history.py) separately on each database and fault schedule. Capture the independent expectation before comparing either writer. Use the same scenario, application, store and seed for all three files. Keep source, lockfile, input and fault manifests with the resulting report. The files use one JSON object per line.

```sh
python3 scripts/trial_history.py expected.jsonl historical.jsonl candidate.jsonl
```

The first line specifies `role` (expected, historical or candidate), `application`, `scenario`, `store` (sqlite or pg), `seed`, `steps`, `revision` (source revision), `flatline`, `blood` and `lock_sha256`. Supply a positive decision count, integer seed and a lowercase 64-character lockfile digest.

Each following line represents one decision. Include the input, logical clock in nanoseconds, state, revision, ordered commands and payloads, attempts, timers, signals, child outcomes, receipts known so far, outcome, audit, provider requests and effects, operator decision, worker schedule and entropy. Use the exact field names and JSON types in [the example](../../../scripts/test-trial-history.py). Include command and operation identities in the commands, deadlines in timers and lease authority in signals. Retain raw clocks alongside logical clocks. Compare deterministic schedules. Resolve permissible concurrent reorderings with an explicit model before using this strict ordered check.

Exit 0 means the three traces agree. Exit 1 identifies the first difference including the source, zero-based index, input, time, prior receipts and both values. Exit 2 means the files could not be checked. A mismatch against the historical writer can expose an old defect. Preserve the original result, explain the correction and obtain reviewer approval before changing any expectation.

## Retain the author’s evidence

Before the trial, agree on the [case directories, attachments and setup record](trial-record.md#author-handoff). Keep the original ZIP. Start the timer before installation and stop it at the first working application transition. Record the installer smoke test separately. Use the same frozen inputs for each writer and a fresh journal and provider per writer.

For the two synthetic effects use command keys in `commands`, matching integer values in `payloads`, attempts keyed by command at dispatch, and the newly added provider rows in `requests` and `effects`. Keep `receipts` cumulative. The application learns a lost receipt only at explicit review. Dispatch the downstream action in a later decision. In `operator` record the journal command, actor, reference, reviewed_attempt and decision for each review, otherwise null. The generic history test illustrates the file format. Use this projection for the application trials.

Run the inventory for each candidate case. The separate reviewer then uses the original observations, provider ledger and both writers' histories. Agreement of constructed examples never qualifies an independent integration.
