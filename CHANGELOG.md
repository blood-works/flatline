# Changelog

All notable changes to Flatline are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-30

Initial release of Flatline targeting **Blood `0.0.25`** (`workspace.blood`, Clang 16+).

### Added

#### Core Packages
- **`flatline.state` (`state/`, `caps: []`)**: Pure, zero-I/O, WASM-friendly deterministic state machine contract (`Machine<S, E, Cmd>`, `Decision`, `Transition` with `Accepted`/`Ignored`/`Rejected`, `InvariantViolation`, `run_events`) plus a first-party `pkg/verify` model-checking bridge (`MachineModel`, `verify_spec`) and `@derive(verify.Statechart)` Mermaid `stateDiagram-v2` generation.
- **`flatline.workflow` (`workflow/`, `caps: [.Clock]`)**: Durable multi-worker execution kernel featuring versioned `std.json` snapshot/audit envelopes with upcasting, business-key deduplication (`init_workflow_deduped`), injective length-prefixed keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), sealed `linear struct DispatchTicket`, monotonic `attempt` fencing vs. resettable `retry_attempt`, explicit `UnknownOutcome` recovery and reconciliation (`reconcile_intent`), `DeadLetter` replay, atomic outbox signals, durable one-shot and cron timers (`schedule.CronSchedule`), leased signals (`SignalRequest`, `send_signal`, `claim_signals`, `ack_signal`), OCC `commit_noop_transition`, converging `BatchBarrier`s, `pkg/schedule` retry policies and `RetryBudget` support, and a non-generic 29-op `Store` `service` with a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer.
- **`flatline.patterns` (`patterns/`, `caps: []`)**: Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns — LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` (`apply_barrier_report`) — with exhaustive `pkg/verify` safety, liveness, mutation-gate, and `@derive(verify.Statechart)` proofs plus end-to-end Legal Document Ingestion Pipeline and Financial Saga reference suites.
- **`flatline.runner` (`runner/`, `caps: [.Clock, .Scheduler]`)**: Bounded multi-queue worker runtime (`Config`, `QueueConfig`, `Stats`, `run_until_cancelled`) over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, transitively linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused token refund, `RetryBudget` support, reaper/timer/signal maintenance loops with per-signal error isolation, and graceful mid-flight drain.

#### Storage & Formal Verification
- **`flatline.store.conformance` (`stores/conformance/`, `caps: [.Clock]`)**: Reusable formal verification harness (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for durable storage adapters).
- **`flatline.store.sqlite` (`stores/sqlite/`, `caps: [.Fs, .Clock, .Stdio]`)**: Zero-ops durable 29-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, order-preserving XOR-biased `u64 <-> i64` SQLite integer codec (`u64_to_sql_i64` / `sql_i64_to_u64`), full `flatline.store.conformance` verification (in-memory and disk), and close/reopen durability tests.
- **`flatline.store.pg` (`stores/pg/`, `caps: [.Clock, .Fs, .Net, .Random]`)**: Multi-worker durable 29-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool` with advisory-locked idempotent schema initialization, `COLLATE "C"` ordering, order-preserving XOR-biased `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` concurrent claiming/recovery, PgBouncer `stmt_cache: .Off` compatibility, full `flatline.store.conformance` verification, multi-worker concurrency proofs, and `flatline.runner` E2E tests.

#### Operations Tooling
- **`flatline.telemetry` (`ops/telemetry/`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler]`)**: Composable `Store.Instrumented` telemetry wrapper (`Config`, `Recorder`, `Recorder.export_prometheus`, `Recorder.span_processor`) bridging `flatline.workflow.Store` onto `std.Log`, `pkg/metrics` (Prometheus text exposition 0.0.4), and `pkg/otel` (OTLP span export) while preserving full 29-op store conformance.
- **`flatline.admin` (`ops/admin/`, `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`)**: Embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for inspecting workflows, audit logs, registered Mermaid statecharts, batch barriers, DLQ/unknown outcomes, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume.
- **`flatline.cli` (`ops/cli/`, `entry: "flatline.cli.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`)**: Native SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with human text and `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized rendering and background `Store` worker fiber.

#### Runnable Example, Benchmarks & Zero-Allocation Guards
- **`flatline.example.demo` (`examples/demo/`, `entry: "flatline.example.demo.main"`)**: Standalone order-fulfillment example service (`OrderMachine`, `@derive(http.Api)` `Api` + `Api.Live`, `DemoExecutor`, `DemoDriver`) wiring SQLite or PostgreSQL storage, `Store.Instrumented`, `flatline.runner`, `/health`, Prometheus `/metrics`, deduplicated `POST /orders`, and mounted `flatline.admin.Api.Http.Routes` at `/admin`, with `--sqlite`, `--pg`, `--port`, and `--seed-demo` flags and graceful `http.serve_on_signals` shutdown.
- **`flatline.bench` (`bench/`, `entry: "flatline.bench.profile_main"`)**: Dedicated benchmark and allocation-profiling package containing 8 pure `blood bench` microbenchmarks (`bench_state_run_events`, `bench_patterns_saga_lifecycle`, `bench_patterns_confidence_route_and_batch`, `bench_workflow_idempotency_key`, `bench_workflow_envelope_json_roundtrip`, `bench_workflow_retry_schedule`, `bench_store_memory_transition_and_claim`, `bench_sqlite_u64_codec`) plus a deterministic multi-stage `profile_main` entry point for `blood profile --alloc --heap-live --no-checksum` (`0B` live heap at exit).
- **`@budget(max_heap_allocs: 0)` hot-path regression guards**: Added zero-allocation test wrappers across `state/state_tests.blood` (`Machine.step` & `Transition` predicates), `patterns/pipeline_tests.blood` (`evaluate_confidence_route` & `BatchTracker` convergence), `stores/sqlite/sqlite_tests.blood`, and `stores/pg/pg_tests.blood` (`u64 <-> i64` SQL codecs).

### Changed

- **Pre-`0.1.0` Public API Lexicon Polish (`ok: 0 lint findings`, `0 dead`)**: Finalized all public names across the workspace to satisfy `blood-lint.json` (`{"lexicon": true}`) with zero lint findings and zero dead code:
  - `flatline.workflow`: `Filter` (from `WorkflowFilter`), `SignalRequest` + `send_signal(req: SignalRequest)` (replacing 4-`str` positional parameters), `new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, and `new_barrier_signal_id` (from `make_*`).
  - `flatline.store.sqlite`: `Store` handle (from `SqliteStore`) coexisting with `Store.Sqlite`.
  - `flatline.store.pg`: `Store` handle (from `PgStore`) coexisting with `Store.Postgres`.
  - `flatline.runner`: `Config` and `Stats` (from `RunnerConfig` and `RunnerStats`).
- **Workspace Manifest Versioning**: Stamped `version: "0.1.0"` across all 12 workspace `package.blood` manifests (`state`, `patterns`, `workflow`, `stores/conformance`, `stores/sqlite`, `stores/pg`, `runner`, `ops/telemetry`, `ops/admin`, `ops/cli`, `examples/demo`, `bench`).

### Security

- **Blood `0.0.25` Pre-Alpha Crypto/TLS Maturity Notice**: Blood `0.0.25` is early pre-alpha with no backwards-compatibility guarantee before `1.0`, and Blood's crypto and TLS packages are unaudited. Core and conformance packages (`flatline.state`, `flatline.workflow`, `flatline.patterns`, `flatline.runner`, `flatline.store.sqlite`, and `flatline.store.conformance`) remain free of crypto/TLS dependencies. Optional transport, ops, and example packages depend on Blood `0.0.25`'s `pkg/pg` (`flatline.store.pg`, `flatline.cli`, `flatline.example.demo`), `pkg/http` (`flatline.admin`, `flatline.telemetry`, `flatline.example.demo`), and `pkg/otel` (`flatline.telemetry`, `flatline.example.demo`), whose SCRAM-SHA-256 authentication and optional TLS 1.3 rely on unaudited pre-alpha crypto/TLS; `flatline.bench` (`bench/`) also transitively links `flatline.telemetry` (`pkg/otel`, `pkg/http`) as an internal offline profiling harness. Keep production TLS termination and external API workloads behind established proxies/runtimes until Blood matures.
