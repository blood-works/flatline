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
9. **Telemetry coverage for workflow start & definition migration ([`packages/telemetry/layer/store.blood`](../packages/telemetry/layer/store.blood)):** Added structured `std.Log` entries and transition outcome/error counters to `start_workflow` and OpenTelemetry spans + structured logs to `migrate_definition` across the 34-op `Store.Instrumented` layer.

---

## Honest Open Gaps

Every gap below is tracked explicitly rather than papered over. None of these items is hidden behind green unit tests.

### 1. Store & Clock Authority Surfaces (Pre-P3)

- On PostgreSQL (`packages/stores/pg/store.blood`), `claim_due_timers`, `reconcile_intent_record`, `replay_dead_letter`, and `fail_activity` still accept caller-supplied wall-clock timestamps. This behaviour is currently preserved for deterministic tests; before multi-node P3 qualification, each of those four paths must be audited for server-clock authority (`clock_timestamp()`) vs. explicitly bounded logical timestamps so skewed worker hosts cannot distort timer eligibility or audit ordering.

### 2. Runner Cluster & Multi-Version Readiness (P3)

- `flatline.runner` currently has three structural limitations for distributed cluster operation:
  - **No transient-error backoff in `run_until_cancelled` loops:** Transient store/network failures currently require external supervision or immediate retry discipline rather than bounded built-in loop backoff.
  - **Single `definition_version` per `Config`:** Running overlapping workflow definitions in one worker pool requires separate runner instances or process deployments rather than multi-version dispatch inside a single `Config`.
  - **Process-local rate limiting:** `pkg/ratelimit` token buckets enforce limits per worker process. Cluster-wide concurrency and rate ceilings (required for [`FL-36` / `R01`](core-tickets/p3.md#fl-36)) require external or shared admission coordination.

### 3. Live Operational Gauges

- `flatline.telemetry` currently exposes **5 Prometheus metrics**:
  - `flatline_transitions_total`
  - `flatline_intents_claimed_total`
  - `flatline_unknown_outcomes_total`
  - `flatline_dead_letters_total`
  - `flatline_activity_duration_seconds`
- Live queue-age, expired-lease backlog, and oldest-unresolved-work gauges are not yet emitted directly by `Store.Instrumented`; today operators inspect them offline via [`verify/operations/journal-health.ts`](../verify/operations/journal-health.ts).

### 4. P1 Concurrent-Load Restart Failures

- Although sequential 128- and 256-workflow restart matrices and bounded pressure controls pass, the earlier concurrent-load failures recorded in [`verify/evidence/restart-contention-2027-01-01.json`](../verify/evidence/restart-contention-2027-01-01.json) (SQLite `Error.Busy` exits under competing host load and a PostgreSQL single-worker 45-second drain deadline miss) remain unexplained. No steady-state capacity limit is adopted until a reproducible mixed-load workload explains and bounds them.

### 5. P2 Independent Qualification (`FL-32`, `FL-33`, `FL-34`)

- Offline preparation, history comparators, kit builds, and combined ledger checkers are complete and verified (`3/6` P2 tickets closed locally: `FL-29`, `FL-30`, `FL-31`).
- Closing [`FL-32`](core-tickets/p2.md#fl-32), [`FL-33`](core-tickets/p2.md#fl-33), and [`FL-34`](core-tickets/p2.md#fl-34) requires **external human evidence** that maintainers cannot self-certify:
  - An authorised, tagged trial kit archive with an independently retained SHA-256 digest.
  - Two independent non-core engineers building the order-fulfilment and document-publication applications against public APIs only.
  - Independent human reconciliation of every journal checkpoint, operator decision, and provider ledger entry, followed by clean-install reruns after any repairs.

### 6. P3 Distributed Runtime Qualification (`FL-35–FL-40`)

- All six P3 tickets have completed offline preparation, negative controls, and synthetic verifiers under [`verify/cluster/`](../verify/cluster/).
- Hosted Railway + PostgreSQL 16 HA trials (`R01–R07`, `C093–C095`) remain strictly gated on:
  1. Integrated P0–P2 clearance (including `FL-32–FL-34` and concurrent-load resolution).
  2. Independent review of the [`FL-35`](core-tickets/work/FL-35.md) baseline, topology, durability settings, and stop conditions.
  3. Explicit infrastructure approval before provisioning any hosted cluster resources.

### 7. Versioning, Breaking Changes & Pre-Alpha Toolchain

- [`CHANGELOG.md`](../CHANGELOG.md) currently accumulates breaking schema-2, `Store` (34-op), `OperatorEvidence`, `ack_signal`, and `append_audit` changes under `## Unreleased` while all 16 workspace `package.blood` manifests and `apps/web/package.json` remain at `0.1.1`. Bump the workspace version across all manifests together before tagging or publishing a release.
- Blood `0.0.28` is early pre-alpha with no backward-compatibility guarantee before `1.0`, and its crypto/TLS packages (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`) remain unaudited. Keep production TLS termination and external API exposure behind established infrastructure until Blood matures.

---

## Path to Flatline `1.0.0` (Alongside Blood `1.0.0`)

Flatline follows the [Release compatibility policy](../packages/AGENTS.md#release-compatibility): **`0.x` is development, and Flatline `1.0.0` targets Blood `1.0.0`**. A compiler release alone cannot certify Flatline; both tracks must converge:

| Milestone | Exit Gate |
| --- | --- |
| **1. Next `0.x` Pre-Release** | Bump manifests from `0.1.1` to reflect `[Unreleased]` breaking changes; verify full hosted CI across SQLite, PostgreSQL 16, VM/native/release guards, simulation, WASM, and portal; close P1 concurrent-load contention diagnostics. |
| **2. P2 Closure (`FL-32–FL-34`)** | Tag and publish the trial kit; complete two independent external application trials and independent human reconciliation; retain every discrepancy as a permanent regression. |
| **3. Pre-P3 Engine Hardening** | Audit remaining PostgreSQL caller-clock ops (`claim_due_timers`, `reconcile_intent_record`, `replay_dead_letter`, `fail_activity`); add bounded transient-error backoff and multi-version routing options in `flatline.runner`; expose live queue-age/unresolved gauges in `flatline.telemetry`. |
| **4. P3 Cluster Qualification (`FL-35–FL-40`)** | Obtain infrastructure approval; execute and independently reproduce `R01–R07` and `C093–C095` on isolated private PostgreSQL 16 HA; wire cluster checks into release gates for any release claiming multi-replica support. |
| **5. Flatline `1.0.0` + Blood `1.0.0` (`FL-41–FL-43`)** | Blood `1.0.0` ships with verified checksums and audited crypto/TLS posture (or explicit boundary); public API and upgrade matrix are frozen and documented; previous journals reopen, mid-flight work resumes safely, interrupted operations reconcile without loss or duplication, and `UnknownOutcome` remains parked until explicit reconciliation. |

For day-to-day verification status, see [Core Reliability Plan](core-reliability.md) and [Roadmap Progress](core-tickets/progress.md).
