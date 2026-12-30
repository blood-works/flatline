# Flatline

Native Blood state machine and crash-resilient durable workflow library, built idiomatically on Blood's standard library and first-party packages.

## Agent tooling, skills, and version targets

- **Skills (`.agents/skills/`):** Shared across OpenCode, Codex, and Gemini CLI:
  - `blood`: Official Blood `0.0.25` toolchain skill (`SKILL.md`, `references/`, `std.sig`, `pkg.sig`). Load before editing `.blood` files or package manifests.
  - `blood-engineering`: Verified Blood `0.0.25` companion playbook covering `pkg/verify`, `pkg/schedule`, `linear` + `service`/`layer` patterns, VM-vs-native concurrency rules, testing/fuzzing/lint gotchas, and PR review traps. Load alongside `blood` for implementation and review work.
- **Lint config:** `blood-lint.json` (`{"lexicon": true}`) enforces Blood's public API naming lexicon across workspace packages.
- **Agent configs:** `.opencode/opencode.jsonc`, `.opencode/opencode-swarm.json`, `.gemini/settings.json`, `GEMINI.md`, and `.geminiignore`.
- **Pinned version:** **Blood 0.0.25** (`workspace.blood`, Clang 16+).
- **Ecosystem first:** Lean directly into Blood's standard library (`std.json`, `std.sync`, `std.sys.Clock`, `std.tasks`, `std.time`, `std.Log`, `cli`, `linear` types, `service`/`layer`) and first-party packages (`pkg/verify` including `verify.Model` and `@derive(verify.Statechart)`, `pkg/schedule` including `Schedule`, `Driver`, and `RetryBudget`, `pkg/bsqlite`, `pkg/pg`, `pkg/sql`/`pkg/sql.pg`, `pkg/ratelimit`, `pkg/metrics`, `pkg/otel`, `pkg/http`, `pkg/tui`, and `pkg/terminal`). Do not reimplement primitives that `std` or `pkg/*` already provide.

## Workspace layout

- `state/` (package `flatline.state`, `caps: []`): Pure, deterministic state transition contract (`Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`) plus a first-class `pkg/verify` model-checking and `@derive(verify.Statechart)` bridge. Zero host capabilities, zero database/network/async dependencies, WASM-friendly.
- `workflow/` (package `flatline.workflow`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Durable multi-worker execution kernel with versioned JSON snapshot/audit envelopes (`std.json`), injective intent-before-dispatch keys, `linear struct DispatchTicket`, monotonic `attempt` fencing vs. resettable `retry_attempt`, explicit `UnknownOutcome` reconciliation & `DeadLetter` replay, durable timers/cron (`schedule.CronSchedule`), leased signals with atomic outbox & OCC `commit_noop_transition`, converging `BatchBarrier`s, retry policies over `pkg/schedule`, and a non-generic 29-op `Store` `service` with a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer.
- `stores/conformance/` (package `flatline.store.conformance`, `caps: [.Clock]`): Reusable formal verification harness (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for `Store.Sqlite`, `Store.Postgres`, and external `Store.Surreal`).
- `stores/sqlite/` (package `flatline.store.sqlite`, `caps: [.Fs, .Clock, .Stdio]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`): Zero-ops durable 29-op `Store.Sqlite` adapter on `pkg/bsqlite` with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, XOR-biased order-preserving `u64 <-> i64` SQLite integer codec, full `flatline.store.conformance` verification (memory & disk), and close/reopen durability tests.
- `stores/pg/` (package `flatline.store.pg`, `caps: [.Clock, .Fs, .Net, .Random]`, `test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]`): Multi-worker durable 29-op `Store.Postgres` adapter on `pkg/pg` + `pkg/sql.pg.Pool` with advisory-locked idempotent schema init, `COLLATE "C"` ordering, XOR-biased order-preserving `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` concurrent claiming/recovery, PgBouncer `stmt_cache: .Off` compatibility, full `flatline.store.conformance` verification, multi-worker concurrency proofs, and `flatline.runner` E2E tests. *(Pre-alpha caution: `flatline.store.pg` uses `pkg/pg`, whose SCRAM-SHA-256 authentication and optional TLS 1.3 rely on Blood `0.0.25`'s unaudited pre-alpha crypto/TLS; core packages `state`, `workflow`, `patterns`, and `runner` remain free of crypto/TLS deps.)*
- `runner/` (package `flatline.runner`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`): Bounded multi-queue worker runtime over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused token refund, `RetryBudget` support, reaper/timer/signal maintenance loops with per-signal isolation, and graceful mid-flight drain in `run_until_cancelled`.
- `patterns/` (package `flatline.patterns`, `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`): Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns — LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` — with exhaustive `pkg/verify` safety, liveness, mutation-gate, and `@derive(verify.Statechart)` proofs plus end-to-end Legal Document Ingestion Pipeline and Financial Saga (`Store.Sqlite` + `flatline.runner`) reference suites.
- `ops/telemetry/` (package `flatline.telemetry`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock, .Env, .Fs, .Random, .Stdio]`): Composable telemetry wrapper (`Store.Instrumented`, `Recorder`, `Recorder.export_prometheus`, `Recorder.span_processor`) bridging `flatline.workflow.Store` onto `std.Log`, `pkg/metrics` (Prometheus text exposition), and `pkg/otel` (OTLP span export) while preserving full 29-op store conformance. *(Pre-alpha caution: uses `pkg/otel` and `pkg/http`.)*
- `ops/admin/` (package `flatline.admin`, `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock]`): Embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for inspecting workflows, audit logs, registered Mermaid statecharts, batch barriers, DLQ/unknown outcomes, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume. *(Pre-alpha caution: uses `pkg/http`.)*
- `ops/cli/` (package `flatline.cli`, `entry: "flatline.cli.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`, `test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]`): SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with human text & `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized rendering and background `Store` worker fiber. *(Pre-alpha caution: links `flatline.store.pg` / `pkg/pg`.)*
- `docs/superpowers/specs/` and `docs/superpowers/plans/`: Design specs and implementation plans.

## Commands

Run from the repository root:

```sh
# Standard offline finish gate & native CLI build
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
OUT="$(mktemp -d)/flatline" && blood --frozen build flatline.cli.main -o "$OUT" && rm -rf "$(dirname "$OUT")"

# VM fuzzing & release underflow guard (offline)
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# Live PostgreSQL 16 conformance, concurrency & E2E tests (requires Postgres 16)
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

*(Optional local speedup on `0.0.25`: `BLOOD_DAEMON=1` keeps a resident compiler daemon warm for repeated `check`/`build` loops — keep it opt-in in your shell since `0.0.26` removes `blood daemon`.)*

## Safety and repo invariants

- **Never silently retry `UnknownOutcome`:** Crashed or lease-expired `InFlight` activities must transition to `UnknownOutcome` and require explicit reconciliation (`reconcile_intent`), never automatic re-dispatch.
- **Linear ticket accountability:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`; public callers must consume it via `complete_activity`, `fail_activity*`, or `mark_unknown_outcome`.
- **Fencing & optimistic concurrency:** Commits require matching `expected_revision`; intent updates require matching `expected_attempt` so stale workers cannot overwrite newer state.
- **Pre-alpha caution:** Blood `0.0.25` is early pre-alpha and its crypto/TLS packages are unaudited. Core packages (`state`, `workflow`, `patterns`, `runner`) remain free of crypto/TLS dependencies, while optional transport/ops packages use `pkg/pg` (`flatline.store.pg`, `flatline.cli`), `pkg/http` (`flatline.admin`, `flatline.telemetry`), and `pkg/otel` (`flatline.telemetry`), whose SCRAM-SHA-256 and optional TLS 1.3 rely on Blood `0.0.25`'s unaudited pre-alpha crypto/TLS; keep production external API workloads and production TLS termination on established runtimes/proxies until Blood matures.
- Keep `.swarm/` and `.swarm-worktrees/` untracked, and keep local changes uncommitted unless asked.
