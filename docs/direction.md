# Flatline Architecture & Direction

Flatline `0.1.1` development workspace · Blood `0.0.28` · Bun `1.5.0`

This document records where Flatline stands today, what engine and tooling hardening is complete, which reliability and engineering gaps remain honestly open, and the concrete path toward **Flatline `1.0.0` alongside Blood `1.0.0`**.

---

## Current State

### Workspace & Runtime Stack

- **16 Blood packages** pinned to **Blood `0.0.28`** (`workspace.blood`, `package.lock`, Clang 16+):
  - **11 libraries in [`packages/`](../packages/):** `flatline.state` (`caps: []`), `flatline.workflow` (34-op `Store` service + `Store.Memory`), `flatline.store.conformance`, `flatline.store.sqlite`, `flatline.store.pg`, `flatline.runner`, `flatline.patterns` (`caps: []`), `flatline.telemetry`, `flatline.admin`, `flatline.sim.core`, and `flatline.sim.wasm`.
  - **5 Blood applications in [`apps/`](../apps/):** `flatline.cli` (operator CLI & TUI), `flatline.dev` (developer CLI & MCP client), `flatline.example.demo` (order-fulfillment service + offline Web Control Room), `flatline.bench` (microbenchmarks + heap profiler), and `flatline.sim` (VOPR chaos simulator, live TUI, and Railway ERP/auditor services).
- **Web portal in [`apps/web/`](../apps/web/):** Vessel (`vessel-react@0.2.0-alpha.32`) + React `19.3.1` serving prerendered zero-JS docs and catalogue pages, State Academy, the interactive Blood WASM editor, and live Railway feeds — running 100% on **Bun `1.5.0`** (`bun.lock`, `bun run build`, `bun test`, and `oven/bun:1.5.0-slim` in [`Dockerfile`](../Dockerfile)).
- **Blood + Bun tooling (zero Python; no Node binary and no npm CLI):** Every repository validator (`scripts/*.ts`), verification harness (`verify/**/*.ts`), agent setup/benchmark tool (`tools/agents/*.ts`), CLI packager/test (`apps/dev-cli/{scripts,tests}/*.ts`), web portal script/test (`apps/web/scripts/*`), and Docker portal runtime runs natively on **Bun `1.5.0`**. Zero `.py` files remain. Bun 1.5 is the JS runtime. Scripts may still import Bun’s `node:*` compatibility modules.
- **Clean docs vs. verification split:** [`docs/`](README.md) is strictly pure Markdown documentation (enforced by [`scripts/check-workspace.ts`](../scripts/check-workspace.ts)). All executable harnesses, `.blood.in` fixture templates, patches, `p0-assertions.tsv`, the trial kit, and saved JSON/JSONL/archive evidence live under [`verify/`](../verify/).

### Completed Core Hardening

Beyond the initial `0.1.1` P0/P1/P2 baseline recorded in the [core reliability plan](core-reliability.md), the following engine, store, runner, admin, CLI, and telemetry fixes are landed in the workspace:

1. **Monotonic-safe runner wall clock ([`packages/runner/maintenance.blood`](../packages/runner/maintenance.blood)):** Replaced an unchecked `std.sys.Clock.wall().ns.to_u64()` cast in `run_signal_pump_once` with the guarded `wall_now_ns()` helper so negative/uninitialized wall readings cannot silently wrap.
2. **Closed-workflow claim fencing ([`packages/stores/sqlite/store.blood`](../packages/stores/sqlite/store.blood), [`packages/stores/pg/store.blood`](../packages/stores/pg/store.blood)):** `claim_intent_tx` now enforces `require_open(closure)` inside the claim transaction so direct claims against intents belonging to completed or cancelled workflows are rejected consistently across all stores.
3. **Race-free PK-first child outcome recording ([`packages/stores/pg/store.blood`](../packages/stores/pg/store.blood), [`packages/stores/sqlite/store.blood`](../packages/stores/sqlite/store.blood)):** Split `record_child_outcome_tx` into a primary-key-first workflow lookup (using `FOR KEY SHARE` on PostgreSQL) before barrier updates. This closes the count-only child cancellation race and avoids full-table scans for registered children while keeping all 8 schema-v2 indexes intact.
4. **Cross-store signal duplicate disambiguation ([`packages/stores/sqlite/store.blood`](../packages/stores/sqlite/store.blood)):** `insert_signal_tx` now disambiguates duplicate `signal_id` primary-key constraint violations into `StoreError.AlreadyExists` (matching `Store.Postgres`) while preserving `StoreError.Backend` for `RAISE(ABORT)` trigger errors.
5. **Narrowed runner lease-loss classification ([`packages/runner/worker.blood`](../packages/runner/worker.blood)):** Narrowed `is_lease_lost_store_error` so `StoreError.InvalidState` only maps to lease loss for lease-expiry, not-in-flight, or clock-skew messages. Protocol/journal refusal errors such as `"blocked journal"` now surface as `RunnerError.Workflow` instead of being misclassified as lost leases.
6. **Store-delegated signal timestamps & duplicate ordering ([`packages/workflow/engine/lifecycle.blood`](../packages/workflow/engine/lifecycle.blood), [`packages/workflow/store_rules.blood`](../packages/workflow/store_rules.blood), [`packages/stores/pg/store.blood`](../packages/stores/pg/store.blood)):** `send_signal` dropped `std.sys.Clock` from its `needs` row and delegates authoritative timestamps to the store; `prepare_intent_update` normalizes `updated_at_ns`; PostgreSQL `enqueue_signal` checks duplicate `signal_id` before receiver existence checks.
7. **Admin query filtering and bounded limits ([`packages/admin/types.blood`](../packages/admin/types.blood), [`packages/admin/admin.blood`](../packages/admin/admin.blood)):** Added `definition_version` filtering to `WorkflowListQuery` and capped `list_workflows` `limit` strictly to `1..=1000`.
8. **Operator CLI inspection & filtering ([`apps/cli/commands/render.blood`](../apps/cli/commands/render.blood)):** Removed a duplicated `attempt=` field in `format_inspect_text`, added `definition_version` and `closure` output lines, and added `--definition-version` filtering to `workflows`.
9. **Telemetry coverage for workflow start, definition migration, heartbeats & live operational gauges ([`packages/telemetry/layer/store.blood`](../packages/telemetry/layer/store.blood), [`packages/telemetry/layer/gauges.blood`](../packages/telemetry/layer/gauges.blood)):** Added structured `std.Log` entries and transition outcome/error counters to `start_workflow`, OpenTelemetry spans + structured logs to `migrate_definition` and `heartbeat_intent`, and **4 live operational Prometheus gauges** emitted directly by `Store.Instrumented` (`flatline_queue_oldest_pending_age_seconds`, `flatline_expired_leases_backlog`, `flatline_oldest_unresolved_age_seconds`, and `flatline_unresolved_intents`) plus `Recorder.refresh_gauges` and `Recorder.sync_from_store` for restart/multi-host hydration (total: 9 Prometheus metrics, `0B` live heap at exit).
10. **PostgreSQL authoritative server clock (`clock_timestamp()`) & RTT fusion ([`packages/stores/pg/tx/intent.blood`](../packages/stores/pg/tx/intent.blood), [`packages/stores/pg/tx/timer.blood`](../packages/stores/pg/tx/timer.blood), [`packages/stores/pg/tx/operator.blood`](../packages/stores/pg/tx/operator.blood), [`packages/stores/pg/tests/core/server_clock_tests.blood`](../packages/stores/pg/tests/core/server_clock_tests.blood)):** `claim_due_timers`, `reconcile_intent_record`, `replay_dead_letter`, and `update_intent`/`fail_activity` now anchor eligibility, retry backoffs, outbox signals, and audit timestamps to PostgreSQL's `clock_timestamp()` (preserving `store.injected_clock = true` for deterministic fixture suites). Fused `cutoff` CTEs, `FOR UPDATE` + `clock_timestamp()` projections, and prepared `STMT_*` plans across claim, heartbeat, recovery, audit, and signal paths while preserving index scans.
11. **SQLite WAL power-loss hardening, jittered busy contention & read-only view ([`packages/stores/sqlite/durability.blood`](../packages/stores/sqlite/durability.blood), [`packages/stores/sqlite/view.blood`](../packages/stores/sqlite/view.blood), [`packages/stores/sqlite/tests/faults/power_loss_tests.blood`](../packages/stores/sqlite/tests/faults/power_loss_tests.blood)):** Added cached WAL settle (`SyncDurability.Ordered` default + opt-in `SyncDurability.FullFsync` via `Store.open_with_options`), parent-directory sync on database and fresh WAL creation, jittered 5-second retry loops on `Error.Busy` (preserving `PRAGMA busy_timeout = 5000`), fast fail-closed `Store.open_read_only` / `Store.SqliteView`, and exhaustive every-FS-edge `SimFs` `Power`/`Read`/`Repeat` durability tests.
12. **Distributed runner resilience (`flatline.runner` P3 upgrades) ([`packages/runner/backoff.blood`](../packages/runner/backoff.blood), [`packages/runner/admission.blood`](../packages/runner/admission.blood), [`packages/runner/runtime.blood`](../packages/runner/runtime.blood)):** Added bounded exponential transient-error backoff (`TransientBackoff`, escalating past `max_consecutive_errors` while stopping immediately on fatal errors), multi-version dispatch (`definition_versions: Vec<u32>` across activity, timer, and signal loops in a single `Config`), and `shareable service ClusterAdmission` (`ClusterAdmission.Unlimited`, `ClusterAdmission.Memory`, `poll_queue_once_admitted`, `run_until_cancelled_admitted`) for cluster-wide concurrency and rate admission beyond process-local token buckets.
13. **Ergonomic testing, single-process execution & pure HITL pattern ([`packages/stores/conformance/crash_sweep.blood`](../packages/stores/conformance/crash_sweep.blood), [`packages/workflow/engine/local.blood`](../packages/workflow/engine/local.blood), [`packages/patterns/prompt.blood`](../packages/patterns/prompt.blood)):** Added `Store.Mortal` + `crash_sweep` (exhaustive single- and double-crash injection before/after every mutating store write, including post-claim `UnknownOutcome` fencing), synchronous zero-daemon `run_local_until_idle` inside `flatline.workflow` (`caps: [.Clock]`), and pure `PromptTracker<Q, A>` (`caps: []`, deterministic round/token fencing, `AnswerSchema`, `pkg/verify` safety proof, and `@budget(max_heap_allocs: 0)` guard).
14. **P1 concurrent-load contention resolution & mechanical boundary enforcement ([`verify/operations/test-process-kill-watchdog.ts`](../verify/operations/test-process-kill-watchdog.ts), [`scripts/package-boundaries.ts`](../scripts/package-boundaries.ts)):** Explained and closed the earlier `restart-contention-2027-01-01.json` failures via SQLite jittered busy retry + WAL settle caching and PG prepared-statement/CTE RTT fusion. On synthetic local 256-workflow restart matrices (macOS arm64, `bsqlite 0.1.0`, Colima PostgreSQL `16.16`), all 8 schedules pass (`1w`/`8w`/`32w`/`8w-interrupted` on SQLite and PG16: `pg 1w/256` dropped from `>45s` timeout to **`10.79s`**, `sqlite 32w/256` drained in **`4.23s`** with `0 Error.Busy`), and all 3 `--combined` pressure schedules (2 CPU burners + `>1s` held writer lock + competing commits) pass (`sqlite 8w/128` **`3.20s`**, `pg 1w/256` **`12.37s`**, `sqlite 32w/256` **`9.50s`**). Added real-process `SIGKILL` + 3-process SQLite contention + progress watchdog verification and mechanical inter-package capability/FFI boundary checks in `scripts/check-workspace.ts`. *(Synthetic local measurements only; production capacity still requires environment-specific sizing.)*

---

## Honest Open Gaps

Every gap below is tracked explicitly rather than papered over. None of these items is hidden behind green unit tests.

### 1. P2 Independent Qualification (`FL-32`, `FL-33`, `FL-34`)

- Offline preparation, history comparators, kit builds, and combined ledger checkers are complete and verified (`3/6` P2 tickets closed locally: `FL-29`, `FL-30`, `FL-31`).
- Closing [`FL-32`](core-tickets/p2.md#fl-32), [`FL-33`](core-tickets/p2.md#fl-33), and [`FL-34`](core-tickets/p2.md#fl-34) requires **external human evidence** that maintainers cannot self-certify:
  - An authorised, tagged trial kit archive with an independently retained SHA-256 digest.
  - Two independent non-core engineers building the order-fulfilment and document-publication applications against public APIs only.
  - Independent human reconciliation of every journal checkpoint, operator decision, and provider ledger entry, followed by clean-install reruns after any repairs.

### 2. P3 Distributed Runtime Qualification (`FL-35–FL-40`)

- All six P3 tickets have completed offline preparation, negative controls, and synthetic verifiers under [`verify/cluster/`](../verify/cluster/), and the local engine prerequisites (PostgreSQL server-clock authority, `flatline.runner` transient backoff, multi-version dispatch, `ClusterAdmission` service hook, and `flatline.telemetry` live gauges) are landed.
- Production clusters still need an external backing implementation of `ClusterAdmission` (e.g., PostgreSQL advisory/lease table or Redis) wired in place of the in-memory/test `ClusterAdmission.Memory` reference layer.
- Hosted Railway + PostgreSQL 16 HA trials (`R01–R07`, `C093–C095`) remain strictly gated on:
  1. Integrated P0–P2 clearance (including `FL-32–FL-34`).
  2. Independent review of the [`FL-35`](core-tickets/work/FL-35.md) baseline, topology, durability settings, and stop conditions.
  3. Explicit infrastructure approval before provisioning any hosted cluster resources.

### 3. Versioning, Breaking Changes & Pre-Alpha Toolchain

- [`CHANGELOG.md`](../CHANGELOG.md) currently accumulates breaking schema-2, `Store` (34-op), `OperatorEvidence`, `ack_signal`, and `append_audit` changes under `## Unreleased` while all 16 workspace `package.blood` manifests and `apps/web/package.json` remain at `0.1.1`. Bump the workspace version across all manifests together before tagging or publishing a release.
- Blood `0.0.28` is early pre-alpha with no backward-compatibility guarantee before `1.0`, and its crypto/TLS packages (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain unaudited. Keep production TLS termination and external API exposure behind established infrastructure until Blood matures.

---

## Path to Flatline `1.0.0` (Alongside Blood `1.0.0`)

Flatline follows the [Release compatibility policy](../packages/AGENTS.md#release-compatibility): **`0.x` is development, and Flatline `1.0.0` targets Blood `1.0.0`**. A compiler release alone cannot certify Flatline; both tracks must converge:

| Milestone | Exit Gate |
| --- | --- |
| **1. Next `0.x` Pre-Release** | Bump manifests from `0.1.1` to reflect `[Unreleased]` breaking changes; verify full hosted CI across SQLite, PostgreSQL 16, VM/native/release guards, simulation, WASM, and portal; retain updated contention & `SIGKILL`/watchdog regressions in CI. |
| **2. P2 Closure (`FL-32–FL-34`)** | Tag and publish the trial kit; complete two independent external application trials and independent human reconciliation; retain every discrepancy as a permanent regression. |
| **3. P3 Cluster Qualification (`FL-35–FL-40`)** | Wire a shared multi-node `ClusterAdmission` backend; obtain infrastructure approval; execute and independently reproduce `R01–R07` and `C093–C095` on isolated private PostgreSQL 16 HA; wire cluster checks into release gates for any release claiming multi-replica support. |
| **4. Flatline `1.0.0` + Blood `1.0.0` (`FL-41–FL-43`)** | Blood `1.0.0` ships with verified checksums and audited crypto/TLS posture (or explicit boundary); public API and upgrade matrix are frozen and documented; previous journals reopen, mid-flight work resumes safely, interrupted operations reconcile without loss or duplication, and `UnknownOutcome` remains parked until explicit reconciliation. |

For day-to-day verification status, see [Core Reliability Plan](core-reliability.md) and [Roadmap Progress](core-tickets/progress.md).
