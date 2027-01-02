<h1 align="center">
  <img src="assets/flatline-github.png" width="100%" alt="Flatline — Crash-resilient workflows written in Blood.">
</h1>

<p align="center">
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/direction.md">Direction</a> ·
  <a href="#why-flatline">Why Flatline</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#try-it-in-60-seconds">Try It in 60s</a> ·
  <a href="docs/handbook.md">Developer handbook</a> ·
  <a href="docs/catalogue.md">Statechart catalogue</a> ·
  <a href="docs/vessel.md">Build the Vessel portal</a> ·
  <a href="docs/vessel.md#run-the-european-order-simulation">Run the ERP simulation</a> ·
  <a href="#simulation-results">Simulation results</a> ·
  <a href="#performance-zero-alloc-guards--memory-profile">Performance</a> ·
  <a href="#workspace-packages">Packages</a> ·
  <a href="#commands--verification-gates">Commands</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#license">License</a>
</p>

# Flatline `v0.1.1`

Flatline is a state machine and durable workflow library for [Blood 0.0.28](https://github.com/anomalyco/blood). Use it to separate a decision from its external effects. If a worker disappears after sending a payment, another worker can continue processing unrelated orders while the uncertain charge waits for reconciliation.

**Development release.** The 0.x API can change. Read the [deployment limits](SECURITY.md) before using Flatline with external systems.

**Branching in memory?** If a push opens a gate in one mode and raises an alarm in another, use `flatline.state` and test the event sequence. It requires zero host capabilities. Keep input-only conditions as plain Blood.

## Work from source

The [Blood workspace](workspace.blood) contains 11 libraries in [packages/](packages/) and five executable packages in [apps/](apps/). The [web portal](apps/web/) uses its own Bun lockfile (`apps/web/bun.lock`). Run these commands from the repository root with Blood 0.0.28, Clang 16+ and Bun 1.5+.

```sh
bun scripts/check-workspace.ts
blood pkg fetch
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/state/state_tests.blood
```

See [Contributing](CONTRIBUTING.md) for the repository map and checks. If you depend on a sibling checkout, change paths such as `../flatline/state` to `../flatline/packages/state`. Blood imports and the `vendor/flatline/` layout created by the installer stay the same.

## Install the Flatline CLI

```sh
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

This command requires a published release and verification key. On macOS and Linux, it installs the signed developer CLI in `~/.local/bin` without sudo. Run `flatline setup` when you want to connect Codex and the free catalogue.

The [operator CLI](apps/cli/) built here provides the local catalogue and workflow commands. The [developer CLI](apps/dev-cli/README.md) adds account setup and remote catalogue access.

**Working with a coding agent?** [Set up discovery](docs/agents.md) and review the three user hooks with `/hooks` in Codex. Agents can then run `flatline --json recommend "task"`, inspect examples and preview the smallest package set without editing `AGENTS.md`. The [repair benchmark](docs/agent-benchmark.md) covers five failures including a lost payment reply and a worker crash.

**Start with the [developer handbook](docs/handbook.md).** Ask a coding agent to trace an approval, reproduce a lost reply and show the assertion that prevents a second publication. The [complete test](packages/workflow/tests/handbook_tests.blood) runs locally without provider credentials.

The measurements below describe specific release runs. Simulated power cuts exercise the storage model. Availability and recovery targets need independent measurements on your deployment.

| Metric | Current workspace and measured results from `v0.1.0` |
| --- | --- |
| **Workspace** | **16 Blood packages** (`v0.1.1`) and a Bun-powered Vessel web portal |
| **VOPR Chaos Simulation (`flatline-sim`)** | **578 seeds** · **41,597** workflows · **144,482** transitions · **0** double executions · **0** violations |
| **Power-Cut Durability (`SimFs` SQLite WAL+FULL)** | **300 simulated power cuts survived** (`220` primary soak + `80` heavy chaos) · **0** observed losses |
| **Native `-O3` Hot Paths (Blood `0.0.28`)** | **0.82 ns–1.53 µs/iter** (`1.9–2.1 MiB` RSS) · `@budget(max_heap_allocs: 0)` regression guards |
| **Allocation & Live-Heap Profile** | **0B live heap at exit** (`count 0`, `peak 1.7 MiB`, `wall 9.37 ms`) |
| **Earlier release verification baseline** | **0** lint findings (`lexicon: true`) · **0** dead code · **198/198** offline tests (native + VM) · **10/10** live PostgreSQL 16 tests |

---

## Why Flatline

Flatline separates a decision from a remote write. A lost reply means the application needs evidence about that specific attempt before it can decide what to do next.

### What the checks cover

- **Compiler checks.** The workflow API returns a sealed linear `DispatchTicket`. A caller must consume it on every normal path. The compiler cannot establish that the provider executed a request or that an operator interpreted a receipt correctly.
- **Storage rules.** A transition commits its new revision, intents and audit together. After acquiring the lock, stores check the worker and attempt against the lease using PostgreSQL server time or the single-host clock on SQLite and Memory. A renewal or settlement at expiry is already too late. The check applies at the locked decision. A commit may finish later. Operators must keep the store clock trustworthy. An expired activity stays unclaimable until recovery parks it in `UnknownOutcome`. There is no automatic retry from that state.
- **Reconciliation.** Pass `reconcile_intent(key, expected_attempt, outcome, evidence)` with the attempt you reviewed. [Operator evidence](docs/p0-operators.md) identifies the reviewer and durable record. The store rejects stale evidence atomically. Only `ConfirmedNotExecuted` reopens the intent. Require provider evidence that rules out a late commit. A missing receipt alone is inconclusive.
- **Model checks.** The [protocol model](packages/stores/conformance/conformance.blood) explores a single intent with two worker identities and up to three claims. The [tests](packages/stores/conformance/tests/conformance_tests.blood) check exploration and inject an illegal retry. Trace replay checks concrete stores against that model. Separate integration tests cover transactions, timers, signals, barriers and concurrency. The model does not cover every database interleaving or external system.
- **Concurrent histories.** The [two-intent test](packages/stores/conformance/tests/history_tests.blood) exhausts 42 states for one queue, two commands and at most one reviewed retry. Blood checks one synthetic 11-call history against that sequential model and rejects three altered histories. The [scope and limits](docs/p2-coverage.md#fl-30--concurrent-histories) exclude fairness, unbounded histories and a general database linearizability claim.
- **Event coverage.** The verifier explores only the events a machine offers. A separate [order test](packages/stores/conformance/tests/fault_catalogue_tests.blood) checks direct inputs, including ignored and rejected decisions, and the ordered command payloads. Applications need their own independent cases. The typed runner checks declared invariants on input and successor states. An executor must validate restored work in `dispatch_refusal` before calling its provider.
- **Delivery.** Acknowledge the complete claim record. An invariant failure on a claimed input records `SignalParked` at the unchanged revision. The delivery stays visible for review and out of normal polling. Keep the claim generation and reason when investigating.
- **Journal upgrades.** Read the [schema 2 upgrade procedure](docs/p0-versions.md) before opening an existing journal. Isolate earlier writers and test on a copy. The [upgrade tests](verify/upgrades/test-journal-upgrade.ts) reopened 0.1.0 journals on 0.1.1 using SQLite and PostgreSQL 16.16. They cover completed orders, parked charges and a payment interrupted under a live lease. The interrupted payment entered review after expiry and stayed at one attempt through explicit reconciliation and restart. These tests use synthetic receipts.

See the [core reliability plan](docs/core-reliability.md) and [architecture & direction](docs/direction.md) for current hardening, remaining work and release criteria.

### Designed Idiomatically for Blood `0.0.28`

Instead of porting proc-macro state frameworks or building a custom effect monad, Flatline builds directly on Blood's standard library and first-party packages:

- **Exhaustive enums + `match`** for states, events, and commands — unhandled events fail at compile time, and nested enums model hierarchical sub-states without macros.
- **Scoped `service` / `layer` (`needs` / `provide`) and typed `fails` rows** for swappable storage, clocks, crypto/TLS backends, and fault injection.
- **First-party `pkg/verify`** for bounded exhaustive state-space exploration (`explore`), temporal `liveness` under fairness, model conformance (`conform`), fail-first mutation gates (`verify.breaks`), and `@derive(verify.Statechart)` Mermaid `stateDiagram-v2` generation.
- **First-party `pkg/schedule` & `pkg/ratelimit`** for composable exponential backoff, jitter (`Full`, `Equal`, `Decorrelated`), cron schedules (`schedule.CronSchedule`), `RetryBudget` retry-storm protection, and token-bucket rate limiting.
- **Blood's deterministic VM + `std.sim`** (`std.tasks.Tasks.Deterministic`, `SimClock`, `std.sim.SimDisk`/`SimFs`) for bit-reproducible crash, lease-expiry, power-cut, and multi-worker race verification.

---

## Architecture

```mermaid
flowchart LR
    subgraph core["Pure Core (Zero Capabilities)"]
        state["flatline.state — Machine, Transition, pkg/verify"]
        patterns["flatline.patterns — SagaTracker, ConfidenceRoute, BatchTracker"]
    end

    subgraph kernel["Durable Execution Kernel"]
        workflow["flatline.workflow — 34-op Store, linear DispatchTicket, OCC"]
        runner["flatline.runner — Bounded Multi-Queue Worker Runtime"]
    end

    subgraph stores["Storage and Formal Conformance"]
        conformance["flatline.store.conformance — IntentProtocolModel + Trace Replay"]
        mem["Store.Memory — BTreeMap + Fault Injection"]
        sqlite["flatline.store.sqlite — bsqlite WAL + FULL"]
        pg["flatline.store.pg — pg + SKIP LOCKED (FFI-free)"]
    end

    subgraph ops["Operations and Control Plane"]
        telemetry["flatline.telemetry — Store.Instrumented (Prom + OTel)"]
        admin["flatline.admin — @derive(http.Api) Admin Routes"]
        cli["flatline.cli — Operator CLI + Interactive TUI"]
    end

    subgraph showcases["Demos, VOPR Simulator and Benchmarks"]
        demo["flatline.example.demo — Order Service + Web Control Room"]
        sim["flatline.sim — VOPR Chaos Engine + Live TUI"]
        bench["flatline.bench — -O3 Microbenchmarks + Heap Profile"]
    end

    state --> patterns
    state --> workflow
    workflow --> runner
    workflow --> mem
    workflow --> sqlite
    workflow --> pg
    conformance -.->|"verifies"| mem
    conformance -.->|"verifies"| sqlite
    conformance -.->|"verifies"| pg
    conformance -.->|"verifies"| telemetry
    workflow --> telemetry
    workflow --> admin
    sqlite --> cli
    pg --> cli
    runner --> demo
    telemetry --> demo
    admin --> demo
    runner --> sim
    telemetry --> sim
    sqlite --> sim
    pg --> sim
    runner --> bench
    sqlite --> bench
```

---

## Try It in 60 Seconds

Prefetch locked Blood `0.0.28` packages and pinned AWS-LC native archives once before running offline `--frozen` commands:

```sh
blood pkg fetch
```

### Minimal Single-Process Workflow (`run_local_until_idle`, Zero Daemon)

For CLIs, scripts, local agents, or crash-sweep tests that do not need a background worker pool, `flatline.workflow.run_local_until_idle` drives timers, signals, and linear `DispatchTicket`-fenced activities synchronously in one process (`caps: [.Clock]`):

```blood
// package.blood
Package {
    name: "my_app"
    version: "0.1.0"
    caps: [.Clock]
    deps: [
        Dep { name: "flatline.state", source: .Path { path: "../flatline/packages/state" } }
        Dep { name: "flatline.workflow", source: .Path { path: "../flatline/packages/workflow" }, caps: [.Clock] }
    ]
}
```

```blood
let report = flatline.workflow.run_local_until_idle(
    RefundMachine {},
    "wf-1",
    1,
    flatline.workflow.LocalRunOptions { queues: ["refunds"] },
    { _v, raw => raw.clone() },
    encode_refund_cmd,
    decode_refund_signal,
    { intent => flatline.workflow.LocalActivityOutcome.Succeeded { output_json: "rcpt-1" } },
)?
```

See the complete runnable test in [`packages/workflow/tests/local_runner_tests.blood`](packages/workflow/tests/local_runner_tests.blood) and exhaustive single/double-crash verification via `Store.Mortal` + `crash_sweep` in [`packages/stores/conformance/tests/crash_sweep_tests.blood`](packages/stores/conformance/tests/crash_sweep_tests.blood).

### Demo 1 — TigerBeetle-Style Workflow VOPR Cockpit (`flatline-sim`)

Launch the live deterministic multi-workflow simulator on `std.sim.SimFs` power-cut SQLite (`WAL + synchronous = FULL`) and watch 4 concurrent workflow families hammer bank accounts, inventory SKUs, leases, DLQs, and disk cuts in real time while a continuous oracle verifies all 6 invariants on every tick:

```sh
# Interactive TigerBeetle-style live TUI cockpit (80x24 compact or 120x36+ multi-panel)
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs

# Headless deterministic multi-seed chaos campaign with JSON summary
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:10 --store simfs --json
```

```text
╭──────────────────────────────────────────────────────────────────────────────╮
│ ⠋ FLATLINE // VOPR s=1 Combined SimFs              ✓ [ALL 6 INVARIANTS OK]   │
│ tick:64/120 wf:42/60 tx:148 0.6/t rl:2 vclk:+32s 120ms RUNNING               │
│ FLOW ▁▂▃▅▇▆▄▃▅▆█▇▅▄▃▂▃▅▇▆▄▃▅▆▄▃▂▁  PROG █████████░░░░░░░░░  53%              │
│ ── PIPELINES (4 CONCURRENT QUEUE FAMILIES) ───────────────────────────────── │
│ Payment Saga      ████████░░░░ act: 3 ok: 8 cmp: 2 esc: 0                    │
│ Order Fulfillment ███████░░░░░ act: 2 ok: 7 cmp: 1 esc: 0                    │
│ Doc Pipeline      █████████░░░ act: 2 ok: 8 rej: 2 esc: 0                    │
│ Batch ETL         ███████░░░░░ act: 1 ok: 6 cmp: 0 esc: 0                    │
│ ── CONSERVATION VAULT (LIVE ACCOUNT & SKU METERS) ────────────────────────── │
│ BANK 800000/800000 [✓ LOCKED]  CLR:1400                                      │
│ A0 ████░░░░ 98k  A1 █████░░░ 104k  A2 ███░░░░░ 96k  A3 █████░░░ 102k         │
│ A4 ████░░░░ 99k  A5 █████░░░ 101k  A6 ████░░░░ 97k  A7 █████░░░ 101k         │
│ STOCK 240/240 [✓ LOCKED]  █av:194 ▓rs:12 ▒sh:34                              │
│ S0 ████████▓▒ 33/02/05  S1 ███████▓▒▒ 30/03/07  S2 ████████▓▒ 34/01/05       │
│ S3 ████████▓▒ 32/02/06  S4 ███████▓▒▒ 31/02/07  S5 ████████▓▒ 34/02/04       │
│ Double-Executions:0 │ UnknownOutcome:1/14 │ DLQ:0/3 │ Disk Crashes:4         │
│ ── CHAOS EVENT FEED ──────────────────────────────────────────────────────── │
│ [POWER CUT] tick=60 SimFs WAL+FULL cut verified -> reopened cleanly          │
│ [RECONCILE] tick=62 settled UnknownOutcome against ExternalWorld truth       │
│ Pause Storm: OFF │ Continuous Oracle: 6/6 invariants verified                │
│ [Space] Pause  [s] 10x Spike  [c] Crash  [r] Reconcile+DLQ                   │
│ [p] Pause Q  [d] Power Cut  [+/-] Speed  [q] Quit                            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

**Interactive chaos hotkeys:** `Space` (pause/resume) · `s` (10x traffic spike) · `c` (worker crash wave) · `r` (reconcile `UnknownOutcome` + replay DLQ) · `p` (toggle queue pause storm) · `d` (live `SimOp.CutState`-verified `SimFs` disk power cut & SQLite reopen) · `+/-` (adjust tick speed) · `q` (quit).

### Demo 2 — Live Order Fulfillment Web Control Room (`flatline-demo`)

Start the standalone order-fulfillment service backed by SQLite, `Store.Instrumented`, `flatline.runner`, and the mounted `flatline.admin` API, with two seeded orders (one normal, one simulated crash-on-charge):

```sh
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo
```

Then open **`http://127.0.0.1:8080/`** in your browser for the self-contained, zero-CDN dark-mode **Live Web Control Room**:

- **Interactive Order Launcher:** Fire a **Normal Order**, a **Crash-on-Charge Order** (`simulate_crash_on_charge: true`, driving a real `UnknownOutcome`), or a **10-Order Mixed Burst** against `POST /orders`.
- **Interactive SVG Statechart + Mermaid Drawer:** 8-phase `OrderMachine` SVG statechart lighting up with live workflow counts, click-to-filter phases, and an expandable `@derive(verify.Statechart)` Mermaid `stateDiagram-v2` drawer fetched from `GET /admin/v1/statecharts/order.fulfillment`.
- **`UnknownOutcome` Reconciliation & DLQ Replay Decks:** Inspect stuck `UnknownOutcome` intents and settle them live (`Confirm Succeeded`, `Confirm Not Executed`, `Confirm Failed`) or replay dead-lettered intents back to `Pending`.
- **Workflow Inspector & Immutable Audit Trail:** Click any workflow to inspect its decoded `OrderState` JSON, activity intents, and ordered audit log (`GET /admin/v1/workflows/{id}` & `/audit`).
- **Live Queue Controls & Prometheus KPIs:** Pause/resume `inventory`, `payments`, and `shipping` queues live (`POST /admin/v1/queues/{q}/{pause|resume}`) while watching real-time `GET /metrics` KPI cards and a 30-sample SVG throughput sparkline.

> You can also inspect or operate any SQLite or PostgreSQL Flatline store from the terminal with the native operator CLI & TUI (`flatline.cli.main`).

---

## Simulation results

`flatline.sim` concurrently drives **4 realistic workflow families** (`PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, and `BatchParentMachine`/`BatchChildMachine`) under worker crashes, lease expiry, transient store faults, duplicate submissions/webhooks, queue pause storms, DLQ replays, and abrupt `SimFs` disk power cuts across **all 4 storage backends**.

Historical measurements from Flatline 0.1.0 on Blood 0.0.28, using the release-optimized `flatline-sim` binary (`blood --frozen build --release flatline.sim.main`):

| Campaign | Backend & Profile | Seeds | Workflows | Transitions | Worker Crashes / Reconciled | DLQ Replays | Disk Power Cuts Survived | Throughput | Violations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Multi-profile chaos | `Store.Memory` (`steady`, `spike`, `chaos`, `combined`) | 200 | 13,239 | 45,559 | 4,454 / 4,524 | 638 | 0 | **6.98k–9.95k wf/s** | **0** |
| Sudden power-cut soak | `SimFs` SQLite WAL+FULL (`combined`, `chaos`) | 50 | 3,307 | 11,421 | 1,575 / 1,575 | 184 | **220** | **411–437 wf/s** | **0** |
| Real NVMe disk soak | Disk `Store.Sqlite` WAL+FULL (`combined`, 200t, 80wf) | 5 | 681 | 2,287 | 236 / 236 | 37 | 0 | **59.3 wf/s** (~200 tx/s) | **0** |
| Dual-pool Postgres soak | Live PostgreSQL 16 `Store.Postgres` (`combined`, 120t, 40wf) | 3 | 189 | 699 | 75 / 75 | 20 | 0 | **11.3 wf/s** (2 pools) | **0** |
| **Primary 4-Backend Subtotal** | **All 4 backends (`all_drained: true`)** | **258** | **17,416** | **59,966** | **6,340 / 6,410** | **879** | **220** | — | **0** |
| Extended adversarial stress | 300 extra `Memory` + 10 heavy 200-wf `Memory` + 10 heavy 80-wf `SimFs` `chaos` | 320 | 24,181 | 84,516 | 12,855 / 13,043 | 1,391 | **80** | — | **0** |
| **Combined Campaign Total** | **578 seeds · 0 double executions · 100% clean drain** | **578** | **41,597** | **144,482** | **19,195 / 19,453** | **2,270** | **300** | — | **0** |

*Note: On `Store.Memory`, `unknown_outcomes_reconciled` exceeds `worker_crashes_injected` because transient `Store.Memory` fault injection (including failures on `complete_activity` after an external side effect has run) also triggers lease-expiry `UnknownOutcome` recovery, which reconciles cleanly against `ExternalWorld` truth with zero double executions.*

### 6 Continuously Enforced Invariants

The [simulation oracle](packages/sim-core/oracle/verify.blood) checks these properties within each simulated world. Drain checks apply at campaign end. Simulated disk cuts exercise a storage model and do not establish hardware power-loss behaviour.

1. **`no_double_execution`** — Zero duplicate external side-effect executions across crashes, lease expiries, retries, duplicate webhooks, and power-cut restarts.
2. **`money_conserved`** — Across all 8 bank accounts (`A0..A7`) plus pending clearing escrow, total money remains locked at `800,000` on every tick and after drain.
3. **`inventory_conserved`** — Across all 6 SKUs (`S0..S5`), `available + reserved + shipped` remains locked at `40` per SKU (`240` total) with zero leaked reservations on drain.
4. **`unknown_outcome_soundness`** — Every crashed or lease-expired `InFlight` intent transitions through `UnknownOutcome` and never re-executes before explicit reconciliation against external truth.
5. **`store_invariants`** — Contiguous 1-based audit sequences, monotonic `TransitionAccepted` revisions, valid machine invariants on every decoded snapshot, and consistent intent/envelope linkage.
6. **`liveness_drained`** — At campaign end, zero `DeadLetter` intents, zero paused queues, zero due unfired timers, and zero unacknowledged signals remain.

---

## Performance, Zero-Alloc Guards & Memory Profile

### Native `-O3` Microbenchmarks (`blood --frozen bench`)

Measured on Apple arm64 with Blood `0.0.28` (`blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20`):

| Benchmark | Median | p95 | Peak RSS |
| --- | ---: | ---: | ---: |
| `bench_sqlite_u64_codec` | **0.82 ns/iter** | 1.13 ns/iter | 1.9 MiB |
| `bench_patterns_saga_lifecycle` | **29.05 ns/iter** | 30.84 ns/iter | 1.9 MiB |
| `bench_patterns_confidence_route_and_batch` | **29.62 ns/iter** | 30.06 ns/iter | 1.9 MiB |
| `bench_workflow_idempotency_key` | **36.50 ns/iter** | 38.10 ns/iter | 1.9 MiB |
| `bench_state_run_events` | **40.96 ns/iter** | 41.46 ns/iter | 1.9 MiB |
| `bench_workflow_retry_schedule` | **66.68 ns/iter** | 68.31 ns/iter | 1.9 MiB |
| `bench_workflow_envelope_json_roundtrip` | **805.8 ns/iter** | 846.8 ns/iter | 2.0 MiB |
| `bench_store_memory_transition_and_claim` | **1,531.8 ns/iter** | 1,558.9 ns/iter | 2.1 MiB |

### Zero-Allocation Guards & Live-Heap Profile

- **`@budget(max_heap_allocs: 0)` hot-path regression guards:** Enforced in tests across [`packages/state/state_tests.blood`](packages/state/state_tests.blood) (`Machine.step` & `Transition` predicates), [`packages/patterns/tests/unit/pipeline_verify_tests.blood`](packages/patterns/tests/unit/pipeline_verify_tests.blood) (`evaluate_confidence_route` & `BatchTracker` convergence), [`packages/stores/sqlite/tests/core/codec_schema_tests.blood`](packages/stores/sqlite/tests/core/codec_schema_tests.blood), and [`packages/stores/pg/tests/core/codec_schema_tests.blood`](packages/stores/pg/tests/core/codec_schema_tests.blood) (order-preserving XOR-biased `u64 <-> i64` SQL codecs).
- **Deterministic multi-stage allocation profile (`blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum`):**
  - `wall 9.37 ms` · `allocs 43.3K` (`20.4 MiB`, `493.5 B/alloc`)
  - **`HEAP LIVE (at exit): count 0, bytes 0B, peak 1.7 MiB`**

### Plain-English Capacity Guide

- **Single-node SQLite (`Store.Sqlite`, WAL + `synchronous = FULL`):** Zero-ops embedded durability (~60 chaotic multi-step workflows/s / ~200 fsynced durable transitions/s on NVMe in single-writer mode). Well suited for CLI operators, single-node services, edge/local agents, and integration testing.
- **Horizontally scaled PostgreSQL 16 (`Store.Postgres`, `FOR UPDATE SKIP LOCKED`):** Multi-worker concurrent claiming and reaper recovery across independent worker nodes with PgBouncer `stmt_cache: .Off` compatibility.
- **Long-lived parked workflows:** Workflows waiting on durable timers, cron schedules, or external signals consume only database rows (no pinned threads or fibers), scaling naturally to millions of parked instances.
- **Snapshot sizing best practice:** Keep serialized `state_json` compact — store large payloads (PDFs, images, model artifacts) in object storage and persist references/checksums in workflow state so OCC commits and JSON round-trips stay sub-millisecond.

---

## Workspace Packages

The [workspace](workspace.blood) contains 16 packages at version `0.1.1`. The [handbook](docs/handbook.md) explains how to regenerate the public API reference from their declarations.

| Package | Path | Capabilities | Responsibility |
| --- | --- | --- | --- |
| `flatline.state` | [`packages/state/`](packages/state/) | `caps: []` | Pure `Machine<S, E, Cmd>` contract, explicit `Transition<S, Cmd>` (`Accepted`/`Ignored`/`Rejected`), `run_events`, `pkg/verify` (`MachineModel<M, S, Cmd>`, `verify_spec`) + `@derive(verify.Statechart)` Mermaid bridge, and `@budget(max_heap_allocs: 0)` guards. Zero I/O, WASM-friendly. |
| `flatline.workflow` | [`packages/workflow/`](packages/workflow/) | `caps: [.Clock]` | Durable multi-worker kernel: versioned `std.json` envelopes & upcasting, business-key deduping, injective keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), priority queues, heartbeats, monotonic `attempt` fencing vs. resettable `retry_attempt`, sealed `linear struct DispatchTicket`, `UnknownOutcome` recovery + reconciliation, `DeadLetter` replay, atomic outbox signals, durable timers/cron (`schedule.CronSchedule`), leased signals (`SignalRequest`, `send_signal`), converging `BatchBarrier`s, synchronous zero-daemon `run_local_until_idle`, `Filter` queries, `pkg/schedule` retries/budgets, and 34-op `Store` `service` + `Store.Memory`. |
| `flatline.store.conformance` | [`packages/stores/conformance/`](packages/stores/conformance/) | `caps: [.Clock]` | Bounded intent protocol model, store trace replay (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, effectful `verify_store_conformance` for SQLite, Postgres, and external adapters), and `Store.Mortal` + `crash_sweep` exhaustive single/double-crash harness. |
| `flatline.store.sqlite` | [`packages/stores/sqlite/`](packages/stores/sqlite/) | `caps: [.Fs, .Clock, .Random, .Stdio]` | Zero-ops durable 34-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` with cached WAL settle (`SyncDurability.Ordered` default + opt-in `FullFsync`), parent-dir sync, jittered 5s `Error.Busy` retry, fast fail-closed `Store.open_read_only` / `Store.SqliteView`, `transaction_immediate` atomicity, `@budget(max_heap_allocs: 0)` XOR-biased `u64 <-> i64` codec, and every-FS-edge `SimFs` `Power`/`Read`/`Repeat` durability tests. Free of crypto/TLS/HTTP/TUI deps. |
| `flatline.store.pg` | [`packages/stores/pg/`](packages/stores/pg/) | `caps: [.Clock, .Fs, .Net, .Random]` | Multi-worker durable 34-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool`. FFI-free, backend-agnostic library threading `needs { crypto.Crypto, tls.Tls }` with advisory-locked idempotent schema init, authoritative server `clock_timestamp()` across claim/heartbeat/timer/recovery/reconcile/replay/retry paths, prepared-statement/CTE RTT fusion, `COLLATE "C"` ordering, `@budget(max_heap_allocs: 0)` `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` claiming/recovery, PgBouncer `stmt_cache: .Off` support, intent protocol replay, and multi-worker E2E tests. *(Pre-alpha caution below.)* |
| `flatline.runner` | [`packages/runner/`](packages/runner/) | `caps: [.Clock, .Scheduler]` | Bounded multi-queue worker runtime (`Config`, `QueueConfig`, `Stats`) over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule`: `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, transient-error backoff (`TransientBackoff`), multi-version `definition_versions` dispatch, `ClusterAdmission` cluster-wide concurrency/rate service hook (`Unlimited`, `Memory`), pre-claim rate limiting with idle/paused refund, `RetryBudget` support, reaper/timer/signal loops with per-signal isolation, and graceful mid-flight drain in `run_until_cancelled`. |
| `flatline.patterns` | [`packages/patterns/`](packages/patterns/) | `caps: []` | Pure, JSON-serializable, `pkg/verify`-embeddable patterns: LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), converging `BatchTracker` (`apply_barrier_report`), and round/token-fenced HITL `PromptTracker<Q, A>` (`AnswerSchema`, deterministic FNV-1a short codes), with bounded `pkg/verify` proofs, `@budget(max_heap_allocs: 0)` guards, and reference suites. |
| `flatline.telemetry` | [`packages/telemetry/`](packages/telemetry/) | `caps: [.Clock, .Env, .Random]` | Composable `Store.Instrumented` layer (`Config`, `Recorder`, `Recorder.export_prometheus`, `Recorder.refresh_gauges`, `Recorder.sync_from_store`, `Recorder.span_processor`) over `std.Log`, `pkg/metrics` (9 Prometheus counters, histograms, and live operational queue-age/expired-lease/unresolved gauges in exposition format 0.0.4), and `pkg/otel` (`otel.SpanStatus`), verified against `flatline.store.conformance`. Free of `http`, `tls`, `.Net`, `.Process`, and `.Scheduler` deps. |
| `flatline.admin` | [`packages/admin/`](packages/admin/) | `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]` | Embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for workflow/audit/barrier/statechart inspection, DLQ & `UnknownOutcome` triage, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume. *(Pre-alpha caution below.)* |
| `flatline.cli` | [`apps/cli/`](apps/cli/) | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]` | Native SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with human text & `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized rendering and background `Store` worker fiber. Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Pre-alpha caution below.)* |
| `flatline.dev` | [`apps/dev-cli/`](apps/dev-cli/) | `caps: [.Clock, .Env, .Fs, .Process, .Random, .Stdio]` | Developer CLI for project setup, agent discovery and read-only catalogue access over MCP. |
| `flatline.example.demo` | [`apps/demo/`](apps/demo/) | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]` | Standalone order-fulfillment service (`OrderMachine`, `@derive(http.Api)` `Api` + `Api.Live`, offline dark-mode Live Web Control Room at `GET /` in `ui.blood`) wiring SQLite/PostgreSQL, `Store.Instrumented` (`/metrics`), `flatline.runner`, `/health`, deduplicated `POST /orders`, and mounted `/admin` (`--sqlite`, `--pg`, `--port`, `--seed-demo`). Wires AWS-LC once at root `main()`. *(Pre-alpha caution below.)* |
| `flatline.bench` | [`apps/bench/`](apps/bench/) | `caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]` | Dedicated microbenchmark and allocation-profiling package (`entry: "flatline.bench.profile_main"`) containing 8 pure `blood bench` hot-path benchmarks and deterministic `blood profile --alloc --heap-live` workload (`0B` live heap at exit). Free of `http`, `tls`, and crypto deps. |
| `flatline.sim.core` | [`packages/sim-core/`](packages/sim-core/) | `caps: [.Clock, .Scheduler]` | Shared workflow models, simulation world, invariant checks and interactive sessions for native and browser runs. |
| `flatline.sim.wasm` | [`packages/sim-wasm/`](packages/sim-wasm/) | `caps: [.Clock, .Scheduler]` | Browser ABI for simulation sessions, actions, statecharts and result buffers. |
| `flatline.sim` | [`apps/sim/`](apps/sim/) | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]` | Deterministic VOPR multi-workflow simulator, `flatline-sim` CLI (`run`, `tui`, `statecharts`), and TigerBeetle-style interactive `pkg/tui` + `pkg/terminal` cockpit (live sparklines, 8-account bank & 6-SKU conservation bars, rolling chaos event feed, `SimOp.CutState`-verified `d` power cut). Drives 4 workflow families across `Memory`, `Sqlite`, `SimFs` (`SimOp.Cut`/`CutCrash` + `SimFsFaults`), and dual-pool `Postgres` while checking 6 continuous invariants. Wires AWS-LC once at root `main()`. *(Pre-alpha caution below.)* |

---

## Commands & Verification Gates

Run from the repository root:

```sh
# First-time setup: prefetch locked packages and pinned AWS-LC native archives before --frozen
blood pkg fetch

# Standard offline finish gate: workspace/roadmap/trace validators, typecheck, lexicon lint, dead-code check, and native binaries
bun scripts/check-workspace.ts
bun scripts/check-roadmap.ts
bun scripts/check-p0-trace.ts
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" \
  && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" \
  && "$OUT_DIR/flatline" --version \
  && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" \
  && "$OUT_DIR/flatline-demo" --version \
  && "$OUT_DIR/flatline-demo" --help >/dev/null \
  && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" \
  && "$OUT_DIR/flatline-sim" --version \
  && "$OUT_DIR/flatline-sim" --help >/dev/null \
  && "$OUT_DIR/flatline-sim" run --profile combined --seeds 0:5 --store simfs --json >/dev/null \
  && rm -rf "$OUT_DIR"

# Offline test suites: native, deterministic VM, 100-seed VM fuzzing, state model checks, and release + underflow guard
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm packages/state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# VOPR workflow simulations, statechart export, and live TUI cockpit
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:10 --store simfs --json
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs
blood --frozen run flatline.sim.main -- statecharts --json

# Standalone order-fulfillment demo + Live Web Control Room (http://127.0.0.1:8080/)
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo

# Microbenchmarks & allocation profiling (offline)
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum

# Live PostgreSQL 16 conformance, concurrency, runner E2E & dual-pool soak tests (requires Postgres 16)
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

---

## Pre-Alpha Maturity & Security Disclosure

Flatline **`v0.1.1`** targets **Blood `0.0.28`**, which is early pre-alpha with no backward-compatibility guarantee before `1.0`, and whose crypto and TLS packages and bindings (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain unaudited.

- **11 of 16 workspace packages** (`flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.store.conformance`, `flatline.store.sqlite`, `flatline.runner`, `flatline.telemetry`, `flatline.bench`, `flatline.sim.core`, `flatline.sim.wasm` and `flatline.dev`) do not link Blood’s crypto, TLS, HTTP or TUI packages. The developer CLI uses external tools including curl.
- **5 optional transport, ops, example, and simulation packages** use Blood `0.0.28`'s `pkg/pg` + `pkg/crypto` + `pkg/tls` (`flatline.store.pg` stays FFI-free and threads `needs { crypto.Crypto, tls.Tls }`), `pkg/http` (`flatline.admin`, `flatline.example.demo`), `pkg/tui` + `pkg/terminal` (`flatline.cli`, `flatline.sim`), and AWS-LC static bindings (`crypto.awslc` / `tls.awslc` wired once at root `main()` in `flatline.cli`, `flatline.example.demo`, and `flatline.sim`, while plaintext tests provide fail-closed `tls.Disabled`).
- Although `crypto.awslc` / `tls.awslc` back live binaries with AWS-LC v5.19.0 + Argon2 static archives, Blood `0.0.28` and its crypto/TLS bindings remain early pre-alpha and unaudited. **Keep production TLS termination and external API workloads behind established proxies/runtimes until Blood matures.**

---

## Documentation

- Documentation index & repository layout map: [docs/README.md](docs/README.md)
- Current state, completed hardening & path to 1.0: [docs/direction.md](docs/direction.md)
- Developer handbook & coding-agent workflow: [docs/handbook.md](docs/handbook.md) · [docs/agents.md](docs/agents.md)
- Core reliability plan, ticket register & upstream issue matrix: [docs/core-reliability.md](docs/core-reliability.md) · [docs/core-tickets/README.md](docs/core-tickets/README.md) · [docs/workflow-engine-issues.md](docs/workflow-engine-issues.md)
- Operator recovery, journal upgrades & fault rehearsals: [docs/p0-operators.md](docs/p0-operators.md) · [docs/p0-versions.md](docs/p0-versions.md) · [docs/p0-faults.md](docs/p0-faults.md)
- Statechart catalogue & Vessel portal: [docs/catalogue.md](docs/catalogue.md) · [docs/vessel.md](docs/vessel.md) · [docs/portal-architecture.md](docs/portal-architecture.md)
- Blood `0.0.28` ecosystem notes & release changelog: [docs/blood-ecosystem.md](docs/blood-ecosystem.md) · [CHANGELOG.md](CHANGELOG.md)

## License

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
