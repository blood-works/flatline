# Core Packages Guide

Scope: Blood `0.0.28` libraries under `packages/` (`version: "0.1.1"`). Read [root AGENTS.md](../AGENTS.md) first; load [`blood`](../.agents/skills/blood/SKILL.md) and [`blood-engineering`](../.agents/skills/blood-engineering/SKILL.md) before editing `.blood` or `package.blood`. See also [stores/AGENTS.md](stores/AGENTS.md) and [sim-core/AGENTS.md](sim-core/AGENTS.md).

## Library packages

- `state/` (`caps: []`): Pure `Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`, `pkg/verify` (`MachineModel`, `verify_spec`, `@derive(verify.Statechart)`), `@budget(max_heap_allocs: 0)`. Zero host/DB/net/crypto/TLS; WASM-friendly.
- `workflow/` (`caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Durable kernel — versioned `std.json` envelopes, injective intent keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), `linear DispatchTicket`, monotonic `attempt` vs. `retry_attempt`, `UnknownOutcome` reconciliation, `DeadLetter` replay, timers/`CronSchedule`, leased signals + outbox + OCC `commit_noop_transition`, `BatchBarrier`, `pkg/schedule`, `Filter`, 34-op `Store` + `Store.Memory`.
- `runner/` (`caps: [.Clock, .Scheduler]`): Bounded multi-queue runtime (`Config`, `QueueConfig`, `Stats`) over `std.tasks`, `pkg/ratelimit`, `pkg/schedule`; `ActivityExecutor`/`WorkflowDriver`, linear `ActivityContext`, heartbeats + `max_execution_ns`, rate-limit refund, `RetryBudget`, reaper/timer/signal loops, `run_until_cancelled`.
- `patterns/` (`caps: []`): Pure `SagaTracker`, `RouteDecision`/`ConfidencePolicy`, `BatchTracker` (`apply_barrier_report`) with `pkg/verify` proofs, `@budget(max_heap_allocs: 0)`, Legal Pipeline & Financial Saga E2E suites. Generated `*_cases_tests.blood` belong to [apps/web/AGENTS.md](../apps/web/AGENTS.md).
- `telemetry/` (`caps: [.Clock, .Env, .Random]`): `Store.Instrumented`, `Config`, `Recorder` (`export_prometheus`, `span_processor`) on `std.Log`, `pkg/metrics`, `pkg/otel` (`SpanStatus`). Zero `http`/`tls`/`.Net`/`.Process`/`.Scheduler`.
- `admin/` (`caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock]`): `@derive(http.Api)` `Api`/`Api.Live`, `StatechartRegistry` on `pkg/http` (workflows, audit, Mermaid, barriers, DLQ/unknown, reconcile, replay, queue pause/resume). *(Pre-alpha: `pkg/http`.)*

## Blood `0.0.28` visibility & layout rules

- **Private helpers:** `priv fn Type.method` is file-scoped; use free `priv fn helper` called unqualified by short name in the same package + exact `namespace`.
- **Single declaration:** Each package declares `p.helper` once regardless of visibility; mark local helpers `priv` (never bare). `priv` struct fields confine writes/`mut` borrows to the declaring package + home namespace.
- **Tests & depth:** Put tests in `*_tests.blood` (singular `*_test.blood` compiles into libraries; `pub fn` in `*_tests.blood` is excluded). Keep depth `≤ 2`.

## Staged testing for core engine changes

Requirements are cumulative; use the smallest relevant selection while editing and batch related P0 fixes.

| When | Required verification |
| --- | --- |
| Editing | Reproduce failure, focused regression, frozen-check changed file. |
| Engine fix | Symbol-selected tests + affected invariants (incl. outside static call graph). |
| Storage | File-backed SQLite & live PG16 (disposable DBs), incl. shared rules; check state/audit/outbox. |
| Close P0 | Core suite below (both DBs) + affected historical journal tests. |
| Pre-merge | Full workspace suite & CI checks on integrated revision. |
| Release | All [CI checks](../.github/workflows/ci.yml): native/VM, guards, crash sim, [journal upgrades](../docs/core-reliability.md) (SQLite & PG16). |

```sh
(
  set -eu
  export BLOOD_NO_VERDICT_CACHE=1
  export FLATLINE_PG_URL="${FLATLINE_PG_URL:?Set a disposable PostgreSQL 16 test URL}"
  blood --frozen test --skip-tag pg packages/state packages/workflow packages/runner packages/stores
  blood --frozen test --tag pg packages/stores/pg
)
```

One owner runs each wider suite on an isolated snapshot, recording snapshot, toolchain, selection, and uncached results. Failed, timed-out, refused, empty, or incomplete runs block that stage.

## Release compatibility

See [docs/direction.md](../docs/direction.md) and [docs/core-reliability.md](../docs/core-reliability.md). Report Flatline + Blood together (`0.1.1`/`0.0.28`): `0.x` may change; target `1.0.0` together once Blood is stable and Flatline certifies frozen checks, lint, native/VM, guards, SQLite/PG16, sim, WASM, portal, API docs, and journal upgrades (`UnknownOutcome` parked). On Blood releases, verify checksum and update all pins/skill/CI/Docker/CLI/catalogue/portal together. Checks do not authorise tag/publish/deploy.
