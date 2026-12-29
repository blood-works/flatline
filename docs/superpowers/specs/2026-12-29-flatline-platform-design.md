# Flatline — Production State Management & Durable Workflow Platform Design

**Date:** 2026-12-29
**Status:** Approved (2026-12-29; builder-checked; supersedes `2026-12-28-flatline-design.md`)
**Toolchain:** Blood `0.0.25`

---

## 1. Intent & Why

Flatline is a native Blood (`0.0.25`) state management and crash-resilient durable workflow platform designed for complex, high-volume, failure-prone backend workloads:

1. **High-volume legal document ingestion & enrichment pipelines:** Scanning 10,000s of documents through dynamic classification (`if/else` routing by file type, language, confidence), OCR, AI enrichment, translation, vector embedding, and loading into a graph database (such as SurrealDB via Claret). Real runs require content-fingerprint deduping before paying for OCR/AI, massive parent-child fan-out/fan-in barriers, per-provider rate limiting and backpressure, heartbeating leases for slow steps, failure routing and fallback model tiers, human-review escalations with SLA timeouts, and partial-batch dead-letter replay without re-running completed stages.
2. **Financial & SaaS synchronization API backends:** Wallet transfers, accounting ledger entries, and multi-platform SaaS sync. Real runs require strict idempotency and fencing against stale workers, **never silently retrying uncertain external mutations (`UnknownOutcome`)**, explicit sagas with compensating rollbacks on permanent failure, durable timers and cron reconciliation schedules, idempotent webhook signal delivery, live API status queries, and safe schema evolution across long-lived deployments.

Rather than porting a replay-VM framework (Temporal) or a proc-macro statechart crate (Statig), Flatline leans natively into Blood `0.0.25`:
- Exhaustive typed enums + nested enums + `match` for dynamic classification, failure routing, and lifecycle states
- `pkg/verify` (`Model`, `Named`, `Temporal`, `Sut`, `Spec.explore`, `Spec.try_campaign`, `Spec.liveness`, `Spec.conform`, `verify.breaks`, `@derive(verify.Statechart)` Mermaid diagrams)
- `pkg/schedule` (`Schedule`, `Driver`, `Jitter`, `RetryBudget`, `CronSchedule`)
- `pkg/ratelimit` (`AtomicLimiter`, `ShardedKeyedLimiter<str>`)
- `linear` types (`linear struct DispatchTicket`, `linear struct MemoryStore`)
- Scoped `service` / `layer` dependency injection (`needs` / `provide`) and `std.sync.{Shared, Mutex}`
- First-party storage & ops packages (`pkg/bsqlite`, `pkg/pg`, `pkg/metrics`, `pkg/otel`, `pkg/log`, `pkg/http`, `pkg/tui`, `cli`)
- Deterministic VM testing (`std.tasks.Tasks.Deterministic`, `std.tasks.SimClock`, `std.Tape`, `@derive(std.Draw)`).

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Capability-layered workspace:** Pure zero-capability `flatline.state` and `flatline.patterns` (WASM-safe), durable `flatline.workflow` kernel (`caps: [.Clock]`), dedicated `flatline.store.conformance` test-only verification package, bounded multi-queue `flatline.runner` (`caps: [.Clock, .Scheduler]`), pluggable multi-worker storage adapters (`Store.Memory`, `Store.Sqlite`, `Store.Postgres`, plus external `Store.Surreal` seam), and opt-in ops packages (`flatline.telemetry`, `flatline.admin`, `flatline.cli`).
- **Dual authoring on one verified kernel:**
  - Explicit verified state machines (`Machine<S, E, Cmd>`) for strict domain lifecycles (financial settlements, wallet state, document legal review, sync protocols).
  - Embeddable, `pkg/verify`-checked building blocks in `flatline.patterns` (`SagaTracker` + compensation stack, `RouteDecision`, `BatchTracker`) composed directly inside user domain `Machine`s so complex legal routing and financial rollbacks carry arbitrary domain context without framework rigidity.
- **Multi-worker production safety from Milestone 1:** Queue-partitioned prioritized claiming, lease heartbeats, optimistic revision concurrency, strictly monotonic `attempt` + `lease_owner` fencing separate from resettable `retry_attempt`, business-key/content-hash deduping, atomic outbox signals for terminal activity/reconciliation/timer/barrier events, leased signal claiming with atomic ack & timer cancellation in `commit_transition`, durable timers & cron schedules, converging `BatchBarrier` fan-out/fan-in counters, `UnknownOutcome` recovery + explicit reconciliation, and `DeadLetter` triage + selective replay.
- **Formal verification of both user machines and Flatline's own kernel:** Reusable `flatline.store.conformance` package executing pure `verify.Spec.conform` on `Store.Memory` and an effectful `verify.Space.trace` model-guided replay harness against `Store.Sqlite`, `Store.Postgres`, and external `Store.Surreal`, plus deterministic VM fiber crash/race tests and `std.Tape` property fuzzing.

### Non-Goals
- Coroutine / event-sourced deterministic code replay (Temporal-style replay VMs).
- Bundled HTTP/AI/LLM/OCR/SaaS API clients (activities are transport-agnostic Blood handlers supplied by the host application).
- Custom distributed consensus or broker daemon (coordination is strictly DB-backed via the `Store` protocol).
- Frontend GUI reactive store (`pkg/ui` widget state management).
- Shipping `Store.Surreal` inside this repository (Flatline defines and verifies the `Store` contract + conformance harness; SurrealDB integration lives with Claret).

### Anti-Goals
- Silently retrying `UnknownOutcome` activities after a worker crash or lease expiry.
- Letting a single failing document abort or wedge a 10,000-document batch.
- Stranding a workflow when a crash happens between completing/reconciling an activity (or firing a timer) and applying the resulting workflow transition.
- Reimplementing backoff math, cron parsing, rate limiters, JSON codecs, SQLite/Postgres drivers, or model checkers that Blood `0.0.25` ships in `std` / `pkg/*`.
- Pulling unaudited Blood `std.crypto` or `pkg/tls` into Flatline's core packages.
- Fighting Blood `0.0.25` constraints (no `dyn`, no associated types, no generic trait methods, no capturing stored closures, no generic `service` ops).

---

## 3. Constraints

- **Pinned toolchain:** Blood `0.0.25` (`workspace.blood` `toolchain: "0.0.25"`, Clang 16+).
- **Strict capability isolation:**
  - `flatline.state`: `caps: []` (only dep: `verify`).
  - `flatline.patterns`: `caps: []` (deps: `flatline.state`, `verify`).
  - `flatline.workflow`: `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]` (deps: `flatline.state`, `schedule`; `test_deps: [verify]`).
  - `flatline.store.conformance`: `caps: [.Clock]` (deps: `flatline.workflow`, `verify`; proves `Store.Memory` in its own `conformance_tests.blood`, and is imported via `test_deps` by `flatline.store.sqlite`, `flatline.store.pg`, and external `Store.Surreal` adapters — strictly acyclic).
  - `flatline.runner`: `caps: [.Clock, .Scheduler]` (deps: `flatline.workflow`, `ratelimit`, `schedule`).
  - `flatline.store.sqlite`: `caps: [.Fs, .Clock]` (deps: `flatline.workflow`, `bsqlite`; `test_deps: [flatline.store.conformance]`).
  - `flatline.store.pg`: `caps: [.Net, .Clock]` plus required `pg` grants (deps: `flatline.workflow`, `pg`; `test_deps: [flatline.store.conformance]`).
  - `flatline.telemetry`: `caps: [.Clock]` (deps: `flatline.workflow`, `metrics`, `otel`, `log`).
  - `flatline.admin`: `caps: [.Clock, .Net, ...]` (deps: `flatline.workflow`, `http`).
  - `flatline.cli`: binary package (deps: `flatline.workflow`, `flatline.store.sqlite`, `flatline.store.pg`, `tui`).
- **Non-generic `Store` service:** All `Store` operations operate on JSON-encoded string payloads inside typed envelopes (`SnapshotEnvelope`, `ActivityIntent`, `TimerRecord`, `SignalRecord`, `BatchBarrier`, `AuditEntry`).
- **No unaudited crypto:** Idempotency keys, signal keys, timer keys, and dedupe keys use deterministic, length-prefixed injective string formats. Internal memory maps keyed by external strings use `std.BTreeMap` (HashDoS-safe, deterministic sorted ordering, zero `.Random` capability).
- **Linear ticket sealing:** `linear struct DispatchTicket` is sealed to `namespace flatline.workflow`, never appears in `fails { E }`, and exposes crash-simulation drop only via a free `priv fn drop_ticket_for_crash_sim(move t: DispatchTicket)` callable by sibling `*_tests.blood`.
- **Saturating timestamps:** Workflow timestamps use `u64` nanoseconds with `std.u64.saturating_add` / `saturating_sub`. When bridging `u64` nanoseconds to `schedule.CronSchedule.next_after_utc(s, epoch_ns: i64)`, values exceeding `std.i64.MAX` fail with `WorkflowError.InvalidTimestamp` (never silent wrap).
- **Pre-alpha caution:** Blood `0.0.25` has unaudited TLS/crypto; production apps running external HTTPS calls should terminate TLS via established runtimes/sidecars until Blood matures.

---

## 4. Approaches Considered

1. **Event-Sourced Replay Engine (Temporal/Restate style):** Rejected. Blood `0.0.25` has no delimited continuations, capturing stored closures, or `dyn` trait objects. Replaying imperative `if/else` classification branches across deployments triggers brittle replay non-determinism errors on long-lived legal/financial workflows and breaks direct `pkg/verify` finite-state exploration.
2. **Monolithic Single-Package Framework:** Rejected. Forces every consumer (including pure domain models and WASM builds) to grant `.Fs`, `.Net`, `.Clock`, `.Scheduler`, and `.Tty` capabilities and couples storage drivers to core state semantics.
3. **Capability-Layered Workspace Platform — Snapshot + Durable Orchestration Kernel (Chosen):** Atomically persists versioned typed state snapshots alongside durable intents, timers, leased signals, and batch barriers in a multi-worker DB-backed `Store`. Editing `if/else` routing logic never breaks in-flight workflows (explicit JSON schema upcasters handle state changes), every lifecycle stays exhaustive and model-checkable in `pkg/verify`, and embeddable Saga & Classification/Batch building blocks compose cleanly inside user `Machine`s.

---

## 5. Architecture & Package Specifications

### Workspace Layout

```text
workspace.blood                     # toolchain: "0.0.25", members grow per milestone
blood-lint.json                     # { "lexicon": true }
state/                              # M1: flatline.state (caps: [])
workflow/                           # M1: flatline.workflow (caps: [.Clock])
stores/conformance/                 # M1: flatline.store.conformance (caps: [.Clock], test-only harness)
stores/sqlite/                      # M2: flatline.store.sqlite (caps: [.Fs, .Clock])
runner/                             # M2: flatline.runner (caps: [.Clock, .Scheduler])
patterns/                           # M3: flatline.patterns (caps: []) — embeddable Saga + Pipeline/Batch blocks
stores/pg/                          # M4: flatline.store.pg (caps: [.Net, .Clock])
ops/telemetry/                      # M4: flatline.telemetry (caps: [.Clock])
ops/admin/                          # M4: flatline.admin (pkg/http)
ops/cli/                            # M4: flatline.cli (binary inspector)
```

---

### 5.1 `flatline.state` (`state/`, `caps: []`) — Milestone 1

Pure deterministic state transition contract and `pkg/verify` bridge:
- **Core types (`state/machine.blood`):**
  - `pub struct Decision<S, Cmd> { pub next: S, pub commands: Vec<Cmd> }` (`@derive(Eq, Show)`)
  - `pub enum Transition<S, Cmd> { Accepted(Decision<S, Cmd>), Ignored { state: S, reason: str = "" }, Rejected { state: S, reason: str } }` (`@derive(Eq, Show)`)
  - `pub struct InvariantViolation { pub name: str, pub detail: str = "" }` (`@derive(Eq, Show)`)
  - `pub struct StepRecord<S, Cmd> { pub event_name: str, pub transition: Transition<S, Cmd> }` (`@derive(Eq, Show)`)
  - `pub struct RunTrace<S, Cmd> { pub final_state: S, pub steps: Vec<StepRecord<S, Cmd>>, pub commands: Vec<Cmd> }` (`@derive(Eq, Show)`)
  - `pub trait Machine<S, E, Cmd>`:
    - `fn initial(m: Self) -> S from {};`
    - `fn step(m: Self, s: S, e: E) -> Transition<S, Cmd> from {};`
    - `fn events(m: Self, s: S, mut out: Vec<E>);`
    - `fn event_name(m: Self, e: E) -> str;`
    - `fn check_invariants(_m: Self, _s: S, mut _out: Vec<InvariantViolation>) {}`
  - Helpers: `accept`, `accept_quiet`, `ignore`, `reject`, `Transition.{is_accepted, is_ignored, is_rejected, state_cloned}`, `run_events`.
- **`pkg/verify` bridge (`state/verify_bridge.blood`):**
  - `pub struct MachineModel<M, Cmd> { pub machine: M }` implementing `verify.Model<S, E>` and `verify.Named<E>`.
  - `step` mapping: `Accepted(d) -> .Some(d.next)`, `Ignored { state, .. } -> .Some(state)`, `Rejected { .. } -> .None`.
  - `check` maps each `InvariantViolation` to `verify.FailureId.invariant(v.name, verify.FailureKind.Custom(v.name))`.
  - `verify_spec<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd>(move m: M) -> verify.Spec<MachineModel<M, Cmd>, S, E, verify.Exact<MachineModel<M, Cmd>, S>>`.
  - Verified with `Spec.explore` / `try_explore`, `verify.Spec.try_campaign(move sp, ...)` (for `FailureKind.StepNone` mutation gate), `Spec.liveness_of`, `verify.breaks`, and `verify.Spec.render_statechart(sp.model, suite, found)` on `@derive(verify.Statechart)` state enums.

---

### 5.2 `flatline.workflow` (`workflow/`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`) — Milestone 1

The durable crash-resilient kernel and multi-worker `Store` protocol:

#### Envelopes & Schema Evolution (`workflow/envelope.blood`)
- `pub struct SnapshotEnvelope`:
  - `pub workflow_id: str`
  - `pub workflow_type: str = ""`
  - `pub parent_workflow_id: str = ""`
  - `pub barrier_id: str = ""`
  - `pub dedupe_key: str = ""`
  - `pub status_tag: str = ""` (indexed summary label for admin/ops queries, e.g. `"Reading"`, `"Escalated"`, `"Completed"`)
  - `pub schema_version: u32`
  - `pub revision: u64`
  - `pub state_json: str`
  - `pub created_at_ns: u64`
  - `pub updated_at_ns: u64`
- `pub enum AuditKind`: `Initialized`, `Deduplicated`, `TransitionAccepted`, `TransitionIgnored`, `TransitionRejected`, `ActivityScheduled`, `ActivityHeartbeated`, `ActivityCompleted`, `ActivityRetryScheduled`, `ActivityFailed`, `ActivityDeadLettered`, `DeadLetterReplayed`, `ActivityUnknownOutcome`, `LeaseRecovered`, `ActivityReconciled`, `TimerScheduled`, `TimerFired`, `TimerCancelled`, `SignalEnqueued`, `SignalProcessed`, `BarrierCreated`, `BarrierUpdated`, `BarrierCompleted`, `QueuePaused`, `QueueResumed`.
- `pub struct AuditEntry { pub seq: u64, pub workflow_id: str, pub revision: u64, pub at_ns: u64, pub kind: AuditKind, pub event_name: str = "", pub detail: str = "", pub idempotency_key: str = "" }` (`@derive(Eq, Show, std.Json)`).
- `EnvelopeError`: `UnsupportedVersion { found: u32, expected: u32 }`, `DecodeFailed { detail: str }`, `UpcastFailed { from: u32, to: u32, detail: str }`.
- `encode_snapshot`, `decode_snapshot`, `decode_snapshot_with_upcast`.

#### Intents, Separate Fencing vs Retry Counters, Linear Tickets, DLQ & Reconciliation (`workflow/intent.blood`)
- `pub enum ActivityStatus`: `Pending`, `InFlight`, `Succeeded`, `Failed`, `DeadLetter`, `UnknownOutcome`.
  - Semantics: `Failed` = terminal failure handled cleanly inside the workflow (routed to fallback/compensation); `DeadLetter` = exhausted or poisoned activity parked for operator inspection and selective `replay_dead_letter`; `UnknownOutcome` = crashed/lease-expired `InFlight` activity requiring explicit `reconcile_intent`.
- `pub struct ActivityIntent`:
  - `pub idempotency_key: str` (injective `"${workflow_id.len()}:$workflow_id/$revision/$cmd_index/${activity_name.len()}:$activity_name"`)
  - `pub workflow_id: str`, `pub workflow_revision: u64`, `pub cmd_index: u64`
  - `pub queue: str = "default"` (work queue / provider pool name, e.g. `"ocr"`, `"llm_enrich"`, `"graph_write"`, `"accounting_sync"`)
  - `pub priority: i32 = 0` (higher claims first; FIFO tie-break by `next_attempt_at_ns`, then `created_at_ns`, then `idempotency_key`)
  - `pub activity_name: str`, `pub payload_json: str`
  - `pub status: ActivityStatus`
  - **`pub attempt: u64 = 0`** *(Design call: strictly monotonic worker fencing token, incremented on every claim and NEVER reset — ensures stalled workers from earlier attempts stay fenced even after `replay_dead_letter` or `ConfirmedNotExecuted` reconciliation.)*
  - **`pub retry_attempt: u64 = 0`** *(Design call: retry schedule index incremented when `fail_activity*` schedules a backoff retry, reset to `0` on `replay_dead_letter` so replayed DLQ jobs get a fresh retry budget, and NOT incremented on `reconcile_intent(..., .ConfirmedNotExecuted)` so an unexecuted crash does not consume a retry slot.)*
  - `pub lease_owner: str = ""`, `pub lease_expires_at_ns: u64 = 0`, `pub next_attempt_at_ns: u64 = 0`
  - `pub progress_json: str = ""` (checkpoint updated by heartbeats for resumable long-running stages)
  - `pub output_json: str = ""`, `pub error_detail: str = ""`
  - `pub created_at_ns: u64 = 0`, `pub updated_at_ns: u64 = 0`
- `pub linear struct DispatchTicket` (sealed to `namespace flatline.workflow`):
  - Public read accessors: `.idempotency_key()`, `.workflow_id()`, `.queue()`, `.activity_name()`, `.payload_json()`, `.progress_json()`, `.attempt()`, `.retry_attempt()`, `.lease_owner()`, `.lease_expires_at_ns()`.
  - Borrowed heartbeat update via `heartbeat_activity(mut ticket: DispatchTicket, lease_ttl_ns: u64, progress_json: Option<str>) -> ActivityIntent` (updates `ticket.lease_expires_at_ns` & `ticket.progress_json` in place without consuming linearity).
  - Public consuming transitions: `complete_activity`, `fail_activity`, `fail_activity_with_budget`, `dead_letter_activity`, `mark_unknown_outcome`.
  - Sibling test-only crash helper: free `priv fn drop_ticket_for_crash_sim(move t: DispatchTicket)`.
- `pub enum ReconciliationOutcome`: `ConfirmedSucceeded { output_json: str }`, `ConfirmedNotExecuted`, `ConfirmedFailed { detail: str }`.

#### Durable Timers, Cron, Leased Signals & Converging Batch Barriers (`workflow/coordination.blood`)
- **Transactional Outbox Signal Contract *(Design call)*:** Every state-changing event that must wake a workflow — terminal intent completion (`Succeeded`, `Failed`, `DeadLetter`, `UnknownOutcome`), `reconcile_intent_record` (`ConfirmedSucceeded` / `ConfirmedFailed`), `recover_expired` (`UnknownOutcome`), due timer/cron firing, and `BatchBarrier` completion/update — **atomically enqueues an idempotent `SignalRecord` in the same `Store` transaction**. This guarantees:
  1. Crashing between completing/reconciling an activity and running `apply_event` never strands a workflow.
  2. `flatline.admin` and `flatline.cli` (which depend only on `flatline.workflow`, never user `Machine` types) can reconcile `UnknownOutcome` or replay DLQ items and the runner's signal pump automatically resumes the owning workflow.
  3. Signal IDs are deterministic and injective (`"intent:${k.len()}:$k/$attempt/$tag"`, `"timer:${id.len()}:$id/$fire_at_ns"`, `"barrier:${id.len()}:$id/rev/$rev"`).
- **Durable Timers & Cron:**
  - `pub enum CronMissedPolicy { SkipToNext, CatchUp }` (`@derive(Copy, Eq, Show, std.Json)`) *(Design call: defaults to `.SkipToNext` so downtime coalesces periodic SaaS/accounting syncs instead of bursting stale ticks; `.CatchUp` advances tick-by-tick when required.)*
  - `pub enum TimerKind { OneShot, Cron { expr: str, missed: CronMissedPolicy = .SkipToNext } }` (`@derive(Eq, Show, std.Json)`).
  - `pub enum TimerStatus { Scheduled, Fired, Cancelled }` (`@derive(Copy, Eq, Show, std.Json)`).
  - `pub struct TimerRecord { pub timer_id: str, pub workflow_id: str, pub event_name: str, pub payload_json: str = "", pub kind: TimerKind, pub fire_at_ns: u64, pub status: TimerStatus = .Scheduled, pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`).
  - `compute_next_cron_ns(expr: str, after_ns: u64) -> Option<u64> fails { WorkflowError }` wraps `schedule.CronSchedule.parse` + `next_after_utc` with explicit `<= std.i64.MAX` bounds checks.
  - `claim_due_timers(now_ns, limit)` atomically enqueues the timer's outbox `SignalRecord`, marks `OneShot` timers `Fired`, and advances `Cron` timers' `fire_at_ns` in one transaction.
- **Leased Signals / Inbox *(Design call)*:**
  - `pub enum SignalStatus { Pending, InFlight, Processed }` (`@derive(Copy, Eq, Show, std.Json)`).
  - `pub struct SignalRecord { pub signal_id: str, pub workflow_id: str, pub signal_name: str, pub payload_json: str = "", pub status: SignalStatus = .Pending, pub lease_owner: str = "", pub lease_expires_at_ns: u64 = 0, pub created_at_ns: u64 = 0, pub processed_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`).
  - `claim_pending_signals(workflow_id: Option<str>, owner: str, now_ns: u64, lease_ttl_ns: u64, limit: u64)` claims `Pending` or lease-expired `InFlight` signals atomically.
  - `CommitTransitionRequest` carries `ack_signal_id: Option<str> = .None` and `cancel_timer_ids: Vec<str> = []` so signal processing + state transition + timer cancellation + newly scheduled intents/timers/barriers commit atomically in one transaction! (`ack_signal` remains available when a signal results in an `Ignored`/`Rejected` transition.)
- **Converging Parent-Child Batch Barriers *(User-chosen Option A)*:**
  - `pub enum ChildOutcome { Succeeded, Failed, DeadLettered }` (`@derive(Copy, Eq, Show, std.Json)`).
  - `pub struct BatchBarrier { pub barrier_id: str, pub parent_workflow_id: str, pub completion_event: str, pub total: u64, pub succeeded: u64 = 0, pub failed: u64 = 0, pub dead_lettered: u64 = 0, pub revision: u64 = 0, pub completed: bool = false, pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`).
  - `Store` tracks stateful per-child outcomes `(barrier_id, child_workflow_id) -> ChildOutcome`:
    - First outcome increments the matching counter; duplicate identical notifications are idempotent no-ops.
    - When `succeeded + failed + dead_lettered == total` for the first time, `completed` flips `true`, `revision` increments, and an idempotent completion signal is enqueued atomically.
    - **`DeadLettered -> Succeeded | Failed` convergence:** When a previously dead-lettered child is replayed via `replay_dead_letter` and later finishes `Succeeded` or `Failed`, `record_child_outcome` atomically decrements `dead_lettered`, increments `succeeded`/`failed`, increments `barrier.revision`, and enqueues an idempotent update signal (`"barrier:${len}:${id}/rev/$rev"`) so parent batch reports converge cleanly (e.g. `9,999 -> 10,000 succeeded`). Terminal `Succeeded` and `Failed` child outcomes are immutable.

#### Retries (`workflow/retry.blood`)
- `RetryPolicy` wrapping `schedule.Schedule` (`from_schedule`, `exponential_capped`).
- `RetryDecision`: `RetryAt { delay_ns, next_at_ns, next_retry_attempt }` or `Exhausted { reason: ExhaustedReason }` (`ScheduleDone`, `BudgetEmpty`, `NonRetryable`).
- `FailureAction`: `MarkFailed` | `SendToDeadLetter` (lets callers choose whether exhausted retries mark `Failed` for workflow routing or park in `DeadLetter` for operator replay).
- Evaluates deterministically via `schedule.Driver.new_at` + `Driver.step` against `intent.retry_attempt` + optional `schedule.RetryBudget` with `std.u64.saturating_add`.

#### Multi-Worker `Store` Service & `Store.Memory` (`workflow/store.blood`)
- `pub struct WorkflowFilter { pub workflow_type: Option<str> = .None, pub status_tag: Option<str> = .None, pub parent_workflow_id: Option<str> = .None, pub limit: u64 = 100 }`
- `pub enum CreateWorkflowResult { Created(SnapshotEnvelope), Deduplicated { existing_workflow_id: str, envelope: SnapshotEnvelope } }`
- `pub struct CommitTransitionRequest { pub expected_revision: u64, pub next: SnapshotEnvelope, pub intents: Vec<ActivityIntent> = [], pub timers: Vec<TimerRecord> = [], pub cancel_timer_ids: Vec<str> = [], pub barrier: Option<BatchBarrier> = .None, pub ack_signal_id: Option<str> = .None, pub audit: AuditEntry }`
- `pub enum StoreError`: `NotFound { key: str }`, `AlreadyExists { key: str }`, `AlreadyProcessed { key: str }`, `Conflict { expected_revision: u64, actual_revision: u64 }`, `StaleAttempt { expected_attempt: u64, actual_attempt: u64 }`, `WrongLeaseOwner { expected_owner: str, actual_owner: str }`, `NotReady { idempotency_key: str, next_attempt_at_ns: u64 }`, `NotClaimable { idempotency_key: str, status: ActivityStatus }`, `QueuePaused { queue: str }`, `InvalidState { detail: str }`, `FaultInjected { op: str }`, `Backend { detail: str }`.
- `pub shareable service Store` (29 operations; all `now_ns` timestamps are UTC epoch nanoseconds via `std.sys.Clock.wall()`):
  - Workflow & audit ops: `create_workflow`, `load_workflow`, `find_by_dedupe_key`, `list_workflows`, `commit_transition`, `commit_noop_transition` (atomic OCC-fenced `Ignored`/`Rejected` audit + optional signal ack), `append_audit`, `audit_log`
  - Intent & queue ops: `load_intent`, `list_intents`, `list_dead_letters`, `claim_intent`, `claim_next_due`, `heartbeat_intent`, `update_intent`, `reconcile_intent_record`, `replay_dead_letter`, `recover_expired`, `set_queue_paused`, `is_queue_paused`
  - Coordination ops: `schedule_timer`, `cancel_timer`, `claim_due_timers`, `enqueue_signal`, `claim_pending_signals`, `ack_signal`, `create_barrier`, `record_child_outcome`, `load_barrier`
- `pub linear struct MemoryStore` + `pub layer Store.Memory(move handle: Shared<Mutex<MemoryState>>): Store`:
  - Uses `std.BTreeMap` internally for deterministic ordering and HashDoS safety with zero `.Random` capability.
  - Supports `fail_next(op: str)` one-shot fault injection checked before any state mutation (atomic rollback on injected failure).

#### Durable Engine (`workflow/engine.blood`)
- `init_workflow` & `init_workflow_deduped` (with optional `dedupe_key`, `workflow_type`, `parent_workflow_id`, `barrier_id`, `status_tag`).
- `load_state` (with schema upcasting).
- `apply_event` (accepts optional `ack_signal_id` & `cancel_timer_ids`, command-to-intent mapping closure returning `(queue, priority, activity_name, payload_json)`, plus optional timers/barrier committed atomically; `Ignored`/`Rejected` append audit at existing revision and ack the consumed signal if supplied without emitting intents).
- `begin_activity` (by key) & `claim_next_activity` (by queue) -> `DispatchTicket` / `Option<DispatchTicket>`.
- `heartbeat_activity`, `complete_activity`, `fail_activity`, `fail_activity_with_budget`, `dead_letter_activity`, `mark_unknown_outcome`.
- `recover_expired_intents` (per-workflow or global sweep), `reconcile_intent`, `replay_dead_letter`.
- `schedule_timer`, `cancel_timer`, `poll_due_timers`, `send_signal`, `claim_signals`, `ack_signal`, `create_batch_barrier`, `complete_child_workflow`.

---

### 5.3 `flatline.store.conformance` (`stores/conformance/`, `caps: [.Clock]`) — Milestone 1 *(Design call)*

Dedicated test-only verification package (`deps: [flatline.workflow, verify]`, proving `Store.Memory` directly in `conformance_tests.blood` and imported via `test_deps` by `stores/sqlite`, `stores/pg`, and external `Store.Surreal` adapters — strictly acyclic and keeping `verify` out of production `flatline.workflow` deps):
- **Formal `Store` Protocol Model (`IntentProtocolModel`):** `pkg/verify` `Model<S, A>` + `Named<A>` covering claiming, queue pause/resume, heartbeating, stale-attempt & wrong-owner fencing, lease expiry -> `UnknownOutcome`, explicit reconciliation (`ConfirmedSucceeded` / `ConfirmedNotExecuted` / `ConfirmedFailed`), retry exhaustion -> `DeadLetter`, `replay_dead_letter` resetting `retry_attempt` while preserving monotonic `attempt`, atomic outbox signal generation, and converging `BatchBarrier` outcomes.
- **Pure `verify.Spec.conform` check for `Store.Memory`** (where `verify.Sut` satisfies empty `needs {}`).
- **Effectful model-guided trace-replay harness (`verify_store_conformance(...) needs { Store, std.sys.Clock, std.sys.Clock.TestControl, std.test.Asserts }`):** Uses `verify.Space.trace` over the exact same explored `verify.Model` state space to replay every reachable transition and illegal action against any `Store` layer (`Store.Sqlite`, `Store.Postgres`, external `Store.Surreal`), verifying that every storage backend upholds identical invariants!

---

### 5.4 Milestone 2: `flatline.store.sqlite` & `flatline.runner`

- **`flatline.store.sqlite` (`stores/sqlite/`, `caps: [.Fs, .Clock]`, `pkg/bsqlite`):**
  - Schema tables: `workflows`, `intents`, `timers`, `signals`, `barriers`, `barrier_children` (storing `(barrier_id, child_workflow_id, outcome)` for `DeadLettered -> Succeeded | Failed` convergence), `queues`, `audit_log`.
  - Strict `UNIQUE` constraints on `dedupe_key`, `idempotency_key`, `timer_id`, `signal_id`, `(barrier_id, child_workflow_id)`, and composite index `(queue, status, next_attempt_at_ns, priority DESC)`.
  - Uses `bsqlite.Database.transaction_immediate` + `set_busy_timeout` + `returning_params` (`UPDATE ... RETURNING`) for atomic queue claiming, outbox signal insertion, and optimistic revision CAS.
  - Passes the full `flatline.store.conformance` suite (both file-backed via `TempDir` and `open_memory_rw`).
- **`flatline.runner` (`runner/`, `caps: [.Clock, .Scheduler]`, `pkg/ratelimit` + `pkg/schedule`):**
  - **Blood-idiomatic dispatch hooks *(Design call)*:** Because Blood `0.0.25` has no `dyn` trait objects or effectful stored closures, `flatline.runner` exposes two non-generic `pub shareable service` hooks implemented by host app layers (which carry their own host `needs` and clients):
    - `pub shareable service ActivityExecutor { fn execute(ctx: ActivityContext) -> ActivityOutcome }`
    - `pub shareable service WorkflowDriver { fn deliver_signal(workflow_id: str, workflow_type: str, signal: SignalRecord) fails { WorkflowError } }`
  - **`DispatchTicket` ownership & heartbeating *(Design call)*:** The runner owns `linear struct DispatchTicket` inside the worker fiber and passes handlers a non-linear `ActivityContext` (idempotency key, workflow_id, queue, activity_name, payload_json, progress_json, a thread-safe `ProgressHandle` to update checkpoint JSON, and a `CancelToken` fired immediately if a heartbeat fails due to lease loss / `StaleAttempt`). A background heartbeater fiber reads the latest progress checkpoint and calls `Store.heartbeat_intent` (bounded by an optional `max_execution_ns` cap in `QueueConfig` so hung handlers cannot renew leases forever). When `ActivityExecutor.execute` returns `ActivityOutcome` (`Succeeded { output_json }`, `RetryableFailure { detail, delay_hint_ns }`, `TerminalFailure { detail }`, `DeadLetter { detail }`, `UnknownOutcome { reason }`), the runner consumes `move ticket` using `QueueConfig`'s `RetryPolicy`, `FailureAction`, and optional `RetryBudget`.
  - **`QueueConfig`:** `queue`, `max_concurrency`, `lease_ttl_ns`, `heartbeat_interval_ns`, `max_execution_ns`, `retry_policy`, `failure_action`, `rate_limit: Option<ratelimit.Config>`, `retry_budget: Option<RetryBudgetConfig>`.
  - **Multi-queue worker pools & maintenance loops:** Built on `std.tasks` (`scope` / `for_n_bounded` + `CancelToken` graceful drain) and `ratelimit.ShardedKeyedLimiter<str>` / `AtomicLimiter` backpressure; includes heartbeater, expired-lease -> `UnknownOutcome` reaper, timer/cron sweeper, and leased signal pump (all verified under `Tasks.Deterministic` + `SimClock` on `--engine vm`).

---

### 5.5 Milestone 3: `flatline.patterns` (Embeddable Building Blocks) & Reference Pipelines

- **`flatline.patterns` (`patterns/`, `caps: []`, depends on `flatline.state` + `verify`):** *(User-chosen Option A: embeddable verified building blocks composed directly inside user domain `Machine<S, E, Cmd>` enums.)*
  - **Embeddable Saga Tracker (`patterns/saga.blood`):**
    - `SagaPhase` (`Running`, `Compensating`, `Completed`, `Compensated`, `CompensationEscalated`), `SagaTracker<StepId>` recording completed forward steps in exact order, producing the next reverse compensation step on permanent failure, and transitioning explicitly to `CompensationEscalated` if any compensation step fails or enters `UnknownOutcome` (never skipping completed compensations or swallowing failures).
    - Users embed `SagaTracker<MyStep>` inside their own domain state struct/enum alongside domain context (`reservation_id`, `wallet_tx_id`, webhook wait states, settlement timer IDs) — full compile-time exhaustiveness + `pkg/verify` proofs.
  - **Embeddable Classification & Batch Helpers (`patterns/pipeline.blood`):**
    - `RouteDecision<Stage>` (`Advance(Stage)`, `SkipTo(Stage)`, `FallbackTier { stage: Stage, tier: u8 }`, `EscalateHuman { reason: str }`, `DeadLetter { reason: str }`, `Complete`) + pure routing/escalation evaluators.
    - `BatchTracker` (`Ingesting`, `WaitingBarrier`, `CompletedWithReport { total, succeeded, failed, dead_lettered, revision }`) handling initial `BatchBarrier` completion AND post-DLQ-replay convergence updates cleanly.
  - Both building blocks ship with their own `pkg/verify` exhaustive safety, liveness, `@derive(verify.Statechart)`, and `verify.breaks` mutation-gate suites.
- **End-to-End Reference Suites (in tests):**
  1. **Legal Document Ingestion Pipeline:** Batch of documents with content-hash deduping -> dynamic classification (`if/else` native PDF vs scanned vs foreign-language vs corrupt) -> OCR (with slow heartbeat + fallback model tier on low confidence) -> optional translation -> AI enrichment + vectors -> graph DB load -> parent `BatchBarrier` report -> partial DLQ replay converging parent batch report to 100% succeeded.
  2. **Financial Wallet & SaaS Accounting Sync Saga:** API business-key dedupe -> reserve/debit wallet -> push accounting journal to SaaS -> wait for settlement webhook signal with 24h durable timer -> compensating refund on permanent SaaS rejection -> `UnknownOutcome` reconciliation on mid-call crash -> periodic `CronSchedule` ledger reconciliation.

---

### 5.6 Milestone 4: `flatline.store.pg`, `flatline.telemetry`, `flatline.admin` & `flatline.cli`

- **`flatline.store.pg` (`stores/pg/`, `pkg/pg`):**
  - Multi-worker Postgres `Store` layer using `SELECT ... FOR UPDATE SKIP LOCKED` for contention-free distributed queue & signal claiming across API/worker nodes, optimistic revision checks, and transactional `commit_transition` + outbox signal enqueuing.
  - Verified against the identical `flatline.store.conformance` suite (gated by `@tag("pg")`).
- **`flatline.telemetry` (`ops/telemetry/`, `std.Log`, `pkg/metrics`, `pkg/otel`):**
  - Wrapping layer `layer Store.Instrumented: Store needs { Store }` (using Blood's `..` forwarding) emitting structured `std.Log` events, Prometheus counters/histograms (`flatline_transitions_total`, `flatline_intents_claimed_total`, `flatline_unknown_outcomes_total`, `flatline_dead_letters_total`, `flatline_activity_duration_seconds`), and `otel` spans.
- **`flatline.admin` (`ops/admin/`, `pkg/http` `@derive(http.Api)`):**
  - Embeddable HTTP/JSON admin service: list/filter workflows, inspect snapshot + audit trail, fetch rendered Mermaid statechart, inspect batch barriers, list DLQ & `UnknownOutcome` intents, invoke `reconcile_intent` (which automatically wakes the workflow via the atomic outbox signal), invoke `replay_dead_letter`, pause/resume queues.
- **`flatline.cli` (`ops/cli/`, `cli` + `pkg/tui`):**
  - Native Blood operator CLI/TUI connecting to SQLite or Postgres to monitor live batch progress, inspect stuck/DLQ workflows, reconcile `UnknownOutcome` items, and bulk-replay dead letters.

---

## 6. Left to the Builder

- Exact internal `std.BTreeMap` index structures and helper decompositions inside `MemoryState`, `SqliteStore`, and `PgStore` (provided all `Store` contract invariants, atomicity guarantees, and `flatline.store.conformance` tests pass).
- Exact SQL DDL column naming and index tuning inside `stores/sqlite/` and `stores/pg/` (provided `UNIQUE` constraints, `transaction_immediate` / `SKIP LOCKED`, atomic outbox signals, and idempotent schema initialization hold).
- Exact HTTP route paths and JSON response envelopes inside `flatline.admin` and terminal layout inside `flatline.cli`.
- Exact diagnostic detail strings inside `StoreError`, `EnvelopeError`, and `WorkflowError`.
- Exact per-milestone task splitting inside each milestone's implementation plan (M1 first, then M2, M3, M4).
