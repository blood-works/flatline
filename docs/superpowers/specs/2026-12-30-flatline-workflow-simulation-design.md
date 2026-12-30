# Flatline TigerBeetle-Style Deterministic Workflow Simulation Suite Design

**Date:** 2026-12-30
**Status:** Approved
**Toolchain:** Blood `0.0.28`

## Intent & Why

Flatline's 12 packages pass unit, formal single-workflow conformance (`stores/conformance/`), and scripted 1–2 workflow scenario tests (`patterns/`, `examples/demo/`). Before claiming production-grade robustness, we need **TigerBeetle VOPR-style end-to-end workflow simulations** that subject Flatline's entire stack (`state`, `patterns`, `workflow`, `runner`, `stores/sqlite`, `stores/pg`, `ops/telemetry`) to sustained multi-flow traffic, demand spikes, concurrent workers, duplicate requests/webhooks, worker kills, `UnknownOutcome` ambiguity, queue pause storms, transient store errors, and simulated OS disk power failures — continuously checking strict domain & engine invariants and fixing every real bug uncovered.

## Chosen Approach (One Engine, Four Modes)

Build a single deterministic simulation engine in a dedicated workspace package `sim/` (`flatline.sim`, `version: "0.1.0"`, `entry: "flatline.sim.main"`) that drives **4 distinct concurrent multi-queue workflows** against a shared `ExternalWorld` truth table and a **6-invariant continuous oracle**, powering both headless high-speed seeded CI/soak campaigns and an interactive TigerBeetle-style live TUI visualizer:

1. **Four Concurrent Production Workflows:**
   - **Payment Ledger Transfer Saga (`sim.payment.saga`):** Double-entry bank transfers (`debit_source → credit_destination → settle_external_clearing` + 24h SLA timer & webhook + LIFO compensation) enforcing strict bank money conservation across accounts.
   - **Order Fulfillment (`sim.order.fulfillment`):** Finite-SKU inventory reservation, payment authorization (`UnknownOutcome`-prone), shipment, and LIFO compensation enforcing strict inventory conservation (`available + reserved + shipped == initial`).
   - **Document Ingestion Pipeline (`sim.doc.pipeline`):** Confidence-routed OCR/fallback (`ConfidencePolicy` + `evaluate_confidence_route`), slow-activity progress checkpointing, and human-in-the-loop SLA approval/timeout escalation.
   - **Batch Fan-Out / Fan-In ETL (`sim.batch.etl` + `sim.batch.child`):** Parent `BatchBarrier` creation (`create_barrier`), concurrent child workflows with transient failures, `DeadLetter`, operator `replay_dead_letter` convergence (`DeadLettered → Succeeded | Failed`), and `BatchTracker.apply_barrier_report`.
2. **External World Truth Table & 6 Continuous Invariants:**
   - `ExternalWorld` records ground-truth external side effects keyed by `idempotency_key` before worker crashes/responses, powering realistic operator reconciliation (`ConfirmedSucceeded` vs. `ConfirmedNotExecuted` vs. `ConfirmedFailed`) and immediately flagging any duplicate external execution.
   - Continuous oracle checks: (1) zero double-execution of any idempotency key, (2) strict bank money conservation, (3) strict SKU inventory conservation, (4) store structural & fencing invariants (contiguous `audit_log`, monotonic revisions, `attempt > 0`, barrier count parity, no orphaned non-terminal intents on terminal workflows), (5) `UnknownOutcome` reconciliation soundness (never silently auto-retried), and (6) 100% liveness drain to valid terminal states plus bit-for-bit deterministic replay on identical seeds.
3. **Four Execution Modes on One Engine:**
   - **Headless Multi-Seed VOPR (`Store.Memory` + `MemoryStore.fail_next` fault injection):** Rapidly sweeps dozens/hundreds of seeds across `Steady`, `BurstSpike`, `ChaosStorm`, and `Combined` profiles.
   - **TigerBeetle-Style Disk Power-Cut Simulation (`Store.Sqlite` on `std.sim.SimDisk` + `std.sys.SimFs`):** Runs real `pkg/bsqlite` WAL + `synchronous = FULL` on Blood `0.0.28`'s deterministic `SimFs`, injecting mid-flight `std.sim.Disk.crash(seed)` power cuts and `SimFsFaults` (`eio_at`, `read_eio_at`, `short_write_at`), reopening the database, recovering leases, reconciling against `ExternalWorld`, and proving zero corruption or invariant drift.
   - **Real Concurrent Multi-Worker Runner Soak (Disk SQLite + Live PostgreSQL 16 `@tag("pg")`):** Runs live `flatline.runner.run_until_cancelled` (including 2 competing worker pools fighting over PostgreSQL `FOR UPDATE SKIP LOCKED`) with real heartbeaters, rate limiters, `RetryBudget`, timers, signals, and chaos traffic.
   - **Runnable `flatline-sim` CLI & Live TUI Visualizer:** `flatline-sim run` (headless `--seeds A:B`, `--profile`, `--store memory|sqlite|simfs|pg`, `--json`, exact replay command on failure) and `flatline-sim tui` (live 4-flow progress, conservation ledger, queue/chaos telemetry, and interactive hotkeys for traffic spikes, worker crashes, reconciliation waves, queue pauses, and `SimFs` power cuts).

### Alternatives Considered & Rejected
- **Headless test-only harness without interactive visualizer:** Rejected — user specifically requested both high-speed headless seeded CI/soak suites AND a runnable TigerBeetle-style CLI/TUI live-sim view sharing one engine.
- **Separate mock engine for TUI:** Rejected — defeats credibility; the TUI must drive the exact same `SimSession`, `Store`, `flatline.runner`, and invariant oracle as the headless VOPR tests.

## Goals, Non-Goals & Constraints

- **Goals:** Prove Flatline's multi-flow robustness across `Store.Memory`, `Store.Sqlite` (`SimFs` + real disk), and `Store.Postgres`; uncover and fix every real bug found in Flatline during extended multi-seed stress campaigns; ship `flatline-sim` cleanly with `0` lint findings, `0` dead code, and CI integration.
- **Non-Goals:** Changing `blood-lint.json` rules, introducing core package dependencies on HTTP/TUI/crypto/TLS (`state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/conformance`, `ops/telemetry`, `bench` keep their exact `0.0.28` isolation), or pushing/tagging remotes without handoff confirmation.
- **Constraints:** Blood `0.0.28` pinned (`workspace.blood`); every new item explicitly `pub` or `priv`; no `Ctx`/`Ctrl`/`Err` type/service/trait suffixes (`0.0.28` `banned_knob_name`); linear handles closed via `defer`/qualified `move`; `@tag("pg")` tests fail fast when `FLATLINE_PG_URL` is unset/empty; `flatline-sim` root `main()` wires `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once while plaintext tests use `tls.Disabled`.

## Left to the Builder

- Exact account count, SKU stock numbers, queue polling batch sizes, and TUI layout polish inside `sim/`, provided all 6 global invariants hold continuously across every profile and backend and the TUI renders cleanly on 80×24+ terminals.
