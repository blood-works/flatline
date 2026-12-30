# Flatline `v0.1.0` Release Readiness Design

**Date:** 2026-12-30
**Status:** Approved
**Toolchain:** Blood `0.0.25`

## Intent & Why

Milestones 1–4 of the Flatline platform design (`2026-12-29-flatline-platform-design.md`) are shipped and green on CI across all 10 workspace packages. Before tagging `v0.1.0`, four finishing steps make the public API clean, runnable out-of-the-box, measurably fast, and release-ready:

1. **Pre-`v0.1.0` API Lexicon Polish:** Resolve all 11 remaining `blood --frozen lint` `advice` diagnostics (`RunnerConfig`/`RunnerStats` → `Config`/`Stats`, `SqliteStore`/`PgStore` → `Store`, `WorkflowFilter` → `Filter`, `make_*` → `new_*`, `send_signal` 4-`str` parameters → `SignalRequest` struct) so the entire workspace achieves `ok: 0 lint findings` prior to locking the `v0.1.0` public API.
2. **Runnable End-to-End Example Service (`examples/demo/`):** Provide a standalone server binary (`flatline.example.demo`) wiring `Store.Sqlite`/`Store.Postgres`, `Store.Instrumented` (Prometheus + OTel), `flatline.runner`, and `flatline.admin` (`@http.mount(path: "/admin")`) alongside `/health`, `/metrics`, and `POST /orders` so operators and contributors can run a full workflow service and inspect/reconcile it live via HTTP or `flatline.cli` / TUI.
3. **Benchmarks & Allocation Profiling (`bench/` + `@budget`):** Add `blood bench` microbenchmarks in a dedicated `bench/` package (honoring Blood `0.0.25`'s requirement that `pub fn bench_*` declare zero `needs`/`fails`), a `blood profile --alloc --heap-live` workload entry point exercising `Store.Memory`, `Store.Sqlite`, `Store.Instrumented`, and `flatline.runner`, and `@budget(max_heap_allocs: 0)` regression guards on pure zero-allocation hot paths.
4. **`v0.1.0` Release Prep:** Add `version: "0.1.0"` across all workspace `package.blood` manifests, author `CHANGELOG.md`, extend CI to build `examples/demo` and smoke-run `blood bench`, and update `AGENTS.md` and `README.md` to the finalized `v0.1.0` API names.

## Goals, Non-Goals & Constraints

- **Goals:** `0` lint findings workspace-wide (`blood-lint.json` unchanged), `0` dead code, clean core package isolation (`state`, `workflow`, `patterns`, `runner` remain free of crypto/TLS/HTTP/TUI deps), compiler-verified `Store` struct + `Store.Sqlite`/`Store.Postgres` layer coexistence, runnable example binary, reproducible benchmarks/profiles, and complete `v0.1.0` metadata/docs.
- **Non-Goals:** Adding new `Store` service operations, external `Store.Surreal` integration (lives with Claret), or publishing external git tags/GitHub Releases without final confirmation at branch handoff.
- **Constraints:** Blood `0.0.25` pinned (`workspace.blood`); all `@tag("pg")` tests fail fast if `FLATLINE_PG_URL` is unset/empty; `bench_*` functions live in `bench/` rather than polluting library APIs.

## Approaches Considered

1. **Sequential single release-readiness pass (Lexicon → Example → Bench/Profile → `v0.1.0` Prep) [Chosen]:** Renaming the 11 APIs first guarantees the new example service, benchmarks, and `CHANGELOG.md` are written directly against final `v0.1.0` names with zero rework, and isolating `bench/` keeps all 10 library packages clean.
2. **Add example & benchmarks first, rename APIs last:** Rejected — creates avoidable churn across newly added files and docs.
3. **Place `pub fn bench_*` inside library packages:** Rejected — pollutes library public APIs and conflicts with `blood lint --dead` cleanliness.

## Left to the Builder

- Exact sample order-fulfillment domain fields and CLI flags inside `examples/demo/`.
- Exact iteration workloads inside `bench/benches.blood` and `bench/profile_main.blood` (provided all 8 benchmarks run cleanly under `blood --frozen bench` and `profile_main` passes `blood --frozen profile --alloc --heap-live --no-checksum`).
