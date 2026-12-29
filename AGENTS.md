# Flatline

Native Blood state machine and crash-resilient durable workflow library, built idiomatically on Blood's standard library and first-party packages.

## Agent tooling, skills, and version targets

- **Skills (`.agents/skills/`):** Shared across OpenCode, Codex, and Gemini CLI:
  - `blood`: Official Blood `0.0.25` toolchain skill (`SKILL.md`, `references/`, `std.sig`, `pkg.sig`). Load before editing `.blood` files or package manifests.
  - `blood-engineering`: Verified Blood `0.0.25` companion playbook covering `pkg/verify`, `pkg/schedule`, `linear` + `service`/`layer` patterns, VM-vs-native concurrency rules, testing/fuzzing/lint gotchas, and PR review traps. Load alongside `blood` for implementation and review work.
- **Lint config:** `blood-lint.json` (`{"lexicon": true}`) enforces Blood's public API naming lexicon across workspace packages.
- **Agent configs:** `.opencode/opencode.jsonc`, `.opencode/opencode-swarm.json`, `.gemini/settings.json`, `GEMINI.md`, and `.geminiignore`.
- **Pinned version:** **Blood 0.0.25** (`workspace.blood`, Clang 16+).
- **Ecosystem first:** Lean directly into Blood's standard library (`std.json`, `std.sync`, `std.sys.Clock`, `std.tasks`, `std.time`, `linear` types, `service`/`layer`) and first-party packages (`pkg/verify` including `verify.Model` and `@derive(verify.Statechart)`, `pkg/schedule` including `Schedule`, `Driver`, and `RetryBudget`, `pkg/bsqlite`, and `pkg/ratelimit`). Do not reimplement primitives that `std` or `pkg/*` already provide.

## Workspace layout

- `state/` (package `flatline.state`, `caps: []`): Pure, deterministic state transition contract (`Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`) plus a first-class `pkg/verify` model-checking and `@derive(verify.Statechart)` bridge. Zero host capabilities, zero database/network/async dependencies, WASM-friendly.
- `workflow/` (package `flatline.workflow`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Durable multi-worker execution kernel with versioned JSON snapshot/audit envelopes (`std.json`), injective intent-before-dispatch keys, `linear struct DispatchTicket`, monotonic `attempt` fencing vs. resettable `retry_attempt`, explicit `UnknownOutcome` reconciliation & `DeadLetter` replay, durable timers/cron (`schedule.CronSchedule`), leased signals with atomic outbox & OCC `commit_noop_transition`, converging `BatchBarrier`s, retry policies over `pkg/schedule`, and a non-generic 29-op `Store` `service` with a `std.BTreeMap`-backed fault-injectable `Store.Memory` layer.
- `stores/conformance/` (package `flatline.store.conformance`, `caps: [.Clock]`): Reusable formal verification harness (`IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for `Store.Sqlite`, M4 `Store.Postgres`, and external `Store.Surreal`).
- `stores/sqlite/` (package `flatline.store.sqlite`, `caps: [.Fs, .Clock, .Stdio]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler]`): Zero-ops durable 29-op `Store.Sqlite` adapter on `pkg/bsqlite` with verified WAL mode + `synchronous = FULL`, `transaction_immediate` atomicity, XOR-biased order-preserving `u64 <-> i64` SQLite integer codec, full `flatline.store.conformance` verification (memory & disk), and close/reopen durability tests.
- `runner/` (package `flatline.runner`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`): Bounded multi-queue worker runtime over `std.tasks`, `pkg/ratelimit`, and `pkg/schedule` with `ActivityExecutor`/`WorkflowDriver` `shareable service` hooks, linear `ActivityContext`, background lease heartbeating with lease-loss cancellation and `max_execution_ns` capping, pre-claim rate limiting with idle/paused token refund, `RetryBudget` support, reaper/timer/signal maintenance loops with per-signal isolation, and graceful mid-flight drain in `run_until_cancelled`.
- `patterns/` (package `flatline.patterns`, `caps: []`, `test_caps: [.Fs, .Env, .Clock, .Scheduler, .Stdio]`): Pure, JSON-serializable, `pkg/verify`-embeddable workflow patterns — LIFO `SagaTracker<StepId>`, confidence-routed `RouteDecision<Stage>` + `ConfidencePolicy` (`evaluate_confidence_route`), and converging `BatchTracker` — with exhaustive `pkg/verify` safety, liveness, mutation-gate, and `@derive(verify.Statechart)` proofs plus end-to-end Legal Document Ingestion Pipeline and Financial Saga (`Store.Sqlite` + `flatline.runner`) reference suites.
- `docs/superpowers/specs/` and `docs/superpowers/plans/`: Design specs and implementation plans.

## Commands

Run from the repository root:

```sh
# Standard finish gate
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test

# VM fuzzing & release underflow guard
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only
```

*(Optional local speedup on `0.0.25`: `BLOOD_DAEMON=1` keeps a resident compiler daemon warm for repeated `check`/`build` loops — keep it opt-in in your shell since `0.0.26` removes `blood daemon`.)*

## Safety and repo invariants

- **Never silently retry `UnknownOutcome`:** Crashed or lease-expired `InFlight` activities must transition to `UnknownOutcome` and require explicit reconciliation (`reconcile_intent`), never automatic re-dispatch.
- **Linear ticket accountability:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`; public callers must consume it via `complete_activity`, `fail_activity*`, or `mark_unknown_outcome`.
- **Fencing & optimistic concurrency:** Commits require matching `expected_revision`; intent updates require matching `expected_attempt` so stale workers cannot overwrite newer state.
- **Pre-alpha caution:** Blood `0.0.25` is early pre-alpha and its crypto/TLS packages are unaudited; keep production external API workloads on established runtimes until Blood matures.
- Keep `.swarm/` and `.swarm-worktrees/` untracked, and keep local changes uncommitted unless asked.
