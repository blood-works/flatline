# Flatline Milestone 2 (`flatline.store.sqlite` + `flatline.runner`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Milestone 2 of the Flatline platform in native Blood `0.0.25`: a zero-ops durable SQLite `Store` adapter (`flatline.store.sqlite` on `pkg/bsqlite`, proven against the entire `flatline.store.conformance` suite and disk-restart tests) plus a bounded multi-queue worker runtime (`flatline.runner` over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with background lease heartbeating, lease-loss cancellation, `max_execution_ns` capping, expired-lease reaping, timer/cron sweeping, and leased signal pumping).

**Architecture:** `flatline.store.sqlite` implements all 29 operations of `flatline.workflow.Store` inside `bsqlite.Database.transaction_immediate` blocks using an order-preserving signed-bias `u64 <-> i64` SQLite integer codec (`v ^ 0x8000_0000_0000_0000`) so unsigned `0..=u64.MAX` timestamps/counters sort and compare identically in SQLite `INTEGER` columns without overflow or wraparound. `flatline.runner` exposes non-generic `shareable service` hooks (`ActivityExecutor`, `WorkflowDriver`), retains ownership of `linear struct DispatchTicket` inside each worker fiber while passing non-linear `ActivityContext` (progress handle + cancellation token) to handlers, gates queue claiming with `ratelimit.AtomicLimiter` before claiming leases, and coordinates bounded multi-queue pools and background maintenance loops with graceful `CancelSource` drain.

**Tech Stack:** Blood `0.0.25`, `flatline.workflow`, `flatline.store.conformance`, `pkg/bsqlite` (`v0.0.25`), `pkg/ratelimit` (`v0.0.25`), `pkg/schedule` (`v0.0.25`), `std.tasks` (`PoolTasks`, `Tasks.Deterministic`, `SimClock`, `CancelSource`, `CancelToken`, `scope`, `fork`), `std.sync.{Shared, Mutex, Atomic}`, `std.r#test.TempDir`.

**Spec:** `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` (Milestone 2 scope: Section 5.4, backed by the finalized M1 29-op `Store` contract in `workflow/store.blood` and `stores/conformance/conformance.blood`).

## Global Constraints

- Pinned toolchain: `toolchain: "0.0.25"` in `workspace.blood`.
- `flatline.store.sqlite` (`stores/sqlite/`): `caps: [.Fs, .Clock]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`, `deps: [flatline.workflow (.Path "../../workflow", caps: [.Clock]), bsqlite (.Blood, caps: [.Fs])]`, `test_deps: [flatline.store.conformance (.Path "../conformance", caps: [.Clock])]`. (Check `blood pkg lock` for any transitive `Grant` required by `bsqlite` and add to `workspace.blood` if needed.)
- `flatline.runner` (`runner/`): `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`, `deps: [flatline.workflow (.Path "../workflow", caps: [.Clock]), ratelimit (.Blood), schedule (.Blood, caps: [.Clock])]`, `test_deps: [flatline.store.sqlite (.Path "../stores/sqlite", caps: [.Fs, .Clock])]`.
- Package dependency graph remains strictly acyclic (`state` <- `workflow` <- `stores/conformance`, `workflow` <- `stores/sqlite`, `workflow` <- `runner`).
- No `dyn`, associated types, generic trait methods, capturing stored closures, generic `service` ops, or unaudited `std.crypto` / `pkg/tls`.
- `Store.Sqlite` is a `pub layer Store.Sqlite(move handle: Shared<Mutex<bsqlite.Database>>): flatline.workflow.Store needs { std.sys.Fs }` with a non-generic `priv fn release_sqlite_handle(move h: Shared<Mutex<bsqlite.Database>>) needs { std.sys.Fs }` registered via `defer` (because `bsqlite.Database` is `linear` and cannot be auto-released by `provide`).
- Every durable timestamp in `runner` uses UTC `std.sys.Clock.wall()` (clamped `< 0 -> 0`), never monotonic `Clock.now()`.
- `UnknownOutcome` intents are never automatically retried or claimed; if a runner heartbeater detects lease loss (`StaleAttempt` / `WrongLeaseOwner` / `InvalidState`) during handler execution, the runner immediately cancels `ActivityContext` and never marks the activity `Succeeded`.
- Load both `.agents/skills/blood` and `.agents/skills/blood-engineering` before writing `.blood` code; use qualified `move` calls (`bsqlite.Database.close(move db)`, `SqliteStore.close(move store)`, `std.tasks.CancelSource.close(move src)`, `std.tasks.Task.join(move t)?`, `schedule.RetryBudget.close(move budget)`).
- Respect `AGENTS.md`: keep local changes uncommitted unless explicitly asked by the user.
- Tag `(seed: u64, mut t: std.Tape)` tests `@tag("vm_only")` so `--release --guard=underflow --skip-tag vm_only` executes all native-eligible tests across all 5 packages cleanly.

## Review Focus

1. **Full-range unsigned `u64` ordering in SQLite `INTEGER` columns (Task 1, Task 2, Task 3):** Saturating timestamps like `std.u64.MAX` (e.g., `next_attempt_at_ns = std.u64.MAX` or `lease_expires_at_ns = std.u64.MAX`) must NEVER wrap to `-1` and compare `< now_ns` in SQLite `WHERE`/`ORDER BY`; the XOR-`0x8000_0000_0000_0000` order-preserving codec must be pinned with boundary + `std.Tape` property tests and verified via `claim_next_due`, `recover_expired`, and `claim_due_timers`.
2. **SQLite `transaction_immediate` atomicity & crash/reopen persistence (Task 2, Task 3):** Partial failures inside `commit_transition` (e.g., `Conflict`, cross-workflow `ack_signal_id`, duplicate `intent_id`) must roll back all SQL statements cleanly, and closing + reopening a file-backed `SqliteStore` must preserve snapshots, `dedupe_key`, `progress_json`, `UnknownOutcome` intents, cron timers, leased signals, and converging `BatchBarrier` rows.
3. **Runner lease-loss cancellation & zero false-success commits (Task 5):** If a slow handler's lease is stolen or expired (`recover_expired` transitions it to `UnknownOutcome`) while the handler is still running, the background heartbeater must detect `StaleAttempt`/`InvalidState`, cancel `ActivityContext` immediately, and prevent `execute_claimed_ticket` from overwriting `UnknownOutcome` or claiming `Succeeded`.
4. **Rate limiting BEFORE lease claiming & `max_execution_ns` hung-handler guard (Task 5, Task 6):** `poll_queue_once` must check `ratelimit.AtomicLimiter.allow(now_ns)` *before* calling `claim_next_activity` (so throttled work stays `Pending` rather than churning `attempt` or burning leases), and `max_execution_ns > 0` must stop renewing leases and cancel `ActivityContext` once wall runtime exceeds the cap.
5. **Graceful shutdown & per-signal error isolation in `flatline.runner` (Task 6):** Triggering `shutdown.cancel()` must wake sleeping worker/reaper/timer/signal loops immediately via `CancelToken.wait_timeout`, wait for active in-flight activities to finish cleanly inside `scope`, and a failing `WorkflowDriver.deliver_signal` for one workflow must never crash the signal pump or drop other queued signals.

---

### Task 1: `flatline.store.sqlite` package scaffold, SQLite DDL schema, and order-preserving `u64` codec

**Files:**
- Modify: `workspace.blood` (add `"stores/sqlite"` and any required `bsqlite` `grants` if printed by `blood pkg lock`)
- Update: `package.lock` (generated via `blood pkg lock`)
- Create: `stores/sqlite/package.blood`
- Create: `stores/sqlite/schema.blood`
- Test: `stores/sqlite/sqlite_tests.blood`

**Interfaces:**
- Consumes: `bsqlite.{Database, OwnedVal, Error, ConstraintKind}`, `std.time.millis`
- Produces (`namespace flatline.store.sqlite`):
  - `pub const SCHEMA_VERSION: u32 = 1`
  - `pub fn u64_to_sql_i64(v: u64) -> i64` (order-preserving `v ^ 0x8000_0000_0000_0000u64` -> `i64`)
  - `pub fn sql_i64_to_u64(v: i64) -> u64` (exact inverse `v.to_u64() ^ 0x8000_0000_0000_0000u64`)
  - `pub fn init_schema(mut db: bsqlite.Database) needs { std.sys.Fs } fails { bsqlite.Error }` (idempotent `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS` for `schema_meta`, `workflows`, `intents`, `timers`, `signals`, `barriers`, `barrier_children`, `queues`, `audit_log`)

- [ ] **Step 1: Add `"stores/sqlite"` to `workspace.blood`, create `stores/sqlite/package.blood`, and lock `bsqlite`**

Add `"stores/sqlite"` to `workspace.blood`, create `stores/sqlite/package.blood` (`name: "flatline.store.sqlite"`, `caps: [.Fs, .Clock]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`, `deps: [Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }, Dep { name: "bsqlite", source: .Blood, caps: [.Fs] }]`, `test_deps: [Dep { name: "flatline.store.conformance", source: .Path { path: "../conformance" }, caps: [.Clock] }]`), and run `blood pkg lock` (adding any printed transitive `Grant`s to `workspace.blood` if `bsqlite` needs them).

- [ ] **Step 2: Write failing schema & `u64` codec tests in `stores/sqlite/sqlite_tests.blood`**

Write 3 tests (pinning Review Focus #1):
- `test "u64_to_sql_i64 preserves round-trip and unsigned ordering at boundaries"` — asserts round-trip and strict ordering for `0`, `1`, `std.i64.MAX.to_u64()`, `std.i64.MAX.to_u64() + 1`, `std.u64.MAX - 1`, `std.u64.MAX`.
- `@tag("vm_only") test "u64_to_sql_i64 preserves unsigned order across fuzzed pairs" (seed: u64, mut t: std.Tape)` — draws two arbitrary `u64`s `a, b`; asserts `sql_i64_to_u64(u64_to_sql_i64(a)) == a` and `(a < b) == (u64_to_sql_i64(a) < u64_to_sql_i64(b))`.
- `test "init_schema creates all 8 tables idempotently and sorts u64.MAX after 0 in SQL"` — opens `bsqlite.Database.open_memory_rw()`, calls `init_schema(mut db)` twice, inserts two `intents` rows with `next_attempt_at_ns = 0` and `std.u64.MAX`, and verifies SQL `WHERE next_attempt_at_ns <= ?` at `now_ns = 1000` returns only the `0` row (`ORDER BY` places `0` before `std.u64.MAX`).

- [ ] **Step 3: Run tests to verify RED**

Run: `blood --frozen test stores/sqlite/sqlite_tests.blood`
Expected: FAIL (`unbound_name` / missing `schema.blood`).

- [ ] **Step 4: Implement `stores/sqlite/schema.blood`**

Implement `SCHEMA_VERSION`, `u64_to_sql_i64`, `sql_i64_to_u64`, and `init_schema` with strict `PRIMARY KEY` / `UNIQUE` constraints (`workflows.workflow_id`, nullable `workflows.dedupe_key UNIQUE`, `intents.idempotency_key`, `timers.timer_id`, `signals.signal_id`, `barriers.barrier_id`, `barrier_children(barrier_id, child_workflow_id)`, `queues.queue`, `audit_log(workflow_id, seq)`) and composite indexes (`idx_intents_queue_due`, `idx_intents_inflight_lease`, `idx_timers_due`, `idx_signals_claim`, `idx_workflows_filter`).

- [ ] **Step 5: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test stores/sqlite/sqlite_tests.blood`
Expected: `ok: check`, `0 warnings`, all 3 tests PASS.

---

### Task 2: `flatline.store.sqlite` workflow, audit, intent, and queue operations (`stores/sqlite/store.blood` Part 1)

**Files:**
- Create: `stores/sqlite/store.blood`
- Modify: `stores/sqlite/sqlite_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.*`, `flatline.store.sqlite.{u64_to_sql_i64, sql_i64_to_u64, init_schema}`, `bsqlite.{Database, OwnedVal, RowSet, Error, ConstraintKind}`, `std.sync.{Shared, Mutex}`
- Produces (`namespace flatline.store.sqlite`):
  - `pub linear struct SqliteStore` with:
    - `pub fn SqliteStore.open(path: str) -> SqliteStore needs { std.sys.Fs } fails { flatline.workflow.StoreError }` (opens via `bsqlite.Database.open_rw(path)`, sets `busy_timeout = std.time.seconds(5)`, runs `init_schema`)
    - `pub fn SqliteStore.open_memory() -> SqliteStore needs { std.sys.Fs } fails { flatline.workflow.StoreError }` (opens via `bsqlite.Database.open_memory_rw()`, runs `init_schema`)
    - `pub fn SqliteStore.handle(s: SqliteStore) -> std.sync.Shared<std.sync.Mutex<bsqlite.Database>>`
    - `pub fn SqliteStore.clear(s: SqliteStore) needs { std.sys.Fs } fails { flatline.workflow.StoreError }` (deletes all rows across the 8 data tables inside `transaction_immediate` for `verify_store_conformance` reset callbacks)
    - `pub fn SqliteStore.close(move s: SqliteStore) needs { std.sys.Fs }` (uses `Shared.release_mutex_with` calling `bsqlite.Database.close`)
  - `pub layer Store.Sqlite(move handle: std.sync.Shared<std.sync.Mutex<bsqlite.Database>>): flatline.workflow.Store needs { std.sys.Fs }` (registers non-generic `defer release_sqlite_handle(move handle)` to close linear `bsqlite.Database` on last RC drop).

- [ ] **Step 1: Write failing SQLite workflow/intent/queue tests in `stores/sqlite/sqlite_tests.blood`**

Add 4 focused tests (pinning Review Focus #1 and #2):
- `test "sqlite store create_workflow dedupes and list_workflows filters with limit"` — verifies `dedupe_key` uniqueness, normalized `SnapshotEnvelope.dedupe_key`, `AlreadyExists` on duplicate `workflow_id`, and `list_workflows` filtering + `limit`.
- `test "sqlite store commit_transition and commit_noop_transition roll back atomically on conflict"` — verifies `Conflict` leaves snapshot, intents, timers, cancelled timers, barrier, signal ack, and audit log completely untouched in SQLite.
- `test "sqlite store claim_next_due orders by priority DESC then FIFO and respects queue pause and u64.MAX"` — verifies negative/equal/high priorities, `next_attempt_at_ns = std.u64.MAX` excluded, FIFO tie-breaks, and `set_queue_paused`.
- `test "sqlite store heartbeat, update_intent, recover_expired, reconcile, and replay_dead_letter uphold fencing and outbox signals"` — verifies `StaleAttempt`, `WrongLeaseOwner`, progress-only `ActivityHeartbeated` auditing, `UnknownOutcome` recovery + canonical `make_intent_outbox_signal`, `ConfirmedNotExecuted` preserving `retry_attempt`, and `replay_dead_letter` resetting `retry_attempt = 0` while preserving monotonic `attempt`.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test stores/sqlite/sqlite_tests.blood`
Expected: FAIL (missing `SqliteStore` / `Store.Sqlite`).

- [ ] **Step 3: Implement `stores/sqlite/store.blood` (core + workflow/audit/intent/queue ops)**

Implement `SqliteStore`, `Store.Sqlite`, `release_sqlite_handle`, row-encoding/decoding helpers, and the 20 workflow/audit/intent/queue operations inside `bsqlite.Database.transaction_immediate` (stubbing the 9 coordination ops cleanly with `StoreError.Backend { detail: "not yet implemented" }` only until Task 3, OR implementing all helper foundations cleanly — wait: keep Task 2 strictly tested against all 20 ops while Task 3 implements and tests the 9 coordination ops!). Ensure `bsqlite.Error` maps cleanly to `StoreError.Backend { detail: std.text.show(err) }` and every contract doc comment on `workflow/store.blood:Store` is upheld identically to `Store.Memory`.

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test stores/sqlite/sqlite_tests.blood`
Expected: `ok: check`, `0 warnings`, all 7 SQLite tests PASS.

---

### Task 3: `flatline.store.sqlite` coordination ops, full `flatline.store.conformance` proof, and disk-restart durability test

**Files:**
- Modify: `stores/sqlite/store.blood` (implement the 9 timer/cron/signal/barrier ops)
- Modify: `stores/sqlite/sqlite_tests.blood`

**Interfaces:**
- Consumes: `flatline.store.conformance.verify_store_conformance`, `std.r#test.TempDir`, `flatline.workflow.{make_timer_signal_id, make_barrier_signal_id, next_cron_fire_ns}`
- Produces: Complete 29-op `Store.Sqlite` passing 100% of `flatline.store.conformance.verify_store_conformance` both in-memory and on disk.

- [ ] **Step 1: Write failing conformance & disk-restart durability tests in `stores/sqlite/sqlite_tests.blood`**

Add 3 tests (pinning Review Focus #1 and #2):
- `test "sqlite memory store passes full flatline.store.conformance suite"` — opens `SqliteStore.open_memory()`, wires `provide { std.sys.Clock.Test, Store.Sqlite(store.handle()) }`, and runs `flatline.store.conformance.verify_store_conformance({ => store.clear() ?? () })` (handling `clear()` error cleanly via `assert (try store.clear()).is_ok()`).
- `test "sqlite file-backed store passes full flatline.store.conformance suite"` — creates `std.r#test.TempDir.with_prefix("flatline-sqlite-conf")?` (`defer std.r#test.TempDir.close_quiet(move td)`), opens `SqliteStore.open(td.join("conformance.db")?)?`, and runs the complete `verify_store_conformance` suite against real disk files!
- `test "sqlite file-backed store survives close and reopen across workflows, progress, UnknownOutcome, cron, signals, and barriers"` — creates a file DB in `TempDir`, populates a deduped workflow, claims & heartbeats an intent (`progress_json = "{\"page\":42}"`), leaves a second intent `InFlight` past lease, schedules a `Cron` timer, enqueues a signal, and records a `DeadLettered` child on a 2-child `BatchBarrier`; closes `SqliteStore` completely; reopens the same DB path fresh; verifies `load_workflow`, `find_by_dedupe_key`, `progress_json`, `recover_expired` -> `UnknownOutcome` + outbox signal, `claim_due_timers` advancing cron, `claim_pending_signals`, and `record_child_outcome` converging `DeadLettered -> Succeeded` all work identically after restart!

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test stores/sqlite/sqlite_tests.blood`
Expected: FAIL (coordination ops unimplemented).

- [ ] **Step 3: Implement the 9 timer/cron/signal/barrier ops in `stores/sqlite/store.blood`**

Implement `schedule_timer`, `cancel_timer`, `claim_due_timers`, `enqueue_signal`, `claim_pending_signals`, `ack_signal`, `create_barrier`, `record_child_outcome`, and `load_barrier` inside `transaction_immediate`, enforcing every validation, atomic outbox signal, cron `SkipToNext`/`CatchUp`, leased signal reclaim, and converging `BatchBarrier` rule verified by `flatline.store.conformance`.

- [ ] **Step 4: Run check, lint, dead-code audit, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && blood --frozen lint --dead && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only`
Expected: `ok: check`, `0 warnings`, `0 dead`, all workspace + SQLite conformance + disk-restart tests PASS.

---

### Task 4: `flatline.runner` package scaffold, dispatch services, `ActivityContext`, and config validation

**Files:**
- Modify: `workspace.blood` (add `"runner"`)
- Update: `package.lock` (lock `ratelimit` at `v0.0.25`)
- Create: `runner/package.blood`
- Create: `runner/types.blood`
- Test: `runner/runner_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.*`, `ratelimit.Config`, `schedule.RetryBudget`, `std.sync.{Shared, Mutex}`, `std.tasks.{CancelSource, CancelToken}`
- Produces (`namespace flatline.runner`):
  - `pub enum RunnerError { InvalidConfig { detail: str }, Workflow(flatline.workflow.WorkflowError) }` (`@derive(Eq, Show)`)
  - `pub enum ActivityOutcome { Succeeded { output_json: str }, RetryableFailure { detail: str, delay_hint_ns: Option<u64> = .None }, TerminalFailure { detail: str }, DeadLetter { detail: str }, UnknownOutcome { reason: str } }` (`@derive(Eq, Show)`)
  - `pub struct ActivityContext` (transitively linear via private `Shared<Mutex<str>>` + `CancelSource`; public read fields `idempotency_key`, `workflow_id`, `queue`, `activity_name`, `payload_json`, `initial_progress_json`, `attempt`, `retry_attempt`, `lease_owner`; public methods `.report_progress(json: str)`, `.current_progress() -> str`, `.is_cancelled() -> bool`, `.cancel_token() -> std.tasks.CancelToken from { ctx }`; package-private free helpers `priv fn make_activity_context(...)`, `priv fn close_activity_context(move ctx: ActivityContext)`)
  - `pub shareable service ActivityExecutor { fn execute(ctx: ActivityContext) -> ActivityOutcome }`
  - `pub shareable service WorkflowDriver { fn deliver_signal(workflow_id: str, workflow_type: str, signal: flatline.workflow.SignalRecord) fails { flatline.workflow.WorkflowError } }`
  - `pub struct RetryBudgetConfig { pub capacity: u64, pub initial: u64, pub reward: u64, pub cost: u64 = 1 }` (`@derive(Copy, Eq, Show)`)
  - `pub struct QueueConfig { pub queue: str, pub max_concurrency: u64 = 4, pub lease_ttl_ns: u64 = 30_000_000_000, pub heartbeat_interval_ns: u64 = 10_000_000_000, pub max_execution_ns: u64 = 0, pub retry_policy: flatline.workflow.RetryPolicy, pub failure_action: flatline.workflow.FailureAction = .SendToDeadLetter, pub rate_limit: Option<ratelimit.Config> = .None, pub retry_budget: Option<RetryBudgetConfig> = .None, pub poll_interval_ns: u64 = 100_000_000 }` (`@derive(Eq, Show)`)
  - `pub struct RunnerConfig { pub worker_id: str, pub queues: Vec<QueueConfig>, pub reaper_interval_ns: u64 = 5_000_000_000, pub reaper_batch_limit: u64 = 64, pub timer_interval_ns: u64 = 1_000_000_000, pub timer_batch_limit: u64 = 64, pub signal_interval_ns: u64 = 100_000_000, pub signal_lease_ttl_ns: u64 = 30_000_000_000, pub signal_batch_limit: u64 = 64 }` (`@derive(Eq, Show)`)
  - `pub struct RunnerStats { pub claimed: u64 = 0, pub succeeded: u64 = 0, pub retried: u64 = 0, pub failed: u64 = 0, pub dead_lettered: u64 = 0, pub unknown_outcomes: u64 = 0, pub heartbeats: u64 = 0, pub lease_losses: u64 = 0, pub rate_limited: u64 = 0, pub reaped: u64 = 0, pub timers_fired: u64 = 0, pub signals_delivered: u64 = 0, pub signal_errors: u64 = 0 }` (`@derive(Copy, Eq, Show)`)
  - `pub fn validate_runner_config(cfg: RunnerConfig) fails { RunnerError }`
  - `pub fn RunnerStats.merge(mut dst: RunnerStats, src: RunnerStats)`

- [ ] **Step 1: Add `"runner"` to `workspace.blood`, create `runner/package.blood`, and lock `ratelimit`**

Add `"runner"` to `workspace.blood`, create `runner/package.blood` (`name: "flatline.runner"`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`, `deps: [Dep { name: "flatline.workflow", source: .Path { path: "../workflow" }, caps: [.Clock] }, Dep { name: "ratelimit", source: .Blood }, Dep { name: "schedule", source: .Blood, caps: [.Clock] }]`, `test_deps: [Dep { name: "flatline.store.sqlite", source: .Path { path: "../stores/sqlite" }, caps: [.Fs, .Clock] }]`), and run `blood pkg lock`.

- [ ] **Step 2: Write failing config & `ActivityContext` tests in `runner/runner_tests.blood`**

Write 3 tests:
- `test "validate_runner_config rejects empty worker_id, empty queues, duplicate queues, zero concurrency/ttl, and invalid heartbeat interval"` — asserts `RunnerError.InvalidConfig` for each invalid shape and `Ok` for a valid multi-queue config.
- `test "ActivityContext reports progress thread-safely and reflects cancellation"` — verifies `report_progress`, `current_progress`, `is_cancelled()` flipping `false -> true` when `CancelSource.cancel()` fires, and leak-free cleanup via `close_activity_context(move ctx)`.
- `test "RunnerStats.merge accumulates all counters"` — verifies every counter adds cleanly with saturating math.

- [ ] **Step 3: Run tests to verify RED**

Run: `blood --frozen test runner/runner_tests.blood`
Expected: FAIL (missing `runner/types.blood`).

- [ ] **Step 4: Implement `runner/types.blood`**

Implement all types, services, `ActivityContext` methods, free `priv fn` lifecycle helpers, `validate_runner_config` (also validating `RetryBudgetConfig`: `capacity > 0`, `initial <= capacity`, `cost > 0`, and `poll_interval_ns > 0`, `reaper/timer/signal_interval_ns > 0`, `signal_lease_ttl_ns > 0`), and `RunnerStats.merge`. *(Note on `blood-lint.json`: watch for `lex_stutter_error` already allowed and avoid `lex_stutter_type` warnings — keep `RunnerConfig`/`RunnerStats`/`RunnerError` clean.)*

- [ ] **Step 5: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test runner/runner_tests.blood`
Expected: `ok: check`, `0 warnings`, all 3 runner type tests PASS.

---

### Task 5: `flatline.runner` worker execution, background heartbeater, lease-loss cancellation, `max_execution_ns`, and `pkg/ratelimit` + `RetryBudget` gating

**Files:**
- Create: `runner/worker.blood`
- Modify: `runner/runner_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.*`, `flatline.runner.*`, `ratelimit.AtomicLimiter`, `schedule.RetryBudget`, `std.tasks.{Tasks, CancelSource, CancelToken, scope, fork}`, `std.sys.Clock`
- Produces (`namespace flatline.runner`):
  - `pub struct ExecutionOutcomeReport { pub final_status: flatline.workflow.ActivityStatus, pub heartbeats: u64, pub lease_lost: bool, pub retried: bool }` (`@derive(Copy, Eq, Show)`)
  - `pub fn execute_claimed_ticket(move ticket: flatline.workflow.DispatchTicket, cfg: QueueConfig, budget: Option<view schedule.RetryBudget>, entropy: u64) -> ExecutionOutcomeReport needs { flatline.workflow.Store, ActivityExecutor, std.sys.Clock, std.tasks.Tasks } fails { RunnerError }`
  - `pub fn poll_queue_once(cfg: QueueConfig, worker_id: str, limiter: Option<view ratelimit.AtomicLimiter>, budget: Option<view schedule.RetryBudget>, entropy: u64) -> RunnerStats needs { flatline.workflow.Store, ActivityExecutor, std.sys.Clock, std.tasks.Tasks } fails { RunnerError }`

- [ ] **Step 1: Write failing worker, heartbeater, lease-loss, `max_execution_ns`, and rate-limit tests in `runner/runner_tests.blood`**

Add 6 tests (pinning Review Focus #3 and #4):
- `@tag("vm_only") test "background heartbeater keeps slow activity alive past 2x lease TTL and checkpoints progress" (seed: u64, mut _t: std.Tape)` — runs under `Tasks.Deterministic` + `SimClock` + `Store.Memory`: `lease_ttl_ns = 3s`, `heartbeat_interval_ns = 1s`; handler reports progress `"{\"page\":10}"`, sleeps 7s (past 2x lease TTL!), reports `"{\"page\":20}"`, succeeds; asserts `heartbeats >= 5`, `lease_lost == false`, `recover_expired_intents` recovers 0 intents, and final stored intent is `Succeeded` with `progress_json == "{\"page\":20}"`.
- `@tag("vm_only") test "lease loss during execution cancels ActivityContext and prevents false Succeeded commit" (seed: u64, mut _t: std.Tape)` — handler pauses while another fiber recovers/steals the intent out of `InFlight` (simulating stale worker after partition); heartbeater detects `InvalidState`/`StaleAttempt`, cancels `ctx.is_cancelled()`, handler exits returning `.Succeeded`, and `execute_claimed_ticket` refuses to mark `Succeeded` (`lease_lost == true`, stored intent remains `UnknownOutcome` untouched!).
- `@tag("vm_only") test "max_execution_ns stops lease renewal and cancels wedged handler" (seed: u64, mut _t: std.Tape)` — `lease_ttl_ns = 3s`, `heartbeat_interval_ns = 1s`, `max_execution_ns = 4s`; handler waits for `ctx.cancel_token().wait_timeout(...)`; asserts handler sees `ctx.is_cancelled() == true` around 4s instead of renewing forever and transitions safely to `UnknownOutcome` / `DeadLetter`.
- `test "poll_queue_once checks ratelimit.AtomicLimiter before claiming leases"` — configures `ratelimit.Config.per_second(1, 1)` with 2 pending intents; first `poll_queue_once` claims & completes 1 intent (`claimed == 1, succeeded == 1`); immediate second `poll_queue_once` returns `rate_limited == 1, claimed == 0`, and the second intent remains strictly `Pending` with `attempt == 0`!
- `test "execute_claimed_ticket routes RetryableFailure, TerminalFailure, DeadLetter, and UnknownOutcome properly"` — verifies retry backoff + `delay_hint_ns`, `FailureAction.SendToDeadLetter` vs `.MarkFailed`, and `ActivityOutcome.UnknownOutcome` marking `UnknownOutcome` + outbox signal.
- `test "execute_claimed_ticket enforces RetryBudget and records success refill"` — uses `schedule.RetryBudget.with_initial(2, 1, 1)` (`defer schedule.RetryBudget.close(move budget)`), verifies first retry spends token, `Succeeded` calls `record_success()`, and depleted budget routes to `FailureAction`.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test runner/runner_tests.blood`
Expected: FAIL (missing `runner/worker.blood`).

- [ ] **Step 3: Implement `runner/worker.blood`**

Implement `execute_claimed_ticket` and `poll_queue_once` cleanly:
- Use UTC `wall_now_ns()` (`std.sys.Clock.wall()`).
- Inside `execute_claimed_ticket`: keep `DispatchTicket` in the outer worker fiber; share `progress: Shared<Mutex<str>>`, `cancel: CancelSource`, `done: CancelSource`, and `hb_state: Shared<Mutex<HeartbeatState>>` (`lease_lost: bool`, `heartbeats: u64`, `last_checkpoint: str` — using `Shared<Mutex<...>>` rather than raw `Atomic` so `execute_claimed_ticket` runs identically on both `--engine vm` `Tasks.Deterministic` fibers and native `PoolTasks`) between handler fiber and heartbeater fiber inside `scope`.
- Heartbeater waits via `done_tok.wait_timeout(cfg.heartbeat_interval_ns)` (wakes instantaneously when handler finishes!), checks `max_execution_ns`, passes `progress_json = .Some(p)` ONLY when `p != last_checkpoint` (so keepalives don't bloat `audit_log`), and on `StaleAttempt`/`WrongLeaseOwner`/`InvalidState` sets `lease_lost = true` and calls `cancel.cancel()`.
- After `scope` exits, consume `move ticket` safely: if `lease_lost` is true, call `mark_unknown_outcome` catching expected `StaleAttempt`/`WrongLeaseOwner`/`InvalidState` cleanly (so an already-recovered `UnknownOutcome` stays untouched!); otherwise dispatch `complete_activity` / `fail_activity*` / `dead_letter_activity` / `mark_unknown_outcome`, similarly catching `StaleAttempt`/`WrongLeaseOwner` into `lease_lost = true`.
- In `poll_queue_once`: check `limiter.allow(wall_now_ns())` BEFORE calling `claim_next_activity`.

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test runner/runner_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:20 runner/runner_tests.blood`
Expected: `ok: check`, `0 warnings`, all 9 runner tests PASS natively and across 20 VM seeds.

---

### Task 6: `flatline.runner` maintenance loops, bounded multi-queue `run_until_cancelled`, SQLite+Runner E2E integration, and Milestone 2 gate

**Files:**
- Create: `runner/maintenance.blood`
- Create: `runner/runtime.blood`
- Modify: `runner/runner_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.*`, `flatline.runner.*`, `flatline.store.sqlite.SqliteStore` (in tests), `ratelimit.AtomicLimiter`, `schedule.RetryBudget`, `std.tasks.{Tasks, CancelSource, CancelToken, scope, fork}`
- Produces (`namespace flatline.runner`):
  - `pub struct SignalPumpResult { pub claimed: u64 = 0, pub delivered: u64 = 0, pub failed: u64 = 0 }` (`@derive(Copy, Eq, Show)`)
  - `pub fn run_reaper_once(limit: u64) -> u64 needs { flatline.workflow.Store, std.sys.Clock } fails { RunnerError }`
  - `pub fn run_timer_sweep_once(limit: u64) -> u64 needs { flatline.workflow.Store, std.sys.Clock } fails { RunnerError }`
  - `pub fn run_signal_pump_once(owner: str, lease_ttl_ns: u64, limit: u64) -> SignalPumpResult needs { flatline.workflow.Store, WorkflowDriver, std.sys.Clock } fails { RunnerError }`
  - `pub fn run_until_cancelled(cfg: RunnerConfig, shutdown: std.tasks.CancelSource) -> RunnerStats needs { flatline.workflow.Store, ActivityExecutor, WorkflowDriver, std.sys.Clock, std.tasks.Tasks } fails { RunnerError }`

- [ ] **Step 1: Write failing maintenance, multi-queue runtime, and SQLite+Runner E2E tests in `runner/runner_tests.blood`**

Add 4 tests (pinning Review Focus #4 and #5):
- `test "run_reaper_once, run_timer_sweep_once, and run_signal_pump_once isolate per-signal errors"` — verifies reaper marks expired intents `UnknownOutcome`, timer sweeper fires due timers, and when `WorkflowDriver.deliver_signal` fails on signal #1, signal #2 is STILL delivered and signal #1 remains reclaimable after lease expiry (`claimed == 2, delivered == 1, failed == 1`).
- `@tag("vm_only") test "run_until_cancelled drives multi-queue pipeline, wakes immediately on shutdown, and drains gracefully" (seed: u64, mut _t: std.Tape)` — runs under `Tasks.Deterministic` + `SimClock` + `Store.Memory` with 2 queues (`"ocr"` max_concurrency 2, `"enrich"` max_concurrency 2), submits 4 documents through a 2-stage `DocPipelineMachine` (`Queued -> Ocr -> Enrich -> Completed`), waits until all 4 reach `Completed`, fires `shutdown.cancel()`, and asserts `run_until_cancelled` returns promptly with `succeeded == 8, signals_delivered >= 8, signal_errors == 0`.
- `@tag("vm_only") test "run_until_cancelled reaps crashed activity to UnknownOutcome and resumes workflow after external reconcile_intent" (seed: u64, mut _t: std.Tape)` — starts runner with a pre-claimed crashed `InFlight` intent; reaper transitions it to `UnknownOutcome`; external caller calls `reconcile_intent(..., .ConfirmedSucceeded { output_json: "{\"ok\":true}" })`; signal pump delivers the reconciled outbox signal to `WorkflowDriver`, advancing the workflow to `Completed`!
- `test "end-to-end SqliteStore + Runner executes multi-queue rate-limited workflow on disk with graceful shutdown"` — uses real `TempDir` + `SqliteStore.open(...)` + `provide { std.tasks.PoolTasks, std.sys.Host, Store.Sqlite(store.handle()), ... }`, runs `run_until_cancelled` across 2 queues (`"ocr"` with `ratelimit.Config.per_second(100, 2)` and `"graph"`), processes a 3-document pipeline to `Completed`, cancels cleanly, reopens SQLite DB, and asserts all 3 workflows are persisted `Completed` with full audit trails!

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test runner/runner_tests.blood`
Expected: FAIL (missing `maintenance.blood` and `runtime.blood`).

- [ ] **Step 3: Implement `runner/maintenance.blood` and `runner/runtime.blood`**

- `maintenance.blood`: implement `run_reaper_once`, `run_timer_sweep_once`, and `run_signal_pump_once` (loading each signal's workflow `workflow_type` via `Store.load_workflow` — catching `NotFound` or `WorkflowDriver.deliver_signal` failures per signal so one broken workflow never stalls other signals!).
- `runtime.blood`: implement `run_until_cancelled(cfg, shutdown)`:
  - Call `validate_runner_config(cfg)?`.
  - Use a shared `Shared<Mutex<RunnerStats>>` accumulator (released cleanly via `defer`).
  - Inside `scope`:
    - Spawn one queue coordinator fiber per `QueueConfig` (constructing the queue's `Option<ratelimit.AtomicLimiter>` and `Option<schedule.RetryBudget>` with `defer` cleanup, spawning `max_concurrency` worker loops inside a nested `scope` that poll `poll_queue_once` and sleep via `shutdown_tok.wait_timeout(qcfg.poll_interval_ns)` when idle or rate-limited).
    - Spawn reaper, timer/cron sweeper, and signal pump loops waking immediately via `shutdown_tok.wait_timeout(...)` on shutdown.
  - Join all fibers cleanly and return final `RunnerStats`.

- [ ] **Step 4: Run full Milestone 2 verification gate**

Run from repository root:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only
```
Expected: `ok: check`, `0 warnings`, `0 dead`, 100% PASS across all 5 packages (`flatline.state`, `flatline.workflow`, `flatline.store.conformance`, `flatline.store.sqlite`, `flatline.runner`) with zero failures and zero refusals.

---

## Self-Review Check

- **Spec coverage:** Covers every Milestone 2 requirement in `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` Section 5.4: `flatline.store.sqlite` over `pkg/bsqlite` (`transaction_immediate`, `busy_timeout`, all 8 tables + constraints + indexes, full 29-op `Store` implementation, full `flatline.store.conformance` proof both in-memory and on disk, disk-restart durability) and `flatline.runner` (`ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, runner-owned `linear struct DispatchTicket`, `ActivityContext` progress & cancellation, background heartbeater + lease-loss cancellation + `max_execution_ns`, `pkg/ratelimit` pre-claim backpressure, `pkg/schedule` retries + `RetryBudget`, reaper/timer/signal loops, bounded multi-queue `run_until_cancelled`, and real SQLite + Runner E2E test).
- **Type consistency:** `SqliteStore`, `Store.Sqlite`, `u64_to_sql_i64`/`sql_i64_to_u64`, `RunnerError`, `ActivityOutcome`, `ActivityContext`, `ActivityExecutor`, `WorkflowDriver`, `RetryBudgetConfig`, `QueueConfig`, `RunnerConfig`, `RunnerStats`, `ExecutionOutcomeReport`, `SignalPumpResult`, and all 29 `flatline.workflow.Store` ops match identically across Tasks 1–6 and Milestone 1.
- **Review Focus:** All 5 edge-case failure modes are explicitly pinned by tests in Tasks 1, 2, 3, 5, and 6.
- **Proportion:** Concise interfaces, file boundaries, and test assertions — zero pasted implementation transcripts.
