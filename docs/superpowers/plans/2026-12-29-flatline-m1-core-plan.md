# Flatline Milestone 1 (Platform Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Milestone 1 of the Flatline platform in native Blood `0.0.25`: the pure zero-capability state machine & `pkg/verify` core (`flatline.state`), the full multi-worker-ready durable workflow kernel (`flatline.workflow` with deduping, priority queues, heartbeats, monotonic fencing vs. resettable retry counters, atomic outbox signals, durable timers/cron, leased signals, converging `BatchBarrier`s, `UnknownOutcome` reconciliation, `DeadLetter` replay, and `Store.Memory`), and the reusable formal verification package (`flatline.store.conformance`).

**Architecture:** `flatline.state` defines the pure `Machine<S, E, Cmd>` trait, explicit `Transition<S, Cmd>` data model, and `pkg/verify` + `@derive(verify.Statechart)` bridge with `caps: []`. `flatline.workflow` defines the non-generic multi-worker `shareable service Store` protocol, versioned `std.json` envelopes with schema upcasting, injective keys, sealed `linear struct DispatchTicket`, `pkg/schedule` retries/cron, atomic outbox signals, converging `BatchBarrier`s, and a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer. `flatline.store.conformance` packages a formal `verify.Model` of the `Store` protocol with both pure `Spec.conform` (for `Store.Memory`) and an effectful `verify.Space.trace` replay harness ready for Milestone 2's `Store.Sqlite`, Milestone 4's `Store.Postgres`, and external `Store.Surreal`.

**Tech Stack:** Blood `0.0.25`, `std.json`, `std.BTreeMap`, `std.sync.{Shared, Mutex}`, `std.sys.Clock`, `std.time`, `std.tasks.{Tasks.Deterministic, SimClock}`, `std.Tape`, `@derive(std.Draw)`, `pkg/verify` (`v0.0.25`), `pkg/schedule` (`v0.0.25`), `blood-lint.json` (`{"lexicon": true}`).

**Spec:** `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` (Milestone 1 scope: Sections 5.1, 5.2, 5.3; Milestones 2–4 will each have their own follow-up plan).

## Global Constraints

- Pinned toolchain: `toolchain: "0.0.25"` in `workspace.blood`.
- `flatline.state` (`state/`): `caps: []`, depends only on `Dep { name: "verify", source: .Blood }`.
- `flatline.workflow` (`workflow/`): `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`, depends on `Dep { name: "flatline.state", source: .Path { path: "../state" } }` and `Dep { name: "schedule", source: .Blood, caps: [.Clock] }`; `test_deps: [Dep { name: "verify", source: .Blood }]`.
- `flatline.store.conformance` (`stores/conformance/`): `caps: [.Clock]`, depends on `Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }` and `Dep { name: "verify", source: .Blood }` (proves `Store.Memory` in its own `conformance_tests.blood` and is imported via `test_deps` by M2/M4/external store adapters — strictly acyclic).
- No `dyn`, associated types, generic trait methods, capturing stored closures, generic `service` ops, or unaudited `std.crypto` / `pkg/tls`.
- `Store` is a non-generic `pub shareable service`; `Store.Memory` takes `move handle: Shared<Mutex<MemoryState>>` and uses `std.BTreeMap` internally for deterministic, HashDoS-safe lookups without `.Random`.
- `DispatchTicket` is `pub linear struct` sealed to `namespace flatline.workflow`, never appears in `fails { E }`, and exposes crash-simulation drop only via a free `priv fn drop_ticket_for_crash_sim(move t: DispatchTicket)`.
- `UnknownOutcome` intents must never be automatically retried or claimed via `begin_activity` / `claim_next_activity`; only explicit `reconcile_intent` transitions out of `UnknownOutcome`.
- All timestamps use `u64` nanoseconds with `std.u64.saturating_add` / `saturating_sub`; bridging `u64` to `schedule.CronSchedule` (`i64`) fails `WorkflowError.InvalidTimestamp` when `> std.i64.MAX`.
- Load both `.agents/skills/blood` and `.agents/skills/blood-engineering` before writing `.blood` code; use qualified `move` calls (e.g., `schedule.RetryBudget.close(move budget)`, `std.tasks.Task.join(move t)?`, `MemoryStore.close(move store)`).
- Respect `AGENTS.md`: keep local changes uncommitted unless explicitly asked by the user (do not run `git commit` or `git add`).
- Verification commands: `blood --frozen check`, `blood --frozen lint`, `blood --frozen lint --dead`, `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test`, `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm`, `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100`, and `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow`.

## Review Focus

1. **Injective key collision & empty-segment safety (Task 4, Task 5):** `make_idempotency_key` and outbox signal ID helpers (`make_intent_signal_id`, `make_timer_signal_id`, `make_barrier_signal_id`) must never collide when segments contain `:` or `/`, and empty required segments must fail `KeyError` (pinned by deterministic + `std.Tape` fuzz tests).
2. **Monotonic `attempt` fencing vs. resettable `retry_attempt` across DLQ replay & `ConfirmedNotExecuted` (Task 6, Task 7):** After exhausting retries into `DeadLetter`, `replay_dead_letter` must reset `retry_attempt = 0` (granting a fresh retry schedule) while keeping `attempt` strictly monotonic so stale workers with older `attempt` or wrong `lease_owner` fail `StaleAttempt` / `WrongLeaseOwner`; `reconcile_intent(..., .ConfirmedNotExecuted)` must not increment `retry_attempt`.
3. **Zero-strand atomic outbox signals, leased signal reclaim, and atomic timer cancel (Task 6, Task 7):** Terminal `update_intent` (`Succeeded`, `Failed`, `DeadLetter`, `UnknownOutcome`), `reconcile_intent_record` (`ConfirmedSucceeded`, `ConfirmedFailed`), `recover_expired`, and `claim_due_timers` must atomically enqueue an idempotent `SignalRecord` in the same `Store` mutation; claiming a signal leases it (`InFlight`) and reclaims it after lease expiry; `commit_transition` atomically acks `ack_signal_id` and cancels `cancel_timer_ids`.
4. **Converging `BatchBarrier` outcomes & `CronSchedule` safety (Task 5, Task 6, Task 7):** Duplicate identical child outcomes are no-ops; `DeadLettered -> Succeeded | Failed` decrements `dead_lettered`, increments `succeeded`/`failed`, bumps `barrier.revision`, and enqueues an idempotent update signal; terminal `Succeeded`/`Failed` outcomes are immutable; `compute_next_cron_ns` rejects `after_ns > std.i64.MAX` with `WorkflowError.InvalidTimestamp`; `CronMissedPolicy.SkipToNext` coalesces downtime ticks while `.CatchUp` advances tick-by-tick.
5. **Concurrent dual-worker claim race, paused queue, zero lease TTL, and `RetryBudget` exhaustion (Task 4, Task 6, Task 7):** Two VM fibers calling `claim_next_activity` / `begin_activity` simultaneously produce strictly 1 `DispatchTicket` and 1 `.None` / `IntentNotClaimable`; paused queues return `.None` from `claim_next_due` and `StoreError.QueuePaused` from `claim_intent`; `lease_ttl_ns == 0` fails `StoreError.InvalidState`; exhausted `RetryBudget` routes to `Failed` or `DeadLetter` per `FailureAction`.

---

### Task 1: Workspace scaffold and `flatline.state` pure transition core

**Files:**
- Create: `workspace.blood`
- Create: `package.lock` (generated via `blood pkg lock`)
- Create: `state/package.blood`
- Create: `state/machine.blood`
- Test: `state/state_tests.blood`

**Interfaces:**
- Consumes: Blood `std` (`Vec`, `Option`, `Eq`, `Show`, `Clone`)
- Produces (`namespace flatline.state`):
  - `pub struct Decision<S, Cmd> { pub next: S, pub commands: Vec<Cmd> }` (`@derive(Eq, Show)`)
  - `pub enum Transition<S, Cmd> { Accepted(Decision<S, Cmd>), Ignored { state: S, reason: str = "" }, Rejected { state: S, reason: str } }` (`@derive(Eq, Show)`)
  - `pub struct InvariantViolation { pub name: str, pub detail: str = "" }` (`@derive(Eq, Show)`)
  - `pub struct StepRecord<S, Cmd> { pub event_name: str, pub transition: Transition<S, Cmd> }` (`@derive(Eq, Show)`)
  - `pub struct RunTrace<S, Cmd> { pub final_state: S, pub steps: Vec<StepRecord<S, Cmd>>, pub commands: Vec<Cmd> }` (`@derive(Eq, Show)`)
  - `pub trait Machine<S, E, Cmd>`: `initial(m: Self) -> S from {}`, `step(m: Self, s: S, e: E) -> Transition<S, Cmd> from {}`, `events(m: Self, s: S, mut out: Vec<E>)`, `event_name(m: Self, e: E) -> str`, `check_invariants(_m: Self, _s: S, mut _out: Vec<InvariantViolation>) {}`
  - `pub fn accept<S, Cmd>(move next: S, move commands: Vec<Cmd>) -> Transition<S, Cmd>`
  - `pub fn accept_quiet<S, Cmd>(move next: S) -> Transition<S, Cmd>`
  - `pub fn ignore<S, Cmd>(move state: S, reason: str) -> Transition<S, Cmd>`
  - `pub fn reject<S, Cmd>(move state: S, reason: str) -> Transition<S, Cmd>`
  - `pub fn Transition.is_accepted<S, Cmd>(t: Transition<S, Cmd>) -> bool`
  - `pub fn Transition.is_ignored<S, Cmd>(t: Transition<S, Cmd>) -> bool`
  - `pub fn Transition.is_rejected<S, Cmd>(t: Transition<S, Cmd>) -> bool`
  - `pub fn Transition.state_cloned<S: std.Clone, Cmd>(t: Transition<S, Cmd>) -> S`
  - `pub fn run_events<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd: std.Clone>(m: M, start: S, events: [E]) -> RunTrace<S, Cmd>`

- [ ] **Step 1: Create workspace manifest, `state/package.blood`, and lock `verify`**

Create `workspace.blood` (`members: ["state"]`, `toolchain: "0.0.25"`) and `state/package.blood` (`name: "flatline.state"`, `caps: []`, `deps: [Dep { name: "verify", source: .Blood }]`), then run `blood pkg lock` so `package.lock` pins `verify` at `v0.0.25`.

- [ ] **Step 2: Write failing unit tests in `state/state_tests.blood`**

Define a reference document-pipeline machine (`DocState`, `DocEvent`, `DocCmd`, `DocMachine` implementing `flatline.state.Machine<DocState, DocEvent, DocCmd>`) and write 5 tests:
- `test "accepts valid start and emits read command"` — `Queued + Start -> Accepted(Reading, [ExtractEvidence])`.
- `test "prevents duplicate start while reading"` — `Reading + Start -> Rejected` with unchanged state and zero commands.
- `test "rejects premature completion while queued"` — `Queued + Extracted -> Rejected` with unchanged state.
- `test "ignores late extraction after cancellation"` — `Cancelled + Extracted -> Ignored` with unchanged state and zero commands.
- `test "run_events collects state progression and commands"` — feeds `[Start, Start, Extracted, Approve]` from `Queued` and asserts `final_state == Completed`, `steps.len() == 4`, `steps[1].transition.is_rejected()`, and `commands == [ExtractEvidence, NotifyReview]`.

- [ ] **Step 3: Run tests to verify RED**

Run: `blood --frozen test state/state_tests.blood`
Expected: FAIL (`unbound_name` / missing `flatline.state` symbols).

- [ ] **Step 4: Implement `state/machine.blood`**

Implement the exact `Interfaces` in `namespace flatline.state`, keeping `run_events` purely functional (advancing `current` only on `Accepted`, keeping `current` unchanged on `Ignored`/`Rejected`, borrowing `events` as `[E]`, zero unnecessary clones).

- [ ] **Step 5: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood`
Expected: `ok: check`, `0 warnings` in lint, all 5 tests PASS.

---

### Task 2: `flatline.state` `pkg/verify` bridge and `@derive(verify.Statechart)` integration

**Files:**
- Create: `state/verify_bridge.blood`
- Modify: `state/state_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.{Machine, Transition, InvariantViolation}`, `verify.{Model, Named, Spec, Exact, FailureId, FailureKind, spec}`
- Produces (`namespace flatline.state`):
  - `pub struct MachineModel<M, Cmd> { pub machine: M }`
  - `impl<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd> verify.Model<S, E> for MachineModel<M, Cmd>`
  - `impl<M: Machine<S, E, Cmd>, S, E, Cmd> verify.Named<E> for MachineModel<M, Cmd>`
  - `pub fn verify_spec<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd>(move m: M) -> verify.Spec<MachineModel<M, Cmd>, S, E, verify.Exact<MachineModel<M, Cmd>, S>>`

- [ ] **Step 1: Write failing verification tests in `state/state_tests.blood`**

Annotate `DocState` with `@derive(Eq, Hash, Show, Copy, verify.Statechart)` (marking `Queued` `initial: true` and `Completed`/`Cancelled` `terminal: true`), add `Uncertain` reconciliation states/events (`UncertainReceipt`, `ReconcileOk`, `ReconcileRetry`), implement `verify.Temporal` on a small model wrapper or `MachineModel`, and add 5 tests:
- `test "verify_spec explores document pipeline exhaustively"` — `let sp = verify_spec<DocMachine, DocState, DocEvent, DocCmd>(DocMachine {}); let space = sp.explore(.{ name: "doc_pipeline", deadlock: false }); assert space.states_len() == 6 && space.generated_edges() > 0`.
- `test "verify_spec catches rejected event offered by events()"` — mutant machine whose `events()` advertises `Extracted` in `Queued` fails via `verify.Spec.try_campaign(move sp, .{ name: "bad_actions", seed: 1, trials: 32, max_steps: 16 })`, caught by `verify.breaks("offers_rejected_action", proof, .{ kind: .Some(verify.FailureKind.StepNone) }).assert_caught()`.
- `test "verify_spec catches invariant violation via mutation gate"` — mutant machine violating `check_invariants` fails `try_explore` with `FailureKind.Custom("attempt_bound")`, caught by `verify.breaks("bypass_attempt_bound", proof, .{ kind: .Some(verify.FailureKind.Custom("attempt_bound")) }).assert_caught()`.
- `test "verify_spec liveness checks reading leads to review or terminal"` — `sp.liveness_of(space, ...)` proves `LeadsTo` (`Reading ~> (Review | Completed | Cancelled)`) under weak fairness.
- `test "statechart renders mermaid diagram for explored pipeline"` — `let found = sp.try_explore(.{ name: "doc_pipeline", deadlock: false }); found.verdict.assert_proved(); assert found.space.is_exhausted() && found.space.generated_edges() > 0; let diagram = verify.Spec.render_statechart(sp.model, "doc_pipeline", found); assert diagram.starts_with("stateDiagram-v2\n") && diagram.contains("Queued") && diagram.contains("Uncertain") && !diagram.contains("NOT A PROOF")`.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test state/state_tests.blood`
Expected: FAIL (`MachineModel` / `verify_spec` unbound).

- [ ] **Step 3: Implement `state/verify_bridge.blood`**

Implement `MachineModel<M, Cmd>`, `verify.Model<S, E>` (`init` pushes `Machine.initial`, `actions` calls `Machine.events`, `step` maps `Accepted(d) -> .Some(d.next)`, `Ignored { state, .. } -> .Some(state)`, `Rejected { .. } -> .None`, `check` translates each `InvariantViolation` via `verify.FailureId.invariant(v.name, verify.FailureKind.Custom(v.name))`), `verify.Named<E>`, and `verify_spec`. *(Note: omit `@derive(Copy)` on `MachineModel<M, Cmd>` if `0.0.25` rejects deriving `Copy` with phantom/generic params; `MachineModel` only needs `M` moved into `verify.spec`.)*

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood`
Expected: `ok: check`, `0 warnings`, all 10 `state_tests` PASS natively and in VM.

---

### Task 3: `flatline.workflow` package scaffold and versioned envelopes (`workflow/envelope.blood`)

**Files:**
- Modify: `workspace.blood` (add `"workflow"` to `members`)
- Update: `package.lock` (run `blood pkg lock` to pin `schedule` at `v0.0.25`)
- Create: `workflow/package.blood`
- Create: `workflow/envelope.blood`
- Test: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `std.json.{encode, decode, Bad}`, `std.Json`
- Produces (`namespace flatline.workflow`):
  - `pub struct SnapshotEnvelope { pub workflow_id: str, pub workflow_type: str = "", pub parent_workflow_id: str = "", pub barrier_id: str = "", pub dedupe_key: str = "", pub status_tag: str = "", pub schema_version: u32, pub revision: u64, pub state_json: str, pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum AuditKind { Initialized, Deduplicated, TransitionAccepted, TransitionIgnored, TransitionRejected, ActivityScheduled, ActivityHeartbeated, ActivityCompleted, ActivityRetryScheduled, ActivityFailed, ActivityDeadLettered, DeadLetterReplayed, ActivityUnknownOutcome, LeaseRecovered, ActivityReconciled, TimerScheduled, TimerFired, TimerCancelled, SignalEnqueued, SignalProcessed, BarrierCreated, BarrierUpdated, BarrierCompleted, QueuePaused, QueueResumed }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct AuditEntry { pub seq: u64, pub workflow_id: str, pub revision: u64, pub at_ns: u64, pub kind: AuditKind, pub event_name: str = "", pub detail: str = "", pub idempotency_key: str = "" }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum EnvelopeError { UnsupportedVersion { found: u32, expected: u32 }, DecodeFailed { detail: str }, UpcastFailed { from: u32, to: u32, detail: str } }` (`@derive(Eq, Show)`)
  - `pub fn encode_snapshot<S: std.Json>(workflow_id: str, schema_version: u32, revision: u64, state: S, created_at_ns: u64, updated_at_ns: u64) -> SnapshotEnvelope`
  - `pub fn decode_snapshot<S: std.Json>(env: SnapshotEnvelope, expected_version: u32) -> S fails { EnvelopeError }`
  - `pub fn decode_snapshot_with_upcast<S: std.Json>(env: SnapshotEnvelope, target_version: u32, upcast: (u32, str) -> str fails { EnvelopeError }) -> S fails { EnvelopeError }`

- [ ] **Step 1: Add `workflow` workspace member, manifest, and lock `schedule`**

Update `workspace.blood` to `members: ["state", "workflow"]`, create `workflow/package.blood` (`name: "flatline.workflow"`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`, `deps: [Dep { name: "flatline.state", source: .Path { path: "../state" } }, Dep { name: "schedule", source: .Blood, caps: [.Clock] }]`, `test_deps: [Dep { name: "verify", source: .Blood }]`), and run `blood pkg lock`.

- [ ] **Step 2: Write failing envelope tests in `workflow/workflow_tests.blood`**

Write 5 tests using `StateV1` / `StateV2` (`@derive(Eq, Show, std.Json)`):
- `test "snapshot envelope round-trips through json"` — verifies full `SnapshotEnvelope` JSON round-trip (including metadata fields) and `decode_snapshot`.
- `test "decode_snapshot_with_upcast upgrades v1 payload to v2"` — upgrades `schema_version = 1` to `target_version = 2` via inline upcaster.
- `test "decode_snapshot_with_upcast rejects future schema version"` — `schema_version = 3` vs `target_version = 2` fails `EnvelopeError.UnsupportedVersion { found: 3, expected: 2 }`.
- `test "decode_snapshot maps malformed json to DecodeFailed"` — corrupt `state_json` fails `EnvelopeError.DecodeFailed`.
- `test "decode_snapshot_with_upcast propagates UpcastFailed"` — failing upcaster surfaces `EnvelopeError.UpcastFailed`.

- [ ] **Step 3: Run tests to verify RED**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (`unbound_name` / missing `envelope.blood` symbols).

- [ ] **Step 4: Implement `workflow/envelope.blood`**

Implement all types and functions in `Interfaces`. In `decode_snapshot_with_upcast`, reject `env.schema_version > target_version` with `UnsupportedVersion`, decode directly when equal, otherwise run `upcast(env.schema_version, env.state_json)?` and decode, mapping `std.json.Bad` into `EnvelopeError.DecodeFailed`.

- [ ] **Step 5: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 warnings`, all 5 envelope tests PASS.

---

### Task 4: Activity intents, injective keys, sealed `linear DispatchTicket`, and `pkg/schedule` retries

**Files:**
- Create: `workflow/intent.blood`
- Create: `workflow/retry.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `schedule.{Schedule, Driver, Step, Jitter, Error, RetryBudget, exponential}`, `std.u64.saturating_add`
- Produces (`namespace flatline.workflow`):
  - `pub enum KeyError { EmptyWorkflowId, EmptyActivityName, EmptySegment { field: str } }` (`@derive(Eq, Show)`)
  - `pub enum ActivityStatus { Pending, InFlight, Succeeded, Failed, DeadLetter, UnknownOutcome }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct ActivityIntent { pub idempotency_key: str, pub workflow_id: str, pub workflow_revision: u64, pub cmd_index: u64, pub queue: str = "default", pub priority: i32 = 0, pub activity_name: str, pub payload_json: str, pub status: ActivityStatus, pub attempt: u64 = 0, pub retry_attempt: u64 = 0, pub lease_owner: str = "", pub lease_expires_at_ns: u64 = 0, pub next_attempt_at_ns: u64 = 0, pub progress_json: str = "", pub output_json: str = "", pub error_detail: str = "", pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum ReconciliationOutcome { ConfirmedSucceeded { output_json: str }, ConfirmedNotExecuted, ConfirmedFailed { detail: str } }` (`@derive(Eq, Show)`)
  - `pub fn make_idempotency_key(workflow_id: str, revision: u64, cmd_index: u64, activity_name: str) -> str fails { KeyError }`
  - `pub linear struct DispatchTicket` with read accessors `.idempotency_key()`, `.workflow_id()`, `.queue()`, `.activity_name()`, `.payload_json()`, `.progress_json()`, `.attempt()`, `.retry_attempt()`, `.lease_owner()`, `.lease_expires_at_ns()`; package-private free helpers `priv fn make_ticket(...) -> DispatchTicket`, `priv fn update_ticket_lease(mut t: DispatchTicket, lease_expires_at_ns: u64, progress_json: str)`, `priv fn consume_ticket(move t: DispatchTicket) -> TicketParts`, `priv fn drop_ticket_for_crash_sim(move t: DispatchTicket)`
  - `pub enum ExhaustedReason { ScheduleDone, BudgetEmpty, NonRetryable }` (`@derive(Copy, Eq, Show)`)
  - `pub enum FailureAction { MarkFailed, SendToDeadLetter }` (`@derive(Copy, Eq, Show)`)
  - `pub enum RetryDecision { RetryAt { delay_ns: u64, next_at_ns: u64, next_retry_attempt: u64 }, Exhausted { reason: ExhaustedReason } }` (`@derive(Copy, Eq, Show)`)
  - `pub struct RetryPolicy { priv schedule: schedule.Schedule }`
  - `pub fn RetryPolicy.from_schedule(move s: schedule.Schedule) -> RetryPolicy`
  - `pub fn RetryPolicy.exponential_capped(base_ns: u64, max_ns: u64, max_retries: u64, jitter: schedule.Jitter) -> RetryPolicy fails { schedule.Error }`
  - `pub fn RetryPolicy.next_delay(policy: RetryPolicy, retry_attempt_index: u64, now_ns: u64, entropy: u64, delay_hint_ns: Option<u64>) -> RetryDecision`
  - `pub fn RetryPolicy.next_delay_with_budget(policy: RetryPolicy, budget: schedule.RetryBudget, cost: u64, retry_attempt_index: u64, now_ns: u64, entropy: u64, delay_hint_ns: Option<u64>) -> RetryDecision`

- [ ] **Step 1: Write failing intent, key-fuzz, and retry tests in `workflow/workflow_tests.blood`**

Add 6 tests (pinning Review Focus #1 and #5):
- `test "make_idempotency_key prevents delimiter collisions"` — asserts `("a:1", 2, 0, "b") != ("a", 2, 0, "1:b")` and `("doc/1", 1, 0, "ai") != ("doc", 1, 0, "1/ai")`.
- `test "make_idempotency_key rejects empty workflow_id or activity_name"` — asserts `KeyError.EmptyWorkflowId` / `KeyError.EmptyActivityName`.
- `test "make_idempotency_key is injective across fuzzed tuples" (seed: u64, mut t: std.Tape)` — draws two arbitrary `(wf, rev, idx, act)` tuples containing `:`, `/`, digits, and ASCII; asserts distinct valid tuples never yield equal keys.
- `test "retry policy delegates exponential backoff and cap to schedule"` — `RetryPolicy.exponential_capped(schedule.ms(100), schedule.ms(250), 3, .Range { min_bps: 10000, max_bps: 10000 })?` yields 100ms, 200ms, 250ms, then `Exhausted { reason: .ScheduleDone }` on index 3.
- `test "retry policy honors delay_hint_ns and saturates timestamp"` — `.Some(schedule.secs(5))` yields at least 5s delay; `now_ns = std.u64.MAX - 10` saturates cleanly to `std.u64.MAX` without trapping.
- `test "retry policy with RetryBudget returns BudgetEmpty when depleted"` — `schedule.RetryBudget.with_initial(2, 1, 1)` allows first retry and returns `Exhausted { reason: .BudgetEmpty }` on second; cleans up with `defer schedule.RetryBudget.close(move budget)`.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `intent.blood` and `retry.blood`).

- [ ] **Step 3: Implement `workflow/intent.blood` and `workflow/retry.blood`**

- `intent.blood`: encode idempotency keys as `"${workflow_id.len()}:$workflow_id/$revision/$cmd_index/${activity_name.len()}:$activity_name"`. Keep `DispatchTicket` sealed to `namespace flatline.workflow` with free `priv fn` helpers (never `priv fn Type.method`).
- `retry.blood`: step `schedule.Driver.new_at(policy.schedule.clone(), now_ns)` deterministically through `0..=retry_attempt_index` using deterministic mixed entropy per step (pass `delay_hint_ns` on final step only), using `std.u64.saturating_add(now_ns, delay_ns)`. Spend `budget` only when `Driver.step` yields `Step.Continue`.

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm workflow/workflow_tests.blood`
Expected: `ok: check`, `0 warnings`, all 11 workflow tests PASS (including the `std.Tape` fuzz test on VM).

---

### Task 5: Coordination primitives — durable timers, `CronSchedule` bridge, leased signals, and converging `BatchBarrier` (`workflow/coordination.blood`)

**Files:**
- Create: `workflow/coordination.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.KeyError`, `schedule.{CronSchedule, CronError}`
- Produces (`namespace flatline.workflow`):
  - `pub enum CoordinationError { Key(KeyError), InvalidCron { expr: str, detail: str }, InvalidTimestamp { value_ns: u64 } }` (`@derive(Eq, Show)`)
  - `pub enum CronMissedPolicy { SkipToNext, CatchUp }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub enum TimerKind { OneShot, Cron { expr: str, missed: CronMissedPolicy = .SkipToNext } }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum TimerStatus { Scheduled, Fired, Cancelled }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct TimerRecord { pub timer_id: str, pub workflow_id: str, pub event_name: str, pub payload_json: str = "", pub kind: TimerKind, pub fire_at_ns: u64, pub status: TimerStatus = .Scheduled, pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum SignalStatus { Pending, InFlight, Processed }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct SignalRecord { pub signal_id: str, pub workflow_id: str, pub signal_name: str, pub payload_json: str = "", pub status: SignalStatus = .Pending, pub lease_owner: str = "", pub lease_expires_at_ns: u64 = 0, pub created_at_ns: u64 = 0, pub processed_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum ChildOutcome { Succeeded, Failed, DeadLettered }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct BatchBarrier { pub barrier_id: str, pub parent_workflow_id: str, pub completion_event: str, pub total: u64, pub succeeded: u64 = 0, pub failed: u64 = 0, pub dead_lettered: u64 = 0, pub revision: u64 = 0, pub completed: bool = false, pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub fn make_intent_signal_id(idempotency_key: str, attempt: u64, outcome_tag: str) -> str fails { KeyError }`
  - `pub fn make_timer_signal_id(timer_id: str, fire_at_ns: u64) -> str fails { KeyError }`
  - `pub fn make_barrier_signal_id(barrier_id: str, revision: u64) -> str fails { KeyError }`
  - `pub fn compute_next_cron_ns(expr: str, after_ns: u64) -> Option<u64> fails { CoordinationError }`
  - `pub fn next_cron_fire_ns(expr: str, prev_fire_at_ns: u64, now_ns: u64, missed: CronMissedPolicy) -> Option<u64> fails { CoordinationError }`

- [ ] **Step 1: Write failing coordination & cron tests in `workflow/workflow_tests.blood`**

Add 5 tests (pinning Review Focus #1 and #4):
- `test "outbox signal ID constructors are injective and reject empty segments"` — verifies delimiter collision resistance for `make_intent_signal_id`, `make_timer_signal_id`, `make_barrier_signal_id`, and `KeyError.EmptySegment` on empty inputs.
- `test "compute_next_cron_ns parses cron expression and computes next tick"` — parses `"*/5 * * * *"` at epoch `0` and asserts `.Some(300_000_000_000)` (5 minutes in ns).
- `test "compute_next_cron_ns rejects invalid cron expression"` — `"not a cron"` fails `CoordinationError.InvalidCron`.
- `test "compute_next_cron_ns rejects u64 timestamp exceeding i64 max"` — `std.u64.MAX` fails `CoordinationError.InvalidTimestamp { value_ns: std.u64.MAX }`.
- `test "next_cron_fire_ns respects SkipToNext vs CatchUp missed-tick policy"` — with `prev_fire_at_ns = 0` and `now_ns = 1_000_000_000_000` (16m40s later) on `"*/5 * * * *"`, `.SkipToNext` returns `1_200_000_000_000` (20m, coalescing missed ticks) while `.CatchUp` returns `300_000_000_000` (5m, next tick after `prev_fire_at_ns`).

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `coordination.blood`).

- [ ] **Step 3: Implement `workflow/coordination.blood`**

Implement injective length-prefixed signal ID helpers (`"intent:${k.len()}:$k/$attempt/${tag.len()}:$tag"`, `"timer:${id.len()}:$id/$fire_at_ns"`, `"barrier:${id.len()}:$id/rev/$rev"`). In `compute_next_cron_ns`, check `after_ns > std.i64.MAX.to_u64()` before converting to `i64`, call `schedule.CronSchedule.parse(expr)` and `next_after_utc(sched, after_ns.to_i64())`, and convert non-negative `i64` back to `u64` safely. In `next_cron_fire_ns`, pass `std.num.max(prev_fire_at_ns, now_ns)` for `.SkipToNext` and `prev_fire_at_ns` for `.CatchUp`.

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 warnings`, all 16 workflow tests PASS.

---

### Task 6: Multi-worker `Store` service & `std.BTreeMap`-backed fault-injectable `Store.Memory` (`workflow/store.blood`)

**Files:**
- Create: `workflow/store.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.{SnapshotEnvelope, AuditEntry, AuditKind, ActivityIntent, ActivityStatus, ReconciliationOutcome, TimerRecord, TimerKind, TimerStatus, SignalRecord, SignalStatus, ChildOutcome, BatchBarrier, make_intent_signal_id, make_timer_signal_id, make_barrier_signal_id, next_cron_fire_ns}`, `std.BTreeMap`, `std.sync.{Shared, Mutex}`, `std.u64.saturating_add`
- Produces (`namespace flatline.workflow`):
  - `pub struct WorkflowFilter { pub workflow_type: Option<str> = .None, pub status_tag: Option<str> = .None, pub parent_workflow_id: Option<str> = .None, pub limit: u64 = 100 }` (`@derive(Eq, Show)`)
  - `pub enum CreateWorkflowResult { Created(SnapshotEnvelope), Deduplicated { existing_workflow_id: str, envelope: SnapshotEnvelope } }` (`@derive(Eq, Show)`)
  - `pub struct CommitTransitionRequest { pub expected_revision: u64, pub next: SnapshotEnvelope, pub intents: Vec<ActivityIntent> = [], pub timers: Vec<TimerRecord> = [], pub cancel_timer_ids: Vec<str> = [], pub barrier: Option<BatchBarrier> = .None, pub ack_signal_id: Option<str> = .None, pub audit: AuditEntry }` (`@derive(Eq, Show)`)
  - `pub enum StoreError { NotFound { key: str }, AlreadyExists { key: str }, Conflict { expected_revision: u64, actual_revision: u64 }, StaleAttempt { expected_attempt: u64, actual_attempt: u64 }, WrongLeaseOwner { expected_owner: str, actual_owner: str }, NotReady { idempotency_key: str, next_attempt_at_ns: u64 }, NotClaimable { idempotency_key: str, status: ActivityStatus }, QueuePaused { queue: str }, InvalidState { detail: str }, FaultInjected { op: str }, Backend { detail: str } }` (`@derive(Eq, Show)`)
  - `pub shareable service Store`:
    - `fn create_workflow(env: SnapshotEnvelope, dedupe_key: Option<str>, audit: AuditEntry) -> CreateWorkflowResult fails { StoreError }`
    - `fn load_workflow(workflow_id: str) -> SnapshotEnvelope fails { StoreError }`
    - `fn find_by_dedupe_key(dedupe_key: str) -> Option<str> fails { StoreError }`
    - `fn list_workflows(filter: WorkflowFilter) -> Vec<SnapshotEnvelope> fails { StoreError }`
    - `fn commit_transition(req: CommitTransitionRequest) fails { StoreError }`
    - `fn append_audit(workflow_id: str, audit: AuditEntry) fails { StoreError }`
    - `fn audit_log(workflow_id: str) -> Vec<AuditEntry> fails { StoreError }`
    - `fn load_intent(idempotency_key: str) -> ActivityIntent fails { StoreError }`
    - `fn list_intents(workflow_id: str) -> Vec<ActivityIntent> fails { StoreError }`
    - `fn list_dead_letters(queue: Option<str>, limit: u64) -> Vec<ActivityIntent> fails { StoreError }`
    - `fn claim_intent(idempotency_key: str, owner: str, now_ns: u64, lease_ttl_ns: u64) -> ActivityIntent fails { StoreError }`
    - `fn claim_next_due(queue: str, owner: str, now_ns: u64, lease_ttl_ns: u64) -> Option<ActivityIntent> fails { StoreError }`
    - `fn heartbeat_intent(idempotency_key: str, expected_attempt: u64, owner: str, now_ns: u64, lease_ttl_ns: u64, progress_json: Option<str>) -> ActivityIntent fails { StoreError }`
    - `fn update_intent(expected_attempt: u64, expected_owner: str, intent: ActivityIntent, audit: AuditEntry) fails { StoreError }`
    - `fn reconcile_intent_record(idempotency_key: str, outcome: ReconciliationOutcome, now_ns: u64) -> ActivityIntent fails { StoreError }`
    - `fn replay_dead_letter(idempotency_key: str, now_ns: u64, reason: str) -> ActivityIntent fails { StoreError }`
    - `fn recover_expired(workflow_id: Option<str>, now_ns: u64, limit: u64) -> Vec<ActivityIntent> fails { StoreError }`
    - `fn set_queue_paused(queue: str, paused: bool, now_ns: u64) fails { StoreError }`
    - `fn is_queue_paused(queue: str) -> bool fails { StoreError }`
    - `fn schedule_timer(timer: TimerRecord) fails { StoreError }`
    - `fn cancel_timer(timer_id: str, now_ns: u64) -> bool fails { StoreError }`
    - `fn claim_due_timers(now_ns: u64, limit: u64) -> Vec<TimerRecord> fails { StoreError }`
    - `fn enqueue_signal(signal: SignalRecord) -> bool fails { StoreError }`
    - `fn claim_pending_signals(workflow_id: Option<str>, owner: str, now_ns: u64, lease_ttl_ns: u64, limit: u64) -> Vec<SignalRecord> fails { StoreError }`
    - `fn ack_signal(signal_id: str, now_ns: u64) fails { StoreError }`
    - `fn create_barrier(barrier: BatchBarrier) fails { StoreError }`
    - `fn record_child_outcome(barrier_id: str, child_workflow_id: str, outcome: ChildOutcome, now_ns: u64) -> BatchBarrier fails { StoreError }`
    - `fn load_barrier(barrier_id: str) -> BatchBarrier fails { StoreError }`
  - `pub struct MemoryState` (private `std.BTreeMap` fields)
  - `pub linear struct MemoryStore` (`MemoryStore.new()`, `.handle() -> Shared<Mutex<MemoryState>>`, `.fail_next(op: str)`, `MemoryStore.close(move s: MemoryStore)`)
  - `pub layer Store.Memory(move handle: Shared<Mutex<MemoryState>>): Store`

- [ ] **Step 1: Write failing store tests in `workflow/workflow_tests.blood`**

Add 10 tests (pinning Review Focus #2, #3, #4, #5):
- `test "memory store dedupes create_workflow by dedupe_key"` — second `create_workflow` with same `dedupe_key` returns `Deduplicated { existing_workflow_id, .. }` without overwriting snapshot; `None` dedupe_key on duplicate `workflow_id` fails `AlreadyExists`.
- `test "memory store enforces optimistic concurrency and atomic ack/cancel on commit_transition"` — stale `expected_revision` fails `Conflict` with zero side effects; valid commit atomically updates snapshot, persists intents/timers/barrier, cancels `cancel_timer_ids`, and marks `ack_signal_id` `Processed`.
- `test "memory store claim_next_due respects priority, readiness, and queue pause"` — claims higher `priority` first (FIFO tie-break), skips unready intents (`next_attempt_at_ns > now_ns`), returns `.None` when queue paused, and `claim_intent` fails `QueuePaused` when paused or `InvalidState` when `lease_ttl_ns == 0`.
- `test "memory store heartbeat_intent extends lease, updates progress, and fences stale attempt/owner"` — valid heartbeat updates `lease_expires_at_ns` & `progress_json`; wrong `expected_attempt` fails `StaleAttempt`, wrong `owner` fails `WrongLeaseOwner`.
- `test "memory store terminal update_intent, recover_expired, and reconcile enqueue atomic outbox signals"` — verifies `Succeeded` / `Failed` / `DeadLetter` / `UnknownOutcome` and `reconcile_intent_record` (`ConfirmedSucceeded` / `ConfirmedFailed`) atomically enqueue idempotent `SignalRecord`s visible via `claim_pending_signals`.
- `test "memory store replay_dead_letter resets retry_attempt while keeping monotonic attempt fencing"` — DLQ intent at `attempt = 3, retry_attempt = 3` replays to `Pending` with `attempt == 3, retry_attempt == 0`; next claim yields `attempt == 4, retry_attempt == 0`; stale `update_intent(3, ...)` fails `StaleAttempt`.
- `test "memory store claim_due_timers fires OneShot and advances Cron atomically with outbox signals"` — OneShot transitions to `Fired` + enqueues signal; Cron advances `fire_at_ns` per `CronMissedPolicy` + enqueues signal.
- `test "memory store claim_pending_signals leases signals and reclaims after lease expiry"` — claimed signal is `InFlight` (not re-claimed before expiry); after `lease_expires_at_ns <= now_ns` another worker reclaims it cleanly; `ack_signal` marks `Processed`.
- `test "memory store record_child_outcome converges DeadLettered to Succeeded and keeps Succeeded immutable"` — 2-child barrier reaches `completed = true` with `succeeded = 1, dead_lettered = 1, revision = 1` + enqueues barrier signal; duplicate `DeadLettered` is no-op; subsequent `DeadLettered -> Succeeded` updates to `succeeded = 2, dead_lettered = 0, revision = 2` + enqueues update signal; attempting `Succeeded -> Failed` is rejected (`InvalidState`).
- `test "memory store fail_next injects one-shot fault without mutating state"` — `store.fail_next("commit_transition")` fails once with `FaultInjected { op: "commit_transition" }`, leaves state untouched, and succeeds on retry.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `store.blood`).

- [ ] **Step 3: Implement `workflow/store.blood`**

Implement `Store`, `MemoryState` (`std.BTreeMap` for workflows, dedupe index, intents, timers, signals, barriers, barrier child outcomes, paused queues, audit logs), `MemoryStore`, and `pub layer Store.Memory(move handle: Shared<Mutex<MemoryState>>): Store`. Check `fail_next` at op entry before mutating state; assign monotonic per-workflow `seq` numbers to audit entries; use `std.u64.saturating_add` for lease deadlines; validate `lease_ttl_ns > 0` on all claiming/heartbeating ops.

- [ ] **Step 4: Run check, lint, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 warnings`, all 26 workflow tests PASS.

---

### Task 7: Durable `engine.blood` and deterministic VM crash-simulation suite

**Files:**
- Create: `workflow/engine.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.{Machine, Transition, Decision}`, `flatline.workflow.*`, `schedule.RetryBudget`, `std.sys.Clock`
- Produces (`namespace flatline.workflow`):
  - `pub enum WorkflowError { Store(StoreError), Envelope(EnvelopeError), Key(KeyError), Coordination(CoordinationError), IntentNotReady { idempotency_key: str, next_attempt_at_ns: u64 }, IntentNotClaimable { idempotency_key: str, status: ActivityStatus }, QueuePaused { queue: str } }` (`@derive(Eq, Show)`)
  - `pub struct InitWorkflowOptions { pub workflow_type: str = "", pub parent_workflow_id: str = "", pub barrier_id: str = "", pub dedupe_key: Option<str> = .None, pub status_tag: str = "" }` (`@derive(Eq, Show)`)
  - `pub struct CommandSpec { pub queue: str = "default", pub priority: i32 = 0, pub activity_name: str, pub payload_json: str }` (`@derive(Eq, Show)`)
  - `pub struct ApplyEventOptions { pub status_tag: str = "", pub ack_signal_id: Option<str> = .None, pub timers: Vec<TimerRecord> = [], pub cancel_timer_ids: Vec<str> = [], pub barrier: Option<BatchBarrier> = .None }` (`@derive(Eq, Show)`)
  - `pub struct AppliedTransition<S, Cmd> { pub revision: u64, pub transition: flatline.state.Transition<S, Cmd>, pub scheduled_keys: Vec<str> }` (`@derive(Eq, Show)`)
  - `pub fn init_workflow<M: flatline.state.Machine<S, E, Cmd>, S: std.Json, E, Cmd>(m: M, workflow_id: str, schema_version: u32) -> SnapshotEnvelope needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn init_workflow_deduped<M: flatline.state.Machine<S, E, Cmd>, S: std.Json, E, Cmd>(m: M, workflow_id: str, schema_version: u32, options: InitWorkflowOptions) -> CreateWorkflowResult needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn load_state<S: std.Json>(workflow_id: str, target_version: u32, upcast: (u32, str) -> str fails { EnvelopeError }) -> (u64, S) needs { Store } fails { WorkflowError }`
  - `pub fn apply_event<M: flatline.state.Machine<S, E, Cmd>, S: std.Json + std.Clone, E, Cmd>(m: M, workflow_id: str, schema_version: u32, event: E, options: ApplyEventOptions, upcast: (u32, str) -> str fails { EnvelopeError }, encode_cmd: Cmd -> CommandSpec) -> AppliedTransition<S, Cmd> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn begin_activity(idempotency_key: str, owner: str, lease_ttl_ns: u64) -> DispatchTicket needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn claim_next_activity(queue: str, owner: str, lease_ttl_ns: u64) -> Option<DispatchTicket> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn heartbeat_activity(mut ticket: DispatchTicket, lease_ttl_ns: u64, progress_json: Option<str>) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn complete_activity(move ticket: DispatchTicket, output_json: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn fail_activity(move ticket: DispatchTicket, policy: RetryPolicy, retryable: bool, on_exhausted: FailureAction, error_detail: str, entropy: u64, delay_hint_ns: Option<u64>) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn fail_activity_with_budget(move ticket: DispatchTicket, policy: RetryPolicy, budget: schedule.RetryBudget, cost: u64, retryable: bool, on_exhausted: FailureAction, error_detail: str, entropy: u64, delay_hint_ns: Option<u64>) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn dead_letter_activity(move ticket: DispatchTicket, reason: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn mark_unknown_outcome(move ticket: DispatchTicket, reason: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn recover_expired_intents(workflow_id: Option<str>, limit: u64) -> Vec<ActivityIntent> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn reconcile_intent(idempotency_key: str, outcome: ReconciliationOutcome) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn replay_dead_letter(idempotency_key: str, reason: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn schedule_timer(timer: TimerRecord) needs { Store } fails { WorkflowError }`
  - `pub fn cancel_timer(timer_id: str) -> bool needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn poll_due_timers(limit: u64) -> Vec<TimerRecord> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn send_signal(signal_id: str, workflow_id: str, signal_name: str, payload_json: str) -> bool needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn claim_signals(workflow_id: Option<str>, owner: str, lease_ttl_ns: u64, limit: u64) -> Vec<SignalRecord> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn ack_signal(signal_id: str) needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn create_batch_barrier(barrier: BatchBarrier) needs { Store } fails { WorkflowError }`
  - `pub fn complete_child_workflow(barrier_id: str, child_workflow_id: str, outcome: ChildOutcome) -> BatchBarrier needs { Store, std.sys.Clock } fails { WorkflowError }`

- [ ] **Step 1: Write failing end-to-end & deterministic VM crash-simulation tests in `workflow/workflow_tests.blood`**

Add 9 end-to-end tests (pinning Review Focus #2, #3, #4, #5):
- `test "happy path applies event, claims from queue, heartbeats, and completes with outbox signal"` — `Queued -> Reading` schedules queued intent; `claim_next_activity("ocr", ...)` yields `DispatchTicket`; `heartbeat_activity(mut ticket, ...)` updates lease + `progress_json`; `complete_activity(move ticket, ...)` marks `Succeeded` and enqueues outbox signal; `apply_event` with `ack_signal_id` advances to `Review` and acks signal atomically.
- `test "rejected and ignored events audit without bumping revision or scheduling intents"` — verifies `revision` unchanged, zero intents scheduled, audit log records `TransitionRejected` / `TransitionIgnored`, and supplied `ack_signal_id` is still acked cleanly.
- `test "mid-flight crash recovers to UnknownOutcome, emits signal, and blocks silent retry" (seed: u64, mut _t: std.Tape)` — runs under `provide { std.tasks.Tasks.Deterministic, std.tasks.SimClock, Store.Memory(store.handle()) }`: worker claims `DispatchTicket`, calls `drop_ticket_for_crash_sim(move ticket)`, `scope { let s = fork { std.tasks.sleep(std.time.seconds(6))? }; std.tasks.Task.join(move s)? }` advances `SimClock` past 5s lease, `recover_expired_intents(.Some("wf-1"), 16)` marks `UnknownOutcome` + enqueues outbox signal, `begin_activity` fails `IntentNotClaimable { status: .UnknownOutcome }`, and `reconcile_intent(..., .ConfirmedSucceeded { output_json: "{\"pages\":4}" })` resolves cleanly + enqueues reconciled signal.
- `test "reconcile ConfirmedNotExecuted preserves retry_attempt and fences stale worker"` — uses `Clock.Test` + `Clock.Test.advance(std.time.seconds(6))`; crash on attempt 1 -> `UnknownOutcome` -> `.ConfirmedNotExecuted` (returns to `Pending` with `retry_attempt == 0`) -> worker B claims `attempt == 2, retry_attempt == 0` -> stale `update_intent(1, "worker-a", ...)` fails `StaleAttempt` -> worker B completes cleanly.
- `test "DLQ replay grants fresh retry schedule while keeping stale attempt fenced"` — exhausts 1 retry into `DeadLetter` (`FailureAction.SendToDeadLetter`), replays via `replay_dead_letter`, confirms replayed attempt gets full retry backoff on transient error while old attempt is fenced.
- `test "receipt write fault injection surfaces error and recovers safely"` — `store.fail_next("update_intent")` before `complete_activity` surfaces `WorkflowError.Store(.FaultInjected { .. })`; advancing `Clock.Test` past lease lets `recover_expired_intents` mark `UnknownOutcome`.
- `test "retry backoff and RetryBudget enforce readiness and exhaustion"` — retryable failure schedules backoff via `pkg/schedule`; premature `begin_activity` fails `IntentNotReady`; advancing `Clock.Test` permits next claim; depleting `RetryBudget` (cleaned up via `defer schedule.RetryBudget.close(move budget)`) transitions to `Failed`.
- `test "parent-child batch barrier converges after DLQ child replay"` — parent creates 2-child barrier; child 1 completes `Succeeded`, child 2 completes `DeadLettered` (barrier completes with `succeeded = 1, dead_lettered = 1` + enqueues signal); child 2 is replayed and completes `Succeeded` (barrier converges to `succeeded = 2, dead_lettered = 0, revision = 2` + enqueues update signal).
- `test "concurrent workers racing to claim same queued intent produce single winner" (seed: u64, mut _t: std.Tape)` — runs under `provide { std.tasks.Tasks.Deterministic, std.tasks.SimClock, Store.Memory(store.handle()) }` with `scope` + two `fork`s calling `claim_next_activity` (and a second test calling `begin_activity`), joined via `std.tasks.Task.join(move t)?`; asserts strictly 1 wins (and completes its linear ticket) and strictly 1 receives `.None` / `IntentNotClaimable`.

- [ ] **Step 2: Run tests to verify RED**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `engine.blood`).

- [ ] **Step 3: Implement `workflow/engine.blood`**

Implement all functions in `Interfaces`:
- Map `StoreError.NotReady` -> `WorkflowError.IntentNotReady`, `StoreError.NotClaimable` -> `WorkflowError.IntentNotClaimable`, `StoreError.QueuePaused` -> `WorkflowError.QueuePaused`, and all other `StoreError` variants -> `WorkflowError.Store`.
- Consume `move ticket` into `TicketParts` BEFORE any fallible `Store` calls inside every consuming function (`complete_activity`, `fail_activity*`, `dead_letter_activity`, `mark_unknown_outcome`) so `?` never hits `linear_not_consumed`.
- In `fail_activity` / `fail_activity_with_budget`: evaluate `RetryPolicy` against `parts.retry_attempt`; on `RetryDecision.RetryAt { next_at_ns, next_retry_attempt, .. }`, update to `Pending` with `retry_attempt = next_retry_attempt`, cleared lease, and `next_attempt_at_ns = next_at_ns`; on `Exhausted`, transition to `Failed` or `DeadLetter` per `on_exhausted`.

- [ ] **Step 4: Run check, lint, and tests (native + VM) to verify GREEN**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm`
Expected: `ok: check`, `0 warnings`, all tests PASS both natively and on the VM.

---

### Task 8: `flatline.store.conformance` formal verification package & Milestone 1 full verification gate

**Files:**
- Modify: `workspace.blood` (add `"stores/conformance"` to `members`)
- Create: `stores/conformance/package.blood`
- Create: `stores/conformance/conformance.blood`
- Create: `stores/conformance/conformance_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.*`, `verify.{Model, Named, Sut, Refused, Spec, Space, spec, breaks, FailureKind}`
- Produces (`namespace flatline.store.conformance`):
  - `pub enum ProtoStatus { Pending, InFlight, Succeeded, Failed, DeadLetter, UnknownOutcome }` (`@derive(Copy, Eq, Ord, Hash, Show, verify.Statechart)`)
  - `pub struct ProtoState { pub status: ProtoStatus, pub attempt: u64, pub retry_attempt: u64, pub paused: bool, pub lease_expired: bool, pub outbox_count: u64 }` (`@derive(Copy, Eq, Ord, Hash, Show)`)
  - `pub enum ProtoAction { ClaimA, ClaimB, Pause, Resume, HeartbeatOk, HeartbeatStale, ExpireLease, Recover, CompleteOk, CompleteStale, ExhaustToDlq, ReplayDlq, ReconcileOk, ReconcileNotExec, ReconcileFail }` (`@derive(Copy, Eq, Ord, Hash, Show)`)
  - `pub struct IntentProtocolModel { pub max_attempts: u64 = 3 }` implementing `verify.Model<ProtoState, ProtoAction>` and `verify.Named<ProtoAction>`
  - `pub fn protocol_spec(max_attempts: u64) -> verify.Spec<IntentProtocolModel, ProtoState, ProtoAction, verify.Exact<IntentProtocolModel, ProtoState>>`
  - `pub fn verify_memory_store_conforms() needs { std.test.Asserts }` — runs pure `verify.Spec.conform` on `Store.Memory`
  - `pub fn verify_store_conformance(reset_store: () -> ()) needs { flatline.workflow.Store, std.sys.Clock, std.sys.Clock.TestControl, std.test.Asserts }` — explores `protocol_spec(3)`, replays every reachable state trace via `verify.Space.trace` + illegal actions against the provided `Store` layer, and runs end-to-end dedupe/timer/cron/signal/converging-barrier checks so Milestone 2's `Store.Sqlite`, Milestone 4's `Store.Postgres`, and external `Store.Surreal` reuse it verbatim.

- [ ] **Step 1: Add `stores/conformance` to `workspace.blood` and create `stores/conformance/package.blood`**

Add `"stores/conformance"` to `workspace.blood`, create `stores/conformance/package.blood` (`name: "flatline.store.conformance"`, `caps: [.Clock]`, `deps: [Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }, Dep { name: "verify", source: .Blood }]`), and run `blood pkg lock`.

- [ ] **Step 2: Write failing conformance tests in `stores/conformance/conformance_tests.blood`**

Write 4 tests:
- `test "intent protocol model explores exhaustively and renders statechart"` — asserts `found.verdict.assert_proved()`, `found.space.is_exhausted()`, `found.space.states_len() > 1`, `found.space.generated_edges() > 0`.
- `test "intent protocol mutation gate catches silent UnknownOutcome retry bug"` — mutant model allowing `ClaimA` directly from `UnknownOutcome` violates invariant `"no_claim_from_unknown"`, caught via `verify.breaks(..., .{ kind: .Some(verify.FailureKind.Custom("no_claim_from_unknown")) }).assert_caught()`.
- `test "pure Spec.conform proves Store.Memory matches intent protocol model"` — calls `verify_memory_store_conforms()`.
- `test "effectful verify_store_conformance passes against Store.Memory"` — wires `provide { std.sys.Clock.Test, Store.Memory(store.handle()) }` and calls `verify_store_conformance(...)`.

- [ ] **Step 3: Run tests to verify RED**

Run: `blood --frozen test stores/conformance/conformance_tests.blood`
Expected: FAIL (missing `conformance.blood`).

- [ ] **Step 4: Implement `stores/conformance/conformance.blood`**

Implement `IntentProtocolModel`, `verify.Model` (including invariant checks forbidding any transition from `UnknownOutcome` except explicit reconciliation and asserting `attempt` never decreases), `verify.Named`, `verify_memory_store_conforms` (wrapping `MemoryStore` in `verify.Sut<ProtoState, ProtoAction>` with `defer` cleanup), and `verify_store_conformance` (replaying `Space.trace` edges + illegal actions + dedupe/timer/signal/barrier assertions against `needs { Store, std.sys.Clock, std.sys.Clock.TestControl }`).

- [ ] **Step 5: Run full Milestone 1 verification gate**

Run from repository root:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow
```
Expected: `ok: check`, `0 warnings` in `lint`, `0 dead items` in `lint --dead`, and 100% PASS with zero skips/failures across native, VM, 100-seed fuzz sweep, and `--release --guard=underflow`.

---

## Self-Review Check

- **Spec coverage:** Covers every Milestone 1 requirement in `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` (Sections 5.1, 5.2, 5.3): pure `flatline.state` + `pkg/verify`/`Statechart` (Tasks 1–2), versioned envelopes + upcasting (Task 3), injective keys + separate `attempt`/`retry_attempt` + sealed `linear DispatchTicket` + `pkg/schedule` retries/budgets (Task 4), durable timers + `CronSchedule` + leased signals + converging `BatchBarrier` primitives (Task 5), full multi-worker `Store` service + `std.BTreeMap` `Store.Memory` with atomic outbox signals & fault injection (Task 6), durable `engine.blood` + VM crash/concurrency simulation (Task 7), and dedicated `flatline.store.conformance` package with pure `Spec.conform` + effectful trace-replay harness (Task 8).
- **Type consistency:** `SnapshotEnvelope`, `AuditKind`, `AuditEntry`, `EnvelopeError`, `KeyError`, `ActivityStatus`, `ActivityIntent`, `ReconciliationOutcome`, `DispatchTicket`, `FailureAction`, `RetryPolicy`, `RetryDecision`, `CoordinationError`, `CronMissedPolicy`, `TimerKind`, `TimerRecord`, `SignalStatus`, `SignalRecord`, `ChildOutcome`, `BatchBarrier`, `WorkflowFilter`, `CreateWorkflowResult`, `CommitTransitionRequest`, `StoreError`, `Store`, `WorkflowError`, and `AppliedTransition` match identically across Tasks 1–8.
- **Review Focus:** All 5 edge-case failure modes are explicitly pinned by tests in Tasks 4, 5, 6, 7, and 8.
- **Proportion:** Concise signatures, file boundaries, and test assertions — zero pasted implementation transcripts.
