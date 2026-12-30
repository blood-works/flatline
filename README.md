<h1 align="center">
  <img src="assets/flatline-github.png" width="100%" alt="Flatline — Crash-resilient workflows written in Blood.">
</h1>

<p align="center">
  <a href="#why-flatline-exists">Why Flatline</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#core-safety-invariants">Safety invariants</a> ·
  <a href="#commands">Commands</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#license">License</a>
</p>

**Flatline `v0.1.0` — Crash-resilient state machines and durable workflows in native Blood (`0.0.28`).**

Flatline is a native Blood library for modelling long-running, side-effecting lifecycles — such as document ingestion and paid AI processing pipelines — where a process crash, network drop, or duplicate message must never corrupt state or silently double-execute external work.

## Why Flatline exists

Instead of porting a Rust proc-macro framework (like Statig) or a TypeScript fiber runtime (like Effect TS), Flatline is designed from first principles around what **Blood `0.0.28`** already gives you natively:

- **Typed enums + exhaustive `match`** for explicit states, events, and commands — adding an unhandled event fails at compile time, and nested Blood enums model hierarchical sub-states without macros.
- **Scoped `service` / `layer` (`needs` / `provide`) and typed `fails` rows** for swappable storage, clocks, crypto/TLS backends, and fault injection without building a custom effect monad.
- **Linear types (`linear struct DispatchTicket`)** so an in-flight external activity cannot be silently dropped on an early return or error path — the compiler forces every path to record success, failure, or `UnknownOutcome`.
- **First-party `pkg/verify`** for bounded exhaustive state-space exploration (`explore`), temporal `liveness` under fairness, fail-first mutation gates (`verify.breaks`), and `@derive(verify.Statechart)` Mermaid `stateDiagram-v2` generation.
- **First-party `pkg/schedule`** for composable exponential backoff, jitter (`Full`, `Equal`, `Decorrelated`), and `RetryBudget` gating.
- **Blood's deterministic test VM (`std.tasks.Tasks.Deterministic` + `SimClock` + `std.sim`)** for reproducible crash, lease-expiry, and dual-worker race simulation.

## Architecture

### Workspace Packages (`v0.1.0`)

Flatline `v0.1.0` ships 13 workspace members — 10 platform packages across core state machines, durable workflow execution, SQLite/PostgreSQL storage, bounded runner, reusable workflow patterns, and operational tooling (telemetry, HTTP admin API, and CLI/TUI), plus a runnable end-to-end example service (`examples/demo/`), a dedicated benchmark/profiling suite (`bench/`), and a deterministic VOPR workflow simulation & live TUI visualizer package (`sim/`) — all stamped `version: "0.1.0"` and verified at `0` workspace lint findings (`blood-lint.json` `{"lexicon": true, "allow": ["lex_stutter_error"]}`) and `0` dead code:

| Package | Path | Capabilities | Responsibility |
| --- | --- | --- | --- |
| `flatline.state` | `state/` | `caps: []` | Pure `Machine<S, E, Cmd>` contract, explicit `Transition<S, Cmd>` (`Accepted` / `Ignored` / `Rejected`), pure `run_events` trace runner, `pkg/verify` (`MachineModel<M, S, Cmd>`, `verify_spec` with `S: std.Storable`) + `@derive(verify.Statechart)` Mermaid bridge, and `@budget(max_heap_allocs: 0)` step/predicate guards. Zero I/O, WASM-friendly. |
| `flatline.workflow` | `workflow/` | `caps: [.Clock]` | Multi-worker durable kernel: versioned `std.json` envelopes & upcasting, business-key deduping, injective keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), priority queues, heartbeats, monotonic `attempt` fencing vs. resettable `retry_attempt`, sealed `linear struct DispatchTicket`, `UnknownOutcome` recovery + reconciliation, `DeadLetter` replay, atomic outbox signals, durable timers/cron (`schedule.CronSchedule`), leased signals (`SignalRequest`, `send_signal`), converging `BatchBarrier`s, `Filter` queries, `pkg/schedule` retries/budgets, and 29-op `Store` `service` + `Store.Memory`. |
| `flatline.store.conformance` | `stores/conformance/` | `caps: [.Clock]` | Reusable formal verification package (`IntentProtocolModel`, `verify.Spec.conform`, and effectful `verify_store_conformance` trace-replay harness for SQLite, Postgres, and external SurrealDB adapters). |
| `flatline.store.sqlite` | `stores/sqlite/` | `caps: [.Fs, .Clock, .Random, .Stdio]` | Zero-ops durable 29-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` (`.Random` for `bsqlite` `0.0.27` per-connection SQL RNG) with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, `@budget(max_heap_allocs: 0)`-guarded order-preserving XOR-biased `u64 <-> i64` SQLite integer codec, full `flatline.store.conformance` verification (memory & disk), and close/reopen durability tests. Free of crypto/TLS/HTTP/TUI deps. |
| `flatline.store.pg` | `stores/pg/` | `caps: [.Clock, .Fs, .Net, .Random]` | Multi-worker durable 29-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool`. FFI-free, backend-agnostic library threading `needs { crypto.Crypto, tls.Tls }` (`init_schema` & `Store.close` require `tls.Tls`; pool-acquiring ops require `crypto.Crypto, tls.Tls`), with advisory-locked idempotent schema initialization, `COLLATE "C"` ordering, `@budget(max_heap_allocs: 0)`-guarded XOR-biased order-preserving `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` concurrent claiming/recovery, PgBouncer `stmt_cache: .Off` support, full `flatline.store.conformance` verification, multi-worker concurrency proofs, and `flatline.runner` E2E tests. *(Uses `pkg/pg`, `pkg/crypto`, `pkg/tls` — see pre-alpha caution below.)* |
| `flatline.runner` | `runner/` | `caps: [.Clock, .Scheduler]` | Bounded multi-queue worker runtime (`Config`, `QueueConfig`, `Stats`) over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule`: `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused refund, `RetryBudget` support, reaper/timer/signal loops with per-signal error isolation, and graceful mid-flight drain in `run_until_cancelled`. |
| `flatline.patterns` | `patterns/` | `caps: []` | Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns: LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` (`apply_barrier_report`), backed by exhaustive `pkg/verify` proofs, `@budget(max_heap_allocs: 0)` hot-path guards, and end-to-end Legal Document Ingestion Pipeline and Financial Saga reference suites. |
| `flatline.telemetry` | `ops/telemetry/` | `caps: [.Clock, .Env, .Random]` | Composable `Store.Instrumented` telemetry layer (`Config`, `Recorder`, `Recorder.export_prometheus`, `Recorder.span_processor`) over `std.Log`, `pkg/metrics` (Prometheus text exposition), and `pkg/otel` (`otel.SpanStatus`), verified against `flatline.store.conformance`. Free of `http`, `tls`, `.Net`, `.Process`, and `.Scheduler` deps. |
| `flatline.admin` | `ops/admin/` | `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]` | Embeddable `@derive(http.Api)` HTTP/JSON administrative service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for workflow/audit/barrier/statechart inspection, DLQ & `UnknownOutcome` triage, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume. *(Uses `pkg/http` — see pre-alpha caution below.)* |
| `flatline.cli` | `ops/cli/` | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]` | Native SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with text & `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized untrusted text rendering and background `Store` worker fiber. Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Links `flatline.store.pg`, `crypto.awslc`, `tls.awslc` — see pre-alpha caution below.)* |
| `flatline.example.demo` | `examples/demo/` | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]` | Runnable order-fulfillment service (`OrderMachine`, `@derive(http.Api)` `Api` + `Api.Live`, `DemoExecutor`, `DemoDriver`, `entry: "flatline.example.demo.main"`) combining SQLite/PostgreSQL, `Store.Instrumented` (`/metrics`), `flatline.runner`, `/health`, deduplicated `POST /orders`, and mounted `flatline.admin.Api.Http.Routes` at `/admin` (`--sqlite`, `--pg`, `--port`, `--seed-demo`). Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Links `pkg/pg`, `pkg/http`, `crypto.awslc`, `tls.awslc` — see pre-alpha caution below.)* |
| `flatline.bench` | `bench/` | `caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]` | Dedicated microbenchmark and allocation-profiling package (`entry: "flatline.bench.profile_main"`) containing 8 pure `blood bench` hot-path benchmarks and a deterministic multi-stage `blood profile --alloc --heap-live` workload (`0B` live heap at exit). Free of `http`, `tls`, and crypto deps. |
| `flatline.sim` | `sim/` | `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]` | Deterministic VOPR-style multi-workflow simulator, `flatline-sim` CLI (`run`, `tui`, `statecharts`, `entry: "flatline.sim.main"`), and TigerBeetle-style interactive `pkg/tui` + `pkg/terminal` visualizer. Drives 4 concurrent workflow families (`PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, `BatchParentMachine`/`BatchChildMachine`) across `Store.Memory`, `Store.Sqlite`, `std.sim.SimDisk`/`SimFs` power-cut SQLite (`SimOp.Cut`/`SimOp.CutCrash` periodic power cuts + `SimFsFaults` `eio_at`/`read_eio_at`/`short_write_at` disk fault injection), and dual-pool `Store.Postgres` behind `Store.Instrumented`, continuously checking 6 invariants (`no_double_execution`, `money_conserved`, `inventory_conserved`, `unknown_outcome_soundness`, `store_invariants`, `liveness_drained`). Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Links `flatline.store.pg`, `pkg/tui`, `pkg/terminal`, `crypto.awslc`, `tls.awslc` — see pre-alpha caution below.)* |

## Core safety invariants

1. **Intent before dispatch:** Activity intents, durable timers, barriers, and state snapshots persist atomically in one `Store` transaction before any external side effect runs.
2. **Never silently retry `UnknownOutcome`:** Crashed or lease-expired `InFlight` activities transition to `UnknownOutcome` and enqueue an atomic outbox signal — blocking re-dispatch until explicit `reconcile_intent` (`ConfirmedSucceeded`, `ConfirmedNotExecuted`, or `ConfirmedFailed`).
3. **Compile-time ticket accounting:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`, so code holding an active dispatch cannot return without consuming it.
4. **Fencing, optimistic concurrency & UTC wall time:** Transitions check `expected_revision` (including atomic `commit_noop_transition` for `Ignored`/`Rejected` and `AlreadyProcessed` protection against duplicate signal application); heartbeats and intent updates fence on monotonic `attempt` and `lease_owner`; all durable timestamps use UTC `std.sys.Clock.wall()`.

## Verified stress-test coverage (`flatline-sim`)

`flatline.sim` continuously exercises all 4 workflow families under worker crashes, lease expiry, transient store faults, duplicate submissions/webhooks, queue pause storms, DLQ replays, and abrupt `SimFs` disk power cuts across all storage backends — verified at **0 double executions, 0 invariant violations, and 100% clean drain** across the 258-seed campaign:

| Campaign | Store & Profile | Seeds | Workflows | Transitions | Worker Crashes / Reconciled | DLQ Replays | Disk Crashes Survived | Violations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Multi-profile chaos | `Store.Memory` (`steady`, `spike`, `chaos`, `combined`) | 200 | 13,239 | 45,559 | 4,454 / 4,524 | 638 | 0 | **0** |
| Sudden power-cut soak | `SimFs` SQLite WAL+FULL (`combined`, `chaos`) | 50 | 3,307 | 11,421 | 1,575 / 1,575 | 184 | **220** | **0** |
| Real NVMe disk soak | Disk `Store.Sqlite` WAL+FULL (`combined`, 200 ticks, 80 wf) | 5 | 681 | 2,287 | 236 / 236 | 37 | 0 | **0** |
| Dual-pool Postgres soak | Live PostgreSQL 16 `Store.Postgres` (`combined`, 120 ticks, 40 wf) | 3 | 189 | 699 | 75 / 75 | 20 | 0 | **0** |
| **Total** | **All 4 backends** | **258** | **17,416** | **59,966** | **6,340 / 6,410** | **879** | **220** | **0** |

*(In `Store.Memory`, `unknown_outcomes_reconciled` exceeds `worker_crashes_injected` by 70 because transient `Store.Memory` fault injection also triggers lease-expiry `UnknownOutcome` recovery, reconciled cleanly against `ExternalWorld` truth without double execution. An additional 320 adversarial stress seeds — 300 extra `chaos`/`combined` memory seeds, 10 high-volume 200-workflow memory chaos seeds, and 10 high-volume 80-workflow `SimFs` power-cut seeds — also passed with 0 violations.)*

## Status & maturity note

Flatline **`v0.1.0`** targets **Blood `0.0.28`** (early pre-alpha; no backwards compatibility before 1.0, and Blood's crypto/TLS packages and bindings remain unaudited). **8 of 13** workspace packages (`flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.store.conformance`, `flatline.store.sqlite`, `flatline.runner`, `flatline.telemetry`, and `flatline.bench`) are completely free of crypto, TLS, HTTP, and TUI dependencies. The 5 optional transport, ops, example, and simulation packages use Blood `0.0.28`'s `pkg/pg` + `pkg/crypto` + `pkg/tls` (`flatline.store.pg` stays FFI-free and threads `needs { crypto.Crypto, tls.Tls }`), `pkg/http` (`flatline.admin`, `flatline.example.demo`), `pkg/tui` + `pkg/terminal` (`flatline.cli`, `flatline.sim`), and AWS-LC static bindings (`crypto.awslc` / `tls.awslc` wired once at root `main()` in `flatline.cli`, `flatline.example.demo`, and `flatline.sim`, while plaintext tests provide fail-closed `tls.Disabled`). Although `crypto.awslc`/`tls.awslc` back live binaries with AWS-LC v5.19.0 + Argon2 static archives (replacing earlier OpenSSL/pure-Blood defaults), Blood `0.0.28` and its crypto/TLS bindings (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain early pre-alpha and unaudited. Keep production TLS termination and external API workloads behind established proxies/runtimes until Blood matures.

## Commands

Run from the repository root:

```sh
# First-time setup: prefetch locked packages and pinned AWS-LC native archives before --frozen
blood pkg fetch

# Offline workspace check, lint, native CLI + demo + simulation builds, tests, VM fuzzing & release underflow guard
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --version && "$OUT_DIR/flatline-demo" --help >/dev/null && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" && "$OUT_DIR/flatline-sim" --version && "$OUT_DIR/flatline-sim" --help >/dev/null && "$OUT_DIR/flatline-sim" run --profile combined --seeds 0:5 --store simfs --json >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# Run deterministic VOPR workflow simulations, export statecharts, or launch the live TUI
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:10 --store simfs --json
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs
blood --frozen run flatline.sim.main -- statecharts --json

# Microbenchmarks & allocation profiling (offline)
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum

# Run the standalone order-fulfillment demo service locally (in-memory SQLite + seeded orders)
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo
# Endpoints: GET /health, GET /metrics, POST /orders, GET /admin/v1/workflows, GET /admin/v1/statecharts/order.fulfillment

# Live PostgreSQL 16 conformance, concurrency & runner E2E tests
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

## Documentation

- Release changelog: [CHANGELOG.md](CHANGELOG.md)
- Platform design spec: [docs/superpowers/specs/2026-12-29-flatline-platform-design.md](docs/superpowers/specs/2026-12-29-flatline-platform-design.md)
- `v0.1.0` release readiness design & plan: [docs/superpowers/specs/2026-12-30-flatline-v010-release-design.md](docs/superpowers/specs/2026-12-30-flatline-v010-release-design.md) · [docs/superpowers/plans/2026-12-30-flatline-v010-release-plan.md](docs/superpowers/plans/2026-12-30-flatline-v010-release-plan.md)
- VOPR workflow simulation & live TUI design & plan: [docs/superpowers/specs/2026-12-30-flatline-workflow-simulation-design.md](docs/superpowers/specs/2026-12-30-flatline-workflow-simulation-design.md) · [docs/superpowers/plans/2026-12-30-flatline-workflow-simulation-plan.md](docs/superpowers/plans/2026-12-30-flatline-workflow-simulation-plan.md)
- Milestone 1 implementation plan: [docs/superpowers/plans/2026-12-29-flatline-m1-core-plan.md](docs/superpowers/plans/2026-12-29-flatline-m1-core-plan.md)
- Milestone 2 implementation plan: [docs/superpowers/plans/2026-12-29-flatline-m2-sqlite-runner-plan.md](docs/superpowers/plans/2026-12-29-flatline-m2-sqlite-runner-plan.md)
- Milestone 3 implementation plan: [docs/superpowers/plans/2026-12-29-flatline-m3-patterns-plan.md](docs/superpowers/plans/2026-12-29-flatline-m3-patterns-plan.md)
- Milestone 4a (`flatline.store.pg`) implementation plan: [docs/superpowers/plans/2026-12-29-flatline-m4a-pg-store-plan.md](docs/superpowers/plans/2026-12-29-flatline-m4a-pg-store-plan.md)
- Milestone 4b (`flatline.telemetry`, `flatline.admin`, `flatline.cli`) implementation plan: [docs/superpowers/plans/2026-12-29-flatline-m4b-ops-suite-plan.md](docs/superpowers/plans/2026-12-29-flatline-m4b-ops-suite-plan.md)
- Blood `0.0.28` ecosystem & constraint notes: [docs/blood-ecosystem.md](docs/blood-ecosystem.md)

## License

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
