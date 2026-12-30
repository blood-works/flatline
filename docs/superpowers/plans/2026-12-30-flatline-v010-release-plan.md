# Flatline `v0.1.0` Release Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Polish Flatline's public API to `0` workspace lint findings, ship a runnable end-to-end example service (`examples/demo/`), add `blood bench` + `blood profile` + `@budget(max_heap_allocs: 0)` benchmarks/guards (`bench/`), and prepare the `v0.1.0` release (`package.blood` versions, `CHANGELOG.md`, CI, and docs).

**Architecture:** Four sequential tasks on a single release-readiness branch: Task 1 resolves all 11 pre-existing `blood lint` lexicon/style advices across the 10 packages first; Task 2 adds `examples/demo/` mounting `flatline.admin` + `/metrics` + `flatline.runner` against final `v0.1.0` names; Task 3 adds `@budget(max_heap_allocs: 0)` guards in hot-path tests plus a dedicated `bench/` package (`blood bench` + `blood profile --alloc --heap-live`); Task 4 stamps `version: "0.1.0"` on every manifest, writes `CHANGELOG.md`, updates CI and docs, and verifies every offline + live Postgres 16 gate.

**Tech Stack:** Blood `0.0.25`, all 10 Flatline workspace packages, `pkg/verify`, `pkg/http` (`@derive(http.Api)`, `@http.mount`), `std` `cli`, `std.perf.Bencher`, `@budget(max_heap_allocs: 0)`, `blood bench`, `blood profile`.

**Spec:** [docs/superpowers/specs/2026-12-30-flatline-v010-release-design.md](../specs/2026-12-30-flatline-v010-release-design.md)

## Global Constraints

- **Pinned toolchain:** Blood `0.0.25` (`workspace.blood`, Clang 16+); `blood-lint.json` (`{"lexicon": true}`) remains unchanged and must produce `ok: 0 lint findings` across the entire workspace after Task 1 and through Task 4, with `0` dead code (`blood --frozen lint --dead`).
- **Core package isolation:** `state`, `patterns`, `workflow`, `runner`, and `stores/sqlite` remain free of crypto/TLS/HTTP/TUI deps; the 29-op `flatline.workflow.Store` service protocol semantics and formal conformance guarantees remain unchanged.
- **No silent-pass `@tag("pg")` tests:** Live Postgres tests fail fast when `FLATLINE_PG_URL` is unset or empty; offline runs use `--skip-tag pg`.
- **Blood `0.0.25` benchmark & budget rules:** `blood bench` functions must be `pub fn bench_*(mut b: std.perf.Bencher) -> u64` with zero `needs`/`fails`/`requires`/type params; `@budget(max_heap_allocs: 0)` must live on `priv fn` test wrappers (never on production hot functions where disabling inlining would hurt performance).
- **Blood `0.0.25` ownership & visibility rules:** Every item is explicitly `pub` or `priv`; linear handles are consumed via qualified `move` calls on every path; no `catch { _ => () }`; never name a `test` starting with `TypeName.`.

## Review Focus

1. **`Store` struct + `Store.Sqlite`/`Store.Postgres` layer coexistence & cross-package rename completeness (Task 1):** Renaming `SqliteStore`/`PgStore` → `Store`, `RunnerConfig`/`RunnerStats` → `Config`/`Stats`, `WorkflowFilter` → `Filter`, `make_*` → `new_*`, and `send_signal` → `send_signal(req: SignalRequest)` must leave zero stale symbol references across all 10 packages, `*_tests.blood` (including `@tag("pg")` tests), `AGENTS.md`, and `README.md`, and achieve `ok: 0 lint findings` workspace-wide. *(Pinned by Task 1.)*
2. **Runnable `examples/demo/` lifecycle, mounted admin routing, and clean shutdown (Task 2):** Mounting `flatline.admin.Api.Http.Routes` at `/admin` alongside `/health`, `/metrics`, and `POST /orders` must avoid route conflicts, expose valid Prometheus text with `Content-Type: text/plain; version=0.0.4; charset=utf-8`, register the rendered `@derive(verify.Statechart)` Mermaid diagram, execute orders end-to-end via `flatline.runner` + `Store.Instrumented`, and cleanly drain/close runner, HTTP server, telemetry recorder, and store on exit. *(Pinned by Task 2.)*
3. **Zero-allocation `@budget(max_heap_allocs: 0)` guards & real `blood bench` / `blood profile` execution (Task 3):** `@budget` wrappers must prove genuine zero-allocation behavior on hot pure helpers without disabling inlining on production functions; `blood --frozen bench` must run all 8 benchmarks under `-O3` without `unsupported_service_needs`; `blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum` must exit `0` with clean live-heap teardown. *(Pinned by Task 3.)*
4. **Release manifest consistency & CI coverage (Task 4):** All workspace `package.blood` files must declare `version: "0.1.0"` consistently with `flatline.cli --version` (`0.1.0`), `CHANGELOG.md` must accurately document all 10 shipped packages + `examples/demo` + `bench` and the pre-alpha crypto/TLS caveats, and CI must build both `flatline.cli.main` and `flatline.example.demo.main` plus smoke-run `blood --frozen bench`. *(Pinned by Task 4.)*

---

## File Map

| File | Responsibility |
|---|---|
| `workflow/{store,intent,coordination,engine,workflow_tests}.blood` | Rename `WorkflowFilter` → `Filter`, `make_*` → `new_*`, group `send_signal` 4-`str` params into `SignalRequest` |
| `stores/conformance/conformance.blood`, `stores/sqlite/*`, `stores/pg/*`, `runner/*`, `patterns/*`, `ops/{telemetry,admin,cli}/*` | Rename `SqliteStore`/`PgStore` → `Store`, `RunnerConfig`/`RunnerStats` → `Config`/`Stats`, update all call sites across workspace |
| `examples/demo/{package,workflow,server,main,demo_tests}.blood` | Standalone runnable order-fulfillment service combining SQLite/Postgres + `Store.Instrumented` + `flatline.runner` + mounted `flatline.admin` + `/metrics` |
| `state/state_tests.blood`, `patterns/pipeline_tests.blood`, `stores/sqlite/sqlite_tests.blood`, `stores/pg/pg_tests.blood` | Add `@budget(max_heap_allocs: 0)` regression test wrappers for pure zero-alloc hot paths |
| `bench/{package,benches,profile_main,bench_tests}.blood` | 8 `blood bench` microbenchmarks + `blood profile --alloc --heap-live` workload entry point + smoke test |
| All 12 `*/package.blood`, `workspace.blood`, `CHANGELOG.md`, `.github/workflows/ci.yml`, `AGENTS.md`, `README.md` | Add `version: "0.1.0"`, document `v0.1.0` release, add demo build + bench smoke to CI |

---

### Task 1: Pre-`v0.1.0` API Lexicon Polish (`ok: 0 lint findings` Workspace-Wide)

**Files:**
- Modify: `workflow/store.blood`, `workflow/intent.blood`, `workflow/coordination.blood`, `workflow/engine.blood`, `workflow/workflow_tests.blood`
- Modify: `stores/conformance/conformance.blood`, `stores/conformance/conformance_tests.blood`
- Modify: `stores/sqlite/store.blood`, `stores/sqlite/sqlite_tests.blood`
- Modify: `stores/pg/store.blood`, `stores/pg/codec.blood`, `stores/pg/pg_tests.blood`
- Modify: `runner/types.blood`, `runner/worker.blood`, `runner/maintenance.blood`, `runner/runtime.blood`, `runner/runner_tests.blood`
- Modify: `patterns/e2e_legal_pipeline_tests.blood`, `patterns/e2e_financial_saga_tests.blood`
- Modify: `ops/telemetry/telemetry.blood`, `ops/telemetry/telemetry_tests.blood`
- Modify: `ops/admin/admin.blood`, `ops/admin/admin_tests.blood`
- Modify: `ops/cli/commands.blood`, `ops/cli/tui_app.blood`, `ops/cli/main.blood`, `ops/cli/cli_tests.blood`
- Modify: `AGENTS.md`, `README.md`

**Interfaces:**
- Produces (exact final `v0.1.0` public names — zero lint findings):
  - `flatline.workflow.Filter` (replaces `WorkflowFilter`)
  - `flatline.workflow.new_idempotency_key` (replaces `make_idempotency_key`)
  - `flatline.workflow.new_intent_signal_id` (replaces `make_intent_signal_id`)
  - `flatline.workflow.new_intent_outbox_signal` (replaces `make_intent_outbox_signal`)
  - `flatline.workflow.new_timer_signal_id` (replaces `make_timer_signal_id`)
  - `flatline.workflow.new_barrier_signal_id` (replaces `make_barrier_signal_id`)
  - `flatline.workflow.SignalRequest { pub workflow_id: str, pub signal_id: str, pub signal_name: str, pub payload_json: str = "" }` (`@derive(Eq, Show)`) and `pub fn send_signal(req: SignalRequest) -> bool needs { Store, std.sys.Clock } fails { WorkflowError }` (replaces 4-`str` `send_signal`)
  - `flatline.store.sqlite.Store` (replaces `SqliteStore`; coexists with `pub layer Store.Sqlite: flatline.workflow.Store`)
  - `flatline.store.pg.Store` (replaces `PgStore`; coexists with `pub layer Store.Postgres: flatline.workflow.Store`)
  - `flatline.runner.Config` (replaces `RunnerConfig`) and `validate_config` (or keep `validate_runner_config` if lint-clean; verify `0` lint findings!)
  - `flatline.runner.Stats` (replaces `RunnerStats`)

- [ ] **Step 1: Apply all 11 renames across the 10 packages, tests, and docs**

Rename cleanly across every declaration, doc comment, call site, and test file (updating `AGENTS.md` and `README.md` references as well):
- `workflow/`: `WorkflowFilter` → `Filter`; `make_idempotency_key` → `new_idempotency_key`; `make_intent_signal_id` → `new_intent_signal_id`; `make_intent_outbox_signal` → `new_intent_outbox_signal`; `make_timer_signal_id` → `new_timer_signal_id`; `make_barrier_signal_id` → `new_barrier_signal_id`; introduce `@derive(Eq, Show) pub struct SignalRequest { pub workflow_id: str, pub signal_id: str, pub signal_name: str, pub payload_json: str = "" }` and update `pub fn send_signal(req: SignalRequest) -> bool` + all call sites.
- `stores/sqlite/`: `SqliteStore` → `Store` (methods `Store.open`, `Store.open_memory`, `Store.handle`, `Store.clear`, `Store.close` alongside `pub layer Store.Sqlite: flatline.workflow.Store`).
- `stores/pg/`: `PgStore` → `Store` (methods `Store.open`, `Store.open_url`, `Store.from_pool`, `Store.stats`, `Store.clear`, `Store.close` alongside `pub layer Store.Postgres: flatline.workflow.Store`).
- `runner/`: `RunnerConfig` → `Config`, `RunnerStats` → `Stats` (and check `validate_runner_config` against `blood --frozen lint`).

- [ ] **Step 2: Verify `ok: 0 lint findings`, `0` dead code, full offline gate, CLI build, and live Postgres 16 `@tag("pg")` tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT="$(mktemp -d)/flatline" && blood --frozen build flatline.cli.main -o "$OUT" && "$OUT" --version && rm -rf "$(dirname "$OUT")"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
```
Also verify live Postgres 16 `--tag pg` tests (disposable `flatline-pg-test` `postgres:16` container, stopping cleanly afterward) so renamed `flatline.store.pg.Store` and `ops/cli` `@tag("pg")` tests are 100% live-verified (`9/9` pass!).
Expected: `blood --frozen lint` outputs `ok: 0 lint findings`; `lint --dead` outputs `0 dead`; all offline and live `@tag("pg")` tests pass (`0` failed).

- [ ] **Step 3: Commit**

```sh
git add -A
git commit -m "refactor(api): polish public lexicon names to 0 workspace lint findings for v0.1.0"
```

---

### Task 2: Runnable End-to-End Example Service (`examples/demo/`)

**Files:**
- Modify: `workspace.blood`
- Create: `examples/demo/package.blood`
- Create: `examples/demo/workflow.blood`
- Create: `examples/demo/server.blood`
- Create: `examples/demo/main.blood`
- Create: `examples/demo/demo_tests.blood`

**Interfaces:**
- Consumes: Final Task 1 APIs across `flatline.state`, `flatline.workflow` (`Filter`, `SignalRequest`, `new_idempotency_key`, `init_workflow_deduped`, `apply_event`, `Store`), `flatline.patterns` (`SagaTracker`, `SagaPhase`), `flatline.runner` (`Config`, `QueueConfig`, `ActivityExecutor`, `WorkflowDriver`, `ActivityContext`, `ActivityOutcome`, `run_until_cancelled`), `flatline.store.sqlite` (`Store`, `Store.Sqlite`), `flatline.store.pg` (`Store`, `Store.Postgres`), `flatline.telemetry` (`Recorder`, `Config`, `Store.Instrumented`), `flatline.admin` (`Api`, `Api.Http.Routes`, `Api.Http.handle`, `Api.Live`, `StatechartRegistry`, `Error`), `http` (`Api`, `With`, `At`, `Response`, `serve_on_signals`), `metrics` (`CONTENT_TYPE_PROMETHEUS`), `verify` (`Statechart`, `Spec.render_statechart`).
- Produces (`examples/demo/`, `namespace flatline.example.demo`):
  - `workflow.blood`: `@derive(Copy, Eq, Ord, Hash, Show, std.Json, verify.Statechart) pub enum OrderPhase { Pending, Reserving, Charging, Shipping, Completed, Compensating, Compensated, Escalated }`, `OrderStep`, `OrderState`, `OrderEvent`, `OrderCmd`, `OrderMachine` (`impl flatline.state.Machine`), `pub const WORKFLOW_TYPE: str = "order.fulfillment"`, `pub fn render_order_statechart() -> str` (via `verify.Spec.render_statechart`).
  - `server.blood`:
    - `CreateOrderRequest { pub order_id: str, pub customer_id: str, pub amount_cents: u64, pub simulate_crash_on_charge: bool = false }` (`@derive(Eq, Show, std.Json)`)
    - `CreateOrderResponse { pub workflow_id: str, pub deduplicated: bool, pub status_tag: str }` (`@derive(Eq, Show, std.Json)`)
    - `@derive(http.Api) pub service DemoApi`:
      - `GET /health` (`health() -> str`)
      - `GET /metrics` (`metrics() -> http.With<str>`) — Prometheus exposition with `Content-Type: metrics.CONTENT_TYPE_PROMETHEUS`
      - `POST /orders` (`create_order(req: CreateOrderRequest) -> CreateOrderResponse fails { flatline.admin.Error }`, status `201`)
      - `@http.mount(path: "/admin") fn admin(mut r: http.At<flatline.admin.Api.Http.Routes>) -> http.Response`
    - `pub layer DemoApi.Live(recorder: flatline.telemetry.Recorder, charts: flatline.admin.StatechartRegistry): DemoApi needs { flatline.workflow.Store, std.sys.Clock }`
    - `DemoExecutor` (`ActivityExecutor` layer executing `reserve_inventory`, `charge_payment` with optional `UnknownOutcome` simulation, `ship_order`, and LIFO compensation activities) & `DemoDriver` (`WorkflowDriver` layer advancing `OrderMachine` on activity outbox signals).
  - `main.blood`: `pub fn main() -> u8` with `@derive(cli.Command)` (`--sqlite <path>`, `--pg <url>`, `--port <u16>` default `8080`, `--seed-demo` flag) running `Store.Instrumented` + `flatline.runner` background fiber + `http.serve_on_signals` graceful shutdown.

- [ ] **Step 1: Add `"examples/demo"` to `workspace.blood`, create `examples/demo/package.blood`, and write failing tests in `examples/demo/demo_tests.blood`**

Add `"examples/demo"` to `workspace.blood` `members`.

Create `examples/demo/package.blood` (`name: "flatline.example.demo"`, `entry: "flatline.example.demo.main"`, minimal `caps` covering SQLite/Postgres/HTTP/Runner/Signals/Stdio, direct deps on the workspace packages + `http`, `metrics`, `otel`, `schedule`, `verify`).

Write failing tests in `examples/demo/demo_tests.blood`:
1. `test "demo order machine passes exhaustive verify proofs and renders mermaid statechart"` — proves `OrderMachine` safety invariants exhaustively via `flatline.state.verify_spec(OrderMachine {}).try_explore().assert_proved()`, asserts non-empty `render_order_statechart()` containing `"stateDiagram-v2"` and `"Completed"`.
2. `test "demo api serves health, prometheus metrics, deduped orders, and mounted admin routes"` — wires `Store.Memory`, `Store.Instrumented(recorder)`, `StatechartRegistry` (with `render_order_statechart()`), `DemoApi.Live`, `DemoApi.Http.App`, `http.Call.Loopback`:
   - `GET /health` -> `200 "ok"`
   - `POST /orders` twice with same `order_id` -> first `deduplicated == false`, second `deduplicated == true`
   - `GET /admin/v1/workflows` -> returns the created workflow
   - `GET /admin/v1/statecharts/order.fulfillment` -> returns Mermaid diagram
   - `GET /metrics` -> `200`, `Content-Type` contains `"text/plain; version=0.0.4"`, body contains `"flatline_transitions_total"`.
3. `test "demo runner completes normal order and parks crashed charge as UnknownOutcome until admin reconcile"` — opens a real `TempDir` SQLite `flatline.store.sqlite.Store`, layers `Store.Instrumented(recorder)`, runs `flatline.runner.run_until_cancelled` under `PoolTasks` + `Clock.Live`:
   - Normal order (`simulate_crash_on_charge: false`) drives `Pending -> Reserving -> Charging -> Shipping -> Completed`.
   - Crashed-charge order (`simulate_crash_on_charge: true`) parks in `UnknownOutcome`; reconciling via mounted `POST /admin/v1/intents/reconcile` (`ConfirmedSucceeded`) atomically enqueues the outbox signal and `flatline.runner` resumes and completes shipping!

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test examples/demo/demo_tests.blood`
Expected: FAIL (unbound `OrderMachine`, `DemoApi`, `DemoExecutor`, `DemoDriver`).

- [ ] **Step 3: Implement `examples/demo/workflow.blood`, `examples/demo/server.blood`, and `examples/demo/main.blood`**

Implement cleanly with `0` lint findings, `0` dead code, explicit `pub`/`priv`, linear `defer` cleanup on every path, and graceful `CancelSource` shutdown of the runner fiber when `http.serve_on_signals` returns.

- [ ] **Step 4: Verify tests, lint, dead code, and native demo binary build**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test examples/demo/demo_tests.blood
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test examples/demo/demo_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow examples/demo/demo_tests.blood
OUT="$(mktemp -d)/flatline-demo" && blood --frozen build flatline.example.demo.main -o "$OUT" && "$OUT" --help >/dev/null && rm -rf "$(dirname "$OUT")"
```
Expected: `ok: check`, `ok: 0 lint findings`, `0 dead`, all 3 demo tests pass across native/VM/release-underflow, and native `flatline-demo` binary builds and prints `--help` with exit `0`.

- [ ] **Step 5: Commit**

```sh
git add workspace.blood examples/demo/
git commit -m "feat(examples): add runnable flatline.example.demo service with runner, telemetry, and mounted admin API"
```

---

### Task 3: Benchmarks & Allocation Profiling (`bench/` + `@budget(max_heap_allocs: 0)` Hot-Path Guards)

**Files:**
- Modify: `workspace.blood`
- Modify: `state/state_tests.blood`
- Modify: `patterns/pipeline_tests.blood`
- Modify: `stores/sqlite/sqlite_tests.blood`
- Modify: `stores/pg/pg_tests.blood`
- Create: `bench/package.blood`
- Create: `bench/benches.blood`
- Create: `bench/profile_main.blood`
- Create: `bench/bench_tests.blood`

**Interfaces:**
- Consumes: Final Task 1 APIs from `flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.store.sqlite`, `flatline.store.pg`, `flatline.telemetry`, `flatline.runner`, `std.perf.Bencher`, `std.perf.heap_allocs`, `std.perf.heap_bytes`, `std.perf.buffer_copies`.
- Produces:
  - `@budget(max_heap_allocs: 0)` private test wrappers in `state/state_tests.blood`, `patterns/pipeline_tests.blood`, `stores/sqlite/sqlite_tests.blood`, and `stores/pg/pg_tests.blood` pinning zero-allocation hot paths.
  - `bench/benches.blood` (`namespace flatline.bench`): 8 `pub fn bench_*(mut b: std.perf.Bencher) -> u64` benchmarks (zero `needs`/`fails`):
    1. `bench_state_run_events`
    2. `bench_patterns_saga_lifecycle`
    3. `bench_patterns_confidence_route_and_batch`
    4. `bench_workflow_idempotency_key`
    5. `bench_workflow_envelope_json_roundtrip`
    6. `bench_workflow_retry_schedule`
    7. `bench_store_memory_transition_and_claim`
    8. `bench_sqlite_u64_codec`
  - `bench/profile_main.blood` (`entry: "flatline.bench.profile_main"`): `pub fn run_profile_workload() -> u64 needs { ... }` + `pub fn profile_main() -> u8` executing a deterministic multi-stage workload across `Store.Memory`, `Store.Sqlite`, `Store.Instrumented`, and `flatline.runner` cleanly releasing all handles before exit for `blood profile --alloc --heap-live --no-checksum`.

- [ ] **Step 1: Add `@budget(max_heap_allocs: 0)` zero-alloc regression tests to `state/`, `patterns/`, `stores/sqlite/`, and `stores/pg/`**

Add focused `@budget(max_heap_allocs: 0)` `priv fn` wrappers invoked by tests (so production functions keep normal inlining):
- `stores/sqlite/sqlite_tests.blood` & `stores/pg/pg_tests.blood`: zero-alloc `u64_to_sql_i64` + `sql_i64_to_u64` loop over boundary values.
- `patterns/pipeline_tests.blood`: zero-alloc `evaluate_confidence_route` (Advance / FallbackTier / Complete) and `BatchTracker.on_barrier_update` convergence check.
- `state/state_tests.blood`: zero-alloc `Transition.is_accepted` / pure `Machine.step` step check.

Run those 4 test files (`BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood patterns/pipeline_tests.blood stores/sqlite/sqlite_tests.blood stores/pg/pg_tests.blood --skip-tag pg`) to confirm all `@budget(max_heap_allocs: 0)` guards pass cleanly in native and `--release --guard=underflow` builds.

- [ ] **Step 2: Add `"bench"` to `workspace.blood`, create `bench/package.blood`, `bench/benches.blood`, `bench/profile_main.blood`, and `bench/bench_tests.blood`**

Create `bench/package.blood` (`name: "flatline.bench"`, `entry: "flatline.bench.profile_main"`, minimal `caps` for SQLite/Telemetry/Runner profiling, deps on workspace packages + `schedule`).
Implement all 8 pure `pub fn bench_*` benchmarks in `bench/benches.blood` (using `.black_box()` to prevent dead-code elimination, zero `needs`/`fails`), `run_profile_workload` + `profile_main` in `bench/profile_main.blood`, and a smoke test in `bench/bench_tests.blood` asserting `run_profile_workload()` completes deterministically with zero errors.

- [ ] **Step 3: Verify `blood --frozen bench`, `blood --frozen profile --alloc --heap-live`, check, lint, dead code, and tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg bench/bench_tests.blood state/state_tests.blood patterns/pipeline_tests.blood stores/sqlite/sqlite_tests.blood stores/pg/pg_tests.blood
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
```
Expected: `ok: 0 lint findings`, `0 dead`, all 8 benchmarks run and print timing/RSS table under `-O3`, `blood profile --alloc --heap-live` exits `0` with clean heap teardown, and all tests pass.

- [ ] **Step 4: Commit**

```sh
git add workspace.blood state/state_tests.blood patterns/pipeline_tests.blood stores/sqlite/sqlite_tests.blood stores/pg/pg_tests.blood bench/
git commit -m "perf(bench): add flatline.bench microbenchmarks, alloc profile entrypoint, and zero-alloc @budget guards"
```

---

### Task 4: `v0.1.0` Release Prep (`package.blood` Versions, `CHANGELOG.md`, CI & Docs)

**Files:**
- Modify: `state/package.blood`, `patterns/package.blood`, `workflow/package.blood`, `stores/conformance/package.blood`, `stores/sqlite/package.blood`, `stores/pg/package.blood`, `runner/package.blood`, `ops/telemetry/package.blood`, `ops/admin/package.blood`, `ops/cli/package.blood`, `examples/demo/package.blood`, `bench/package.blood`
- Create: `CHANGELOG.md`
- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: Final Task 1–3 packages, benchmarks, example binary, and finalized `v0.1.0` public API names.
- Produces: Consistent `version: "0.1.0"` across all 12 workspace manifests, `CHANGELOG.md`, hardened CI workflow (building `flatline.cli.main` + `flatline.example.demo.main` + running `blood --frozen bench` smoke check), and finalized `AGENTS.md` & `README.md`.

- [ ] **Step 1: Add `version: "0.1.0"` to all 12 workspace `package.blood` manifests and write `CHANGELOG.md`**

Add `version: "0.1.0"` right after `name:` in every workspace `package.blood`.
Create `CHANGELOG.md` (Keep a Changelog format) with `## [0.1.0] - 2026-12-30` covering:
- Core packages (`flatline.state`, `flatline.workflow`, `flatline.patterns`, `flatline.runner`)
- Storage & formal verification (`flatline.store.conformance`, `flatline.store.sqlite`, `flatline.store.pg`)
- Operations (`flatline.telemetry`, `flatline.admin`, `flatline.cli`)
- Runnable example & benchmarks (`flatline.example.demo`, `flatline.bench`, `@budget(max_heap_allocs: 0)` guards)
- Pre-`0.1.0` API lexicon polish summary (`0` workspace lint findings) and Blood `0.0.25` pre-alpha crypto/TLS maturity notice.

- [ ] **Step 2: Update `.github/workflows/ci.yml`, `AGENTS.md`, and `README.md`**

- `.github/workflows/ci.yml`:
  - In `Build CLI binary` (rename to `Build CLI and demo binaries`), verify both `flatline.cli.main` (`--version` prints `0.1.0`) and `flatline.example.demo.main` (`--help` exits `0`).
  - Add a fast `Run benchmark smoke check` step (`blood --frozen bench -k bench_state_run_events --samples 3 --warmup-ms 10 --min-ms 10`).
- `AGENTS.md` & `README.md`:
  - Document `examples/demo/` (`flatline.example.demo`) and `bench/` (`flatline.bench`), `blood --frozen bench`, `blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum`, `v0.1.0` release status, and verify every API name matches Task 1's polished names (`Filter`, `new_*`, `SignalRequest`, `flatline.store.sqlite.Store`, `flatline.store.pg.Store`, `flatline.runner.Config`/`Stats`).

- [ ] **Step 3: Run the complete finish gate (offline + live PostgreSQL 16 + benchmarks + profile + binary builds)**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --help >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
```
And run live Postgres 16 `@tag("pg")` verification (`dev` + `--release --guard=underflow`, `9/9` pass) against a disposable `flatline-pg-test` `postgres:16` container, stopping the container & SSH tunnel cleanly afterward.
Expected: Every command exits `0`, `ok: 0 lint findings`, `total: 0 dead (0 lines)`.

- [ ] **Step 4: Commit**

```sh
git add -A
git commit -m "chore(release): prepare Flatline v0.1.0 manifests, CHANGELOG, CI, and docs"
```
