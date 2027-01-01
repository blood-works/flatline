# Flatline

Native Blood state machine and crash-resilient durable workflow library (`v0.1.1`), built idiomatically on Blood's standard library and first-party packages.

## Agent tooling, skills, and version targets

Use the skills in this checkout’s `.agents/skills/` directory. Codex may list a global `blood` skill with the same name. Resolve it by repository path and check that `.agents/skills/blood/.version` matches `workspace.blood`. If the name is ambiguous, read the linked files directly.

- Load [`blood`](.agents/skills/blood/SKILL.md) before editing Blood files or manifests and when diagnosing compiler errors. Use its `std.sig`, `pkg.sig`, examples and references for Blood 0.0.28.
- Load [`blood-engineering`](.agents/skills/blood-engineering/SKILL.md) alongside it for Blood implementation, testing, verification, profiling and review. Consult the [verification and scheduling](.agents/skills/blood-engineering/references/verify-and-schedule.md) or [testing, lint and performance](.agents/skills/blood-engineering/references/testing-lint-perf.md) reference as needed.
- Use [`flatline-frontend-design`](.agents/skills/flatline-frontend-design/SKILL.md) for the portal’s audience, brand and evidence. Pair it with [`design-taste-frontend`](.agents/skills/design-taste-frontend/SKILL.md) for new interfaces, redesigns and art direction. Preserve the requested scope and Vessel rendering constraints. Let the content determine page length. Keep generated studies outside the checkout.
- For UI polish, use [`frontend-design-deslop`](.agents/skills/frontend-design-deslop/SKILL.md) to remove generic patterns and [`ui-visual-composition`](.agents/skills/ui-visual-composition/SKILL.md) for hierarchy, spacing and alignment. Use [`design-systems-frontend-architecture`](.agents/skills/design-systems-frontend-architecture/SKILL.md) when fixing repeated inconsistencies. Check the rendered result with [`flatline-layout-qa`](.agents/skills/flatline-layout-qa/SKILL.md).
- For a specific UX problem, select the relevant [navigation, interaction, usability, writing or accessibility skill](.agents/README.md). Use the existing brief, visual identity and project constraints to resolve defaults. Read only the guidance needed for the task.
- [`frontend-design`](.agents/skills/frontend-design/SKILL.md) is an optional Anthropic reference for explicit requests.
- Load [`vesseljs`](.agents/skills/vesseljs/SKILL.md) for the `apps/web/` portal, its build, rendering, API proxy and deployment. Follow the [Vessel build guide](docs/vessel.md). For changes spanning the browser and Blood simulation, also use the two Blood skills.

- **Lint config:** `blood-lint.json` (`{"lexicon": true, "allow": ["lex_stutter_error"]}`) enforces Blood's naming lexicon (including `0.0.28` `banned_knob_name` across public and non-public types/services/traits) across the workspace.
- **Agent configs:** `.opencode/opencode.jsonc`, `.opencode/opencode-swarm.json`, `.gemini/settings.json`, `GEMINI.md`, and `.geminiignore`.
- **Release & pinned toolchain:** **Flatline `v0.1.1`** (`version: "0.1.1"` across all workspace `package.blood` manifests; see `CHANGELOG.md`) targeting **Blood 0.0.28** (`workspace.blood`, `package.lock`, Clang 16+) and **Bun 1.5+** across the entire repository (repo validators, verification harnesses, agent tooling, `apps/web` Vessel portal, and Docker web image; zero Python; no Node binary and no npm CLI; Bun 1.5 is the JS runtime).
- **Ecosystem first:** Lean directly into Blood's standard library (`std.json`, `std.sync`, `std.sys.Clock`, `std.tasks`, `std.sim`, `std.time`, `std.Log`, `cli`, `linear` types, `service`/`layer`) and first-party packages (`pkg/verify` including `verify.Model` and `@derive(verify.Statechart)`, `pkg/schedule` including `Schedule`, `Driver`, and `RetryBudget`, `pkg/bsqlite`, `pkg/pg`, `pkg/sql`/`pkg/sql.pg`, `pkg/crypto`/`pkg/crypto.awslc`, `pkg/tls`/`pkg/tls.awslc`, `pkg/ratelimit`, `pkg/metrics`, `pkg/otel`, `pkg/http`, `pkg/tui`, and `pkg/terminal`). Do not reimplement primitives that `std` or `pkg/*` already provide.

## Compiler-first development

For planning and delegation, consult [architecture](.agents/skills/flatline-architecture/SKILL.md) and [patterns](.agents/skills/flatline-patterns/SKILL.md). For in-memory event handling use [Blood state machines](.agents/skills/blood-state-machines/SKILL.md). Use `flatline --json recommend "task"` as guidance. Keep input-only predicates simple. Model state-dependent branching with flatline.state before considering storage. Use [review](.agents/skills/flatline-review/SKILL.md) to challenge the chosen layers and test failure paths. Run project installation tests in disposable applications only.

Use the [portable Flatline skill](.agents/skills/flatline/SKILL.md) and [agent workflow](docs/agents.md) for machines, workflows and catalogue tasks. Begin with the business invariant and a failing example. Ask the pinned compiler for relevant signatures, callers and affected tests before changing code.

```sh
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --callers flatline.workflow.reconcile_intent
blood --frozen --json test --list --skip-tag pg flatline.workflow.reconcile_intent
```

Replace the example with the symbol being changed. Use JSON diagnostics, `test --failed`, VM traces and replay tokens to resolve failures. Report refusals, exclusions, cached results and remaining gaps.

## Staged testing for core engine changes

Use the smallest relevant test selection during development. Batch related P0 fixes for wider verification. The requirements below are cumulative.

| When | Required verification |
| --- | --- |
| While editing | Reproduce the failure, run the focused regression and check the changed file with the frozen compiler. |
| After each engine fix | Run tests selected by the changed symbols and check the affected invariants, including failure paths outside the static call graph. |
| After every storage change | Exercise the affected behaviour on file-backed SQLite and live PostgreSQL 16, including changes to shared store rules. Use disposable databases. Check state, audit and outbox effects on success and rejection. |
| Before closing a P0 workstream | Run the full core suite below, including recovery and store conformance on both databases. Run affected historical journal tests immediately when changing persisted data or recovery semantics. |
| Before merging | Run the full workspace suite and required CI checks on the integrated revision. |
| Every release | Require all [CI safety checks](.github/workflows/ci.yml) on the release candidate, including native and VM runs, underflow guards, crash simulation, and [historical journal upgrades](docs/core-reliability.md) with parked and mid-flight workflows on both SQLite and live PostgreSQL. Keep the release compatibility requirements below. |

Run the core suite from the repository root with `FLATLINE_PG_URL` set to a disposable PostgreSQL 16 database.

```sh
(
  set -eu
  export BLOOD_NO_VERDICT_CACHE=1
  export FLATLINE_PG_URL="${FLATLINE_PG_URL:?Set a disposable PostgreSQL 16 test URL}"
  blood --frozen test --skip-tag pg packages/state packages/workflow packages/runner packages/stores
  blood --frozen test --tag pg packages/stores/pg
)
```

One person or chat owns each wider run. Run it in the background on an isolated snapshot while independent work continues. Record the exact source snapshot, toolchain, selection and results. Share evidence for the same snapshot and rerun affected checks after changes. A failed, timed-out, refused, empty or incomplete required run blocks that stage. Use uncached test verdicts for sign-off. Track progress by safety gaps closed and verified.

## Release compatibility

- Keep Flatline releases aligned with [Blood releases](https://github.com/anomalyco/blood/releases) for compatibility. Report both versions together. The package manifests give Flatline's version and `workspace.blood` pins the supported compiler. A higher Flatline number says nothing about support for a newer Blood compiler.
- Flatline `0.1.1` is a development version. Under [Semantic Versioning](https://semver.org/), `0.x` APIs can change. Target **Flatline 1.0.0 alongside Blood 1.0.0**. Wait for Blood's official stable release and Flatline's own readiness checks before promising a stable public API. A compiler release alone cannot certify Flatline.
- When Blood ships, verify the official tag and archive checksum. Test the candidate separately. Update the workspace pin, locked dependencies, CI, Docker builds, repository Blood skill and signatures, and the versions shown in the CLI, catalogue and portal together. Keep the last tested pair in use until the candidate passes. Retain the actual versions on historical measurements.
- Verify frozen checks and lint, native and VM tests, release guards, SQLite and live PostgreSQL conformance, simulation, WASM and portal checks. For 1.0 also document the public API and upgrade path. Prove that previous journals reopen, in-flight work resumes safely, and interrupted orders reconcile without loss or duplication. Keep `UnknownOutcome` parked until explicit reconciliation. Report gaps and failures.
- Plan a compatibility release for each supported Blood update. When proposing matching numbers, allow for Flatline fixes on the same compiler. For example, `0.0.28-flatline.1` and `0.0.28-flatline.2` are ordered prereleases below `0.0.28`. These examples would also sort below the current `0.1.1`. Preserve the existing version until a numbering change is agreed. Record each verified pair and breaking changes in the changelog.
- A compatibility check does not authorise a tag, publication or deployment.

## Workspace layout

[workspace.blood](workspace.blood) lists 11 libraries under `packages/` and five executable packages under `apps/`, all at version `0.1.1`. The web portal has its own `package.json` and `bun.lock` in `apps/web/`.

- `packages/state/` (package `flatline.state`, `caps: []`): Pure, deterministic state transition contract (`Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`) plus a first-class `pkg/verify` model-checking (`MachineModel<M, S, Cmd>`, `verify_spec` with `S: std.Clone + std.Storable`) and `@derive(verify.Statechart)` bridge and `@budget(max_heap_allocs: 0)` step/predicate hot-path guards. Zero host capabilities, zero database/network/async/crypto/TLS dependencies, WASM-friendly.
- `packages/workflow/` (package `flatline.workflow`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Durable multi-worker execution kernel with versioned JSON snapshot/audit envelopes (`std.json`), injective intent-before-dispatch keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), `linear struct DispatchTicket`, monotonic `attempt` fencing vs. resettable `retry_attempt`, explicit `UnknownOutcome` reconciliation & `DeadLetter` replay, durable timers/cron (`schedule.CronSchedule`), leased signals (`SignalRequest`, `send_signal`) with atomic outbox & OCC `commit_noop_transition`, converging `BatchBarrier`s, retry policies over `pkg/schedule`, `Filter` queries, and a non-generic 34-op `Store` `service` with a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer.
- `packages/stores/conformance/` (package `flatline.store.conformance`, `caps: [.Clock]`): Reusable formal verification harness (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for `Store.Sqlite`, `Store.Postgres`, and external `Store.Surreal`).
- `packages/stores/sqlite/` (package `flatline.store.sqlite`, `caps: [.Fs, .Clock, .Random, .Stdio]`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler]`): Zero-ops durable 34-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` (`.Random` for `bsqlite` `0.0.27` per-connection SQL RNG) with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, `@budget(max_heap_allocs: 0)`-guarded XOR-biased order-preserving `u64 <-> i64` SQLite integer codec, full `flatline.store.conformance` verification (memory & disk), and close/reopen durability tests. Zero crypto/TLS/HTTP/TUI deps.
- `packages/stores/pg/` (package `flatline.store.pg`, `caps: [.Clock, .Fs, .Net, .Random]`, `test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]`): Multi-worker durable 34-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool`. FFI-free and backend-agnostic library threading `needs { crypto.Crypto, tls.Tls }` (`init_schema` & `Store.close` require `tls.Tls`; pool-acquiring ops require `crypto.Crypto, tls.Tls`), with advisory-locked idempotent schema init, `COLLATE "C"` ordering, `@budget(max_heap_allocs: 0)`-guarded XOR-biased order-preserving `u64 <-> i64` `BIGINT` codec, `FOR UPDATE SKIP LOCKED` concurrent claiming/recovery, PgBouncer `stmt_cache: .Off` compatibility, full `flatline.store.conformance` verification, multi-worker concurrency proofs, and `flatline.runner` E2E tests (`pg_tests.blood` uses `crypto.Unaudited` + fail-closed `tls.Disabled` to keep the library FFI-free and VM-testable). *(Pre-alpha caution: uses `pkg/pg`, `pkg/crypto`, and `pkg/tls`.)*
- `packages/runner/` (package `flatline.runner`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler, .Stdio]`): Bounded multi-queue worker runtime (`Config`, `QueueConfig`, `Stats`) over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused token refund, `RetryBudget` support, reaper/timer/signal maintenance loops with per-signal isolation, and graceful mid-flight drain in `run_until_cancelled`.
- `packages/patterns/` (package `flatline.patterns`, `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler, .Stdio]`): Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns — LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` (`apply_barrier_report`) — with exhaustive `pkg/verify` safety, liveness, mutation-gate, `@derive(verify.Statechart)` proofs, `@budget(max_heap_allocs: 0)` hot-path guards, and end-to-end Legal Document Ingestion Pipeline and Financial Saga (`Store.Sqlite` + `flatline.runner`) reference suites.
- `packages/telemetry/` (package `flatline.telemetry`, `caps: [.Clock, .Env, .Random]`, `test_caps: [.Clock, .Env, .Fs, .Random, .Stdio]`): Composable telemetry wrapper (`Store.Instrumented`, `Config`, `Recorder`, `Recorder.export_prometheus`, `Recorder.span_processor`) bridging `flatline.workflow.Store` onto `std.Log`, `pkg/metrics` (Prometheus text exposition), and `pkg/otel` (OTLP span recording with `otel.SpanStatus`) while preserving full 34-op store conformance. Since Blood `0.0.26` split `otel.http` out of `otel`, `flatline.telemetry` is completely free of `http`, `tls`, `.Net`, `.Process`, and `.Scheduler` deps.
- `packages/admin/` (package `flatline.admin`, `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock]`): Embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Live`, `StatechartRegistry`) over `pkg/http` for inspecting workflows, audit logs, registered Mermaid statecharts, batch barriers, DLQ/unknown outcomes, explicit reconciliation, single/bulk DLQ replay, and queue pause/resume. *(Pre-alpha caution: uses `pkg/http`.)*
- `apps/cli/` (package `flatline.cli`, `entry: "flatline.cli.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`, `test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]`): SQLite/PostgreSQL operator CLI (`@derive(cli.Command)` with human text & `--json` output) and interactive `pkg/tui` + `pkg/terminal` dashboard with sanitized rendering and background `Store` worker fiber. Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()` (AWS-LC v5.19.0 + Argon2 static archives; `cli_tests.blood` `@tag("pg")` exercises live Postgres 16 SCRAM via `crypto.awslc.{Sys, Live}` + `tls.Disabled`). *(Pre-alpha caution: links `flatline.store.pg`, `crypto.awslc`, and `tls.awslc`.)*
- `apps/dev-cli/` (package `flatline.dev`, entry `flatline.dev.main`) builds the developer CLI. Use a separate prefix from the operator CLI. Exercise the installer in a disposable project.
- `apps/demo/` (package `flatline.example.demo`, `entry: "flatline.example.demo.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]`, `test_caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]`): Standalone order-fulfillment example service (`OrderMachine`, `@derive(http.Api)` `Api` + `Api.Live`, `DemoExecutor`, `DemoDriver`) wiring SQLite/PostgreSQL storage, `Store.Instrumented` (`/metrics`), `flatline.runner`, `/health`, deduplicated `POST /orders`, mounted `flatline.admin.Api.Http.Routes` at `/admin`, and an offline dark-mode Live Web Control Room at `GET /` (`apps/demo/ui.blood`: SVG statechart + Mermaid drawer, live `UnknownOutcome` reconciliation & DLQ replay, workflow/audit inspector, queue toggles, and Prometheus KPI sparkline; zero `innerHTML`) (`--sqlite`, `--pg`, `--port`, `--seed-demo`). Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. *(Pre-alpha caution: links `flatline.store.pg`, `flatline.admin`, `pkg/http`, `crypto.awslc`, and `tls.awslc`.)*
- `apps/bench/` (package `flatline.bench`, `entry: "flatline.bench.profile_main"`, `caps: [.Clock, .Env, .Fs, .Random, .Scheduler, .Stdio]`, `test_caps: [.Clock, .Fs, .Random, .Scheduler]`): Dedicated benchmark and allocation-profiling package containing 8 pure `pub fn bench_*` microbenchmarks (`blood --frozen bench`) and deterministic multi-stage `profile_main` (`blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum`, verified `0B` live heap at exit). Completely free of `http`, `tls`, and crypto deps.
- `packages/sim-core/` (`flatline.sim.core`, `caps: [.Clock, .Scheduler]`) holds the shared simulation flows, world, oracle and interactive session used by native and browser simulations.
- `packages/sim-wasm/` (`flatline.sim.wasm`, `caps: [.Clock, .Scheduler]`) exports the browser ABI. Check `lib.blood` and `error_slot.c` alongside `apps/web/src/engine/wasmBridge.ts` when changing buffer ownership or session handles.
- `apps/sim/` (package `flatline.sim`, `entry: "flatline.sim.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`, `test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]`): Deterministic VOPR-style multi-workflow simulation engine, `flatline-sim` CLI (`run`, `tui`, `statecharts`, `hub`, `worker`, `producer`, `serve`), and interactive TigerBeetle-style `pkg/tui` + `pkg/terminal` live cockpit (adaptive `80×24` / `120×36+` rounded layouts, 32-tick sparklines, live 8-account bank & 6-SKU conservation bars, 8-event chaos ring buffer, and `SimOp.CutState`-verified `d` power cut). Concurrently drives 4 realistic workflow families (`PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, and `BatchParentMachine`/`BatchChildMachine`) across `Store.Memory`, `Store.Sqlite`, `std.sim.SimDisk`/`SimFs` power-cut SQLite (`SimOp.Cut`/`SimOp.CutCrash` periodic power cuts + `SimFsFaults` `eio_at`/`read_eio_at`/`short_write_at` disk fault injection), and dual-pool `Store.Postgres` wrapped in `Store.Instrumented`, continuously verifying 6 invariants (`no_double_execution`, `money_conserved`, `inventory_conserved`, `unknown_outcome_soundness`, `store_invariants`, `liveness_drained`). Wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()` (`sim_crash_soak_tests.blood` `@tag("pg")` exercises live Postgres 16 dual-pool concurrent soak). *(Pre-alpha caution: links `flatline.store.pg`, `pkg/tui`, `pkg/terminal`, `crypto.awslc`, and `tls.awslc`.)*
- `apps/web/` is the Vessel/React portal. The home page and `/statecharts` share statecharts in `apps/web/src/features/flows/`. Live simulations run at `/reliability`. See [the portal architecture](docs/portal-architecture.md) for data ownership, loading and offline rules. For changes to simulation frames, check `apps/web/src/engine/contracts.ts` against both the WASM bridge and the live HTTP path through `apps/web/src/server/liveProxy.server.ts` and `apps/sim/live_http.blood`.
- `docs/` (100% pure Markdown documentation: [index](docs/README.md), [direction](docs/direction.md), [core reliability plan](docs/core-reliability.md), [blood ecosystem notes](docs/blood-ecosystem.md), guides, coverage tables, and ticket logs), `scripts/` (6 Bun `.ts` core validators + 3 POSIX shell helpers), `tools/agents/` (Bun `.ts` installer, Codex hooks, and benchmarks), `verify/` (executable Bun verification harnesses, fixtures, patches, trial kit, and saved evidence), and `CHANGELOG.md`.

## Commands

Run from the repository root:

```sh
# First-time setup (prefetch locked packages and pinned AWS-LC native archives before --frozen)
blood pkg fetch

# Full workspace checks and native builds before merge and release
bun scripts/check-workspace.ts
bun scripts/check-roadmap.ts
bun scripts/check-p0-trace.ts
bun test ./scripts/ ./verify/ ./tools/agents/
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --version && "$OUT_DIR/flatline-demo" --help >/dev/null && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" && "$OUT_DIR/flatline-sim" --version && "$OUT_DIR/flatline-sim" --help >/dev/null && "$OUT_DIR/flatline-sim" run --profile combined --seeds 0:5 --store simfs --json >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg

# Browser simulation and portal checks from .github/workflows/ci.yml
# Requires wasm32-capable Clang, wasm-ld, and Bun 1.5+. Run `bun install --frozen-lockfile` in apps/web/ on first setup.
bash apps/web/scripts/build-wasm.sh
bun apps/web/scripts/test-wasm-abi.mjs
(cd apps/web && bun run check && bun run build && bun run test:flows && bun run test:portal && bun run test:access && bun run test:proxy && bun run test:architecture)

# VOPR multi-seed stress simulation & interactive live TUI
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs
blood --frozen run flatline.sim.main -- statecharts --json

# VM fuzzing & release underflow guard (offline)
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm packages/state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# Microbenchmarks & allocation profiling (offline)
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum

# Live PostgreSQL 16 conformance, concurrency & E2E tests (requires Postgres 16)
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

## Safety and repo invariants

- **Never silently retry `UnknownOutcome`:** Crashed or lease-expired `InFlight` activities must transition to `UnknownOutcome` and require explicit reconciliation with the reviewed attempt (`reconcile_intent`), never automatic re-dispatch.
- **Linear ticket accountability:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`; public callers must consume it via `complete_activity`, `fail_activity*`, `dead_letter_activity`, or `mark_unknown_outcome`.
- **Fencing & optimistic concurrency:** Commits require matching `expected_revision`; intent updates require matching `expected_attempt` so stale workers cannot overwrite newer state.
- **Pre-alpha caution:** Blood `0.0.28` is early pre-alpha with no backward-compatibility guarantee before `1.0`, and its crypto/TLS packages and bindings (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain unaudited. **11 of 16** workspace packages (`state`, `patterns`, `workflow`, `packages/stores/conformance`, `packages/stores/sqlite`, `runner`, `packages/telemetry`, `bench`, `sim-core`, `sim-wasm` and `dev-cli`) do not link Blood’s crypto, TLS, HTTP or TUI packages. The developer CLI uses external tools including curl. The 5 optional transport/ops/example/sim packages use `pkg/pg` + `pkg/crypto` + `pkg/tls` (`flatline.store.pg` threads `needs { crypto.Crypto, tls.Tls }` FFI-free), `pkg/http` (`flatline.admin`, `flatline.example.demo`, `flatline.sim`), `pkg/tui` + `pkg/terminal` (`flatline.cli`, `flatline.sim`), and AWS-LC static bindings (`flatline.cli`, `flatline.example.demo`, `flatline.sim`, wired once at root `main()`, while plaintext tests provide fail-closed `tls.Disabled`). Keep production external API workloads and production TLS termination behind established proxies/runtimes until Blood matures.
- Keep `.swarm/` and `.swarm-worktrees/` untracked, and keep local changes uncommitted unless asked.
