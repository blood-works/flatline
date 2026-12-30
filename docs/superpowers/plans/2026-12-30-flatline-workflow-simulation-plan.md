# Flatline TigerBeetle-Style Workflow Simulation Suite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `sim/` (`flatline.sim`, `entry: "flatline.sim.main"`), a TigerBeetle-style deterministic multi-flow workflow simulation engine, continuous 6-invariant oracle, `std.sim.SimFs` SQLite power-cut crash suite, live PostgreSQL 16 multi-worker soak suite, and runnable `flatline-sim` CLI/TUI visualizer — then run extensive multi-seed stress campaigns and fix every real bug uncovered in Flatline.

**Architecture:** Five sequential, independently verified tasks on branch `2026-12-30-flatline-workflow-simulation`: Task 1 creates `sim/` with the 4 concurrent workflows (`sim.payment.saga`, `sim.order.fulfillment`, `sim.doc.pipeline`, `sim.batch.etl`/`sim.batch.child`) and `ExternalWorld` truth table; Task 2 builds the continuous 6-invariant oracle and steppable deterministic `SimSession` VOPR engine with `Store.Memory` multi-seed + fault-injection campaigns; Task 3 adds `std.sim.SimFs` SQLite WAL+FULL disk-crash/EIO power-cut suites plus live multi-worker `flatline.runner.run_until_cancelled` soaks on disk SQLite and PostgreSQL 16 (`@tag("pg")`); Task 4 adds the runnable `flatline-sim` CLI and interactive live TUI visualizer on top of `SimSession`; Task 5 runs deep multi-seed stress campaigns (200+ memory seeds, 50+ SimFs power-cut seeds, disk SQLite + live Postgres 16 concurrent soaks), fixes any real Flatline bugs discovered with regression tests, and integrates `sim/` into CI, `AGENTS.md`, `README.md`, and `CHANGELOG.md`.

**Tech Stack:** Blood `0.0.28`, `std.sim` (`SimDisk`, `SimFs`, `SimClockStore`, `SimClock`, `Disk.crash`, `Disk.faults`), `flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.runner`, `flatline.store.sqlite`, `flatline.store.pg`, `flatline.telemetry`, `pkg/verify`, `pkg/schedule`, `pkg/ratelimit`, `pkg/tui`, `pkg/terminal`, `pkg/ui.tokens`, `crypto.awslc`, `tls.awslc`, `tls.Disabled`, PostgreSQL 16.

**Spec:** [docs/superpowers/specs/2026-12-30-flatline-workflow-simulation-design.md](../specs/2026-12-30-flatline-workflow-simulation-design.md)

## Global Constraints

- **Pinned toolchain:** Blood `0.0.28` (`workspace.blood`), `blood-lint.json` (`{"lexicon": true, "allow": ["lex_stutter_error"]}`) unchanged; every task must end with `blood --frozen check`, `blood --frozen lint` (`ok: 0 lint findings`), and `blood --frozen lint --dead` (`total: 0 dead (0 lines)`).
- **Blood `0.0.28` naming & ownership rules:** Never name any type/service/trait (even `priv`) ending in `Ctx`, `Ctrl`, `Err`, `Opts`, or `Cfg` (`banned_knob_name` #12433); every item explicitly `pub` or `priv`; linear handles released via `defer`/qualified `move`; no `catch { _ => () }`; never name a `test` starting with `TypeName.`; never use bare `{ CONST }` shorthand in struct/variant patterns (`#7118`); open stateful/cleanup `provide` blocks outside `scope` before `fork` (`0.0.27`).
- **Core package isolation:** Do NOT add crypto, TLS, HTTP, or TUI dependencies to `state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/conformance`, `ops/telemetry`, or `bench`. Only `sim/` links `tui`/`terminal`/`flatline.store.pg`/`crypto.awslc`/`tls.awslc` (wired once at root `sim/main.blood`, with fail-closed `tls.Disabled` in plaintext `@tag("pg")` tests).
- **No silent-pass `@tag("pg")` tests:** Live PostgreSQL 16 soak tests fail fast when `FLATLINE_PG_URL` is unset or empty; offline runs use `--skip-tag pg`.
- **Zero-compromise bug fixing:** If any simulation campaign exposes a real bug in `state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/pg`, or `ops/telemetry`, fix the root cause in the owning package with a focused TDD regression test rather than weakening the simulation or oracle.

## Review Focus

1. **Genuine external double-execution & conservation detection (Tasks 1 & 2):** `ExternalWorld` and `verify_invariants` must be tested negatively (injecting a deliberate duplicate execution / balance leak / stock leak / orphaned intent proves the oracle actually catches and reports the violation, not just vacuously returning empty). *(Pinned by Tasks 1 & 2.)*
2. **True bit-for-bit deterministic replay under virtual time (Task 2):** Running `run_simulation` twice with the same `seed` and `TrafficProfile` must yield byte-identical `SimReport` fields (counts, crashes, reconciliations, final bank balances, final SKU stocks, and terminal workflow tally) with zero dependence on host wall clock or random entropy. *(Pinned by Task 2.)*
3. **Genuine `SimFs` WAL+FULL power-cut recovery without false resets (Task 3):** After `std.sim.Disk.crash(seed)`, reopening `flatline.store.sqlite.Store.open("/flatline-sim.db")` must recover the exact crashed `SimFs` volume (never wiping or opening a fresh DB), reap expired `InFlight` intents to `UnknownOutcome`, reconcile against `ExternalWorld`, drain 100% of remaining workflows, and preserve all 6 invariants. *(Pinned by Task 3.)*
4. **Real multi-worker concurrency under PostgreSQL 16 `FOR UPDATE SKIP LOCKED` (Task 3):** Two concurrent `flatline.runner.run_until_cancelled` pools running simultaneously against PostgreSQL 16 must process all 4 flows with zero double-executions, zero deadlocks, strict bank/inventory conservation, and 100% drain. *(Pinned by Task 3.)*
5. **TUI/CLI shared engine fidelity & terminal safety (Task 4):** `flatline-sim tui` must drive the exact same `SimSession` and `verify_invariants` oracle as `flatline-sim run` (no mocked counters), sanitize all rendered text via `terminal.push_sanitized(..., false)`, fit cleanly inside 80×24 terminals, and exit cleanly on `q`/`SIGINT` with zero leaked linear handles. *(Pinned by Task 4.)*

---

## File Map

| File | Responsibility |
|---|---|
| `workspace.blood` | Add `"sim"` workspace member (13th package) |
| `sim/package.blood` | Manifest (`flatline.sim`, `version: "0.1.0"`, `entry: "flatline.sim.main"`, minimal `caps`/`deps`) |
| `sim/types.blood` | Deterministic SplitMix64 `Rng`, `TrafficProfile`, `BackendKind`, `Config`, `FaultConfig`, `SimReport`, `InvariantViolation`, `LiveSnapshot` |
| `sim/world.blood` | Thread-safe `ExternalWorld` truth table (bank accounts, SKU inventory, doc index, batch mirror, idempotency execution ledger, double-execution detector) |
| `sim/flows.blood` | 4 production `flatline.state.Machine` workflows (`PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, `BatchParentMachine`/`BatchChildMachine`) + `SimExecutor` + `SimDriver` |
| `sim/oracle.blood` | Continuous 6-invariant verifier (`verify_invariants`) checking `ExternalWorld` + `Store` structural/fencing/barrier/liveness properties |
| `sim/engine.blood` | Steppable `SimSession` + `run_simulation` + `run_simfs_crash_simulation` driving traffic bursts, duplicates, webhooks, crashes, `MemoryStore.fail_next`, `SimFs` power cuts, operator reconciliation, and DLQ replay |
| `sim/tui_sim.blood` | Interactive TigerBeetle-style live TUI dashboard + pure Elm reducer + background `SimSession` fiber (`pkg/tui`, `pkg/terminal`, `ui.tokens.PackedColor`) |
| `sim/main.blood` | Runnable `flatline-sim` CLI (`run` headless multi-seed + `--json` and `tui` interactive visualizer), root `crypto.awslc`/`tls.awslc` wiring |
| `sim/sim_flows_tests.blood`, `sim/sim_vopr_tests.blood`, `sim/sim_crash_soak_tests.blood`, `sim/sim_cli_tests.blood` | Exhaustive `pkg/verify` proofs, negative oracle tests, multi-seed VOPR sweeps, `SimFs` disk-crash/EIO suites, real disk SQLite & live PostgreSQL 16 (`@tag("pg")`) concurrent runner soaks, CLI/TUI tests |
| `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, `CHANGELOG.md` | Build & smoke-test `flatline-sim` in CI, document `sim/` and any bugs fixed in Task 5 |

---

### Task 1: Simulation Core — Types, `ExternalWorld` Truth Table, and 4 Concurrent Workflows

**Files:**
- Modify: `workspace.blood`
- Create: `sim/package.blood`
- Create: `sim/types.blood`
- Create: `sim/world.blood`
- Create: `sim/flows.blood`
- Create: `sim/sim_flows_tests.blood`

**Interfaces:**
- Produces (`namespace flatline.sim`):
  - `sim/types.blood`:
    - `pub const INITIAL_BANK_TOTAL: u64 = 800_000` (`8` accounts × `100_000`), `pub const INITIAL_SKU_STOCK: u64 = 40` (`6` SKUs, `INITIAL_TOTAL_STOCK = 240`)
    - `pub struct Rng { pub state: u64 }` (`Rng.new(seed: u64)`, `Rng.next_u64(mut r) -> u64`, `Rng.range(mut r, bound: u64) -> u64`, `Rng.chance_pct(mut r, pct: u64) -> bool`)
    - `@derive(Copy, Eq, Show, std.Json) pub enum TrafficProfile { Steady, BurstSpike, ChaosStorm, Combined }`
    - `@derive(Copy, Eq, Show, std.Json) pub enum BackendKind { Memory, Sqlite, SimFs, Postgres }`
    - `@derive(Copy, Eq, Show, std.Json) pub struct FaultConfig { pub crash_pct: u64, pub crash_after_effect_pct: u64, pub transient_fail_pct: u64, pub permanent_fail_pct: u64, pub duplicate_submit_pct: u64, pub duplicate_webhook_pct: u64, pub queue_pause_pct: u64, pub store_fault_pct: u64, pub disk_crash_interval: u64 }`
    - `@derive(Eq, Show, std.Json) pub struct Config { pub seed: u64 = 1, pub profile: TrafficProfile = .Combined, pub backend: BackendKind = .Memory, pub total_ticks: u64 = 120, pub target_workflows: u64 = 40, pub fault_config: FaultConfig = ..., ... }`
    - `@derive(Eq, Show, std.Json) pub struct InvariantViolation { pub invariant_name: str, pub workflow_id: str, pub tick: u64, pub detail: str }`
    - `@derive(Eq, Show, std.Json) pub struct FlowCounters`, `pub struct SimReport`, `pub struct LiveSnapshot`, `pub enum SimError`
  - `sim/world.blood`:
    - `@derive(Copy, Eq, Show, std.Json) pub enum ExternalTruth { NotExecuted, Succeeded, Failed }`
    - `pub linear struct ExternalWorld` (backed by `Shared<Mutex<WorldState>>`, `ExternalWorld.new(seed: u64)`, `share`, `close`, `snapshot`, `check_truth(key: str) -> ExternalTruth`, `execute_debit`, `execute_credit`, `execute_clearing`, `execute_reverse_credit`, `execute_refund_debit`, `execute_reserve_stock`, `execute_authorize_card`, `execute_ship_order`, `execute_void_auth`, `execute_release_stock`, `execute_ocr`, `execute_index_doc`, `execute_batch_item`, `inject_duplicate_for_test` / negative-test seam)
  - `sim/flows.blood`:
    - Workflow type constants: `WF_PAYMENT_SAGA = "sim.payment.saga"`, `WF_ORDER_FULFILLMENT = "sim.order.fulfillment"`, `WF_DOC_PIPELINE = "sim.doc.pipeline"`, `WF_BATCH_PARENT = "sim.batch.etl"`, `WF_BATCH_CHILD = "sim.batch.child"`
    - Queue constants: `QUEUE_PAYMENTS = "sim.payments"`, `QUEUE_ORDERS = "sim.orders"`, `QUEUE_DOCS = "sim.docs"`, `QUEUE_BATCH_PARENT = "sim.batch.parent"`, `QUEUE_BATCH_CHILD = "sim.batch.child"`
    - All 5 `flatline.state.Machine` implementations (`PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, `BatchParentMachine`, `BatchChildMachine`) + typed submit helpers (`submit_payment_saga`, `submit_order_fulfillment`, `submit_doc_pipeline`, `submit_batch_etl`)
    - `pub layer SimExecutor(move world: ExternalWorld, move fault_state: ...): flatline.runner.ActivityExecutor`
    - `pub layer SimDriver(move world: ExternalWorld): flatline.runner.WorkflowDriver`

- [ ] **Step 1: Add `"sim"` to `workspace.blood`, create `sim/package.blood`, and write failing tests in `sim/sim_flows_tests.blood`**

Add `"sim"` to `workspace.blood` `members`. Create `sim/package.blood` (`name: "flatline.sim"`, `version: "0.1.0"`, `entry: "flatline.sim.main"`).
Write failing tests in `sim/sim_flows_tests.blood`:
1. Exhaustive `pkg/verify` proofs for `PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, and `BatchParentMachine` (`verify_spec(...).try_explore().assert_proved()`).
2. `ExternalWorld` conservation & double-execution detection tests (verifying valid debit/credit/refund preserves `INITIAL_BANK_TOTAL`, valid reserve/ship/release preserves `INITIAL_SKU_STOCK`, and executing the same `idempotency_key` twice increments `double_executions > 0`!).
3. End-to-end single-workflow lifecycle tests for all 4 flows (Payment Saga happy + LIFO rollback + `UnknownOutcome` reconcile; Order Fulfillment happy + out-of-stock/auth decline rollback; Doc Pipeline fallback + human approval + SLA timeout; Batch ETL parent + 4 children including DLQ replay convergence).

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_flows_tests.blood`
Expected: FAIL (unbound types/functions in `flatline.sim`).

- [ ] **Step 3: Implement `sim/types.blood`, `sim/world.blood`, and `sim/flows.blood` (+ minimal `sim/main.blood` stub if needed for binary entry check)**

Note: Because `sim/package.blood` sets `entry: "flatline.sim.main"`, include a minimal valid `pub fn main() -> u8 { 0 }` in `sim/main.blood` (to be replaced with the full CLI in Task 4) OR keep `sim/package.blood` library-only until Task 4 adds `entry: "flatline.sim.main"`! **Cleaner:** keep `sim/package.blood` library-only (`no entry`) during Tasks 1–3 so `blood --frozen lint --dead` stays `0` dead without unused CLI scaffolding, and add `entry: "flatline.sim.main"` + `tui`/`terminal`/`awslc` deps in Task 4! (Only `flatline.store.pg` + `crypto` + `tls` are needed in Task 3 for the live Postgres soak.)

- [ ] **Step 4: Verify check, lint, dead code, and tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_flows_tests.blood
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_flows_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow sim/sim_flows_tests.blood
```
Expected: `ok: check`, `ok: 0 lint findings`, `total: 0 dead (0 lines)`, all tests pass across native, VM, and release-underflow.

- [ ] **Step 5: Commit**

```sh
git add workspace.blood sim/
git commit -m "feat(sim): add simulation types, ExternalWorld truth table, and 4 concurrent multi-queue workflows"
```

---

### Task 2: Continuous 6-Invariant Oracle & Steppable Deterministic VOPR Engine (`Store.Memory` Multi-Seed & Fault Injection)

**Files:**
- Create: `sim/oracle.blood`
- Create: `sim/engine.blood`
- Create: `sim/sim_vopr_tests.blood`

**Interfaces:**
- Consumes: Task 1 `flatline.sim` types (`Rng`, `Config`, `FaultConfig`, `TrafficProfile`, `InvariantViolation`, `SimReport`, `LiveSnapshot`, `ExternalWorld`, all 4 workflows, `SimExecutor`, `SimDriver`), `flatline.workflow.*`, `flatline.runner.*`, `flatline.telemetry.*`, `std.sim.{SimClockStore, SimClock, ClockCtrl}`.
- Produces (`namespace flatline.sim`):
  - `sim/oracle.blood`:
    - `pub fn verify_invariants(world: ExternalWorld, tracked_ids: Vec<str>, tick: u64, require_drained: bool) -> Vec<InvariantViolation> needs { flatline.workflow.Store, std.sys.Clock } fails { SimError }` checking all 6 invariants (zero double-execution, bank money conservation, SKU inventory conservation, store structural/fencing/barrier integrity, `UnknownOutcome` non-silent-retry soundness, and when `require_drained == true`: 100% terminal drain + zero pending/in-flight/unknown intents + zero unacked signals + zero unfired due timers).
  - `sim/engine.blood`:
    - `pub linear struct SimSession` with:
      - `SimSession.new(config: Config) -> SimSession`
      - `SimSession.step_tick(mut s: SimSession, allow_store_faults: bool, mem_store: Option<flatline.workflow.MemoryStore>) -> bool needs { flatline.workflow.Store, std.sys.Clock, std.sim.ClockCtrl, std.tasks.Tasks } fails { SimError }`
      - `SimSession.inject_traffic_spike(mut s: SimSession)`
      - `SimSession.inject_crash_wave(mut s: SimSession)`
      - `SimSession.run_reconcile_and_replay_wave(mut s: SimSession) needs { flatline.workflow.Store, std.sys.Clock } fails { SimError }`
      - `SimSession.toggle_queue_pause_storm(mut s: SimSession) needs { flatline.workflow.Store } fails { SimError }`
      - `SimSession.drain_and_verify(mut s: SimSession) -> SimReport needs { flatline.workflow.Store, std.sys.Clock, std.sim.ClockCtrl, std.tasks.Tasks } fails { SimError }`
      - `SimSession.live_snapshot(s: SimSession) -> LiveSnapshot`
      - `SimSession.close(move s: SimSession)`
    - `pub fn run_memory_simulation(config: Config) -> SimReport fails { SimError }` (self-contained pure deterministic VOPR runner over `Store.Memory` + `Store.Instrumented` + `SimClock` + `DirectTasks`, supporting `MemoryStore.fail_next` fault injection).
    - `pub fn run_campaign(base_config: Config, seed_start: u64, seed_end: u64) -> Vec<SimReport> fails { SimError }` (runs deterministic multi-seed campaign and returns detailed violation/seed error on any failure).

- [ ] **Step 1: Write failing tests in `sim/sim_vopr_tests.blood`**

Write failing tests covering:
1. **Negative oracle tests (proving the oracle actually catches real bugs!):**
   - Deliberate duplicate external execution in `ExternalWorld` → `verify_invariants` MUST return `invariant_name == "no_double_execution"`.
   - Deliberate bank balance leak → `verify_invariants` MUST return `invariant_name == "money_conserved"`.
   - Deliberate SKU stock leak → `verify_invariants` MUST return `invariant_name == "inventory_conserved"`.
   - Deliberate non-drained workflow when `require_drained == true` → `verify_invariants` MUST return `invariant_name == "liveness_drained"`.
2. **Bit-for-bit deterministic replay test:** Running `run_memory_simulation(Config { seed: 42, profile: .Combined, ... })` twice produces identical `SimReport` (identical workflow counts, transitions, crashes, reconciliations, DLQ replays, bank balances, SKU stocks, and zero violations).
3. **Multi-seed VOPR campaigns across all 4 profiles (`Steady`, `BurstSpike`, `ChaosStorm`, `Combined`):** Sweep 16+ seeds with concurrent 4-flow traffic, burst spikes, duplicate submissions, duplicate webhooks, worker crashes (`UnknownOutcome`), queue pause/resume storms, rate-limiter throttling, `RetryBudget`, `MemoryStore.fail_next` store faults, reconciliation waves, and DLQ replay — asserting `violations.is_empty()`, every flow type completed/compensated/escalated cleanly, `double_executions == 0`, `money_conserved`, `inventory_conserved`, and 100% drained!

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_vopr_tests.blood`
Expected: FAIL (unbound `verify_invariants`, `SimSession`, `run_memory_simulation`).

- [ ] **Step 3: Implement `sim/oracle.blood` and `sim/engine.blood`**

Implement cleanly with `0` lint findings, `0` dead code, full `Store.Instrumented` Prometheus metrics export check, and zero host wall-clock reads inside deterministic simulation paths. (If running the multi-seed VOPR tests uncovers any real bug in `workflow/`, `runner/`, `patterns/`, or `ops/telemetry/`, fix it cleanly and document it in `task-2-report.md`!)

- [ ] **Step 4: Verify check, lint, dead code, and tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_flows_tests.blood sim/sim_vopr_tests.blood
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_flows_tests.blood sim/sim_vopr_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow sim/sim_flows_tests.blood sim/sim_vopr_tests.blood
```
Expected: `ok: check`, `ok: 0 lint findings`, `total: 0 dead (0 lines)`, all tests pass across native, VM, and release-underflow.

- [ ] **Step 5: Commit**

```sh
git add sim/
git commit -m "feat(sim): add 6-invariant continuous oracle and steppable deterministic VOPR engine"
```

---

### Task 3: `std.sim.SimFs` SQLite Power-Cut Crash Suite & Real Concurrent Multi-Worker Soaks (Disk SQLite + Live PostgreSQL 16)

**Files:**
- Modify: `sim/package.blood` (add `flatline.store.pg`, `crypto`, `tls` deps + `crypto.Unaudited` / `tls.Disabled` test wiring — wait: check `flatline.store.pg` FFI rule from Blood `0.0.28`! Keep `sim/package.blood` ready for `crypto.awslc` + `tls.awslc` in Task 4 or add `crypto.awslc` + `tls.awslc` now with `allow_ffi: true` so live PostgreSQL 16 `@tag("pg")` tests run real `crypto.awslc.{Sys, Live}` + `tls.Disabled`!)
- Modify: `sim/engine.blood` (add `pub fn run_simfs_crash_simulation(config: Config) -> SimReport fails { SimError }`, `pub fn run_sqlite_simulation(path: str, config: Config) -> SimReport needs { std.sys.Fs } fails { SimError }`, `pub fn run_concurrent_runner_soak(config: Config) -> SimReport needs { flatline.workflow.Store, std.sys.Clock, std.tasks.Tasks } fails { SimError }`)
- Create: `sim/sim_crash_soak_tests.blood`

**Interfaces:**
- Consumes: Task 1 & 2 `SimSession`, `ExternalWorld`, `verify_invariants`, `SimExecutor`, `SimDriver`, `flatline.store.sqlite.{Store, Store.Sqlite}`, `flatline.store.pg.{Store, Store.Postgres}`, `flatline.runner.{Config, QueueConfig, run_until_cancelled}`, `std.sim.{SimDisk, SimFs, Disk, SimFsFaults, SimClockStore, SimClock}`.
- Produces:
  - `pub fn run_simfs_crash_simulation(config: Config) -> SimReport fails { SimError }`: Runs `flatline.store.sqlite.Store.open("/flatline-sim.db")` directly on `provide { std.sim.SimDisk, std.sys.SimFs }` + `SimClockStore` + `SimClock`; drives all 4 flows, injects periodic mid-flight `std.sim.Disk.crash(crash_seed)` power failures (while workflows, `InFlight` intents, timers, signals, and barriers are live!), reopens `Store.open("/flatline-sim.db")` from the crashed `SimFs` disk image, runs reaper + external reconciliation + drain, and verifies all 6 invariants!
  - `pub fn run_sqlite_simulation(path: str, config: Config) -> SimReport needs { std.sys.Fs } fails { SimError }`: Runs `SimSession` against a file-backed SQLite store (`Store.open(path)`).
  - `pub fn run_concurrent_runner_soak(config: Config) -> SimReport needs { flatline.workflow.Store, std.sys.Clock, std.tasks.Tasks } fails { SimError }`: Runs real concurrent `flatline.runner.run_until_cancelled` worker pool(s) (multi-queue, `rate_limit_per_sec`, `RetryBudget`, heartbeater, reaper, timers, signal pump) concurrently against a traffic/chaos producer fiber, drains cleanly, and verifies all 6 global invariants!

- [ ] **Step 1: Write failing tests in `sim/sim_crash_soak_tests.blood`**

Write 4 high-rigor tests:
1. **`test "simfs sqlite survives repeated mid-flight power cuts across seeds with zero invariant violations"`:** Runs `run_simfs_crash_simulation` across multiple seeds (`disk_crash_interval > 0`) proving SQLite WAL + `synchronous = FULL` survives multiple sudden `std.sim.Disk.crash(seed)` power cuts mid-traffic, recovers `InFlight` leases to `UnknownOutcome`, reconciles against `ExternalWorld`, drains 100% of workflows, and preserves all 6 invariants (`disk_crashes_survived >= 2` per seed!).
2. **`test "simfs sqlite handles transient EIO and short_write disk faults cleanly without corruption"`:** Injects `std.sim.Disk.faults(SimFsFaults { eio_at: ..., short_write_at: ... })` during active SQLite workflow ticks, proves Flatline returns typed `StoreError.Backend` without panicking, clears faults (`SimFsFaults { eio_at: 0, space: 0 }`), crashes & reopens, reconciles, drains 100%, and passes all 6 invariants!
3. **`test "concurrent multi-queue runner soak on disk sqlite drives all 4 flows under real wall-clock concurrency"`:** Opens a real `TempDir` SQLite store, wraps `Store.Instrumented(recorder)`, runs real `flatline.runner.run_until_cancelled` under `PoolTasks` + `Clock.Live` alongside a concurrent traffic/chaos producer fiber (bursts, duplicates, webhooks, worker crashes, reconciliations, DLQ replays), drains cleanly, asserts all 6 global invariants and non-empty Prometheus metrics!
4. **`@tag("pg") test "live postgres 16 dual-pool concurrent runner soak drives all 4 flows with zero double execution"`:** Fails fast if `FLATLINE_PG_URL` is unset/empty; creates an isolated schema/database state on PostgreSQL 16 (via `crypto.awslc.{Sys, Live}` + `tls.Disabled`), launches **TWO independent concurrent `flatline.runner.run_until_cancelled` worker pools** contending over `FOR UPDATE SKIP LOCKED` across all 5 queues while a traffic/chaos producer drives all 4 workflows simultaneously, reconciles crashes, drains 100%, and asserts all 6 global invariants (`double_executions == 0`, strict bank & inventory conservation, 100% terminal convergence)!

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg sim/sim_crash_soak_tests.blood`
Expected: FAIL (unbound `run_simfs_crash_simulation`, `run_concurrent_runner_soak`).

- [ ] **Step 3: Implement `SimFs` crash simulation, SQLite runner, and concurrent runner soak in `sim/engine.blood` + `sim/package.blood`**

Remember Blood `0.0.28` `fork`-in-`scope` rule: open stateful/cleanup `provide` blocks outside `scope` before `fork`! Also make sure `sim/package.blood` updates `package.lock` if new first-party deps are added (`blood pkg lock && blood pkg fetch` if needed, though `crypto.awslc`/`tls.awslc`/`tui`/`terminal`/`pg`/`sql.pg` are already locked in `package.lock`!).

- [ ] **Step 4: Verify offline suites AND live PostgreSQL 16 `@tag("pg")` dual-pool soak**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg sim/
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg sim/
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg sim/
```
AND run live PostgreSQL 16 `@tag("pg")` soak (`dev` + `--release --guard=underflow`) against a disposable `flatline-pg-test` `postgres:16` Docker container (cleaning up container + SSH tunnel afterward)!
Expected: All offline `sim/` tests pass across native/VM/release-underflow, `ok: 0 lint findings`, `total: 0 dead`, and live Postgres 16 `@tag("pg")` passes `10/10` (`8` in `stores/pg` + `1` in `ops/cli` + `1` new dual-pool soak in `sim/`)!

- [ ] **Step 5: Commit**

```sh
git add package.lock sim/
git commit -m "feat(sim): add SimFs SQLite power-cut crash suite and concurrent SQLite/Postgres runner soaks"
```

---

### Task 4: Runnable `flatline-sim` CLI & TigerBeetle-Style Interactive Live TUI Visualizer

**Files:**
- Modify: `sim/package.blood` (add `entry: "flatline.sim.main"`, `ffi: Ffi {}`, `tui`, `terminal`, `ui.tokens`, `.Tty` cap)
- Create: `sim/tui_sim.blood`
- Create: `sim/main.blood`
- Create: `sim/sim_cli_tests.blood`

**Interfaces:**
- Consumes: Task 1–3 `SimSession`, `run_memory_simulation`, `run_simfs_crash_simulation`, `run_sqlite_simulation`, `run_concurrent_runner_soak`, `run_campaign`, `Config`, `TrafficProfile`, `BackendKind`, `LiveSnapshot`, `SimReport`, `pkg/tui`, `pkg/terminal`, `ui.tokens.PackedColor`, `crypto.awslc.{Sys, Live}`, `tls.awslc.{Sys, Live}`.
- Produces (`namespace flatline.sim`, binary `flatline.sim.main`):
  - `sim/tui_sim.blood`:
    - Pure `SimUiState`, `SimUiMsg`, `update_sim_ui(mut state: SimUiState, move msg: SimUiMsg) -> tui.Action`
    - Sanitized renderer `render_sim_dashboard(state: SimUiState, width: u16, height: u16)` using `terminal.push_sanitized(..., false)` and `ui.tokens.PackedColor.default()`, displaying:
      - Header bar: seed, profile, backend, virtual clock, tick/workflows progress, **ALL 6 INVARIANTS OK** (green) or **INVARIANT VIOLATION** (red)
      - 4-Flow Live Panel (Payment Saga, Order Fulfillment, Doc Pipeline, Batch ETL) with active / completed / compensated / escalated counts & progress bars
      - Conservation & Safety Ledger (Bank Total vs. Initial, SKU Stock vs. Initial, Double-Executions, `UnknownOutcome` pending/reconciled, DLQ pending/replayed, Disk Crashes survived)
      - Queue & Chaos Activity Panel + hotkey legend (`Space` pause/resume, `s` 10× spike burst, `c` crash wave, `r` reconcile+replay, `p` queue pause storm, `d` SimFs power-cut crash, `+`/`-` tick speed, `q` quit)
    - `pub fn run_live_tui(config: Config, tick_ms: u64, sqlite_path: str, pg_url: str) -> u8 needs { ... }` running background `SimSession` worker fiber in `scope` signaling `tui.run` via `Channel` + `WakeChannel` with guaranteed clean teardown.
  - `sim/main.blood`:
    - `@derive(cli.Command) pub struct Args` (`flatline-sim`, version `"0.1.0"`) with subcommands:
      - `run` (`--profile steady|spike|chaos|combined`, `--seed <u64>`, `--seeds <start:end>`, `--ticks <u64>`, `--workflows <u64>`, `--store memory|sqlite|simfs|pg`, `--sqlite <path>`, `--pg <url>`, `--json`)
      - `tui` (`--profile ...`, `--seed <u64>`, `--store memory|sqlite|simfs|pg`, `--sqlite <path>`, `--pg <url>`, `--tick-ms <u64>`)
    - `pub fn main() -> u8` wiring `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root scope, printing exact replay command (`flatline-sim run --seed <N> --profile <P> --store <S>`) and returning non-zero exit code on any invariant failure!

- [ ] **Step 1: Write failing tests in `sim/sim_cli_tests.blood`**

Write tests verifying:
1. CLI argument parsing (`run` defaults, `--seeds 0:10 --profile chaos --store simfs --json`, `tui --profile spike --tick-ms 50`, invalid profile/backend/range rejection).
2. Headless `execute_run_command` on `memory` (`--seeds 0:3`, `--json` parsing to valid JSON with `total_violations == 0`) and `simfs` (`--profile combined --seed 7`, `disk_crashes_survived > 0`, `total_violations == 0`).
3. Pure TUI state reducer tests covering all interactive chaos hotkeys (`Space`, `s`, `c`, `r`, `p`, `d`, `+`, `-`, `q`) and `SimUiMsg.Snapshot` updates.
4. Sanitized TUI rendering tests at 80×24 asserting zero raw control characters, visible invariant status badge, all 4 workflow names, and conservation ledger lines.

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_cli_tests.blood`
Expected: FAIL (unbound `Args`, `execute_run_command`, `SimUiState`, `update_sim_ui`).

- [ ] **Step 3: Implement `sim/tui_sim.blood`, `sim/main.blood`, and update `sim/package.blood`**

Remember `blood-lint.json` (`ok: 0 lint findings`, `0` dead code), Blood `0.0.28` `ui.tokens.PackedColor.default()`, `terminal.push_sanitized(..., false)`, and clean `defer` cleanup of every linear handle on exit!

- [ ] **Step 4: Verify tests, lint, dead code, and native `flatline-sim` binary build + live headless execution**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg sim/
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg sim/
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg sim/
OUT="$(mktemp -d)/flatline-sim" && blood --frozen build flatline.sim.main -o "$OUT" && "$OUT" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && "$OUT" --help >/dev/null && "$OUT" run --profile combined --seeds 0:5 --store simfs --json && rm -rf "$(dirname "$OUT")"
```
Expected: `ok: check`, `ok: 0 lint findings`, `total: 0 dead`, all `sim/` tests pass across native/VM/release-underflow, and native `flatline-sim` builds and passes `0:5` SimFs power-cut simulation with `0` violations!

- [ ] **Step 5: Commit**

```sh
git add package.lock sim/
git commit -m "feat(sim): add runnable flatline-sim CLI and interactive TigerBeetle-style TUI visualizer"
```

---

### Task 5: Deep Multi-Seed Stress-Hunt Campaign, Root-Cause Bug Fixes, CI & Docs Integration

**Files:**
- Modify (as needed for any bugs uncovered during stress testing): `state/**`, `patterns/**`, `workflow/**`, `runner/**`, `stores/**`, `ops/**`, `sim/**`
- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`, `README.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 1–4 `flatline-sim` native binary and full 13-package workspace.
- Produces:
  - Verified deep stress-hunt campaign results (200+ memory seeds across all 4 profiles, 50+ `SimFs` disk-crash seeds, real disk SQLite concurrent runner soak, and live PostgreSQL 16 dual-pool concurrent runner soak across multiple seeds in both dev and `--release --guard=underflow`).
  - Root-cause fixes + TDD regression tests for EVERY real bug uncovered during stress testing (if any!).
  - Updated `.github/workflows/ci.yml` building all 3 native binaries (`flatline`, `flatline-demo`, `flatline-sim`) and running a fast headless `flatline-sim run --profile combined --seeds 0:5 --store simfs` CI gate.
  - Updated `AGENTS.md`, `README.md`, and `CHANGELOG.md` documenting the 13-package workspace (including `sim/` / `flatline.sim`), simulation CLI & TUI commands, and all verified stress-test coverage (plus any bugs fixed).

- [ ] **Step 1: Build release-optimized `flatline-sim` and run the deep multi-seed stress-hunt campaign**

Build native `flatline-sim` (`blood --frozen build --release flatline.sim.main -o "$OUT/flatline-sim"`) and execute:
1. **200-seed `Store.Memory` chaos campaign:**
   - `--profile steady --seeds 0:50 --store memory`
   - `--profile spike --seeds 50:100 --store memory`
   - `--profile chaos --seeds 100:150 --store memory`
   - `--profile combined --seeds 150:200 --store memory`
2. **50-seed `SimFs` SQLite WAL+FULL power-cut campaign:**
   - `--profile combined --seeds 0:30 --store simfs`
   - `--profile chaos --seeds 30:50 --store simfs`
3. **Real disk SQLite high-traffic soak:**
   - `--profile combined --seeds 0:5 --store sqlite --sqlite "$TMP/soak.db" --ticks 200 --workflows 80`
4. **Live PostgreSQL 16 multi-worker soak (`@tag("pg")` dev + `--release --guard=underflow` AND `flatline-sim run --store pg --profile combined --seeds 0:3` against disposable `flatline-pg-test` `postgres:16` container, cleaning up afterward!).**

- [ ] **Step 2: Investigate and fix EVERY real bug or flake uncovered (TDD root-cause fix)**

For ANY invariant violation, deadlock, error, panic, leak, or subtle edge case exposed by Step 1:
- Reproduce deterministically using the printed replay seed (`--seed <N>`).
- Diagnose root cause in the owning package (`workflow/`, `runner/`, `patterns/`, `stores/sqlite/`, `stores/pg/`, `ops/telemetry/`, or `sim/`).
- Write a minimal failing regression test (RED), fix the root cause cleanly (GREEN), and re-run the entire failing campaign from scratch to confirm **0 violations across 100% of seeds**!
*(Record every bug found & fixed — or explicit verified 0-violation stress totals — in `task-5-report.md`.)*

- [ ] **Step 3: Update `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, and `CHANGELOG.md`**

- `.github/workflows/ci.yml`:
  - Update binary build step to build and verify all 3 binaries: `flatline.cli.main` (`0.1.0`), `flatline.example.demo.main` (`0.1.0` + `--help`), and `flatline.sim.main` (`0.1.0` + `--help` + `flatline-sim run --profile combined --seeds 0:5 --store simfs` smoke check!).
  - Validate YAML syntax (`ruby -ryaml`).
- `AGENTS.md`, `README.md`, `CHANGELOG.md`:
  - Update workspace count from 12 to **13** workspace members (`10` platform packages + `examples/demo` + `bench` + `sim`, keeping **8 of 13** packages free of crypto/TLS/HTTP/TUI deps, and documenting `sim/`'s exact `caps`, 4 concurrent workflows, 6 invariants, `SimFs` disk-crash proofs, `flatline-sim run` / `flatline-sim tui` commands, and any core bug fixes landed in Step 2!).

- [ ] **Step 4: Run the complete workspace finish gate (offline + bench + profile + all 3 binaries + live PostgreSQL 16)**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && "$OUT_DIR/flatline-demo" --help >/dev/null && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" && "$OUT_DIR/flatline-sim" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && "$OUT_DIR/flatline-sim" --help >/dev/null && "$OUT_DIR/flatline-sim" run --profile combined --seeds 0:5 --store simfs --json >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
```
AND run live PostgreSQL 16 `@tag("pg")` dev + `--release --guard=underflow` suites (`10/10` pass) against disposable `flatline-pg-test` `postgres:16` with verified container & SSH tunnel cleanup!

- [ ] **Step 5: Commit**

```sh
git add -A
git commit -m "chore(sim): verify 250+ seed stress campaigns, integrate flatline-sim in CI and docs"
```
