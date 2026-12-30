# Flatline

Native Blood state machine and crash-resilient durable workflow library (`v0.1.0`), built idiomatically on Blood's standard library and first-party packages.

## Agent tooling, skills, and version targets

- **Skills (`.agents/skills/`):** Shared across OpenCode, Codex, and Gemini CLI:
  - `blood`: Official Blood `0.0.28` toolchain skill (`SKILL.md`, `references/`, `std.sig`, `pkg.sig`). Load before editing `.blood` files or package manifests.
  - `blood-engineering`: Verified Blood `0.0.28` companion playbook covering `pkg/verify`, `pkg/schedule`, `linear` + `service`/`layer` patterns, `crypto.Crypto`/`tls.Tls` capability injection, VM-vs-native concurrency & `std.sim` rules, testing/fuzzing/lint gotchas, and PR review traps. Load alongside `blood` for implementation and review work.
- **Lint config:** `blood-lint.json` (`{"lexicon": true, "allow": ["lex_stutter_error"]}`) enforces Blood's naming lexicon (including `0.0.28` `banned_knob_name` across public and non-public types/services/traits) across all 12 workspace packages (`ok: 0 lint findings`, `0 dead`).
- **Agent configs:** `.opencode/opencode.jsonc`, `.opencode/opencode-swarm.json`, `.gemini/settings.json`, `GEMINI.md`, and `.geminiignore`.
- **Release & pinned toolchain:** **Flatline `v0.1.0`** (`version: "0.1.0"` across all 12 workspace `package.blood` manifests; see `CHANGELOG.md`) targeting **Blood 0.0.28** (`workspace.blood`, `package.lock`, Clang 16+).
- **Ecosystem first:** Lean directly into Blood's standard library (`std.json`, `std.sync`, `std.sys.Clock`, `std.tasks`, `std.sim`, `std.time`, `std.Log`, `cli`, `linear` types, `service`/`layer`) and first-party packages (`pkg/verify` including `verify.Model` and `@derive(verify.Statechart)`, `pkg/schedule` including `Schedule`, `Driver`, and `RetryBudget`, `pkg/bsqlite`, `pkg/pg`, `pkg/sql`/`pkg/sql.pg`, `pkg/crypto`/`pkg/crypto.awslc`, `pkg/tls`/`pkg/tls.awslc`, `pkg/ratelimit`, `pkg/metrics`, `pkg/otel`, `pkg/http`, `pkg/tui`, and `pkg/terminal`). Do not reimplement primitives that `std` or `pkg/*` already provide.

## Workspace layout

12 workspace members (`10` platform packages + `examples/demo` + `bench`), all versioned `0.1.0`:

- `state/` (package `flatline.state`, `caps: []`): Pure, deterministic state transition contract (`Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`) plus a first-class `pkg/verify` model-checking (`MachineModel<M, S, Cmd>`, `verify_spec` with `S: std.Clone + std.Storable`) and `@derive(verify.Statechart)` bridge and `@budget(max_heap_allocs: 0)` step/predicate hot-path guards. Zero host capabilities, zero database/network/async/crypto/TLS dependencies, WASM-friendly.
- `workflow/` (package `flatline.workflow`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Durable multi-worker execution kernel with versioned JSON snapshot/audit envelopes (`std.json`), injective intent-before-dispatch keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), `linear struct DispatchTicket`, monotonic `attempt` fencing vs. resettable `retry_attempt`, explicit `UnknownOutcome` reconciliation & `DeadLetter` replay, durable timers/cron (`schedule.CronSchedule`), leased signals (`SignalRequest`, `send_signal`) with atomic outbox & OCC `commit_noop_transition`, converging `BatchBarrier`s, retry policies over `pkg/schedule`, `Filter` queries, and a non-generic 29-op `Store` `service` with a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer.
- `stores/conformance/` (package `flatline.store.conformance`, `caps: [.Clock]`): Reusable formal verification harness (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for `Store.Sqlite`, `Store.Postgres`, and external `Store.Surreal`).
- `stores/sqlite/` (package `flatline.store.sqlite`, `caps: [.Fs, .Clock, .Random, .Stdio]`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler]`): Zero-ops durable 29-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` (`.Random` for `bsqlite` `0.0.27` per-connection SQL RNG) with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, `@budget(max_heap_allocs: 0)`-guarded XOR-biased order-preserving `u64 <-> i64` SQLite integer codec, full `flatline.store.conformance` verification (memory & disk), and close/reopen durability tests. Zero crypto/TLS/HTTP/TUI deps.
- `stores/pg/` (package `flatline.store.pg`, `caps: [.Clock, .Fs, .Net, .Random]`, `test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]`): Multi-worker durable 29-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool`. FFI-free and backend-agnostic library threading `needs { crypto.Crypto, tls.Tls }` (`init_schema` & `Store.close` require `tls.Tls`; pool-acquiring ops require `crypto.Crypto, tls.Tls`), with advisory-locked idempotent schema init, `COLLATE "C"` ordering, `@budget(max_heap_allocs: 0)`-guarded XOR-biased order-preserving `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` concurrent claiming/recovery, PgBouncer `stmt_cache: .Off` compatibility, full `flatline.store.conformance` verification, multi-worker concurrency proofs, and `flatline.runner` E2E tests (`pg_tests.blood` uses `crypto.Unaudited` + fail-closed `tls.Disabled` to keep the library FFI-free and VM-testable). *(Pre-alpha caution: uses `pkg/pg`, `pkg/crypto`, and `pkg/tls`.)*
- `runner/` (package `flatline.runner`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler, .Stdio]`): Bounded multi-queue worker runtime (`Config`, `QueueConfig`, `Stats`) over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused token refund, `RetryBudget` support, reaper/timer/signal maintenance loops with per-signal isolation, and graceful mid-flight drain in `run_until_cancelled`.
- `patterns/` (package `flatline.patterns`, `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler, .Stdio]`): Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns — LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` (`apply_barrier_report`) — with exhaustive `pkg/verify` safety, liveness, mutation-gate, `@derive(verify.Statechart)` proofs, `@budget(max_heap_allocs: 0)` hot-path guards, and end-to-end Legal Document Ingestion Pipeline and Financial Saga (`Store.Sqlite` + `flatline.runner`) reference suites.
- `ops/telemetry/` (package `flatline.telemetry`, `caps: [.Clock, .Env, .Random]`, `test_caps: [.Clock, .Env, .Fs, .Random, .Stdio]`): Composable telemetry wrapper (`Store.Instrumented`, `Config`, `Recorder`, `Recorder.export_prometheus`, `Recorder.span_processor`) bridging `flatline.workflow.Store` onto `std.Log`, `pkg/metrics` (Prometheus text exposition), and `pkg/otel` (OTLP span recording with `otel.SpanStatus`) while preserving full 29-op store conformance. Since Blood `0.0.26` split `otel.http` out of `otel`, `flatline.telemetry` is completely free of `http`, `tls`, `.Net`, `.Process`, and `.Scheduler` deps.
- `ops/admin/` (package `flatline.admin`, `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock]`): Embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for inspecting workflows, audit logs, registered Mermaid statecharts, batch barriers, DLQ/unknown outcomes, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume. *(Pre-alpha caution: uses `pkg/http`.)*
- `ops/cli/` (package `flatline.cli`, `entry: "flatline.cli.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`, `test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]`): SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with human text & `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized rendering and background `Store` worker fiber. Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()` (AWS-LC v5.19.0 + Argon2 static archives; `cli_tests.blood` `@tag("pg")` exercises live Postgres 16 SCRAM via `crypto.awslc.{Sys, Live}` + `tls.Disabled`). *(Pre-alpha caution: links `flatline.store.pg`, `crypto.awslc`, and `tls.awslc`.)*
- `examples/demo/` (package `flatline.example.demo`, `entry: "flatline.example.demo.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]`, `test_caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]`): Standalone order-fulfillment example service (`OrderMachine`, `@derive(http.Api)` `Api` + `Api.Live`, `DemoExecutor`, `DemoDriver`) wiring SQLite/PostgreSQL storage, `Store.Instrumented` (`/metrics`), `flatline.runner`, `/health`, deduplicated `POST /orders`, and mounted `flatline.admin.Api.Http.Routes` at `/admin` (`--sqlite`, `--pg`, `--port`, `--seed-demo`). Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Pre-alpha caution: links `flatline.store.pg`, `flatline.admin`, `pkg/http`, `crypto.awslc`, and `tls.awslc`.)*
- `bench/` (package `flatline.bench`, `entry: "flatline.bench.profile_main"`, `caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]`, `test_caps: [.Clock, .Fs, .Random, .Scheduler]`): Dedicated benchmark and allocation-profiling package containing 8 pure `pub fn bench_*` microbenchmarks (`blood --frozen bench`) and deterministic multi-stage `profile_main` (`blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum`, verified `0B` live heap at exit). Completely free of `http`, `tls`, and crypto deps.
- `CHANGELOG.md`, `docs/blood-ecosystem.md`, `docs/superpowers/specs/`, and `docs/superpowers/plans/`: Release changelog, ecosystem notes, design specs, and implementation plans.

## Commands

Run from the repository root:

```sh
# First-time setup (prefetch locked packages and pinned AWS-LC native archives before --frozen)
blood pkg fetch

# Standard offline finish gate & native CLI + demo builds
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --help >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg

# VM fuzzing & release underflow guard (offline)
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# Microbenchmarks & allocation profiling (offline)
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum

# Live PostgreSQL 16 conformance, concurrency & E2E tests (requires Postgres 16)
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

## Safety and repo invariants

- **Never silently retry `UnknownOutcome`:** Crashed or lease-expired `InFlight` activities must transition to `UnknownOutcome` and require explicit reconciliation (`reconcile_intent`), never automatic re-dispatch.
- **Linear ticket accountability:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`; public callers must consume it via `complete_activity`, `fail_activity*`, or `mark_unknown_outcome`.
- **Fencing & optimistic concurrency:** Commits require matching `expected_revision`; intent updates require matching `expected_attempt` so stale workers cannot overwrite newer state.
- **Pre-alpha caution:** Blood `0.0.28` is early pre-alpha with no backward-compatibility guarantee before `1.0`, and its crypto/TLS packages and bindings (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain unaudited. **8 of 12** workspace packages (`state`, `patterns`, `workflow`, `stores/conformance`, `stores/sqlite`, `runner`, `ops/telemetry`, and `bench`) are completely free of crypto, TLS, HTTP, and TUI dependencies. The 4 optional transport/ops/example packages use `pkg/pg` + `pkg/crypto` + `pkg/tls` (`flatline.store.pg` threads `needs { crypto.Crypto, tls.Tls }` FFI-free), `pkg/http` (`flatline.admin`, `flatline.example.demo`), and AWS-LC static bindings (`flatline.cli`, `flatline.example.demo`, wired once at root `main()`, while plaintext tests provide fail-closed `tls.Disabled`). Keep production external API workloads and production TLS termination behind established proxies/runtimes until Blood matures.
- Keep `.swarm/` and `.swarm-worktrees/` untracked, and keep local changes uncommitted unless asked.
