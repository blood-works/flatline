# Core Packages Guide

Scope: Blood `0.0.28` libs (`v0.1.1`). Read [AGENTS.md](../AGENTS.md) and load [`blood`](../.agents/skills/blood/SKILL.md) + [`blood-engineering`](../.agents/skills/blood-engineering/SKILL.md). Also: [stores/AGENTS.md](stores/AGENTS.md), [sim-core/AGENTS.md](sim-core/AGENTS.md).

## Library packages

- `state/` (`caps: []`): `Machine`, `Decision`, `Transition`, `InvariantViolation`, `run_events`, `pkg/verify` (`MachineModel`, `verify_spec`, `@derive(verify.Statechart)`), `@budget(max_heap_allocs: 0)`. Zero host/DB/net/crypto/TLS; WASM-safe.
- `workflow/` (`caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): `std.json` envelopes, injective keys (`new_idempotency_key`, `new_intent_signal_id`, `new_intent_outbox_signal`, `new_timer_signal_id`, `new_barrier_signal_id`), `linear DispatchTicket`, `attempt`/`retry_attempt`, `UnknownOutcome`, `DeadLetter`, timers/`CronSchedule`, leased signals + outbox + `commit_noop_transition`, `BatchBarrier`, `pkg/schedule`, `Filter`, 34-op `Store`/`Store.Memory`.
- `runner/` (`caps: [.Clock, .Scheduler]`): `Config`, `QueueConfig`, `Stats` on `std.tasks`/`pkg/ratelimit`/`pkg/schedule`; `ActivityExecutor`/`WorkflowDriver`, `ActivityContext`, heartbeats + `max_execution_ns`, refund, `RetryBudget`, maintenance loops, `run_until_cancelled`.
- `patterns/` (`caps: []`): `SagaTracker`, `RouteDecision`/`ConfidencePolicy`, `BatchTracker` (`apply_barrier_report`), `pkg/verify` proofs, `@budget(max_heap_allocs: 0)`, Legal/Financial E2E. Generated `*_cases_tests.blood`: [apps/web/AGENTS.md](../apps/web/AGENTS.md).
- `telemetry/` (`caps: [.Clock, .Env, .Random]`): `Store.Instrumented`, `Config`, `Recorder` (`export_prometheus`, `span_processor`), `std.Log`, `pkg/metrics`, `pkg/otel` (`SpanStatus`). No `http`/`tls`/`.Net`/`.Process`/`.Scheduler`.
- `admin/` (`caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, `test_caps: [.Clock]`): `@derive(http.Api)` `Api`/`Api.Live`, `StatechartRegistry` on `pkg/http` (audit, Mermaid, barriers, DLQ/unknown, reconcile, replay, queue pause/resume). *(Pre-alpha: `pkg/http`.)*

## Blood `0.0.28` visibility & layout

- `priv fn Type.method` is file-scoped; use free `priv fn helper` (unqualified) in the same package + `namespace`.
- One `p.helper` decl per package; mark local helpers `priv`. `priv` fields confine writes/`mut` borrows to the declaring package + home namespace.
- Tests go in `*_tests.blood` (`*_test.blood` compiles into libs; `pub fn` in `*_tests.blood` is excluded). Depth `≤ 2`.

## Staged testing for core engine changes

Cumulative; use the smallest selection while editing and batch P0 fixes.

| When | Required verification |
| --- | --- |
| Editing | Repro failure, focused regression, frozen-check changed file. |
| Engine fix | Symbol-selected tests + affected invariants (incl. outside call graph). |
| Storage | Disposable file-backed SQLite & live PG16 (incl. shared rules); state/audit/outbox. |
| Close P0 | Core suite below (both DBs) + affected historical journal tests. |
| Pre-merge | Full workspace suite & CI checks on integrated revision. |
| Release | All [CI checks](../.github/workflows/ci.yml): native/VM, guards, crash sim, [journal upgrades](../docs/core-reliability.md) (SQLite/PG16). |

```sh
(
  set -eu
  export BLOOD_NO_VERDICT_CACHE=1
  export FLATLINE_PG_URL="${FLATLINE_PG_URL:?Set a disposable PostgreSQL 16 test URL}"
  blood --frozen test --skip-tag pg packages/state packages/workflow packages/runner packages/stores
  blood --frozen test --tag pg packages/stores/pg
)
```

One owner per wider run on an isolated snapshot; log snapshot, toolchain, selection, and uncached verdicts. Any failure, timeout, refusal, empty, or incomplete run blocks that stage.

## Release compatibility

See [docs/direction.md](../docs/direction.md) and [docs/core-reliability.md](../docs/core-reliability.md). Report `0.1.1`/`0.0.28` together (`0.x` may change); target `1.0.0` together once Blood is stable and checks pass (native/VM, guards, SQLite/PG16, sim, WASM, portal, API docs, journal upgrades with `UnknownOutcome` parked).

- On Blood releases, verify the official tag and archive checksum, test the candidate separately, bump all pins/locks/skill/CI/Docker/CLI/catalogue/portal together, and keep the last tested pair in use until it passes; checks do not authorise tag/publish/deploy.
- Retain actual versions on historical measurements.
- Plan compatibility releases around SemVer prerelease ordering: `0.0.28-flatline.1`/`.2` sort below `0.0.28` and `0.1.1`; preserve the existing version until a numbering change is agreed.
