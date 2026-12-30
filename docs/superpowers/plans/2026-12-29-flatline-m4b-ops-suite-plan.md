# Flatline Milestone 4b (`flatline.telemetry`, `flatline.admin`, `flatline.cli`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Flatline's operational suite — `flatline.telemetry` (`ops/telemetry/`), `flatline.admin` (`ops/admin/`), and `flatline.cli` (`ops/cli/`) — completing Milestone 4 of the Flatline platform design.

**Architecture:** Three focused, strictly acyclic operational packages sit above `flatline.workflow` (with zero reverse dependencies into core `state`/`workflow`/`patterns`/`runner`):
1. `flatline.telemetry` provides a `Shareable` `Recorder` holding a `metrics.Registry` (Prometheus `0.0.4` exposition), `otel.Tracer` + `otel.SharedBatchProcessor`, and a bounded in-flight claim timing map, wrapped around any `Store` via `layer Store.Instrumented(recorder: Recorder): flatline.workflow.Store needs { flatline.workflow.Store, std.sys.Clock, std.Log }` using Blood's trailing `..` forwarding.
2. `flatline.admin` provides an embeddable `@derive(http.Api)` HTTP/JSON admin service (`Api`, `Api.Http.App`, `Api.Http.Client`, `Api.Http.Contract` OpenAPI, `Api.Live`) plus a thread-safe `StatechartRegistry` for Mermaid diagrams, tested end-to-end without sockets via `http.Call.Loopback`.
3. `flatline.cli` provides a native `@derive(cli.Command)` CLI and `pkg/tui` interactive operator dashboard connecting to SQLite (`Store.Sqlite`) or PostgreSQL (`Store.Postgres`), with pure command/TUI modules tested headlessly via `std.sys.Stdio.Capture` and `tui.TestApp` plus a native binary link check via `blood --frozen build flatline.cli.main`.

**Tech Stack:** Blood `0.0.25`, `std.Log`, `std` `cli`, `pkg/metrics`, `pkg/otel`, `pkg/log` (test dep), `pkg/http` (`@derive(http.Api)`), `pkg/tui` (`tui.TestApp`), `flatline.workflow`, `flatline.store.sqlite`, `flatline.store.pg`, `flatline.store.conformance` (test dep).

**Spec:** [docs/superpowers/specs/2026-12-29-flatline-platform-design.md](../../docs/superpowers/specs/2026-12-29-flatline-platform-design.md) (Sections 5.2, 5.6, and 6).

## Global Constraints

- **Pinned toolchain:** Blood `0.0.25` (`workspace.blood`, Clang 16+); `blood-lint.json` (`{"lexicon": true}`) remains unchanged and clean (`0` errors, `0` warnings, `0` dead code, avoiding stuttering type names in new packages).
- **Ecosystem first:** Use `std.Log`, `pkg/metrics`, `pkg/otel`, `pkg/http` (`@derive(http.Api)`), `std` `cli` (`@derive(cli.Command)`), and `pkg/tui` (`tui.TestApp`) directly; do not reimplement Prometheus formatting, OTel spans, HTTP routing, argument parsing, or terminal rasterization.
- **Core package isolation:** Core packages (`state`, `workflow`, `patterns`, `runner`) remain completely untouched and free of crypto/TLS/HTTP/TUI dependencies. `Store` remains the exact verified 29-op protocol.
- **Strict capability grants:** Declare minimal `caps` / `test_caps` in each `ops/*/package.blood`; keep one `Grant` per transitive target in `workspace.blood` (`pg -> tls`, `pg -> tls.io`); add direct `http` / `schedule` / `terminal` deps where needed so no direct dependency is duplicated as a `Grant`.
- **Safety invariants:** Never silently retry `UnknownOutcome` (`reconcile_intent_record` is the sole exit, atomically enqueuing the canonical outbox signal); never trap on untrusted HTTP/CLI/SQL/TUI inputs; sanitize untrusted strings with `terminal.sanitize` / `terminal.push_sanitized` before TUI rendering.
- **No silent-pass `@tag("pg")` tests:** Any live Postgres test in `ops/cli/cli_tests.blood` is tagged `@tag("pg")` and fails fast if `FLATLINE_PG_URL` is unset or empty. Offline runs pass `--skip-tag pg`.
- **Blood `0.0.25` ownership & visibility rules:** Every item is explicitly `pub` or `priv`; linear handles (`Recorder`, `metrics.*`, `otel.SharedBatchProcessor`, `SqliteStore`, `PgStore`, `terminal.WakeChannel`, `Channel`) are consumed via qualified `move` calls on every path (including errors); no `catch { _ => () }`; never name a `test` starting with `TypeName.`.

## Review Focus

1. **`Store.Instrumented` transparency & bounded timing memory (`ops/telemetry/`):** Wrapping `Store.Memory` in `Store.Instrumented` must pass `flatline.store.conformance.verify_store_conformance` with 100% behavioral transparency (never altering or swallowing errors), must record monotonic non-negative `flatline_activity_duration_seconds` via `Clock.now()`, and must bound its in-flight `(idempotency_key, attempt)` timing map (e.g., `max_in_flight_tracked` cap) so crashed/abandoned intents never leak memory unboundedly. *(Pinned by Task 1.)*
2. **Slash-containing `idempotency_key` routing & `Admin` HTTP status mapping (`ops/admin/`):** Flatline `idempotency_key`s contain `/` (e.g., `"5:wf-1/1/0/3:ocr"`), so reconcile and replay endpoints must take `idempotency_key` in the JSON request body rather than a single path segment; `impl http.Status for Error` must map `NotFound -> 404`, `Conflict`/`AlreadyExists`/`AlreadyProcessed`/`StaleAttempt`/`QueuePaused` -> `409`, `InvalidState`/validation -> `400`, `Backend` -> `500` without leaking internals; and `POST /v1/intents/reconcile` must atomically enqueue the canonical outbox signal waking the workflow. *(Pinned by Task 2.)*
3. **Global `UnknownOutcome` scanning & partial-failure bulk DLQ replay (`ops/admin/` & `ops/cli/`):** Listing `UnknownOutcome` intents when `workflow_id` is `.None` must obey `scan_limit` and `limit` deterministically without changing the 29-op `Store` service; bulk DLQ replay must support `dry_run` (zero mutations) and isolate per-item failures (reporting both `replayed` and `skipped`) instead of aborting mid-batch. *(Pinned by Tasks 2 & 3.)*
4. **CLI backend-selector validation & exit-code hygiene (`ops/cli/`):** Invoking the CLI with neither `--sqlite` nor `--pg` (nor env fallback), with BOTH `--sqlite` and `--pg`, with an invalid `--outcome`, with `--outcome succeeded` and malformed JSON, or targeting a missing `workflow_id`/`barrier_id` must exit cleanly with non-zero status and an actionable stderr message (never trapping). *(Pinned by Task 3.)*
5. **TUI terminal-hazard sanitization & empty/edge state safety (`ops/cli/`):** Untrusted workflow IDs, queue names, or error strings containing ANSI escapes or control characters (`\x1b[31m`, `\r`, `\n`) must be sanitized before rendering in `pkg/tui`, and navigating empty tables, switching tabs, confirming reconcile/bulk-replay actions, and quitting must never trap on out-of-bounds indices. *(Pinned by Task 3.)*

---

## File Map

| File | Responsibility |
|---|---|
| `workspace.blood` | Add `"ops/telemetry"`, `"ops/admin"`, `"ops/cli"` members (existing `pg -> tls` and `pg -> tls.io` grants remain sufficient; direct `terminal` dep in `ops/cli` needs no extra grant) |
| `package.lock` | Lock `metrics`, `otel`, `http`, `log`, `tui` (and transitive deps) at pinned `v0.0.25` |
| `ops/telemetry/package.blood` | `flatline.telemetry` manifest (`metrics`, `otel`, `http`, `schedule`, `flatline.workflow`; `test_deps`: `log`, `flatline.store.conformance`) |
| `ops/telemetry/telemetry.blood` | `Config`, `Recorder` (Prometheus registry + 5 required metric families, `otel.Tracer` + `SharedBatchProcessor`, bounded in-flight claim timing map), `Store.Instrumented` wrapping layer using trailing `..` forwarding |
| `ops/telemetry/telemetry_tests.blood` | Metric exposition, `otel` span capture, `log.Ring` structured log capture, bounded timing-map eviction, `Clock.Test` duration observation, and full `verify_store_conformance` transparency proof |
| `ops/admin/package.blood` | `flatline.admin` manifest (`flatline.workflow`, `http`, `schedule`) |
| `ops/admin/types.blood` | `Error` (`impl http.Status`), `StatechartRegistry`, HTTP query/request/response DTOs (`@derive(http.Query)`, `@derive(std.Json)`) |
| `ops/admin/admin.blood` | `@derive(http.Api)` `Api` service (`prefix: "/v1"`), `Api.Live(charts: StatechartRegistry)` layer implementing all inspection, Mermaid statechart, barrier, DLQ/`UnknownOutcome`, reconcile, replay, bulk-replay, and queue pause/resume routes |
| `ops/admin/admin_tests.blood` | Loopback HTTP tests (`http.Call.Loopback` + `Api.Http.Client` + `http.call`), status-code mapping (`400`/`404`/`409`/`500`), OpenAPI contract smoke check, outbox-wakeup proof on reconcile, bulk replay `dry_run` + partial-error isolation |
| `ops/cli/package.blood` | `flatline.cli` binary manifest (`entry: "flatline.cli.main"`, `ffi: Ffi {}`, `flatline.workflow`, `flatline.store.sqlite`, `flatline.store.pg`, `tui`, `terminal`, `ui.tokens`) |
| `ops/cli/commands.blood` | `@derive(cli.Command)` `Args` + `Subcommand`, store selector validation, text & `--json` command execution (`workflows`, `inspect`, `barrier`, `dlq`, `unknown`, `reconcile`, `replay`, `replay-dlq`, `queue-pause`, `queue-resume`, `queue-status`) |
| `ops/cli/tui_app.blood` | `OperatorTab`, `OperatorMsg`, `OperatorState`, store refresh, ANSI-sanitized `draw_operator_ui`, interactive `update_operator` (tab switch, selection, confirm/reconcile `UnknownOutcome`, bulk-replay DLQ, refresh, quit), and hosted `run_tui` |
| `ops/cli/main.blood` | `pub fn main() -> u8` wiring `std.sys.Host`, CLI parsing, SQLite/Postgres store open/close, and subcommand/TUI dispatch |
| `ops/cli/cli_tests.blood` | Offline CLI tests (`std.sys.Stdio.Capture` over `Store.Memory` and real `TempDir` `Store.Sqlite`), error/exit-code validation tests, headless `tui.TestApp` dashboard/action/ANSI-sanitization tests, and live `@tag("pg")` CLI connector test |
| `.github/workflows/ci.yml`, `AGENTS.md`, `README.md` | Add `blood --frozen build flatline.cli.main` binary link check to CI; document all 10 workspace packages and Milestone 4 completion |

---

### Task 1: `flatline.telemetry` (`ops/telemetry/`) — Wrapping `Store.Instrumented` Layer, Prometheus Metrics, `std.Log`, and `otel` Spans

**Files:**
- Modify: `workspace.blood`
- Modify: `package.lock`
- Create: `ops/telemetry/package.blood`
- Create: `ops/telemetry/telemetry.blood`
- Create: `ops/telemetry/telemetry_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow` (`Store`, `StoreError`, `ActivityIntent`, `ActivityStatus`, `AuditKind`, `CommitTransitionRequest`, `CreateWorkflowResult`, `ReconciliationOutcome`, `BatchBarrier`, `ChildOutcome`, `TimerRecord`, `SnapshotEnvelope`, `AuditEntry`), `metrics` (`Registry`, `CounterVec`, `HistogramVec`, `default_buckets`, `CONTENT_TYPE_PROMETHEUS`), `otel` (`Tracer`, `TracerConfig`, `Scope`, `Sampler`, `Resource`, `BatchConfig`, `SharedBatchProcessor`, `SpanData`, `SpanKind`, `StatusCode`), `std.Log`, `std.sys.Clock`.
- Produces (`ops/telemetry/telemetry.blood`, `namespace flatline.telemetry`):
  - `pub struct Config { pub service_name: str = "flatline", pub scope_name: str = "flatline.store", pub scope_version: str = "0.1.0", pub sampler: otel.Sampler = otel.Sampler.always_on(), pub batch_config: otel.BatchConfig = otel.BatchConfig.default(), pub max_in_flight_tracked: u64 = 16_384 }`
  - `pub struct Recorder` (structurally `Shareable`, linearly tracked by its `metrics.*` / `otel.SharedBatchProcessor` / `Shared` fields)
  - `pub fn Recorder.new(config: Config) -> Recorder needs { std.sys.Random } fails { Error }`
  - `pub fn Recorder.new_seeded(config: Config, seed: u64) -> Recorder fails { Error }`
  - `pub fn Recorder.export_prometheus(r: Recorder) -> str`
  - `pub fn Recorder.observe_activity_duration(r: Recorder, queue: str, status: flatline.workflow.ActivityStatus, duration_secs: f64)`
  - `pub fn Recorder.drain_spans(r: Recorder) -> Vec<otel.SpanData>`
  - `pub fn Recorder.span_processor(r: Recorder) -> otel.SharedBatchProcessor` (returns `.share()` for external `otel.OtlpHttpExporter` flushing)
  - `pub fn Recorder.tracked_in_flight_len(r: Recorder) -> u64`
  - `pub fn Recorder.close(move r: Recorder)`
  - `pub enum Error { Metrics(str), Random(str), InvalidConfig { detail: str } }` (`@derive(Eq, Show)`)
  - `pub layer Store.Instrumented(recorder: Recorder): flatline.workflow.Store needs { flatline.workflow.Store, std.sys.Clock, std.Log }` (using trailing `..` forwarding for uninstrumented read-only ops)

- [ ] **Step 1: Add `"ops/telemetry"` to `workspace.blood`, create `ops/telemetry/package.blood`, lock deps, and write failing tests in `ops/telemetry/telemetry_tests.blood`**

Add `"ops/telemetry"` to `workspace.blood` `members`.

Create `ops/telemetry/package.blood`:
```blood
Package {
    name: "flatline.telemetry"
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler]
    test_caps: [.Clock, .Env, .Fs, .Random, .Stdio]
    deps: [
        Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }
        Dep { name: "metrics", source: .Blood }
        Dep { name: "otel", source: .Blood, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "schedule", source: .Blood, caps: [.Clock] }
    ]
    test_deps: [
        Dep { name: "log", source: .Blood, caps: [.Clock, .Env, .Fs, .Stdio] }
        Dep { name: "flatline.store.conformance", source: .Path { path: "../../stores/conformance" }, caps: [.Clock] }
    ]
}
```
Run `blood pkg lock --offline` (or `blood pkg lock` if needed) to pin `metrics`, `otel`, `http`, `log`, and transitive deps in `package.lock`.

Create `ops/telemetry/telemetry_tests.blood` (`namespace flatline.telemetry`) with failing tests:
1. `test "instrumented store emits all 5 prometheus metrics, otel spans, and structured logs"` — wires `Store.Memory`, `Store.Instrumented(recorder)`, `std.sys.Clock.Test`, and `log.Ring(ring_buf)`:
   - Runs `create_workflow`, `commit_transition` (accepted + a `Conflict`), `commit_noop_transition` (`TransitionIgnored`), `claim_next_due`, `Clock.Test.advance(std.time.millis(250))`, `update_intent` (`Succeeded`), claims another intent -> `DeadLetter`, claims a third -> `UnknownOutcome` (marked), claims a fourth -> `Clock.Test.advance` -> `recover_expired` (`lease_recovered`), `reconcile_intent_record`, and `replay_dead_letter`.
   - Asserts `recorder.export_prometheus()` contains all 5 exact metric names with expected label series and values:
     - `flatline_transitions_total` (`outcome="accepted"`, `outcome="conflict"`, `outcome="ignored"`)
     - `flatline_intents_claimed_total` (`queue="default"`)
     - `flatline_unknown_outcomes_total` (`source="marked_unknown"`, `source="lease_recovered"`)
     - `flatline_dead_letters_total` (`queue="default"`)
     - `flatline_activity_duration_seconds_count` (`queue="default",status="Succeeded"`) and `_sum` >= `0.25`.
   - Asserts `recorder.drain_spans()` contains recorded OTel spans (`flatline.store.commit_transition`, `flatline.store.claim_next_due`, `flatline.store.update_intent`, `flatline.store.recover_expired`) with `Ok` / `Error` statuses and `workflow_id`/`queue` attributes.
   - Asserts `ring_buf.drain()` captured structured `std.Log` events at `Info` / `Warn` levels with workflow/intent fields.
2. `test "instrumented store bounds in-flight timing map when intents are abandoned"` — sets `Config { max_in_flight_tracked: 2 }`, claims 5 intents without updating them, asserts `recorder.tracked_in_flight_len() <= 2`; updates one tracked intent and asserts `tracked_in_flight_len()` decrements cleanly.
3. `test "instrumented store passes full flatline.store.conformance transparently"` — provides `Clock.Test`, `std.Log.Null`, `Store.Memory`, and `Store.Instrumented(recorder)`, runs `flatline.store.conformance.verify_store_conformance`, and asserts `recorder.export_prometheus()` recorded non-zero transitions, claims, dead letters, and unknown outcomes.
4. `test "telemetry recorder rejects zero max_in_flight_tracked and empty service_name"` — asserts `Recorder.new_seeded` fails with `Error.InvalidConfig` for empty `service_name` or `max_in_flight_tracked == 0`.

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/telemetry/telemetry_tests.blood`
Expected: FAIL (unbound `Config`, `Recorder`, `Error`, `Store.Instrumented`).

- [ ] **Step 3: Implement `ops/telemetry/telemetry.blood`**

Implement `Error`, `Config`, `Recorder`, and `layer Store.Instrumented(recorder: Recorder): flatline.workflow.Store needs { flatline.workflow.Store, std.sys.Clock, std.Log }`:
- Validate `config.service_name` non-empty and `config.max_in_flight_tracked > 0` before allocating metrics/tracer.
- Register the exact 5 Prometheus metric families on `metrics.Registry`:
  1. `flatline_transitions_total` (`CounterVec`, labels: `["outcome"]`)
  2. `flatline_intents_claimed_total` (`CounterVec`, labels: `["queue"]`)
  3. `flatline_unknown_outcomes_total` (`CounterVec`, labels: `["source"]`)
  4. `flatline_dead_letters_total` (`CounterVec`, labels: `["queue"]`)
  5. `flatline_activity_duration_seconds` (`HistogramVec`, labels: `["queue", "status"]`, buckets: `metrics.default_buckets()`)
- Hold `tracer: std.sync.Shared<std.sync.Mutex<otel.Tracer>>`, `processor: otel.SharedBatchProcessor`, and `in_flight: std.sync.Shared<std.sync.Mutex<InFlightTracker>>` (FIFO-bounded to `max_in_flight_tracked` using `std.BTreeMap<str, InFlightEntry>` + `std.VecDeque<str>` eviction order, keyed by `"${key.len()}:$key/$attempt"`).
- Record `Clock.now()` monotonic start timestamps on `claim_intent` / `claim_next_due`, and observe `std.u64.saturating_sub(end_ns, start_ns).to_f64() / 1_000_000_000.0` in `update_intent` (also removing entries on `recover_expired`).
- Instrument `create_workflow`, `commit_transition`, `commit_noop_transition`, `claim_intent`, `claim_next_due`, `update_intent`, `reconcile_intent_record`, `replay_dead_letter`, `recover_expired`, `set_queue_paused`, `claim_due_timers`, and `record_child_outcome` with OTel spans (setting `.Error` status + recording error on `StoreError`, `.Ok` on success, pushing finished spans into `processor.on_end`) and `std.Log` events; forward all remaining `Store` ops via trailing `..`.
- Ensure `Recorder.close(move r)` releases all `metrics` handles, `otel.SharedBatchProcessor`, and `Shared<Mutex<...>>` handles cleanly on every path (including constructor error paths!).

- [ ] **Step 4: Run verification checks and tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/telemetry/telemetry_tests.blood
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/telemetry/telemetry_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow ops/telemetry/telemetry_tests.blood
```
Expected: All exit `0`, `0` errors, `0` warnings, `0` dead code, `0` lint findings on `ops/telemetry/`, and all telemetry + conformance tests pass.

- [ ] **Step 5: Commit**

```sh
git add workspace.blood package.lock ops/telemetry/
git commit -m "feat(telemetry): add flatline.telemetry Store.Instrumented layer with metrics, logs, and otel"
```

---

### Task 2: `flatline.admin` (`ops/admin/`) — Embeddable `@derive(http.Api)` HTTP/JSON Admin Service

**Files:**
- Modify: `workspace.blood`
- Create: `ops/admin/package.blood`
- Create: `ops/admin/types.blood`
- Create: `ops/admin/admin.blood`
- Create: `ops/admin/admin_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow` (`Store`, `StoreError`, `WorkflowFilter`, `SnapshotEnvelope`, `ActivityIntent`, `ActivityStatus`, `AuditEntry`, `BatchBarrier`, `ReconciliationOutcome`), `http` (`Api`, `Query`, `Status`, `Call.Loopback`, `call`), `std.sys.Clock`.
- Produces (`ops/admin/types.blood` & `ops/admin/admin.blood`, `namespace flatline.admin`):
  - `pub enum Error { NotFound { key: str }, BadRequest { detail: str }, Conflict { detail: str }, Internal { detail: str } }` (`@derive(Eq, Show)` + `impl http.Status for Error`: `404`/`400`/`409`/`500`)
  - `pub struct StatechartRegistry` (`new`, `register(workflow_type: str, mermaid: str)`, `get(workflow_type: str) -> Option<str>`, `list_types() -> Vec<str>`, `share`, `close`)
  - Query & DTO types:
    - `@derive(http.Query) pub struct WorkflowListQuery { pub workflow_type: Option<str> = .None, pub status_tag: Option<str> = .None, pub parent_workflow_id: Option<str> = .None, pub limit: Option<u64> = .None }`
    - `@derive(http.Query) pub struct DeadLetterQuery { pub queue: Option<str> = .None, pub limit: Option<u64> = .None }`
    - `@derive(http.Query) pub struct UnknownOutcomeQuery { pub workflow_id: Option<str> = .None, pub queue: Option<str> = .None, pub limit: Option<u64> = .None, pub scan_limit: Option<u64> = .None }`
    - `@derive(Eq, Show, std.Json) pub struct WorkflowDetail { pub envelope: flatline.workflow.SnapshotEnvelope, pub intents: Vec<flatline.workflow.ActivityIntent>, pub audit_log: Vec<flatline.workflow.AuditEntry> }`
    - `@derive(Eq, Show, std.Json) pub struct StatechartResponse { pub workflow_type: str, pub mermaid: str }`
    - `@derive(Eq, Show, std.Json) pub struct ReconcileRequest { pub idempotency_key: str, pub outcome: flatline.workflow.ReconciliationOutcome }`
    - `@derive(Eq, Show, std.Json) pub struct ReplayRequest { pub idempotency_key: str, pub reason: str = "" }`
    - `@derive(Eq, Show, std.Json) pub struct BulkReplayRequest { pub queue: Option<str> = .None, pub limit: u64 = 100, pub reason: str = "", pub dry_run: bool = false }`
    - `@derive(Eq, Show, std.Json) pub struct BulkReplaySkipped { pub idempotency_key: str, pub error: str }`
    - `@derive(Eq, Show, std.Json) pub struct BulkReplayResponse { pub replayed: Vec<flatline.workflow.ActivityIntent>, pub skipped: Vec<BulkReplaySkipped>, pub dry_run: bool }`
    - `@derive(Eq, Show, std.Json) pub struct QueueStatusResponse { pub queue: str, pub paused: bool }`
  - `@derive(http.Api) @http.Api(prefix: "/v1", description: "Flatline workflow admin API") pub service Api`:
    - `GET /workflows` (`list_workflows`)
    - `GET /workflows/{workflow_id}` (`inspect_workflow`)
    - `GET /workflows/{workflow_id}/audit` (`workflow_audit`)
    - `GET /workflows/{workflow_id}/statechart` (`workflow_statechart`)
    - `GET /statecharts` (`list_statecharts`)
    - `GET /statecharts/{workflow_type}` (`get_statechart`)
    - `GET /barriers/{barrier_id}` (`get_barrier`)
    - `GET /intents/dead-letters` (`list_dead_letters`)
    - `GET /intents/unknown-outcomes` (`list_unknown_outcomes`)
    - `POST /intents/reconcile` (`reconcile_intent`)
    - `POST /intents/replay` (`replay_dead_letter`)
    - `POST /intents/replay-bulk` (`replay_dead_letters_bulk`)
    - `GET /queues/{queue}` (`queue_status`)
    - `POST /queues/{queue}/pause` (`pause_queue`)
    - `POST /queues/{queue}/resume` (`resume_queue`)
  - `pub layer Api.Live(charts: StatechartRegistry): Api needs { flatline.workflow.Store, std.sys.Clock }`

- [ ] **Step 1: Add `"ops/admin"` to `workspace.blood`, create `ops/admin/package.blood`, and write failing loopback tests in `ops/admin/admin_tests.blood`**

Add `"ops/admin"` to `workspace.blood` `members`.

Create `ops/admin/package.blood`:
```blood
Package {
    name: "flatline.admin"
    caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]
    test_caps: [.Clock]
    deps: [
        Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "schedule", source: .Blood, caps: [.Clock] }
    ]
}
```

Create `ops/admin/admin_tests.blood` (`namespace flatline.admin`) with failing tests using `Store.Memory`, `Clock.Test`, `Api.Live(charts)`, `Api.Http.App`, and `http.Call.Loopback`:
1. `test "admin api lists and filters workflows, inspects detail and audit, and serves mermaid statecharts"` — seeds 2 workflows (`"doc.ingest"` and `"fin.saga"`), registers Mermaid statechart in `StatechartRegistry`, exercises `Api.Http.Client` for `list_workflows` (unfiltered + filtered by `workflow_type` / `status_tag` / `limit`), `inspect_workflow` (envelope + intents + audit), `workflow_audit`, `list_statecharts`, `get_statechart`, and `workflow_statechart`; asserts `Api.Http.Contract.openapi()` is valid JSON containing `"/v1/workflows"` and `"/v1/intents/reconcile"`.
2. `test "admin api inspects barriers, lists DLQ and unknown outcomes, reconciles with outbox wakeup, and replays"` — seeds a barrier, a `DeadLetter` intent (with slash-containing key `"4:wf-1/1/0/3:ocr"`), and an `UnknownOutcome` intent (with slash-containing key `"4:wf-1/1/1/6:charge"`):
   - Calls `get_barrier`, `list_dead_letters`, `list_unknown_outcomes` (both workflow-scoped and global `.None` with `limit` / `scan_limit`).
   - Calls `reconcile_intent(ReconcileRequest { idempotency_key: "4:wf-1/1/1/6:charge", outcome: .ConfirmedSucceeded { output_json: r#"{"tx":1}"# } })` via HTTP `POST /v1/intents/reconcile`; asserts intent becomes `Succeeded` AND `Store.claim_pending_signals(.Some("wf-1"), ...)` immediately returns the canonical outbox signal waking `"wf-1"`.
   - Calls `replay_dead_letter(ReplayRequest { idempotency_key: "4:wf-1/1/0/3:ocr", reason: "ops retry" })` via HTTP `POST /v1/intents/replay`; asserts status returns to `Pending`, `retry_attempt == 0`, monotonic `attempt` preserved.
3. `test "admin api bulk replay supports dry_run and isolates per-item errors"` — seeds 2 `DeadLetter` intents, calls `replay_dead_letters_bulk` with `dry_run: true` (asserts 2 candidates returned and both remain `DeadLetter` in `Store`), then calls `dry_run: false` (asserts both replayed to `Pending`). Also verifies direct `Api.Live` error isolation when `MemoryStore.fail_next("replay_dead_letter")` injects a single-item failure mid-batch: 1 item in `skipped`, remaining item in `replayed`.
4. `test "admin api pauses and resumes queues and maps store errors to HTTP 400, 404, 409, and 500"` — calls `pause_queue`, `queue_status` (`paused: true`), `resume_queue`, `queue_status` (`paused: false`). Uses raw `http.call` to assert exact HTTP status codes: `404` on missing workflow/barrier/statechart/intent, `400` on empty `idempotency_key` or reconciling a non-`UnknownOutcome` intent (`StoreError.InvalidState`), `409` on `StoreError.Conflict` / `QueuePaused`, `500` on `StoreError.Backend` / `FaultInjected`, and `422` on malformed JSON body.

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/admin/admin_tests.blood`
Expected: FAIL (unbound `Api`, `Error`, `StatechartRegistry`, DTOs).

- [ ] **Step 3: Implement `ops/admin/types.blood` and `ops/admin/admin.blood`**

In `ops/admin/types.blood`:
- Define `Error` + `impl http.Status for Error` (`NotFound -> 404`, `BadRequest -> 400`, `Conflict -> 409`, `Internal -> 500`) and `priv fn map_store_err(err: flatline.workflow.StoreError) -> Error`.
- Define thread-safe `StatechartRegistry` backed by `std.sync.Shared<std.sync.Mutex<std.BTreeMap<str, str>>>` (`new`, `register`, `get`, `list_types`, `share`, `close`).
- Define all `@derive(http.Query)` and `@derive(Eq, Show, std.Json)` DTOs with clean defaults (`DEFAULT_LIST_LIMIT = 100`, `DEFAULT_SCAN_LIMIT = 1000`).

In `ops/admin/admin.blood`:
- Define `@derive(http.Api) @http.Api(prefix: "/v1", description: "Flatline workflow admin API") pub service Api` with all 15 endpoints.
- Implement `pub layer Api.Live(charts: StatechartRegistry): Api needs { flatline.workflow.Store, std.sys.Clock }`:
  - Guard `std.sys.Clock.wall()` via `priv fn wall_now_ns() -> u64 needs { std.sys.Clock }` (`if ts.ns < 0 { 0 } else { ts.ns.to_u64() }`).
  - Validate non-empty `idempotency_key` / `queue` / `workflow_id` -> `Error.BadRequest`.
  - For `list_unknown_outcomes`: when `q.workflow_id` is `.Some(wf)`, scan `Store.list_intents(wf)` (returning `404` if workflow doesn't exist? Check `Store.load_workflow(wf)` first so unknown workflow ID returns `404`!); when `.None`, list up to `scan_limit` workflows via `Store.list_workflows` and collect `ActivityStatus.UnknownOutcome` intents (filtered by optional `q.queue`, capped at `limit`).
  - For `replay_dead_letters_bulk`: fetch `Store.list_dead_letters(req.queue, req.limit)`; when `req.dry_run`, return them in `replayed` without mutating `Store`; otherwise iterate each intent calling `try Store.replay_dead_letter(...)`, collecting successes in `replayed` and per-item failures in `skipped`.

- [ ] **Step 4: Run verification checks and tests**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/admin/admin_tests.blood
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ops/admin/admin_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow ops/admin/admin_tests.blood
```
Expected: All exit `0`, `0` errors, `0` warnings, `0` dead code, `0` lint findings on `ops/admin/`, and all loopback admin API tests pass.

- [ ] **Step 5: Commit**

```sh
git add workspace.blood ops/admin/
git commit -m "feat(admin): add flatline.admin @derive(http.Api) embeddable HTTP/JSON admin service"
```

---

### Task 3: `flatline.cli` (`ops/cli/`) — SQLite/Postgres Operator CLI & `pkg/tui` Dashboard, CI Build Check, and Docs

**Files:**
- Modify: `workspace.blood`
- Modify: `package.lock`
- Create: `ops/cli/package.blood`
- Create: `ops/cli/commands.blood`
- Create: `ops/cli/tui_app.blood`
- Create: `ops/cli/main.blood`
- Create: `ops/cli/cli_tests.blood`
- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `flatline.workflow` (`Store`, `StoreError`, `WorkflowFilter`, `SnapshotEnvelope`, `ActivityIntent`, `ActivityStatus`, `AuditEntry`, `BatchBarrier`, `ReconciliationOutcome`), `flatline.store.sqlite` (`SqliteStore`, `Store.Sqlite`), `flatline.store.pg` (`PgStore`, `Store.Postgres`), `std` `cli` (`@derive(cli.Command)`, `cli.parse_versioned`, `cli.report`), `tui` (`View`, `Box`, `Action`, `Runtime`, `RunConfig`, `TestApp`, `matches_chord`, `chord`, `run`), `terminal` (`Event`, `WakeChannel`, `sanitize`, `push_sanitized`, `caps_from_env`, `KEY_ENTER`, `KEY_TAB`, `KEY_UP`, `KEY_DOWN`), `ui.tokens` (`Theme`).
- Produces (`ops/cli/`, `namespace flatline.cli`):
  - `ops/cli/commands.blood`:
    - `pub enum Error { Usage(str), Store(str), Io(str) }` (`@derive(Eq, Show)`)
    - `@derive(cli.Command) pub struct Args` (global store flags `--sqlite` / `FLATLINE_SQLITE_PATH`, `--pg` / `FLATLINE_PG_URL`, `--json`, plus `Subcommand` enum: `Workflows`, `Inspect`, `Barrier`, `Dlq`, `Unknown`, `Reconcile`, `Replay`, `ReplayDlq`, `QueuePause`, `QueueResume`, `QueueStatus`, `Tui`)
    - `pub enum BackendTarget { Sqlite(str), Postgres(str) }`
    - `pub fn resolve_backend(sqlite: Option<str>, pg: Option<str>) -> BackendTarget fails { Error }` (rejects neither and both cleanly)
    - `pub fn parse_reconciliation_outcome(outcome: str, output_json: str, detail: str) -> flatline.workflow.ReconciliationOutcome fails { Error }` (`"succeeded"`, `"not-executed"`, `"failed"`; validates `output_json` is valid JSON when `"succeeded"` via `std.json.Cursor`)
    - `pub fn execute_command(cmd: Subcommand, as_json: bool) -> u8 needs { flatline.workflow.Store, std.sys.Clock, std.sys.Stdio }`
  - `ops/cli/tui_app.blood`:
    - `@derive(Copy, Eq, Show) pub enum OperatorTab { Workflows, DeadLetters, UnknownOutcomes, Barriers }`
    - `@derive(Eq, Show) pub struct OperatorSnapshot { pub workflows: Vec<flatline.workflow.SnapshotEnvelope>, pub dead_letters: Vec<flatline.workflow.ActivityIntent>, pub unknown_outcomes: Vec<flatline.workflow.ActivityIntent>, pub watched_barrier: Option<flatline.workflow.BatchBarrier> }`
    - `@derive(Eq, Show) pub enum StoreCommand { Refresh, ReconcileNotExecuted { idempotency_key: str }, ReconcileFailed { idempotency_key: str, detail: str }, BulkReplayDlq { queue: Option<str> } }`
    - `@derive(Eq, Show) pub enum OperatorMsg { SelectTab(OperatorTab), SelectRow(u64), RequestRefresh, RequestReconcileNotExecuted, RequestReconcileFailed, RequestBulkReplayDlq, Loaded(OperatorSnapshot), ActionCompleted { message: str, snapshot: OperatorSnapshot }, ActionFailed { message: str }, DismissStatus, Quit }`
    - `pub struct OperatorState` (workflows, dead_letters, unknown_outcomes, watched_barrier, active_tab, selected_idx, status_banner, queue_filter, barrier_id)
    - `pub fn load_operator_snapshot(queue_filter: Option<str>, barrier_id: Option<str>) -> OperatorSnapshot needs { flatline.workflow.Store } fails { flatline.workflow.StoreError }`
    - `pub fn execute_store_command(cmd: StoreCommand, queue_filter: Option<str>, barrier_id: Option<str>) -> OperatorMsg needs { flatline.workflow.Store, std.sys.Clock }`
    - `pub fn draw_operator_ui(state: OperatorState, mut v: tui.View<OperatorMsg>)` (sanitizes all untrusted store strings via `terminal.sanitize` before passing to `tui`)
    - `pub fn update_operator_ui(mut state: OperatorState, msg: OperatorMsg) -> (tui.Action, Option<StoreCommand>)` (pure — matches `tui.run`'s pure `on` closure signature!)
    - `pub fn handle_operator_key(ev: terminal.Event) -> tui.Action` (`q` quits cleanly)
    - `pub fn run_tui(queue_filter: Option<str>, barrier_id: Option<str>) -> u8 needs { flatline.workflow.Store, std.sys.Clock, std.sys.Env, std.tasks.Tasks, std.os.Libc, std.os.ExitCleanup, terminal.HostSys, terminal.TermWakeCtlSys, terminal.TermWakeSys }` (runs a background `Store` worker fiber in `scope` receiving `StoreCommand`s, invoking `execute_store_command`, pushing `OperatorMsg` into `inbox`, and calling `waker.wake()`)
  - `ops/cli/main.blood`:
    - `pub fn main() -> u8` (entry point `"flatline.cli.main"` parsing `std.os.args()`, opening SQLite or Postgres store, dispatching `execute_command` or `run_tui`, closing store cleanly on exit).

- [ ] **Step 1: Add `"ops/cli"` to `workspace.blood`, create `ops/cli/package.blood`, lock deps, and write failing tests in `ops/cli/cli_tests.blood`**

Update `workspace.blood` to add `"ops/cli"` to `members` (no extra `Grant` needed because `ops/cli` lists `terminal` as a direct `Dep`).

Create `ops/cli/package.blood`:
```blood
Package {
    name: "flatline.cli"
    entry: "flatline.cli.main"
    ffi: Ffi {}
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]
    test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]
    deps: [
        Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }
        Dep { name: "flatline.store.sqlite", source: .Path { path: "../../stores/sqlite" }, caps: [.Clock, .Fs, .Stdio] }
        Dep { name: "flatline.store.pg", source: .Path { path: "../../stores/pg" }, caps: [.Clock, .Fs, .Net, .Random] }
        Dep { name: "tui", source: .Blood, caps: [.Env], allow_ffi: true }
        Dep { name: "terminal", source: .Blood, caps: [.Env], allow_ffi: true }
        Dep { name: "ui.tokens", source: .Blood }
    ]
}
```
Run `blood pkg lock --offline` (or `blood pkg lock` if needed) to pin `tui`, `terminal`, `ui.tokens`, `ui.doc`, `fuzzy`, etc. in `package.lock`.

Create `ops/cli/cli_tests.blood` (`namespace flatline.cli`) with failing tests:
1. `test "cli parses subcommands, rejects ambiguous or missing backend, and validates reconcile outcomes"` — tests `cli.parse_versioned<Args>` across subcommands (`workflows`, `inspect`, `barrier`, `dlq`, `unknown`, `reconcile`, `replay`, `replay-dlq --dry-run`, `queue-pause`, `queue-resume`, `tui`); asserts `resolve_backend(.None, .None)` and `resolve_backend(.Some("a.db"), .Some("postgres://..."))` both fail `Error`; asserts `parse_reconciliation_outcome("bogus", "", "")` and `parse_reconciliation_outcome("succeeded", "{bad json", "")` fail `Error`, while `"succeeded"` with valid JSON, `"not-executed"`, and `"failed"` succeed.
2. `test "cli subcommands execute against SQLite store with text and json output"` — opens a real `TempDir` `SqliteStore`, seeds a workflow, barrier, `DeadLetter` intent, and `UnknownOutcome` intent, and runs `execute_command` under `std.sys.Stdio.Capture`:
   - `Workflows` (`--json` decodes `Vec<SnapshotEnvelope>`)
   - `Inspect` (shows workflow snapshot, intents, and audit entries)
   - `Barrier` (shows `succeeded`/`failed`/`dead_lettered`/`total` progress)
   - `Dlq` and `Unknown` (lists expected keys)
   - `Reconcile` (`--outcome succeeded --output-json '{"ok":true}'`, verifying intent transitions to `Succeeded` AND outbox signal is enqueued)
   - `ReplayDlq` (`dry_run: true` leaves intent `DeadLetter`; `dry_run: false` replays to `Pending` with `retry_attempt == 0`)
   - `QueuePause` / `QueueStatus` / `QueueResume`
   - Missing `workflow_id` / `barrier_id` returns exit code `1` with error message on stderr.
3. `test "tui operator dashboard renders sanitized state, handles empty lists, and executes reconcile and bulk replay"` — uses `tui.TestApp.new<OperatorMsg>(100, 30)` with `Store.Memory` + `Clock.Test` driving `update_operator_ui` + `execute_store_command`:
   - Empty store: `load_operator_snapshot` + `draw_operator_ui` across all 4 tabs (`Workflows`, `DeadLetters`, `UnknownOutcomes`, `Barriers`) + invoking `RequestReconcileNotExecuted` / `RequestBulkReplayDlq` / `SelectRow(99)` never traps and renders empty-state messaging cleanly.
   - Populated store including an ANSI-escape payload (`"\x1b[31mevil\x1b[0m"` in `error_detail` / `status_tag`): asserts rendered frame contains sanitized text (`"evil"`) with zero raw `0x1b` escape hazard, displays barrier progress, switches tabs, triggers `OperatorMsg.RequestReconcileNotExecuted` -> `execute_store_command` -> `Loaded`/`ActionCompleted` (moving `UnknownOutcome` -> `Pending`), and triggers `OperatorMsg.RequestBulkReplayDlq` -> `execute_store_command` (moving `DeadLetter` -> `Pending`).
4. `@tag("pg") test "cli commands execute cleanly against live Store.Postgres"` — reads `FLATLINE_PG_URL` (fails fast if unset/empty), opens `PgStore` against an isolated schema, seeds a workflow + DLQ intent, runs `execute_command(.Workflows { .. }, true)` and `execute_command(.ReplayDlq { .. }, true)` under `std.sys.Stdio.Capture`, asserts JSON output and Postgres state update.

- [ ] **Step 2: Run offline tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg ops/cli/cli_tests.blood`
Expected: FAIL (unbound `Args`, `Subcommand`, `resolve_backend`, `execute_command`, `OperatorState`, `draw_operator_ui`).

- [ ] **Step 3: Implement `ops/cli/commands.blood`, `ops/cli/tui_app.blood`, and `ops/cli/main.blood`**

- `ops/cli/commands.blood`: implement `Error`, `@derive(cli.Command)` `Args` + `Subcommand`, `resolve_backend`, `parse_reconciliation_outcome` (validating JSON syntax via `std.json.Cursor` for `"succeeded"`), and `execute_command` writing clean human-readable tables or valid JSON (`--json`) to `std.sys.Stdio.write_out` and concise errors to `std.sys.Stdio.eprintln`, returning `0` on success and `1` on store/usage errors.
- `ops/cli/tui_app.blood`: implement `OperatorState`, `load_operator_snapshot`, `execute_store_command`, `draw_operator_ui` (sanitizing all untrusted text via `terminal.sanitize`, rendering header, tab bar, table/list rows, selected detail & action buttons, barrier progress summary, status banner, and key hints), pure `update_operator_ui` (bounds-checked selection, tab switching, emitting `Option<StoreCommand>` for refresh / reconcile / bulk-replay), `handle_operator_key`, and hosted `run_tui` using `scope`, a background `Store` worker fiber, `terminal.WakeChannel`, and `tui.run`.
- `ops/cli/main.blood`: implement `pub fn main() -> u8` providing `std.sys.Host` (plus `std.tasks.PoolTasks`, `std.os.Libc`, `std.os.ExitCleanup`, `terminal.HostSys`, `terminal.TermWakeCtlSys`, `terminal.TermWakeSys` when invoking `run_tui`), parsing `Args` via `cli.parse_versioned("flatline", "0.1.0", std.os.args())`, resolving `Sqlite` vs `Postgres` backend, wiring `Store.Sqlite` or `Store.Postgres`, closing the store cleanly via `defer`, and returning exact exit status.

- [ ] **Step 4: Run verification (offline tests, native binary build, live Postgres CLI test, CI & docs)**

Verify `ops/cli` tests + native binary build:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg ops/cli/cli_tests.blood
OUT="$(mktemp -d)/flatline" && blood --frozen build flatline.cli.main -o "$OUT" && rm -rf "$(dirname "$OUT")"
```
Verify live `@tag("pg")` tests (start disposable `flatline-pg-test` Postgres 16 container on `127.0.0.1:54329` with Colima SSH tunnel if needed, run `FLATLINE_PG_URL=... BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --timeout 120 --tag pg`, then stop tunnel and `docker stop flatline-pg-test`).

Update `.github/workflows/ci.yml`, `AGENTS.md`, and `README.md`:
- `.github/workflows/ci.yml`: add a step in `check-and-test` verifying `blood --frozen build flatline.cli.main -o "$RUNNER_TEMP/flatline"` links cleanly on Linux CI.
- `AGENTS.md` and `README.md`: add `ops/telemetry/` (`flatline.telemetry`), `ops/admin/` (`flatline.admin`), and `ops/cli/` (`flatline.cli`) to workspace layout, document Milestone 4 complete across all 10 packages, and note pre-alpha `pkg/http`/`pkg/otel`/`pkg/pg` TLS/crypto caution accurately.

Run the complete workspace finish gate:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
```
Expected: All exit `0`, `0` errors, `0` warnings, `0` dead code, native CLI binary builds cleanly, and every offline and live Postgres test passes.

- [ ] **Step 5: Commit**

```sh
git add workspace.blood package.lock ops/cli/ .github/workflows/ci.yml AGENTS.md README.md
git commit -m "feat(cli): add flatline.cli operator CLI/TUI, CI binary build check, and M4 docs"
```
