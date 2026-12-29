# Flatline Milestone 3 (`flatline.patterns` + End-to-End Reference Pipelines) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Milestone 3 of the Flatline platform in native Blood `0.0.25`: the zero-capability embeddable `flatline.patterns` package (`SagaTracker<StepId>`, `RouteDecision<Stage>` + `ConfidencePolicy`, and converging `BatchTracker`, all formally verified with `pkg/verify` safety, liveness, `@derive(verify.Statechart)`, and `verify.breaks` mutation gates) plus two full-stack end-to-end reference suites (Legal Document Ingestion Pipeline and Financial Wallet & SaaS Accounting Sync Saga) running across `flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.store.sqlite`, and `flatline.runner`.

**Architecture:** `flatline.patterns` (`patterns/`, `caps: []`) provides pure, JSON-serializable, `pkg/verify`-embeddable building blocks (`saga.blood` and `pipeline.blood`) that users embed directly inside their own domain `Machine<S, E, Cmd>` state types without giving up exhaustive `match` or compile-time safety. Library dependencies stay strictly minimal (`flatline.state` + `verify`, zero host capabilities, WASM-safe), while the two full-stack E2E reference suites live in `patterns/e2e_*_tests.blood` wired through `test_deps` (`flatline.workflow`, `flatline.store.sqlite`, `flatline.runner`, `schedule`, `ratelimit`) and `test_caps`, preserving a strictly acyclic 6-package workspace graph.

**Tech Stack:** Blood `0.0.25`, `flatline.state`, `pkg/verify` (`Model`, `Named`, `Temporal`, `Spec.try_explore`, `Spec.try_campaign`, `Spec.liveness_of`, `Spec.render_statechart`, `@derive(verify.Statechart)`, `verify.breaks`), `std.json`, `std.Tape`, and (in `test_deps` only) `flatline.workflow`, `flatline.store.sqlite`, `flatline.runner`, `pkg/schedule`, `pkg/ratelimit`, `std.tasks` (`Tasks.Deterministic`, `SimClock`, `PoolTasks`, `CancelSource`), `std.r#test.TempDir`.

**Spec:** `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` (Milestone 3 scope: Section 5.5, built on M1 `state/` + `workflow/` and M2 `stores/sqlite/` + `runner/`).

## Global Constraints

- Pinned toolchain: `toolchain: "0.0.25"` in `workspace.blood`.
- `flatline.patterns` (`patterns/`): `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`, `deps: [flatline.state (.Path "../state"), verify (.Blood)]`, `test_deps: [flatline.workflow (.Path "../workflow", caps: [.Clock]), flatline.store.sqlite (.Path "../stores/sqlite", caps: [.Fs, .Clock, .Stdio]), flatline.runner (.Path "../runner", caps: [.Clock, .Scheduler]), schedule (.Blood, caps: [.Clock]), ratelimit (.Blood)]`.
- Package dependency graph remains strictly acyclic across all 6 workspace members (`state` <- `patterns`, `state` <- `workflow`, `workflow` <- `stores/conformance`, `workflow` <- `stores/sqlite`, `workflow` <- `runner`; E2E `test_deps` only flow from `patterns` tests to `workflow`/`stores/sqlite`/`runner`).
- Zero host capabilities in `patterns/saga.blood` and `patterns/pipeline.blood` (`caps: []`); all production types derive `Eq, Hash, Show, std.Json` (avoiding `Copy` on structs/enums exceeding 64 bytes to prevent `large_copy_struct` lint advice; keeping Blood's structural `Clone`).
- No `dyn`, associated types, generic trait methods, capturing stored closures, generic `service` ops, unseeded `Map`/`Set` on external keys, `str.clear()`, or unaudited `std.crypto` / `pkg/tls`.
- Every `pkg/verify` driver call MUST assert its verdict (`.assert_proved()`, `space.is_exhausted()`, `states_len() > 0`, `generated_edges() > 0`, `verify.breaks(..., .{ kind: .Some(...) }).assert_caught()`, `!diagram.contains("NOT A PROOF")`).
- Load both `.agents/skills/blood/SKILL.md` and `.agents/skills/blood-engineering/SKILL.md` (plus `references/verify-and-schedule.md`) before writing `.blood` code; use qualified `move` calls (`MemoryStore.close(move store)`, `SqliteStore.close(move store)`, `std.tasks.CancelSource.close(move src)`, `std.tasks.Task.join(move t)?`, `std.r#test.TempDir.close_quiet(move td)`).
- Respect `AGENTS.md`: keep local changes uncommitted unless explicitly asked by the user; zero warnings and zero dead definitions under `blood --frozen lint` and `blood --frozen lint --dead`.
- Tag every `(seed: u64, mut t: std.Tape)` test `@tag("vm_only")` so `--release --guard=underflow --skip-tag vm_only` runs cleanly across all 6 packages.
- Keep `blood-lint.json` (`{"lexicon": true}`) clean: use `.new(...)` constructors (not `make_*`), `config` (not `cfg`), and avoid namespace-stuttering public names (`SagaTracker`, `RouteDecision`, `BatchTracker` do not stutter `patterns`).

## Review Focus

1. **Duplicate/out-of-order step & compensation protection in `SagaTracker` (Task 1):** Recording a duplicate completed forward step must fail with `SagaError.DuplicateStep`, and acknowledging a wrong or out-of-order compensation step must fail with `SagaError.CompensationStepMismatch` without mutating `completed_steps`, `compensated_steps`, or `active_compensation`.
2. **Escalation preserves exact uncompensated saga state (Task 1 & Task 4):** Calling `escalate_compensation` when a compensation step fails or enters `UnknownOutcome` must transition to `SagaPhase.CompensationEscalated` while preserving `active_compensation == .Some(failed_step)`, all remaining `completed_steps`, and a non-empty `escalation_reason` — never silently skipping a failed compensation or marking `Compensated`.
3. **Basis-point validation, tier exhaustion, and overflow-safe monotonic convergence in `pipeline.blood` (Task 2):** `evaluate_confidence_route` must reject `confidence_bps > 10_000` and `escalate_bps > accept_bps`, advance/complete on `>= accept_bps`, step `tier -> tier + 1` until `max_tier`, then escalate (`>= escalate_bps`) or dead-letter (`< escalate_bps`); `BatchTracker.apply_barrier_report` must reject `u64` count addition overflows (checked against `std.u64.MAX` without trapping!), `total == 0`, stale/diverging revisions, and non-monotonic `succeeded`/`failed` regressions while accepting idempotent identical redeliveries.
4. **Pure zero-capability library isolation vs. full-stack E2E tests (Tasks 1–4):** `patterns/saga.blood` and `patterns/pipeline.blood` must compile under `caps: []` with zero dependency on `flatline.workflow`, `flatline.store.sqlite`, or `flatline.runner`, and pure `saga_tests.blood`/`pipeline_tests.blood` tests must remain zero-cap while `e2e_*_tests.blood` exercise real `Store.Sqlite`, `Runner`, and `PoolTasks` via `test_deps`/`test_caps`.
5. **No silent `pkg/verify` passes & full crash/DLQ convergence end-to-end (Tasks 1–4):** Every `pkg/verify` proof asserts `.assert_proved()` + `is_exhausted()` + state/edge bounds + pinned `FailureKind` mutation gates; Legal Pipeline E2E proves content-hash dedupe, slow OCR heartbeating past 2x lease TTL, fallback tier routing, human escalation with atomic SLA timer cancellation, and partial DLQ replay converging `BatchTracker` to `100% succeeded` on real SQLite disk across reopen; Financial Saga E2E proves business-key dedupe, exact LIFO reverse compensation, `CompensationEscalated`, zero silent retry of `UnknownOutcome` with `reconcile_intent` resume, webhook settlement cancelling a 24h durable timer, and `CronSchedule` periodic reconciliation.

---

### Task 1: `flatline.patterns` package scaffold, `SagaTracker<StepId>`, and `pkg/verify` proofs

**Files:**
- Modify: `workspace.blood` (add `"patterns"` member)
- Create: `patterns/package.blood`
- Create: `patterns/saga.blood`
- Test: `patterns/saga_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.{Machine, Decision, Transition, InvariantViolation, accept, accept_quiet, ignore, reject, run_events, verify_spec, MachineModel}`, `verify.{Model, Named, Temporal, Statechart, Property, Fairness, FailureId, FailureKind, Spec, breaks, assert_all_break}`, `std.json`
- Produces (`namespace flatline.patterns`):
  - `pub enum SagaPhase` (`@derive(Copy, Eq, Hash, Show, std.Json, verify.Statechart)`): `@verify.Statechart(initial: true) Running`, `Compensating`, `@verify.Statechart(terminal: true) Completed`, `@verify.Statechart(terminal: true) Compensated`, `@verify.Statechart(terminal: true) CompensationEscalated`
  - `pub enum SagaError` (`@derive(Eq, Show)`): `InvalidPhase { expected: str, actual: SagaPhase }`, `DuplicateStep`, `CompensationStepMismatch`, `EmptyReason`
  - `pub enum SagaCompensationStep<StepId>` (`@derive(Eq, Show)`): `Compensate(StepId)`, `AllCompensated`
  - `pub struct SagaTracker<StepId>` (`@derive(Eq, Hash, Show, std.Json)`): `pub phase: SagaPhase = .Running`, `pub completed_steps: Vec<StepId> = []`, `pub compensated_steps: Vec<StepId> = []`, `pub active_compensation: Option<StepId> = .None`, `pub failure_reason: str = ""`, `pub escalation_reason: str = ""`
  - `pub fn SagaTracker.new<StepId>() -> SagaTracker<StepId>`
  - `pub fn SagaTracker.record_completed<StepId: Eq>(mut t: SagaTracker<StepId>, move step: StepId) fails { SagaError }`
  - `pub fn SagaTracker.mark_completed<StepId>(mut t: SagaTracker<StepId>) fails { SagaError }`
  - `pub fn SagaTracker.begin_compensation<StepId: std.Clone>(mut t: SagaTracker<StepId>, reason: str) -> SagaCompensationStep<StepId> fails { SagaError }`
  - `pub fn SagaTracker.complete_compensation<StepId: Eq + std.Clone>(mut t: SagaTracker<StepId>, step: StepId) -> SagaCompensationStep<StepId> fails { SagaError }`
  - `pub fn SagaTracker.escalate_compensation<StepId: Eq>(mut t: SagaTracker<StepId>, step: StepId, reason: str) fails { SagaError }`
  - `pub fn SagaTracker.is_terminal<StepId>(t: SagaTracker<StepId>) -> bool`
  - `pub fn SagaTracker.remaining_compensations<StepId>(t: SagaTracker<StepId>) -> u64` (includes `active_compensation` if `.Some` + `completed_steps.len()`)
  - `pub fn SagaTracker.pending_compensation<StepId: std.Clone>(t: SagaTracker<StepId>) -> Option<StepId>`
  - `pub fn SagaTracker.check_invariants<StepId: Eq>(t: SagaTracker<StepId>, mut out: Vec<flatline.state.InvariantViolation>)`

- [ ] **Step 1: Add `"patterns"` to `workspace.blood` and create `patterns/package.blood`**

Add `"patterns"` to `workspace.blood` and create `patterns/package.blood` with `name: "flatline.patterns"`, `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`, `deps: [flatline.state (.Path "../state"), verify (.Blood)]`, and `test_deps: [flatline.workflow (.Path "../workflow", caps: [.Clock]), flatline.store.sqlite (.Path "../stores/sqlite", caps: [.Fs, .Clock, .Stdio]), flatline.runner (.Path "../runner", caps: [.Clock, .Scheduler]), schedule (.Blood, caps: [.Clock]), ratelimit (.Blood)]`. Verify `blood --frozen check` resolves all 6 workspace members with no lockfile drift (all deps are already locked in `package.lock`).

- [ ] **Step 2: Write failing `SagaTracker` unit, property, and `pkg/verify` proof tests in `patterns/saga_tests.blood`**

Write 6 tests (pinning Review Focus #1, #2, #4, #5):
- `test "SagaTracker executes exact LIFO reverse compensation, handles zero-step rollback, and round-trips through JSON"` — covers 0-step `begin_compensation` -> `.AllCompensated` (`phase == .Compensated`), 3-step `Reserve -> Debit -> Journal` rollback yielding exact reverse `[Journal, Debit, Reserve]`, `remaining_compensations()` decrementing `3 -> 2 -> 1 -> 0`, and `std.json.encode`/`decode` round-trip.
- `test "SagaTracker rejects duplicate forward steps, wrong compensation acks, empty escalation reason, and post-terminal mutations"` — pins Review Focus #1 & #2: asserts `DuplicateStep`, `CompensationStepMismatch` (preserving `active_compensation` and `completed_steps` untouched), `EmptyReason` on `escalate_compensation(step, "")`, `InvalidPhase` after `Completed`/`Compensated`/`CompensationEscalated`, and exact preserved state on `CompensationEscalated`.
- `test "embedded SagaMachine passes exhaustive pkg/verify safety, temporal liveness, and Statechart rendering"` — embeds `SagaTracker<TransferStep>` inside a 3-step `Machine` (`TransferMachine`), proves `verify_spec(TransferMachine {}).try_explore(...)` (`assert_proved()`, `is_exhausted()`, `states_len() >= 10`, `generated_edges() > 0`), proves `Spec.liveness_of` under weak fairness (`Running` / `Compensating` leads to terminal `Completed | Compensated | CompensationEscalated`), and renders a verified Mermaid statechart on a phase projection `Machine` via `verify.Spec.render_statechart` (`starts_with("stateDiagram-v2\n")`, `!contains("NOT A PROOF")`).
- `test "SagaTracker mutation gates catch skipped compensation and illegal actions"` — uses `verify.breaks` with pinned `kind: .Some(verify.FailureKind.Custom(...))` on a mutant that clears `completed_steps` / skips a compensation step before marking `Compensated`, plus `Spec.try_campaign` + `verify.breaks(..., .{ kind: .Some(verify.FailureKind.StepNone) })` on a mutant offering an illegal event in `events()`, calling `verify.assert_all_break`.
- `test "SagaTracker.check_invariants detects corrupted snapshots"` — constructs malformed `SagaTracker` structs (e.g., `Compensated` with non-empty `completed_steps`, `Compensating` with `.None` active step, `CompensationEscalated` with empty `escalation_reason`, duplicate step across `completed_steps` and `compensated_steps`) and asserts `check_invariants` reports each named violation.
- `@tag("vm_only") test "SagaTracker preserves all invariants across fuzzed operation sequences" (seed: u64, mut t: std.Tape)` — draws random operation sequences (forward steps, failures, compensation acks, escalations, duplicate/wrong-step probes) and asserts `check_invariants` returns empty `[]` after every accepted or rejected call.

- [ ] **Step 3: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test patterns/saga_tests.blood`
Expected: FAIL (`unbound_name` / missing `patterns/saga.blood`).

- [ ] **Step 4: Implement `patterns/saga.blood`**

Implement `SagaPhase`, `SagaError`, `SagaCompensationStep`, `SagaTracker`, all transition/query methods, and `SagaTracker.check_invariants` cleanly with `caps: []`, validating all preconditions before mutating `t` so failed calls leave `SagaTracker` completely unchanged.

- [ ] **Step 5: Run check, lint, dead-code audit, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint patterns/ && blood --frozen lint --dead && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test patterns/saga_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:50 patterns/saga_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only patterns/saga_tests.blood`
Expected: `ok: check`, `0 warnings`, `0 dead`, all 6 saga tests PASS across native, VM seeds, and release-underflow.

---

### Task 2: `RouteDecision<Stage>`, `ConfidencePolicy`, `BatchTracker`, and `pkg/verify` proofs

**Files:**
- Create: `patterns/pipeline.blood`
- Test: `patterns/pipeline_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.*`, `verify.*`, `std.json`
- Produces (`namespace flatline.patterns`):
  - `pub enum RouteDecision<Stage>` (`@derive(Eq, Hash, Show, std.Json)`): `Advance(Stage)`, `SkipTo(Stage)`, `FallbackTier { stage: Stage, tier: u8 }`, `EscalateHuman { reason: str }`, `DeadLetter { reason: str }`, `Complete`
  - `pub struct ConfidencePolicy` (`@derive(Copy, Eq, Hash, Show, std.Json)`): `pub accept_bps: u16 = 8_500`, `pub escalate_bps: u16 = 5_000`, `pub max_tier: u8 = 2`
  - `pub enum RouteError` (`@derive(Eq, Show)`): `InvalidPolicy { detail: str }`, `InvalidConfidenceBps { bps: u16 }`
  - `pub fn evaluate_confidence_route<Stage: std.Clone>(policy: ConfidencePolicy, current_stage: Stage, next_stage: Option<Stage>, current_tier: u8, confidence_bps: u16) -> RouteDecision<Stage> fails { RouteError }`
  - `pub fn RouteDecision.is_terminal<Stage>(d: RouteDecision<Stage>) -> bool`
  - `pub fn RouteDecision.requires_human<Stage>(d: RouteDecision<Stage>) -> bool`
  - `pub enum BatchPhase` (`@derive(Copy, Eq, Hash, Show, std.Json, verify.Statechart)`): `@verify.Statechart(initial: true) Ingesting`, `WaitingBarrier`, `@verify.Statechart(terminal: true) CompletedWithReport`
  - `pub struct BatchReport` (`@derive(Copy, Eq, Hash, Show, std.Json)`): `pub total: u64`, `pub succeeded: u64 = 0`, `pub failed: u64 = 0`, `pub dead_lettered: u64 = 0`, `pub revision: u64 = 0`
  - `pub enum BatchError` (`@derive(Eq, Show)`): `InvalidTotal`, `InvalidState { detail: str }`, `StaleRevision { current_revision: u64, incoming_revision: u64 }`, `CountMismatch { total: u64, sum: u64 }`, `NonMonotonicConvergence { detail: str }`
  - `pub enum BatchTracker` (`@derive(Eq, Hash, Show, std.Json)`): `Ingesting { expected_total: u64, submitted: u64 = 0 }`, `WaitingBarrier { total: u64 }`, `CompletedWithReport { total: u64, succeeded: u64, failed: u64, dead_lettered: u64, revision: u64 }`
  - `pub fn BatchTracker.new(expected_total: u64) -> BatchTracker fails { BatchError }`
  - `pub fn BatchTracker.phase(b: BatchTracker) -> BatchPhase`
  - `pub fn BatchTracker.record_submitted(mut b: BatchTracker) -> bool fails { BatchError }`
  - `pub fn BatchTracker.begin_waiting(mut b: BatchTracker, total: u64) fails { BatchError }`
  - `pub fn BatchTracker.apply_barrier_report(mut b: BatchTracker, report: BatchReport) -> bool fails { BatchError }`
  - `pub fn BatchTracker.is_fully_converged(b: BatchTracker) -> bool`
  - `pub fn BatchTracker.check_invariants(b: BatchTracker, mut out: Vec<flatline.state.InvariantViolation>)`

- [ ] **Step 1: Write failing `RouteDecision` & `BatchTracker` unit, property, and `pkg/verify` proof tests in `patterns/pipeline_tests.blood`**

Write 6 tests (pinning Review Focus #3, #4, #5):
- `test "evaluate_confidence_route handles accept, fallback tiers, escalation, dead-letter, completion, and invalid inputs"` — verifies exact boundary basis points (`0`, `4_999`, `5_000`, `8_499`, `8_500`, `10_000`), tier progression `0 -> 1 -> 2 -> EscalateHuman` / `DeadLetter`, `next_stage: .None` -> `.Complete`, and `RouteError.InvalidConfidenceBps` (`10_001`) + `RouteError.InvalidPolicy` (`accept_bps: 10_001` and `escalate_bps > accept_bps`), plus `RouteDecision` `std.Json` round-trip.
- `test "BatchTracker ingests, completes on barrier report, converges DLQ replays monotonically, and rejects invalid/stale/overflowing reports"` — verifies `BatchTracker.new(0)` fails `InvalidTotal`, `record_submitted` flips `Ingesting -> WaitingBarrier` on exact final doc, initial `apply_barrier_report` transitions to `CompletedWithReport`, identical revision redelivery returns `Ok(false)` idempotently, DLQ convergence (`dead_lettered: 2 -> 1 -> 0`) advances revision and sets `is_fully_converged() == true`, and rejects `revision == 0`, stale/diverging revision (`StaleRevision`), `total` mismatch, `succeeded + failed + dead_lettered != total`, `std.u64.MAX` overflow counts (no trap!), and regressed `succeeded`/`failed` counts (`NonMonotonicConvergence`), plus `std.Json` round-trip.
- `test "embedded BatchMachine passes exhaustive pkg/verify safety, temporal liveness, and Statechart rendering"` — embeds `BatchTracker` in a 3-doc `BatchMachine` covering submission, initial partial-DLQ barrier completion, idempotent duplicate report, and DLQ replay convergence to `dead_lettered == 0`; asserts `assert_proved()`, `is_exhausted()`, `states_len() >= 6`, `generated_edges() > 0`, temporal `Spec.liveness_of` (`Ingesting` leads to `CompletedWithReport` and `dead_lettered > 0` leads to `dead_lettered == 0` under replay fairness), and `verify.Spec.render_statechart` Mermaid output (`starts_with("stateDiagram-v2\n")`, `!contains("NOT A PROOF")`).
- `test "BatchTracker mutation gates catch count-conservation violation and illegal actions"` — uses `verify.breaks` with pinned `kind: .Some(verify.FailureKind.Custom(...))` on a mutant breaking `succeeded + failed + dead_lettered == total`, plus `Spec.try_campaign` + `FailureKind.StepNone`, asserted via `verify.assert_all_break`.
- `test "BatchTracker.check_invariants detects corrupted snapshots"` — constructs malformed `BatchTracker` variants (`expected_total: 0`, `submitted > expected_total`, `revision: 0` in `CompletedWithReport`, `u64.MAX` overflowing counts) and asserts `check_invariants` reports each violation cleanly without trapping.
- `@tag("vm_only") test "evaluate_confidence_route and BatchTracker uphold invariants across fuzzed inputs" (seed: u64, mut t: std.Tape)` — draws arbitrary basis points, tiers, and convergence transitions, verifying error-or-valid-invariant behavior with zero panics/underflows.

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test patterns/pipeline_tests.blood`
Expected: FAIL (`unbound_name` / missing `patterns/pipeline.blood`).

- [ ] **Step 3: Implement `patterns/pipeline.blood`**

Implement `RouteDecision`, `ConfidencePolicy`, `RouteError`, `evaluate_confidence_route`, `BatchPhase`, `BatchReport`, `BatchError`, `BatchTracker`, and `BatchTracker.check_invariants` cleanly with `caps: []` and explicit checked `u64` addition (`total.saturating_sub(...)` or `a > std.u64.MAX - b` overflow guard — never trapping `+` on external `BatchReport` counts!).

- [ ] **Step 4: Run check, lint, dead-code audit, and tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint patterns/ && blood --frozen lint --dead && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test patterns/pipeline_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:50 patterns/pipeline_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only patterns/pipeline_tests.blood`
Expected: `ok: check`, `0 warnings`, `0 dead`, all 6 pipeline tests PASS across native, VM seeds, and release-underflow.

---

### Task 3: End-to-End Reference Suite #1 — Legal Document Ingestion & Enrichment Pipeline

**Files:**
- Create: `patterns/e2e_legal_pipeline_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.Machine`, `flatline.patterns.{RouteDecision, ConfidencePolicy, evaluate_confidence_route, BatchTracker, BatchReport}`, `flatline.workflow.{Store, MemoryStore, init_workflow, init_workflow_deduped, load_state, apply_event, replay_dead_letter, send_signal, create_batch_barrier, complete_child_workflow, BatchBarrier, ChildOutcome, TimerRecord, TimerKind, RetryPolicy, FailureAction, SIGNAL_ACTIVITY_SUCCEEDED, SIGNAL_ACTIVITY_DEAD_LETTER}`, `flatline.store.sqlite.{SqliteStore, Store.Sqlite}`, `flatline.runner.{ActivityExecutor, WorkflowDriver, ActivityContext, ActivityOutcome, QueueConfig, RunnerConfig, run_until_cancelled}`, `ratelimit.Config`, `std.tasks.{Tasks, SimClock, PoolTasks, CancelSource}`, `std.r#test.TempDir`
- Produces: Two comprehensive E2E reference tests proving the full legal document ingestion workflow from Spec Section 5.5 across both deterministic VM simulation and real-disk SQLite + `PoolTasks`.

- [ ] **Step 1: Implement and verify Legal Document Ingestion Pipeline E2E tests in `patterns/e2e_legal_pipeline_tests.blood`**

Build a realistic reference domain (`LegalDocMachine` + `LegalBatchMachine` embedding `BatchTracker` + multi-queue `ActivityExecutor` & `WorkflowDriver` layers across `"classify"`, `"ocr"`, `"translate"`, `"enrich"` queues) and write 2 tests (pinning Review Focus #4 & #5):
- `@tag("vm_only") test "e2e legal document pipeline runs dedupe, dynamic routing, slow OCR heartbeat, fallback tier, human SLA approval, and partial DLQ batch convergence" (seed: u64, mut _t: std.Tape)` — runs under `Tasks.Deterministic` + `SimClock` + `Store.Memory` + `run_until_cancelled`:
  1. Creates parent batch workflow (`BatchTracker.new(4)`) + `BatchBarrier` (`total: 4`).
  2. Submits 5 document requests where Doc 1b shares Doc 1's `dedupe_key` (`init_workflow_deduped` returns `.Deduplicated` — zero duplicate OCR/AI intents!).
  3. Doc 1 (native English PDF): classified dynamically -> `RouteDecision.SkipTo(.Enrich)` (skips OCR and translation!) -> `Succeeded`.
  4. Doc 2 (scanned Spanish PDF): slow OCR sleeps past `2x lease_ttl_ns` reporting progress checkpoints (`heartbeats >= 4`, `0` reaped!) -> Tier 0 returns low confidence (`7_000` bps) -> `evaluate_confidence_route` emits `FallbackTier { tier: 1 }` -> Tier 1 returns `9_400` bps -> `Translate -> Enrich -> Succeeded`.
  5. Doc 3 (blurry scan): exhausts fallback tiers -> `RouteDecision.EscalateHuman` schedules durable `OneShot` SLA timeout timer; external `send_signal(..., "HumanApproved", ...)` arrives -> workflow transitions to `Enrich -> Succeeded` AND atomically cancels the SLA timer via `cancel_timer_ids` (verified via `cancel_timer(...) == false`!).
  6. Doc 4 (corrupt scan): OCR fails retryably until exhausted -> `DeadLetter` -> reports `ChildOutcome.DeadLettered` to `BatchBarrier`.
  7. Parent `LegalBatchMachine` receives initial `BatchBarrier` completion signal (`revision: 1, total: 4, succeeded: 3, failed: 0, dead_lettered: 1`) and transitions `BatchTracker` to `CompletedWithReport` (`!is_fully_converged()`).
  8. Operator clears upstream OCR fault and calls `replay_dead_letter` on Doc 4 -> runner re-claims & completes Doc 4 -> `complete_child_workflow(..., .Succeeded)` emits converged `BatchBarrier` (`revision: 2, succeeded: 4, dead_lettered: 0`) -> parent `BatchTracker` converges to `is_fully_converged() == true`!
  9. Fires `shutdown.cancel()` and asserts clean drain, zero `signal_errors`, zero `unknown_outcomes`, and `stats.reaped == 0`.
- `test "e2e legal document pipeline persists converged BatchTracker and child audit trails across SQLite close and reopen"` — runs natively under `PoolTasks` + `SystemFs` + `SystemEnv` + `SystemClock` + `SqliteStore.open(td.join("legal_e2e.db")?)` with multi-queue rate limiting (`ratelimit.Config.per_second(100, 2)`), processes a 3-doc batch including 1 DLQ child + `replay_dead_letter` convergence to `3/3 succeeded` (`revision == 2`), shuts down gracefully, closes and reopens `SqliteStore`, and asserts parent `BatchTracker` (`is_fully_converged() == true`) and all 3 child states + audit trails survived restart cleanly.

- [ ] **Step 2: Run check, lint, dead-code audit, and E2E legal pipeline tests to verify GREEN**

Run: `blood --frozen check && blood --frozen lint patterns/ && blood --frozen lint --dead && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test patterns/e2e_legal_pipeline_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:20 patterns/e2e_legal_pipeline_tests.blood && BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only patterns/e2e_legal_pipeline_tests.blood`
Expected: `ok: check`, `0 warnings`, `0 dead`, both tests PASS across native, VM seeds, and release-underflow.

---

### Task 4: End-to-End Reference Suite #2 — Financial Wallet & SaaS Accounting Sync Saga + Milestone 3 Gate

**Files:**
- Create: `patterns/e2e_financial_saga_tests.blood`

**Interfaces:**
- Consumes: `flatline.state.Machine`, `flatline.patterns.{SagaTracker, SagaPhase, SagaCompensationStep}`, `flatline.workflow.{Store, MemoryStore, init_workflow_deduped, load_state, apply_event, begin_activity, reconcile_intent, ReconciliationOutcome, schedule_timer, cancel_timer, send_signal, TimerRecord, TimerKind, CronMissedPolicy, ActivityStatus, SIGNAL_ACTIVITY_SUCCEEDED, SIGNAL_ACTIVITY_FAILED, SIGNAL_ACTIVITY_UNKNOWN_OUTCOME}`, `flatline.store.sqlite.{SqliteStore, Store.Sqlite}`, `flatline.runner.{ActivityExecutor, WorkflowDriver, ActivityContext, ActivityOutcome, QueueConfig, RunnerConfig, run_until_cancelled}`, `std.tasks.{Tasks, SimClock, PoolTasks, CancelSource}`, `std.r#test.TempDir`
- Produces: Three comprehensive E2E reference tests proving the full Financial Wallet & SaaS Accounting Sync Saga from Spec Section 5.5 across both deterministic VM simulation and real-disk SQLite + `PoolTasks`, plus full 6-package Milestone 3 gate verification.

- [ ] **Step 1: Implement and verify Financial Wallet & SaaS Accounting Sync Saga E2E tests in `patterns/e2e_financial_saga_tests.blood`**

Build a realistic reference domain (`TransferSagaMachine` embedding `SagaTracker<TransferStep>` with `TransferStep = ReserveWallet | DebitWallet | PushAccountingJournal` + `LedgerCronMachine` for periodic cron reconciliation + multi-queue `"wallet"` & `"accounting"` `ActivityExecutor` / `WorkflowDriver` layers) and write 3 tests (pinning Review Focus #2, #4, #5):
- `@tag("vm_only") test "e2e financial saga dedupes transfers, runs exact LIFO compensations on SaaS rejection, and escalates failed compensation" (seed: u64, mut _t: std.Tape)` — runs under `Tasks.Deterministic` + `SimClock` + `Store.Memory` + `run_until_cancelled`:
  1. Submits transfer `"tx-1"` with business key `"idem:tx-1"` twice -> second call returns `.Deduplicated` with zero double-debit.
  2. `ReserveWallet` -> `Succeeded`, `DebitWallet` -> `Succeeded`, `PushAccountingJournal` returns `ActivityOutcome.TerminalFailure` (permanent SaaS accounting rejection, routed to `ActivityStatus.Failed`!).
  3. Workflow triggers `saga.begin_compensation(...)` -> runner executes reverse compensations in EXACT LIFO order (`RefundWallet` THEN `ReleaseReservation`, verified via execution log vector AND `saga.compensated_steps == [DebitWallet, ReserveWallet]`) -> `saga.phase == .Compensated`.
  4. Submits transfer `"tx-2"` where `PushAccountingJournal` fails terminally AND `RefundWallet` compensation also returns `TerminalFailure` -> workflow calls `saga.escalate_compensation(DebitWallet, ...)` -> asserts `saga.phase == .CompensationEscalated`, `saga.active_compensation == .Some(DebitWallet)`, `saga.completed_steps == [ReserveWallet]` (never skipped!), and `ReleaseReservation` was NOT falsely run!
- `@tag("vm_only") test "e2e financial saga reconciles UnknownOutcome without silent retry, settles via webhook cancelling 24h SLA timer, and runs CronSchedule reconciliation" (seed: u64, mut _t: std.Tape)` — runs under `Tasks.Deterministic` + `SimClock` + `Store.Memory` + `run_until_cancelled`:
  1. Transfer `"tx-3"` advances through `ReserveWallet` and `DebitWallet`, schedules `PushAccountingJournal`, and simulates a crashed worker by calling `flatline.workflow.Store.claim_intent(...)` directly with a short `lease_ttl_ns` without ever completing it (so `runner`'s reaper transitions it to `UnknownOutcome` once the lease expires).
  2. `runner` reaper marks `PushAccountingJournal` `UnknownOutcome` (`reaped >= 1`), emitting `SIGNAL_ACTIVITY_UNKNOWN_OUTCOME`; verifies `PushAccountingJournal` is NEVER auto-retried (`attempt == 1`, handler execution count for `tx-3` journal remains `0`!).
  3. External caller invokes `reconcile_intent(..., .ConfirmedSucceeded { output_json: r#"{"journal_id":"j-99"}"# })` -> signal pump delivers reconciled outbox signal -> workflow records `PushAccountingJournal` completed, transitions to `AwaitingSettlement`, and schedules a 24h durable `OneShot` SLA timer.
  4. Settlement webhook arrives via `send_signal(..., "SettlementConfirmed", ...)` -> workflow advances to `saga.phase == .Completed` AND atomically cancels the 24h SLA timer via `cancel_timer_ids` (verified via `cancel_timer(...) == false`!).
  5. Simultaneously runs a `Cron` reconciliation workflow (`"0 * * * *"`, `CronMissedPolicy.SkipToNext`) across virtual time, verifying periodic ledger reconciliation ticks advance `cron_runs >= 2` cleanly.
- `test "e2e financial saga persists LIFO Compensated SagaTracker and audit log across SQLite close and reopen"` — runs natively under `PoolTasks` + `SystemFs` + `SystemEnv` + `SystemClock` + `SqliteStore.open(td.join("finance_e2e.db")?)`, executes a transfer through `ReserveWallet -> DebitWallet -> PushAccountingJournal (TerminalFailure) -> RefundWallet -> ReleaseReservation`, drains gracefully, closes and reopens `SqliteStore`, and verifies persisted `TransferState` (`saga.phase == .Compensated`, `saga.compensated_steps == [DebitWallet, ReserveWallet]`, `saga.check_invariants` empty) and full contiguous audit trail survived restart.

- [ ] **Step 2: Run full Milestone 3 verification gate across all 6 packages**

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
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tsan --skip-tag vm_only runner/runner_tests.blood
```
Expected: `ok: check`, `0 warnings`, `0 dead`, 100% PASS across all 6 packages (`flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.store.conformance`, `flatline.store.sqlite`, `flatline.runner`) with zero failures and zero refusals.

---

## Self-Review Check

- **Spec coverage:** Covers every Milestone 3 requirement in `docs/superpowers/specs/2026-12-29-flatline-platform-design.md` Section 5.5: pure `caps: []` `flatline.patterns` (`SagaPhase`, `SagaTracker<StepId>`, `RouteDecision<Stage>`, `ConfidencePolicy`, `BatchTracker`) with exhaustive `pkg/verify` safety, liveness, `@derive(verify.Statechart)`, and `verify.breaks` mutation gates, plus both full-stack E2E reference suites (Legal Document Ingestion Pipeline and Financial Wallet & SaaS Accounting Sync Saga) verified under deterministic VM concurrency and real-disk SQLite + `PoolTasks`.
- **Step scan:** Every task step specifies exact files, signatures, behavioral contracts, test assertions, and verification commands without pasting implementation transcripts or vague TBDs.
- **Type consistency:** `SagaPhase`, `SagaError`, `SagaCompensationStep`, `SagaTracker`, `RouteDecision`, `ConfidencePolicy`, `RouteError`, `evaluate_confidence_route`, `BatchPhase`, `BatchReport`, `BatchError`, and `BatchTracker` signatures match identically between Tasks 1–2 and Tasks 3–4.
- **Review Focus:** All 5 failure modes are explicitly pinned by unit, `pkg/verify`, `std.Tape`, and full-stack E2E tests across Tasks 1–4.
- **Proportion:** Concise spec-anchored plan; zero pasted function bodies.
