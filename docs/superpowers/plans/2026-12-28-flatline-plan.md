# Flatline Milestone 1 Implementation Plan (Superseded)

> **SUPERSEDED:** Replaced by `docs/superpowers/plans/2026-12-29-flatline-m1-core-plan.md` implementing the expanded platform design in `docs/superpowers/specs/2026-12-29-flatline-platform-design.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Flatline Milestone 1 in native Blood `0.0.25`: a pure zero-capability state machine package (`flatline.state`) integrated with `pkg/verify` and `@derive(verify.Statechart)`, plus a crash-resilient durable workflow package (`flatline.workflow`) built on `std.json`, `linear` dispatch tickets, `pkg/schedule`, and deterministic VM simulation tests.

**Architecture:** `flatline.state` defines the pure `Machine<S, E, Cmd>` trait and explicit `Transition<S, Cmd>` data model alongside a thin `verify.Model`/`verify.Named` bridge. `flatline.workflow` layers versioned JSON snapshot/audit envelopes, injective intent-before-dispatch idempotency, sealed `linear struct DispatchTicket` accounting, `pkg/schedule`-backed retries, and a non-generic `Store` service (`Store.Memory` backed by `Shared<Mutex<MemoryState>>`) with explicit `UnknownOutcome` crash recovery and reconciliation.

**Tech Stack:** Blood `0.0.25`, `std.json`, `std.sync.{Shared, Mutex}`, `std.sys.Clock`, `std.tasks.{Tasks.Deterministic, SimClock}`, `pkg/verify` (`v0.0.25`), `pkg/schedule` (`v0.0.25`).

**Spec:** `docs/superpowers/specs/2026-12-28-flatline-design.md`

## Global Constraints

- Pinned toolchain: `toolchain: "0.0.25"` in `workspace.blood`.
- `flatline.state` (`state/`): `caps: []`, depends only on `Dep { name: "verify", source: .Blood }`.
- `flatline.workflow` (`workflow/`): `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`, depends on `Dep { name: "flatline.state", source: .Path { path: "../state" } }` and `Dep { name: "schedule", source: .Blood, caps: [.Clock] }`, with `test_deps: [Dep { name: "verify", source: .Blood }]`.
- No user proc-macros, `dyn`, associated types, generic trait methods, capturing stored closures, or unaudited `std.crypto` / `pkg/tls`.
- `Store` is a non-generic `pub shareable service`; `DispatchTicket` is `pub linear struct` sealed to `flatline.workflow` and never appears in `fails { E }`.
- `UnknownOutcome` intents must never be automatically retried or claimed via `begin_activity`; only explicit `reconcile_intent` may transition out of `UnknownOutcome`.
- Respect `AGENTS.md`: keep local changes uncommitted unless explicitly asked by the user.
- Every verification run uses `BLOOD_NO_VERDICT_CACHE=1` where cache bypass matters, plus final `blood --frozen check`, `blood --frozen lint`, `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test`, and `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm`.

## Review Focus

1. **Idempotency key delimiter collisions & empty segments:** Two workflows with `:` or `/` inside `workflow_id` or `activity_name` must never collide, and empty `workflow_id` or `activity_name` must fail `KeyError` (pinned in Task 4).
2. **Stale worker fencing after lease expiry / recovery:** A crashed worker waking up late with an older `attempt` must be rejected by `update_intent` and must not overwrite a recovered `UnknownOutcome` or a reconciled attempt 2 (pinned in Task 5 and Task 6).
3. **Rejected / ignored events preserve revision and emit zero intents:** `apply_event` on a `Rejected` or `Ignored` transition must append an audit entry at the current revision without modifying the snapshot, bumping revision, or scheduling commands (pinned in Task 6).
4. **Concurrent dual-worker claim race:** Two deterministic VM fibers calling `begin_activity` simultaneously on the same `Pending` intent must produce strictly one `DispatchTicket` and one `IntentNotClaimable` failure (pinned in Task 6).
5. **Zero lease TTL, premature claim before backoff, and retry budget exhaustion:** `lease_ttl_ns == 0` must fail `StoreError.InvalidState`, claiming before `next_attempt_at_ns` must fail `WorkflowError.IntentNotReady`, and exhausting `schedule.RetryBudget` must transition the intent to `Failed` rather than rescheduling (pinned in Task 4, Task 5, and Task 6).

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

- [ ] **Step 1: Create workspace manifests and lock first-party Blood deps**

Create `workspace.blood` (`members: ["state"]`, `toolchain: "0.0.25"` — `workflow` joins in Task 3) and `state/package.blood` (`name: "flatline.state"`, `caps: []`, `deps: [Dep { name: "verify", source: .Blood }]`), then run `blood pkg lock` so `package.lock` pins `verify` at `v0.0.25`.

- [ ] **Step 2: Write failing unit tests in `state/state_tests.blood`**

Define a reference document-pipeline machine (`DocState`, `DocEvent`, `DocCmd`, `DocMachine` implementing `flatline.state.Machine<DocState, DocEvent, DocCmd>`) and write tests:
- `test "accepts valid start and emits read command"` — `Queued + Start -> Accepted(Reading, [ExtractEvidence])`.
- `test "prevents duplicate start while reading"` — `Reading + Start -> Rejected` with unchanged state and zero commands.
- `test "rejects premature completion while queued"` — `Queued + Extracted -> Rejected` with unchanged state.
- `test "ignores late extraction after cancellation"` — `Cancelled + Extracted -> Ignored` with unchanged state and zero commands.
- `test "run_events collects state progression and commands"` — feeds `[Start, Start, Extracted, Approve]` from `Queued` and asserts `final_state == Completed`, `steps.len() == 4`, `steps[1].transition.is_rejected()`, and `commands == [ExtractEvidence, NotifyReview]`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `blood --frozen test state/state_tests.blood`
Expected: FAIL (`unbound_name` / missing `flatline.state` definitions).

- [ ] **Step 4: Implement `state/machine.blood`**

Implement the `Interfaces` above cleanly in `namespace flatline.state`, keeping `run_events` purely functional (advancing `current` only on `Accepted`, keeping `current` unchanged on `Ignored`/`Rejected`, cloning commands only when appending to `RunTrace.commands`, and borrowing `events` as `[E]`).

- [ ] **Step 5: Run tests and checks to verify they pass**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood`
Expected: `ok: check`, `0 lint findings`, all 5 tests PASS.

---

### Task 2: `flatline.state` `pkg/verify` bridge and `@derive(verify.Statechart)` integration

**Files:**
- Create: `state/verify_bridge.blood`
- Modify: `state/state_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.{Machine, Transition, InvariantViolation}`, `verify.{Model, Named, Spec, Exact, FailureId, FailureKind, spec}`
- Produces (`namespace flatline.state`):
  - `pub struct MachineModel<M, Cmd> { pub machine: M }` (`@derive(Copy)`)
  - `impl<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd> verify.Model<S, E> for MachineModel<M, Cmd>`
  - `impl<M: Machine<S, E, Cmd>, S, E, Cmd> verify.Named<E> for MachineModel<M, Cmd>`
  - `pub fn verify_spec<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd>(move m: M) -> verify.Spec<MachineModel<M, Cmd>, S, E, verify.Exact<MachineModel<M, Cmd>, S>>`

- [ ] **Step 1: Write failing verification tests in `state/state_tests.blood`**

Annotate `DocState` with `@derive(Eq, Hash, Show, Copy, verify.Statechart)` (marking `Queued` `initial: true` and `Completed`/`Cancelled` `terminal: true`), add `Uncertain` reconciliation transitions (`UncertainReceipt`, `ReconcileOk`, `ReconcileRetry`), implement `verify.Temporal` for `MachineModel<DocMachine, DocCmd>` (or a small wrapper), and add tests:
- `test "verify_spec explores document pipeline exhaustively"` — `let sp = verify_spec<DocMachine, DocState, DocEvent, DocCmd>(DocMachine {}); let space = sp.explore(.{ name: "doc_pipeline", deadlock: false }); assert space.states_len() == 6 && space.generated_edges() > 0`.
- `test "verify_spec catches rejected event offered by events()"` — a mutant machine whose `events()` advertises `Extracted` in `Queued` produces `Proof.Violated { id: FailureId { kind: .StepNone, .. }, .. }` via `verify.Spec.try_campaign(move sp, .{ name: "bad_actions", seed: 1, trials: 32, max_steps: 16 })` (since `Spec.explore` drops `step == .None` edges while `try_campaign`'s `ModelJudge` fails `StepNone`), caught by `verify.breaks(..., .{ kind: .Some(verify.FailureKind.StepNone) }).assert_caught()`.
- `test "verify_spec catches invariant violation via mutation gate"` — a mutant machine that violates `check_invariants` (e.g., `Reading` with `attempt > max_attempts`) fails `try_explore` with `FailureKind.Custom("attempt_bound")` and passes `verify.breaks(..., .{ kind: .Some(verify.FailureKind.Custom("attempt_bound")) }).assert_caught()`.
- `test "verify_spec liveness checks reading leads to review or terminal"` — `sp.liveness_of(space, ...)` proves `LeadsTo` (`Reading ~> (Review | Completed | Cancelled)`) under weak fairness.
- `test "statechart renders mermaid diagram for explored pipeline"` — `let found = sp.try_explore(.{ name: "doc_pipeline", deadlock: false }); found.verdict.assert_proved(); assert found.space.is_exhausted() && found.space.generated_edges() > 0; let diagram = verify.Spec.render_statechart(sp.model, "doc_pipeline", found); assert diagram.starts_with("stateDiagram-v2\n") && diagram.contains("Queued") && diagram.contains("Uncertain") && !diagram.contains("NOT A PROOF")`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `blood --frozen test state/state_tests.blood`
Expected: FAIL (`verify_spec` / `MachineModel` not defined).

- [ ] **Step 3: Implement `state/verify_bridge.blood`**

Implement `MachineModel<M, Cmd>`, `verify.Model<S, E>` (`init` pushes `Machine.initial(m.machine)`, `actions` forwards to `Machine.events`, `step` maps `Accepted(d) -> .Some(d.next)`, `Ignored { state, .. } -> .Some(state)`, `Rejected { .. } -> .None`, `check` translates each `InvariantViolation` via `verify.FailureId.invariant(v.name, verify.FailureKind.Custom(v.name))`), `verify.Named<E>`, and `verify_spec`.

- [ ] **Step 4: Run tests, check, and lint to verify they pass**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood`
Expected: `ok: check`, `0 lint findings`, all `state_tests` PASS.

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
  - `pub struct SnapshotEnvelope { pub workflow_id: str, pub schema_version: u32, pub revision: u64, pub state_json: str, pub updated_at_ns: u64 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum AuditKind { Initialized, TransitionAccepted, TransitionIgnored, TransitionRejected, ActivityScheduled, ActivityCompleted, ActivityRetryScheduled, ActivityFailed, ActivityUnknownOutcome, LeaseRecovered, ActivityReconciled }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct AuditEntry { pub seq: u64, pub workflow_id: str, pub revision: u64, pub at_ns: u64, pub kind: AuditKind, pub event_name: str = "", pub detail: str = "", pub idempotency_key: str = "" }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum EnvelopeError { UnsupportedVersion { found: u32, expected: u32 }, DecodeFailed { detail: str }, UpcastFailed { from: u32, to: u32, detail: str } }` (`@derive(Eq, Show)`)
  - `pub fn encode_snapshot<S: std.Json>(workflow_id: str, schema_version: u32, revision: u64, state: S, updated_at_ns: u64) -> SnapshotEnvelope`
  - `pub fn decode_snapshot<S: std.Json>(env: SnapshotEnvelope, expected_version: u32) -> S fails { EnvelopeError }`
  - `pub fn decode_snapshot_with_upcast<S: std.Json>(env: SnapshotEnvelope, target_version: u32, upcast: (u32, str) -> str fails { EnvelopeError }) -> S fails { EnvelopeError }`

- [ ] **Step 1: Add `workflow` workspace member, manifest, and update `package.lock`**

Update `workspace.blood` to `members: ["state", "workflow"]`, create `workflow/package.blood` with `name: "flatline.workflow"`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`, `deps: [Dep { name: "flatline.state", source: .Path { path: "../state" } }, Dep { name: "schedule", source: .Blood, caps: [.Clock] }]`, `test_deps: [Dep { name: "verify", source: .Blood }]`, and run `blood pkg lock`.

- [ ] **Step 2: Write failing envelope tests in `workflow/workflow_tests.blood`**

Write tests using sample `StateV1` and `StateV2` (`@derive(Eq, Show, std.Json)`):
- `test "snapshot envelope round-trips through json"` — encodes `SnapshotEnvelope` to JSON and decodes back with exact equality, and decodes inner state via `decode_snapshot`.
- `test "decode_snapshot_with_upcast upgrades v1 payload to v2"` — encodes `StateV1` at `schema_version = 1`, decodes as `StateV2` at `target_version = 2` via inline upcast closure.
- `test "decode_snapshot_with_upcast rejects future schema version"` — `schema_version = 3` against `target_version = 2` fails `EnvelopeError.UnsupportedVersion { found: 3, expected: 2 }`.
- `test "decode_snapshot maps malformed json to DecodeFailed"` — corrupt `state_json` fails `EnvelopeError.DecodeFailed`.
- `test "decode_snapshot_with_upcast propagates UpcastFailed"` — failing upcaster surfaces `EnvelopeError.UpcastFailed`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `envelope.blood` symbols).

- [ ] **Step 4: Implement `workflow/envelope.blood`**

Implement types and functions in `Interfaces`. In `decode_snapshot_with_upcast`, if `env.schema_version > target_version`, fail `UnsupportedVersion`; if equal, decode `env.state_json` directly; if lower, call `upcast(env.schema_version, env.state_json)?` and decode the result, mapping `std.json.Bad` into `EnvelopeError.DecodeFailed`.

- [ ] **Step 5: Run tests and checks to verify they pass**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 lint findings`, all 5 envelope tests PASS.

---

### Task 4: Activity intents, injective idempotency keys, linear `DispatchTicket`, and `pkg/schedule` retry policies

**Files:**
- Create: `workflow/intent.blood`
- Create: `workflow/retry.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `schedule.{Schedule, Driver, Step, Jitter, Error, RetryBudget, exponential}`
- Produces (`namespace flatline.workflow`):
  - `pub enum KeyError { EmptyWorkflowId, EmptyActivityName }` (`@derive(Copy, Eq, Show)`)
  - `pub enum ActivityStatus { Pending, InFlight, Succeeded, Failed, UnknownOutcome }` (`@derive(Copy, Eq, Show, std.Json)`)
  - `pub struct ActivityIntent { pub idempotency_key: str, pub workflow_id: str, pub workflow_revision: u64, pub cmd_index: u64, pub activity_name: str, pub payload_json: str, pub status: ActivityStatus, pub attempt: u64 = 0, pub lease_owner: str = "", pub lease_expires_at_ns: u64 = 0, pub next_attempt_at_ns: u64 = 0, pub output_json: str = "", pub error_detail: str = "", pub created_at_ns: u64 = 0, pub updated_at_ns: u64 = 0 }` (`@derive(Eq, Show, std.Json)`)
  - `pub enum ReconciliationOutcome { ConfirmedSucceeded { output_json: str }, ConfirmedNotExecuted, ConfirmedFailed { detail: str } }` (`@derive(Eq, Show)`)
  - `pub fn make_idempotency_key(workflow_id: str, revision: u64, cmd_index: u64, activity_name: str) -> str fails { KeyError }`
  - `pub linear struct DispatchTicket` with read accessors `.idempotency_key()`, `.workflow_id()`, `.activity_name()`, `.payload_json()`, `.attempt()`, `.lease_owner()`, `.lease_expires_at_ns()`, package-private `priv fn make_ticket(...) -> DispatchTicket`, `priv fn consume_ticket(move t: DispatchTicket) -> TicketParts`, and `priv fn drop_ticket_for_crash_sim(move t: DispatchTicket)`
  - `pub enum ExhaustedReason { ScheduleDone, BudgetEmpty, NonRetryable }` (`@derive(Copy, Eq, Show)`)
  - `pub enum RetryDecision { RetryAt { delay_ns: u64, next_at_ns: u64, next_attempt: u64 }, Exhausted { reason: ExhaustedReason } }` (`@derive(Copy, Eq, Show)`)
  - `pub struct RetryPolicy { priv schedule: schedule.Schedule }`
  - `pub fn RetryPolicy.from_schedule(move s: schedule.Schedule) -> RetryPolicy`
  - `pub fn RetryPolicy.exponential_capped(base_ns: u64, max_ns: u64, max_retries: u64, jitter: schedule.Jitter) -> RetryPolicy fails { schedule.Error }`
  - `pub fn RetryPolicy.next_delay(policy: RetryPolicy, failed_attempt_index: u64, now_ns: u64, entropy: u64, delay_hint_ns: Option<u64>) -> RetryDecision`
  - `pub fn RetryPolicy.next_delay_with_budget(policy: RetryPolicy, budget: schedule.RetryBudget, cost: u64, failed_attempt_index: u64, now_ns: u64, entropy: u64, delay_hint_ns: Option<u64>) -> RetryDecision`

- [ ] **Step 1: Write failing tests in `workflow/workflow_tests.blood`**

Add tests covering Review Focus #1 and #5:
- `test "make_idempotency_key prevents delimiter collisions"` — `make_idempotency_key("a:1", 2, 0, "b")? != make_idempotency_key("a", 2, 0, "1:b")?` and `make_idempotency_key("doc/1", 1, 0, "ai")? != make_idempotency_key("doc", 1, 0, "1/ai")?`.
- `test "make_idempotency_key rejects empty workflow_id or activity_name"` — `""` fails `KeyError.EmptyWorkflowId` / `KeyError.EmptyActivityName`.
- `test "retry policy delegates exponential backoff and cap to schedule"` — `RetryPolicy.exponential_capped(schedule.ms(100), schedule.ms(250), 3, .Range { min_bps: 10000, max_bps: 10000 })?` yields delays 100ms, 200ms, 250ms and then `Exhausted { reason: .ScheduleDone }` on index 3.
- `test "retry policy honors delay_hint_ns and saturates timestamp"` — passing `.Some(schedule.secs(5))` yields at least 5s delay; `now_ns = std.u64.MAX - 10` saturates cleanly without trapping.
- `test "retry policy with RetryBudget returns BudgetEmpty when depleted"` — `schedule.RetryBudget.with_initial(2, 1, 1)` allows first retry and returns `Exhausted { reason: .BudgetEmpty }` on second retry; closes linear `RetryBudget` with `defer schedule.RetryBudget.close(move budget)`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `intent.blood` and `retry.blood`).

- [ ] **Step 3: Implement `workflow/intent.blood` and `workflow/retry.blood`**

- In `intent.blood`: encode idempotency keys as `"${workflow_id.len()}:$workflow_id/$revision/$cmd_index/${activity_name.len()}:$activity_name"`. Keep `DispatchTicket` sealed to `namespace flatline.workflow`.
- In `retry.blood`: construct `schedule.Driver.new_at(policy.schedule.clone(), now_ns)` and step deterministically through `0..=failed_attempt_index` (using a deterministic hash-mixed entropy per step so retries stay reproducible across crashes without serializing `Driver` internals; pass `delay_hint_ns` only on the final step). Use saturating `u64` math for `next_at_ns`. In `next_delay_with_budget`, only spend from `budget` when the schedule returns `Step.Continue`.

- [ ] **Step 4: Run tests and checks to verify they pass**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 lint findings`, all envelope + intent + retry tests PASS.

---

### Task 5: Non-generic `Store` service and fault-injectable `Store.Memory` layer

**Files:**
- Create: `workflow/store.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow.{SnapshotEnvelope, AuditEntry, AuditKind, ActivityIntent, ActivityStatus, ReconciliationOutcome}`, `std.sync.{Shared, Mutex}`
- Produces (`namespace flatline.workflow`):
  - `pub enum StoreError { NotFound { key: str }, AlreadyExists { key: str }, Conflict { expected_revision: u64, actual_revision: u64 }, StaleAttempt { expected_attempt: u64, actual_attempt: u64 }, NotReady { idempotency_key: str, next_attempt_at_ns: u64 }, NotClaimable { idempotency_key: str, status: ActivityStatus }, InvalidState { detail: str }, FaultInjected { op: str } }` (`@derive(Eq, Show)`)
  - `pub shareable service Store`:
    - `fn create_workflow(env: SnapshotEnvelope, audit: AuditEntry) fails { StoreError }`
    - `fn load_workflow(workflow_id: str) -> SnapshotEnvelope fails { StoreError }`
    - `fn commit_transition(expected_revision: u64, next: SnapshotEnvelope, intents: Vec<ActivityIntent>, audit: AuditEntry) fails { StoreError }`
    - `fn append_audit(workflow_id: str, audit: AuditEntry) fails { StoreError }`
    - `fn load_intent(idempotency_key: str) -> ActivityIntent fails { StoreError }`
    - `fn list_intents(workflow_id: str) -> Vec<ActivityIntent>`
    - `fn claim_intent(idempotency_key: str, owner: str, now_ns: u64, lease_ttl_ns: u64) -> ActivityIntent fails { StoreError }`
    - `fn update_intent(expected_attempt: u64, intent: ActivityIntent, audit: AuditEntry) fails { StoreError }`
    - `fn reconcile_intent_record(idempotency_key: str, outcome: ReconciliationOutcome, now_ns: u64) -> ActivityIntent fails { StoreError }`
    - `fn recover_expired(workflow_id: str, now_ns: u64) -> Vec<ActivityIntent> fails { StoreError }`
    - `fn audit_log(workflow_id: str) -> Vec<AuditEntry>`
  - `pub struct MemoryState` (fields private to `store.blood`)
  - `pub linear struct MemoryStore` with `MemoryStore.new() -> MemoryStore`, `.handle() -> Shared<Mutex<MemoryState>>`, `.fail_next(op: str)`, `.close(move s: MemoryStore)`
  - `pub layer Store.Memory(handle: Shared<Mutex<MemoryState>>): Store`

- [ ] **Step 1: Write failing store tests in `workflow/workflow_tests.blood`**

Add tests covering Review Focus #2 and #5:
- `test "memory store enforces optimistic concurrency on commit_transition"` — committing with stale `expected_revision` fails `StoreError.Conflict` and leaves snapshot/intents/audit unchanged (atomic rollback).
- `test "memory store deduplicates intents by idempotency_key"` — committing an intent whose `idempotency_key` already exists keeps the existing intent record intact without resetting status.
- `test "memory store claim_intent checks ttl, readiness, and status"` — `lease_ttl_ns == 0` fails `InvalidState`, `now_ns < next_attempt_at_ns` fails `NotReady`, claiming an already `InFlight` intent fails `NotClaimable { status: .InFlight }`.
- `test "memory store fences stale attempt on update_intent"` — claiming attempt 1, recovering and reconciling to attempt 2, then calling `update_intent(1, ...)` fails `StoreError.StaleAttempt` without modifying attempt 2.
- `test "memory store recover_expired marks in-flight intents UnknownOutcome"` — lease expiry moves `InFlight -> UnknownOutcome` and appends `AuditKind.LeaseRecovered`; non-expired intents stay `InFlight`.
- `test "memory store fail_next injects one-shot fault"` — `store.fail_next("commit_transition")` fails the next commit with `FaultInjected { op: "commit_transition" }` while the subsequent retry succeeds.

- [ ] **Step 2: Run tests to verify they fail**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `store.blood`).

- [ ] **Step 3: Implement `workflow/store.blood`**

Implement `StoreError`, `Store`, `MemoryState`, `MemoryStore`, and `layer Store.Memory`. Check fault injection at the start of each mutating op before changing `MemoryState` so injected faults leave state untouched. Assign monotonic `seq` numbers to every appended `AuditEntry` inside `MemoryState`. Ensure `lease_expires_at_ns` uses saturating addition (`now_ns.saturating_add(lease_ttl_ns)`).

- [ ] **Step 4: Run tests and checks to verify they pass**

Run: `blood --frozen check && blood --frozen lint && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test workflow/workflow_tests.blood`
Expected: `ok: check`, `0 lint findings`, all store tests PASS.

---

### Task 6: Durable `engine.blood` and deterministic VM crash-simulation suite

**Files:**
- Create: `workflow/engine.blood`
- Modify: `workflow/workflow_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.{Machine, Transition, Decision}`, `flatline.workflow.{SnapshotEnvelope, AuditEntry, AuditKind, EnvelopeError, encode_snapshot, decode_snapshot_with_upcast, ActivityIntent, ActivityStatus, ReconciliationOutcome, KeyError, make_idempotency_key, DispatchTicket, make_ticket, consume_ticket, RetryPolicy, RetryDecision, Store, StoreError}`, `schedule.RetryBudget`, `std.sys.Clock`
- Produces (`namespace flatline.workflow`):
  - `pub enum WorkflowError { Store(StoreError), Envelope(EnvelopeError), Key(KeyError), IntentNotReady { idempotency_key: str, next_attempt_at_ns: u64 }, IntentNotClaimable { idempotency_key: str, status: ActivityStatus } }` (`@derive(Eq, Show)`)
  - `pub struct AppliedTransition<S, Cmd> { pub revision: u64, pub transition: flatline.state.Transition<S, Cmd>, pub scheduled_keys: Vec<str> }` (`@derive(Eq, Show)`)
  - `pub fn init_workflow<M: flatline.state.Machine<S, E, Cmd>, S: std.Json, E, Cmd>(m: M, workflow_id: str, schema_version: u32) -> SnapshotEnvelope needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn load_state<S: std.Json>(workflow_id: str, target_version: u32, upcast: (u32, str) -> str fails { EnvelopeError }) -> (u64, S) needs { Store } fails { WorkflowError }`
  - `pub fn apply_event<M: flatline.state.Machine<S, E, Cmd>, S: std.Json + std.Clone, E, Cmd: std.Json>(m: M, workflow_id: str, schema_version: u32, event: E, upcast: (u32, str) -> str fails { EnvelopeError }, cmd_name: Cmd -> str) -> AppliedTransition<S, Cmd> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn begin_activity(idempotency_key: str, owner: str, lease_ttl_ns: u64) -> DispatchTicket needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn complete_activity(move ticket: DispatchTicket, output_json: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn fail_activity(move ticket: DispatchTicket, policy: RetryPolicy, retryable: bool, error_detail: str, entropy: u64, delay_hint_ns: Option<u64>) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn fail_activity_with_budget(move ticket: DispatchTicket, policy: RetryPolicy, budget: schedule.RetryBudget, cost: u64, retryable: bool, error_detail: str, entropy: u64, delay_hint_ns: Option<u64>) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn mark_unknown_outcome(move ticket: DispatchTicket, reason: str) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn recover_expired_intents(workflow_id: str) -> Vec<ActivityIntent> needs { Store, std.sys.Clock } fails { WorkflowError }`
  - `pub fn reconcile_intent(idempotency_key: str, outcome: ReconciliationOutcome) -> ActivityIntent needs { Store, std.sys.Clock } fails { WorkflowError }`

- [ ] **Step 1: Write failing end-to-end & deterministic VM crash-simulation tests in `workflow/workflow_tests.blood`**

Add end-to-end tests covering all remaining Review Focus items (#2, #3, #4, #5) using `std.sys.Clock.Test` and `std.tasks.Tasks.Deterministic` + `std.tasks.SimClock`:
- `test "happy path applies event, dispatches linear ticket, and completes workflow"` — `Queued -> Reading` creates 1 `Pending` intent; `begin_activity` returns `DispatchTicket`; duplicate `begin_activity` fails `IntentNotClaimable`; `complete_activity` marks `Succeeded`; `Extracted` moves to `Review`.
- `test "rejected and ignored events audit without bumping revision or scheduling intents"` — verifies Review Focus #3 (`revision` stays identical, `list_intents` unchanged, `audit_log` contains `TransitionRejected` and `TransitionIgnored`).
- `test "mid-flight crash recovers to UnknownOutcome and blocks silent retry"` — runs as `(seed: u64, mut _t: std.Tape)` (so plain `blood test` auto-routes it to the VM where `SimClock` advances with `std.tasks.sleep`) under `provide { std.tasks.Tasks.Deterministic, std.tasks.SimClock, Store.Memory(store.handle()) }`: worker claims `DispatchTicket`, calls `drop_ticket_for_crash_sim(move ticket)` to simulate crash, `std.tasks.sleep(std.time.seconds(6))?` advances `SimClock` past 5s lease, `recover_expired_intents` marks `UnknownOutcome`, subsequent `begin_activity` fails `IntentNotClaimable { status: .UnknownOutcome }`, and `reconcile_intent(..., .ConfirmedSucceeded { output_json: "{\"pages\":4}" })` resolves cleanly.
- `test "reconcile ConfirmedNotExecuted permits safe re-dispatch and fences stale worker"` — simulates crash on attempt 1 (using `Clock.Test` + `Clock.Test.advance(std.time.seconds(6))` so it passes under both native and VM engines), recovers to `UnknownOutcome`, reconciles `.ConfirmedNotExecuted` (returns to `Pending`), worker B claims attempt 2, verifies stale `update_intent(1, ...)` is fenced with `StaleAttempt`, worker B completes attempt 2 cleanly.
- `test "receipt write fault injection surfaces error and recovers safely"` — injects `store.fail_next("update_intent")` before `complete_activity`, verifies `WorkflowError.Store(.FaultInjected { .. })` surfaces, advances `Clock.Test` past lease, verifies `recover_expired_intents` marks `UnknownOutcome`.
- `test "retry backoff and RetryBudget enforce readiness and exhaustion"` — retryable failure schedules backoff via `pkg/schedule`; immediate `begin_activity` fails `IntentNotReady`; advancing `Clock.Test` past delay allows attempt 2; exhausting `RetryBudget` marks `Failed` (closing with `defer schedule.RetryBudget.close(move budget)`).
- `test "concurrent workers racing to claim same intent produce single winner"` — runs as `(seed: u64, mut _t: std.Tape)` under `provide { std.tasks.Tasks.Deterministic, std.tasks.SimClock, Store.Memory(store.handle()) }` with `scope` + two `fork`s calling `begin_activity` on the same `idempotency_key` (joining via `std.tasks.Task.join(move t)?`); asserts strictly 1 succeeds (and completes its linear ticket) and strictly 1 receives `WorkflowError.IntentNotClaimable`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `blood --frozen test workflow/workflow_tests.blood`
Expected: FAIL (missing `engine.blood`).

- [ ] **Step 3: Implement `workflow/engine.blood`**

Implement the `Interfaces` above cleanly:
- Map `StoreError.NotReady` -> `WorkflowError.IntentNotReady`, `StoreError.NotClaimable` -> `WorkflowError.IntentNotClaimable`, and all other `StoreError` variants -> `WorkflowError.Store`.
- In `apply_event`: only `Transition.Accepted(d)` increments `revision`, constructs `ActivityIntent` records with `make_idempotency_key`, and calls `Store.commit_transition`; `Ignored` and `Rejected` call `Store.append_audit` at the existing `revision` without mutating the snapshot or scheduling intents.
- In `fail_activity` / `fail_activity_with_budget`: compute `failed_attempt_index = if parts.attempt > 0 { parts.attempt - 1 } else { 0 }`; when `retryable` and `RetryDecision.RetryAt { next_at_ns, .. }`, update status back to `Pending` with cleared lease and `next_attempt_at_ns = next_at_ns`; otherwise mark `Failed`.

- [ ] **Step 4: Run full offline + deterministic VM verification gate**

Run:
```sh
blood --frozen check
blood --frozen lint
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm
```
Expected: `ok: check`, `0 lint findings`, all tests PASS natively and in the Blood VM (with zero skips and zero failures).

---

## Self-Review Check

- **Spec coverage:** Every Milestone 1 requirement in `docs/superpowers/specs/2026-12-28-flatline-design.md` maps to Tasks 1–6: pure `Machine`/`Transition`/`run_events` (Task 1), `pkg/verify` bridge + `explore` + `liveness` + `breaks` + `@derive(verify.Statechart)` Mermaid output (Task 2), versioned `std.json` envelopes + upcasting (Task 3), injective idempotency keys + sealed `linear struct DispatchTicket` + `pkg/schedule` retries/budgets (Task 4), non-generic `Store` service + `Store.Memory` with fault injection (Task 5), and durable engine + `UnknownOutcome` recovery + reconciliation + deterministic VM crash & concurrency tests (Task 6).
- **Type consistency:** `SnapshotEnvelope`, `AuditEntry`, `AuditKind`, `EnvelopeError`, `KeyError`, `ActivityStatus`, `ActivityIntent`, `ReconciliationOutcome`, `DispatchTicket`, `RetryPolicy`, `RetryDecision`, `StoreError`, `Store`, `WorkflowError`, and `AppliedTransition` match identically across all Tasks 1–6.
- **Review Focus:** All 5 edge-case failure modes are explicitly pinned by concrete tests in Tasks 4, 5, and 6.
- **Proportion:** Plan specifies file boundaries, exact Blood signatures, and concrete test assertions without dumping implementation transcripts.
