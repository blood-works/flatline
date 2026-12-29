# Flatline — Milestone 1 Design

**Date:** 2026-12-28
**Status:** Superseded by `docs/superpowers/specs/2026-12-29-flatline-platform-design.md`
**Toolchain:** Blood `0.0.25`

## 1. Intent & Why

Flatline is a native Blood (`0.0.25`) state machine and durable workflow library built for crash-sensitive pipelines (such as document evidence processing with paid external AI calls). When a worker crashes between sending an external request and recording the response, the workflow must recover cleanly with full audit history and **never silently double-execute uncertain external work**.

Rather than porting Rust proc-macro machinery (Statig) or rebuilding a JS/TS effect runtime (Effect TS), Flatline leans directly into Blood's standard library and first-party packages:
- Typed enums + exhaustive `match` (with nested enums for sub-states)
- `pkg/verify` (`verify.Model`, `verify.Named`, `Spec.explore`, `Spec.liveness`, `verify.breaks`, `@derive(verify.Statechart)`)
- `pkg/schedule` (`Schedule`, `Driver`, `Step`, `Jitter`, `RetryBudget`)
- `std.json` (`@derive(std.Json)`, `encode`, `decode`)
- `linear` types (`linear struct DispatchTicket`)
- Scoped `service` / `layer` dependency injection (`needs` / `provide`) and `std.sync.{Shared, Mutex}`
- Deterministic testing (`std.sys.Clock.Test`, `std.tasks.Tasks.Deterministic`, `std.tasks.SimClock`)

## 2. Goals, Non-Goals & Anti-Goals

### Goals (Milestone 1)
- **`flatline.state` (`state/`, `caps: []`):** Pure, deterministic `Machine<S, E, Cmd>` contract with explicit `Transition<S, Cmd>` outcomes (`Accepted`, `Ignored`, `Rejected`), pure trace execution, and a one-line adapter into `pkg/verify` (`verify_spec`) so any machine gets exhaustive state-space checking, liveness, mutation gates, and `@derive(verify.Statechart)` Mermaid diagrams.
- **`flatline.workflow` (`workflow/`, `caps: [.Clock]`):** Durable workflow execution built over a non-generic `Store` `service`:
  - Versioned `SnapshotEnvelope` + `AuditEntry` JSON persistence with explicit schema upcasting.
  - Atomic intent-before-dispatch persistence with injective deterministic idempotency keys.
  - `linear struct DispatchTicket` forcing every code path to resolve an in-flight activity as completed, failed/retried, or `UnknownOutcome`.
  - Lease expiry recovery that transitions stalled `InFlight` intents to `UnknownOutcome` (never back to `Pending`), plus explicit audited reconciliation (`reconcile_intent`).
  - Retry backoff, jitter, and retry-budget enforcement delegating directly to `pkg/schedule`.
  - In-memory `Store.Memory` layer with fault injection (`fail_next`) and deterministic VM fiber tests covering crashes, lease expiry, retries, and concurrent worker races.

### Non-Goals (Milestone 1)
- Orthogonal parallel statechart regions and shallow/deep history (defer until real pipelines outgrow nested Blood enums and fan-out activities).
- In-memory Erlang-style actor mailboxes per document.
- Bounded worker-pool daemon (`runner`) and external DB adapters (`pkg/bsqlite`, `pkg/pg`, SurrealDB/Claret) — Milestone 2.
- Outbound HTTPS AI API clients (Blood `0.0.25` TLS/crypto are unaudited).

### Anti-Goals
- Silently retrying `UnknownOutcome` activities.
- Reimplementing backoff math, retry budgets, JSON codecs, or model checkers that Blood already ships.
- Fighting Blood `0.0.25` constraints (no user proc-macros, no `dyn` trait objects, no associated types, no generic trait methods, no capturing stored closures).

## 3. Constraints

- **Blood `0.0.25`:** Workspace pinned to `toolchain: "0.0.25"`.
- **Capabilities:**
  - `flatline.state`: `caps: []`, depends only on first-party `verify` (`source: .Blood`, `caps: []`). Pure, WASM-safe.
  - `flatline.workflow`: `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`, depends on `flatline.state` (`.Path`) and first-party `schedule` (`source: .Blood`, `caps: [.Clock]`), with `test_deps: [verify]`.
- **No generic service operations:** `flatline.workflow.Store` operates on JSON-encoded string payloads inside typed envelopes (`SnapshotEnvelope`, `ActivityIntent`, `AuditEntry`), enabling non-generic `service`/`layer` dispatch and pre-decode schema upcasting.
- **No unaudited crypto:** Idempotency keys use a deterministic, length-prefixed injective string format — no `std.crypto` dependency.
- **Linear type rules:** `DispatchTicket` is `linear`, sealed to `flatline.workflow`, never appears in `fails { E }`, and provides a `priv` crash-simulation helper accessible only to sibling tests in package `flatline.workflow`.
- **No silent error drops:** Diagnostics remain typed and structured (`WorkflowError`, `StoreError`, `EnvelopeError`).

## 4. Approaches Considered

1. **Macro-less Statig port + XState closure tables + Effect replay VM:** Rejected. Blood `0.0.25` lacks proc-macros, associated types, `dyn` trait objects, and capturing stored closures; `needs`/`provide` are scoped services, not serializable continuations.
2. **Nested workspace inside the Claret repo (`projects/blood-state/`):** Rejected in favour of a standalone repository (`flatline`) so Git history, `v0.1.0` package tags, and capabilities stay cleanly decoupled from Claret / SurrealDB.
3. **Standalone repo (`flatline`) with pure `flatline.state` + durable `flatline.workflow` leaning into `pkg/verify` and `pkg/schedule` (Chosen):** Uses Blood's real superpowers (`enum` exhaustiveness, `pkg/verify`, `@derive(verify.Statechart)`, `pkg/schedule`, `linear` types, `service`/`layer`, and `Tasks.Deterministic` VM testing) with minimal framework ceremony.

## 5. Package Design

### 5.1 `flatline.state` (`state/`)

- `Decision<S, Cmd> { pub next: S, pub commands: Vec<Cmd> }`
- `Transition<S, Cmd>`:
  - `Accepted(Decision<S, Cmd>)`
  - `Ignored { state: S, reason: str = "" }`
  - `Rejected { state: S, reason: str }`
- `InvariantViolation { pub name: str, pub detail: str = "" }`
- `trait Machine<S, E, Cmd>`:
  - `fn initial(m: Self) -> S from {};`
  - `fn step(m: Self, s: S, e: E) -> Transition<S, Cmd> from {};`
  - `fn events(m: Self, s: S, mut out: Vec<E>);`
  - `fn event_name(m: Self, e: E) -> str;`
  - `fn check_invariants(_m: Self, _s: S, mut _out: Vec<InvariantViolation>) {}`
- Pure trace runner: `run_events<M: Machine<S, E, Cmd>, S: std.Clone, E, Cmd>(m: M, start: S, events: [E]) -> RunTrace<S, Cmd>`
- `pkg/verify` bridge (`state/verify_bridge.blood`):
  - `MachineModel<M, Cmd> { pub machine: M }` implementing `verify.Model<S, E>` and `verify.Named<E>`.
  - Mapping: `Accepted(d) -> .Some(d.next)`, `Ignored { state, .. } -> .Some(state)`, `Rejected { .. } -> .None`.
  - `verify_spec<M: Machine<S, E, Cmd>, S, E, Cmd>(move m: M) -> verify.Spec<MachineModel<M, Cmd>, S, E, verify.Exact<MachineModel<M, Cmd>, S>>`.

### 5.2 `flatline.workflow` (`workflow/`)

- **Envelopes (`envelope.blood`):**
  - `SnapshotEnvelope { workflow_id, schema_version, revision, state_json, updated_at_ns }` (`@derive(Eq, Show, std.Json)`).
  - `AuditKind` & `AuditEntry` (`@derive(Eq, Show, std.Json)`).
  - `encode_snapshot`, `decode_snapshot`, `decode_snapshot_with_upcast` (`schema_version > target` fails `UnsupportedVersion`; `schema_version < target` invokes inline `upcast: (u32, str) -> str fails { EnvelopeError }`).
- **Intents & linear tickets (`intent.blood`):**
  - `ActivityStatus`: `Pending`, `InFlight`, `Succeeded`, `Failed`, `UnknownOutcome`.
  - `ActivityIntent` (`@derive(Eq, Show, std.Json)`).
  - `make_idempotency_key(workflow_id, revision, cmd_index, activity_name) -> str fails { KeyError }` using injective length-prefixed encoding (`"${workflow_id.len()}:$workflow_id/$revision/$cmd_index/${activity_name.len()}:$activity_name"`), rejecting empty `workflow_id` or `activity_name`.
  - `linear struct DispatchTicket` with public read accessors; consumed publicly only via `complete_activity`, `fail_activity`, `fail_activity_with_budget`, or `mark_unknown_outcome` (plus `priv fn drop_ticket_for_crash_sim` for same-package crash tests).
  - `ReconciliationOutcome`: `ConfirmedSucceeded { output_json: str }`, `ConfirmedNotExecuted`, `ConfirmedFailed { detail: str }`.
- **Retries (`retry.blood`):**
  - `RetryPolicy` wrapping `schedule.Schedule` (`from_schedule`, `exponential_capped`).
  - `RetryDecision`: `RetryAt { delay_ns, next_at_ns, next_attempt }` or `Exhausted { reason: ExhaustedReason }`.
  - Evaluates deterministically via `schedule.Driver.new_at` + `Driver.step`, with optional `schedule.RetryBudget` gating.
- **Storage service (`store.blood`):**
  - `pub shareable service Store` with optimistic concurrency (`expected_revision`), idempotent intent insertion, `claim_intent` (checks `Pending` and `next_attempt_at_ns <= now_ns`, requires `lease_ttl_ns > 0`), fenced `update_intent` (checks `expected_attempt` and `InFlight`), `reconcile_intent_record` (checks `UnknownOutcome`), `recover_expired` (`InFlight` with `lease_expires_at_ns <= now_ns` -> `UnknownOutcome`), `append_audit`, and `audit_log`.
  - `MemoryStore` (`Shared<Mutex<MemoryState>>`) + `pub layer Store.Memory(handle: Shared<Mutex<MemoryState>>): Store`, with `fail_next(op: str)` fault injection.
- **Engine (`engine.blood`):**
  - `init_workflow`, `load_state`, `apply_event` (`Accepted` atomically advances revision and persists intents; `Ignored`/`Rejected` append audit without changing snapshot or revision), `begin_activity -> DispatchTicket`, `complete_activity`, `fail_activity`, `fail_activity_with_budget`, `mark_unknown_outcome`, `recover_expired_intents`, `reconcile_intent`.

## 6. Left to the Builder

- Internal map/vector indexing inside `MemoryState` (using `std.Map` for deterministic pure tests and cloning only where required by ownership).
- Exact reference Document Evidence Pipeline state/event/command variants in tests, provided they cover queued -> reading -> review -> completed/cancelled plus uncertain reconciliation and `@derive(verify.Statechart)`.
- Concise diagnostic detail strings inside `StoreError` / `EnvelopeError` / `WorkflowError`.
