# Flatline Milestone 4a (`flatline.store.pg`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `flatline.store.pg` (`stores/pg/`), a multi-worker PostgreSQL implementation of Flatline's 29-op `Store` service using `pkg/pg` and `pkg/sql.pg.Pool` with `SELECT ... FOR UPDATE SKIP LOCKED`, atomic outbox signals, and full `flatline.store.conformance` + CI verification.

**Architecture:** `PgStore` wraps a bounded `sql.pg.Pool` and exposes `pub layer Store.Postgres(store: PgStore): flatline.workflow.Store`. Every mutating operation runs inside a scoped `pg.Conn.tx` on a checked-out `sql.pg.Lease` (always released back to the pool on both success and failure), using XOR-biased order-preserving `u64 <-> BIGINT` encoding, `COLLATE "C"` keys for deterministic bytewise ordering matching `Store.Memory`/`Store.Sqlite`, `FOR UPDATE SKIP LOCKED` for contention-free distributed claiming/sweeps, `FOR UPDATE` + `ON CONFLICT` for race-free OCC/dedupe/barrier updates, and per-workflow `pg_advisory_xact_lock` for contiguous `audit_log.seq` assignment.

**Tech Stack:** Blood `0.0.25`, `flatline.workflow`, `pkg/pg`, `pkg/sql`, `pkg/sql.pg`, `pkg/pool`, `flatline.store.conformance`, `flatline.runner` (test dep), PostgreSQL 16 (live `@tag("pg")` tests & CI service container).

**Spec:** [docs/superpowers/specs/2026-12-29-flatline-platform-design.md](../../docs/superpowers/specs/2026-12-29-flatline-platform-design.md) (Sections 5.2, 5.3, 5.6, and 6).

## Global Constraints

- **Pinned toolchain:** Blood `0.0.25` (`workspace.blood`, Clang 16+); `blood-lint.json` (`{"lexicon": true}`) remains unchanged and clean (`0` errors, `0` warnings, `0` dead code).
- **Ecosystem first:** Build on Blood's `pkg/pg`, `pkg/sql.pg` (`sql.pg.Pool`, `sql.pg.PoolConfig`, `sql.pg.Lease`), and `pkg/pool`; do not reimplement connection pooling or wire-protocol parsing.
- **Strict capability grants:** `stores/pg/package.blood` declares minimal `caps: [.Clock, .Fs, .Net, .Random]` and `test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]`; transitive `pg` TLS grants (`tls`, `tls.io`) are declared explicitly in `workspace.blood`.
- **Pre-alpha caution:** Document clearly that `pkg/pg` uses Blood's unaudited pre-alpha `std.crypto` (SCRAM-SHA-256) and optional `pkg/tls`; core packages (`state`, `workflow`, `patterns`, `runner`) remain completely free of crypto/TLS deps.
- **Safety invariants:** Never silently retry `UnknownOutcome` (`reconcile_intent_record` is the sole exit); enforce `expected_revision` OCC, immutable `workflows.dedupe_key`, monotonic `attempt` fencing vs resettable `retry_attempt`, atomic outbox signal insertion, and `DeadLettered -> Succeeded | Failed` barrier convergence.
- **No silent-pass `@tag("pg")` tests:** Live Postgres tests are tagged `@tag("pg")` and read `FLATLINE_PG_URL` from `std.sys.Env.var("FLATLINE_PG_URL")`; they fail fast if `FLATLINE_PG_URL` is unset or empty. Offline runs pass `--skip-tag pg`; live Postgres runs pass `--tag pg`.
- **Blood `0.0.25` ownership & visibility rules:** Every item is explicitly `pub` or `priv`; linear handles (`PgStore`, `sql.pg.Lease`, `pg.Conn`, `Task`) are consumed via qualified calls with explicit `move` on every path (including errors); no `catch { _ => () }`; no unchecked indexing/slicing/casts on untrusted or SQL-decoded data.

## Review Focus

1. **Multi-worker `FOR UPDATE SKIP LOCKED` contention (`claim_next_due`, `claim_pending_signals`, `claim_due_timers`, `recover_expired`):** Concurrent `Tasks.Pool` workers sharing one `PgStore` (`max_size >= 4`) must never double-claim an intent/signal, double-fire a timer, double-recover an expired lease, or deadlock; every eligible row must be claimed by at most one worker and all rows eventually drained. *(Pinned by Task 3, Steps 1–2.)*
2. **Concurrent same-workflow write races (`create_workflow` dedupe race, `commit_transition` OCC conflict, parallel `audit_log.seq` writes, `record_child_outcome` barrier race):** Racing `create_workflow` with the same `dedupe_key` must produce one `Created` and one `Deduplicated` (never a raw Postgres `23505` `Backend` error); racing `commit_transition` at the same `expected_revision` must yield one `Ok` and one `StoreError.Conflict`; concurrent same-workflow audits must produce contiguous `1..N` sequences without PK collisions; concurrent child completions on one barrier must converge to exact counts with one completion signal at `revision == 1`. *(Pinned by Task 3, Steps 1–2.)*
3. **Full-range `u64` boundaries (`0`, `i64.MAX`, `i64.MAX + 1`, `u64.MAX`) and non-C server `LC_COLLATE`:** XOR-biased `BIGINT` encoding must round-trip all boundary values and preserve unsigned SQL `<=` / `ORDER BY` ordering (including `u64.MAX` timers remaining `Scheduled` at `now_ns = 1000` and `limit = u64.MAX` clamping safely to `i64.MAX`), and `COLLATE "C"` columns must keep string tie-breaking bytewise-identical to `Store.Memory` and `Store.Sqlite` even on `en_US.utf8` databases. *(Pinned by Task 1, Step 1 & Task 2, Step 1.)*
4. **Transaction rollback, connection-pool health after errors, and PgBouncer unnamed mode (`stmt_cache: .Off`):** Failed transactions (`Conflict`, `AlreadyExists`, `AlreadyProcessed`, `InvalidState`, `NotFound`) must roll back all partial writes and return pooled connections in `TxStatus.Idle` without leaking pool permits (`Pool.stats().in_use == 0`), and `PgStore.open` with `sql.pg.PoolConfig { pg: cfg, stmt_cache: .Off }` must execute all store operations cleanly with zero prepared-statement cache usage. *(Pinned by Task 2, Step 1.)*
5. **Concurrent multi-node `init_schema` startup and `PgStore` close/reopen durability:** Concurrent `PgStore.open` calls against a fresh database must serialize via `pg_advisory_xact_lock` without Postgres catalog `23505` errors, and closing/reopening `PgStore` must preserve workflows (with immutable `dedupe_key`), `InFlight`/`UnknownOutcome`/`DeadLetter` intents, `u64.MAX` `Scheduled` timers, leased `InFlight` signals, converging barriers, paused queues, and audit logs. *(Pinned by Task 2, Step 1 & Task 3, Step 1.)*

---

## File Map

| File | Responsibility |
|---|---|
| `workspace.blood` | Register `"stores/pg"` workspace member and `pg -> tls` / `pg -> tls.io` capability grants |
| `package.lock` | Lock `pg`, `sql`, `sql.pg`, `pool`, `tls`, `tls.io` at pinned `v0.0.25` |
| `stores/pg/package.blood` | `flatline.store.pg` manifest (`caps`, `test_caps`, `deps`, `test_deps`) |
| `stores/pg/schema.blood` | `SCHEMA_VERSION`, XOR-biased `u64_to_sql_i64` / `sql_i64_to_u64`, PostgreSQL `SCHEMA_DDL` (`COLLATE "C"`, `BOOLEAN`, unique constraints & composite indexes), advisory-locked idempotent `init_schema` |
| `stores/pg/codec.blood` | Typed `pg.Param` encoders, `pg.QueryResult` cell & row decoders, enum string codecs, `pg.Error` / `sql.Error` -> `StoreError` mappers, shared pure `Store` precondition validators |
| `stores/pg/store.blood` | `PgStore` (`open`, `open_url`, `from_pool`, `stats`, `clear`, `close`), pooled `with_conn` / `with_tx` lease wrappers, sorted advisory-locked `push_audit_tx`, all 29 `Store` ops with `FOR UPDATE` / `FOR UPDATE SKIP LOCKED` / `ON CONFLICT`, `layer Store.Postgres` |
| `stores/pg/pg_tests.blood` | Offline unit & VM fuzz tests (no `@tag("pg")`) + live PostgreSQL `@tag("pg")` tests (schema, `verify_store_conformance`, rollback/PgBouncer/restart durability, multi-worker concurrency races, `flatline.runner` E2E) |
| `.github/workflows/ci.yml` | Add `--skip-tag pg` to offline test job and add `postgres-conformance` CI job backed by `postgres:16` |
| `AGENTS.md`, `README.md` | Document `flatline.store.pg`, `--skip-tag pg` offline gate, and live `--tag pg` Postgres verification commands |

---

### Task 1: Workspace Manifest, `flatline.store.pg` Package Scaffold, Postgres Schema DDL, and Pure Codecs

**Files:**
- Modify: `workspace.blood`
- Modify: `package.lock`
- Create: `stores/pg/package.blood`
- Create: `stores/pg/schema.blood`
- Create: `stores/pg/codec.blood`
- Create: `stores/pg/pg_tests.blood`

**Interfaces:**
- Consumes: `flatline.workflow` types (`SnapshotEnvelope`, `ActivityIntent`, `ActivityStatus`, `TimerRecord`, `TimerKind`, `TimerStatus`, `CronMissedPolicy`, `SignalRecord`, `SignalStatus`, `BatchBarrier`, `ChildOutcome`, `AuditEntry`, `AuditKind`, `StoreError`, `compute_next_cron_ns`), `pg` (`Conn`, `Param`, `QueryResult`, `Error`, `ServerError`, `PrepareMode`, `INT4`, `INT8`, `TEXT`, `BOOL`, `encode_bool`, `decode_bool`, `decode_i32`, `decode_i64`), `sql` (`Error`), `sql.pg` (`Pool`, `PoolConfig`).
- Produces:
  - `stores/pg/schema.blood` (`namespace flatline.store.pg`):
    - `pub const SCHEMA_VERSION: u32 = 1`
    - `pub fn u64_to_sql_i64(v: u64) -> i64`
    - `pub fn sql_i64_to_u64(v: i64) -> u64`
    - `pub fn init_schema(mut conn: pg.Conn) needs { std.sys.Net, std.sys.Poll } fails { pg.Error }`
    - `priv const SCHEMA_DDL: str` and `priv const SCHEMA_LOCK_KEY: i64` (callable/inspectable via sibling test helpers if needed)
  - `stores/pg/codec.blood` (`namespace flatline.store.pg`):
    - Column lists: `priv const WORKFLOW_COLS: str`, `INTENT_COLS: str`, `TIMER_COLS: str`, `SIGNAL_COLS: str`, `BARRIER_COLS: str`
    - Param encoders: `priv fn param_text(s: str) -> pg.Param`, `param_nullable_text(s: str) -> pg.Param`, `param_i64(v: i64) -> pg.Param`, `param_u64(v: u64) -> pg.Param`, `param_i32(v: i32) -> pg.Param`, `param_bool(v: bool) -> pg.Param`, `clamp_limit_i64(limit: u64) -> i64`
    - Cell & row decoders: `priv fn cell_str`, `cell_nullable_str`, `cell_i64`, `cell_u64`, `cell_u32`, `cell_i32`, `cell_bool`, `decode_workflow_row`, `decode_intent_row`, `decode_audit_row`, `decode_timer_row`, `decode_signal_row`, `decode_barrier_row`
    - Enum string codecs: `activity_status_{to,from}_str`, `timer_status_{to,from}_str`, `cron_missed_{to,from}_str`, `child_outcome_{to,from}_str`, `signal_status_{to,from}_str`, `audit_kind_{to,from}_str`
    - Error mappers: `priv fn map_pg_err(err: pg.Error) -> flatline.workflow.StoreError`, `priv fn map_sql_err(pool: sql.pg.Pool, err: sql.Error) -> flatline.workflow.StoreError`
    - Precondition validators: `validate_lease_args`, `validate_intent_fields`, `validate_initial_intent`, `validate_timer`, `validate_initial_signal`, `validate_barrier`, `intent_outbox_signal`

- [ ] **Step 1: Wire `workspace.blood`, `stores/pg/package.blood`, lock deps, and write failing offline tests in `stores/pg/pg_tests.blood`**

Update `workspace.blood` to add `"stores/pg"` to `members` and add:
```blood
    grants: [
        Grant { via: ["pg", "tls"], caps: [.Fs] }
        Grant { via: ["pg", "tls.io"], caps: [.Fs, .Net] }
    ]
```

Create `stores/pg/package.blood`:
```blood
Package {
    name: "flatline.store.pg"
    caps: [.Clock, .Fs, .Net, .Random]
    test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]
    deps: [
        Dep { name: "flatline.workflow", source: .Path { path: "../../workflow" }, caps: [.Clock] }
        Dep { name: "pg", source: .Blood, caps: [.Clock, .Fs, .Net, .Random] }
        Dep { name: "sql", source: .Blood, caps: [.Clock] }
        Dep { name: "sql.pg", source: .Blood, caps: [.Clock, .Fs, .Net, .Random] }
        Dep { name: "pool", source: .Blood }
    ]
    test_deps: [
        Dep { name: "flatline.store.conformance", source: .Path { path: "../conformance" }, caps: [.Clock] }
        Dep { name: "flatline.runner", source: .Path { path: "../../runner" }, caps: [.Clock, .Scheduler] }
        Dep { name: "schedule", source: .Blood, caps: [.Clock] }
    ]
}
```

Run `blood pkg lock` (with `--offline` if cached, otherwise normal `blood pkg lock`) so `package.lock` pins `pg`, `sql`, `sql.pg`, `pool`, `tls`, and `tls.io` at `v0.0.25`.

Create `stores/pg/pg_tests.blood` (`namespace flatline.store.pg` so sibling tests can test both public schema APIs and private codec/validator helpers unqualified) with failing offline tests:
- `test "u64_to_sql_i64 preserves round-trip and unsigned ordering at boundaries"` — asserts exact encodings for `0` (`std.i64.MIN`), `std.i64.MAX.to_u64()` (`-1`), `std.i64.MAX.to_u64() + 1` (`0`), `std.u64.MAX` (`std.i64.MAX`), round-trip, and strict monotonic ordering.
- `@tag("vm_only") test "u64_to_sql_i64 preserves unsigned order across fuzzed pairs" (seed: u64, mut t: std.Tape)` — asserts round-trip and `(a < b) == (ea < eb)` / `(a == b) == (ea == eb)` across drawn `u64` pairs.
- `test "pg schema ddl defines all 8 domain tables, COLLATE C keys, and composite indexes"` — asserts `SCHEMA_VERSION == 1`, checks `SCHEMA_DDL` contains `schema_meta`, `workflows`, `intents`, `timers`, `signals`, `barriers`, `barrier_children`, `queues`, `audit_log`, `COLLATE "C"`, `dedupe_key TEXT UNIQUE`, `BOOLEAN`, and all 7 composite indexes (`idx_workflows_filter`, `idx_intents_queue_due`, `idx_intents_inflight_lease`, `idx_intents_workflow`, `idx_intents_dead_letter`, `idx_timers_due`, `idx_signals_claim`).
- `test "pg codecs round-trip enums, params, row decoders, and reject malformed SQL cells"` — tests all 6 enum round-trips + unknown string -> `StoreError.Backend`; tests `clamp_limit_i64(0) == 0`, `clamp_limit_i64(std.u64.MAX) == std.i64.MAX`; tests `param_nullable_text("")` is `Null` and `param_u64(0)` encodes `"-9223372036854775808"`; tests `decode_workflow_row` / `decode_intent_row` / `decode_timer_row` / `decode_signal_row` / `decode_barrier_row` / `decode_audit_row` on constructed `pg.QueryResult` values including `NULL` `dedupe_key`, `u64.MAX` timestamps, invalid UTF-8 bytes (`[0xffu8]`), out-of-range `u32` (`"-1"` and `"4294967296"`), and invalid bool (`"maybe"`).
- `test "pg validators reject invalid lease, intent, timer, signal, and barrier inputs"` — asserts typed `StoreError.InvalidState` for empty owner, zero TTL, non-`Pending` initial intent, `cron` timer with `fire_at_ns > i64.MAX` or invalid cron expression, non-`Pending` signal, and zero-total or non-zero-counter barrier.

- [ ] **Step 2: Run tests to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test stores/pg/pg_tests.blood`
Expected: FAIL (unbound `u64_to_sql_i64`, `SCHEMA_VERSION`, `SCHEMA_DDL`, codec and validator symbols).

- [ ] **Step 3: Implement `stores/pg/schema.blood` and `stores/pg/codec.blood`**

In `stores/pg/schema.blood`:
- Implement `SCHEMA_VERSION`, `U64_SIGN_BIAS`, `u64_to_sql_i64`, `sql_i64_to_u64`, `SCHEMA_LOCK_KEY: i64 = 7_345_291_042_184_930_117`, and PostgreSQL `SCHEMA_DDL`:
  - All 8 domain tables (`workflows`, `intents`, `timers`, `signals`, `barriers`, `barrier_children`, `queues`, `audit_log`) + `schema_meta`, matching `stores/sqlite/schema.blood` column-for-column except using PostgreSQL native types (`BIGINT`, `INTEGER`, `BOOLEAN`, `TEXT`) and `COLLATE "C"` on every ordered ID/key/filter text column (`workflow_id`, `workflow_type`, `parent_workflow_id`, `status_tag`, `idempotency_key`, `queue`, `timer_id`, `signal_id`, `barrier_id`, `child_workflow_id`).
  - `workflows.dedupe_key TEXT UNIQUE` (nullable so multiple empty-dedupe workflows store `NULL` while duplicate non-empty keys are rejected by Postgres `UNIQUE`).
  - Composite indexes matching `stores/sqlite/schema.blood`, plus `idx_intents_queue_due` ordered `(queue, status, priority DESC, next_attempt_at_ns ASC, created_at_ns ASC, idempotency_key ASC)` tuned directly for `claim_next_due`'s `FOR UPDATE SKIP LOCKED` query.
- Implement `init_schema(mut conn: pg.Conn) needs { std.sys.Net, std.sys.Poll } fails { pg.Error }`: inside `conn.tx`, acquire `SELECT pg_advisory_xact_lock($1)` with `SCHEMA_LOCK_KEY` (unnamed `PrepareMode.None`), run `conn.simple_query(SCHEMA_DDL)?`, and upsert `schema_meta` via `INSERT INTO schema_meta (key, value) VALUES ('schema_version', $1) ON CONFLICT (key) DO NOTHING`.

In `stores/pg/codec.blood`:
- Implement explicit OID parameter helpers (`param_text` via `pg.Param.ext(pg.TEXT, false, ...)`, `param_nullable_text` -> `pg.Param.null()` for `""`, `param_i64` via `pg.INT8`, `param_u64` via `u64_to_sql_i64` + `pg.INT8`, `param_i32` via `pg.INT4`, `param_bool` via `pg.BOOL` + `pg.encode_bool`) and `clamp_limit_i64`.
- Implement `QueryResult` cell readers using `rs.rows.get_view(row)` and `row_cells.get_view(col)` (zero silent clones), UTF-8 decoding via `std.text.from_utf8_slice`, `pg.decode_i64` / `pg.decode_i32` / `pg.decode_bool`, bounds-checked `u32`, and full row decoders + enum string codecs + precondition validators matching `stores/sqlite/store.blood` semantics exactly.
- Implement `map_pg_err(err)` and `map_sql_err(pool, err)` (incorporating `pool.last_server_error()` into `StoreError.Backend { detail }` when present).

- [ ] **Step 4: Verify offline tests, check, and lint pass**

Run:
```sh
blood --frozen check
blood --frozen lint
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test stores/pg/pg_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100 stores/pg/pg_tests.blood
```
Expected: All exit `0`; offline `stores/pg/pg_tests.blood` tests and 100 VM fuzz seeds pass (`0` errors, `0` warnings). (Note: `blood --frozen lint --dead` is checked once Task 2 wires all codecs into `store.blood`.)

- [ ] **Step 5: Commit**

```sh
git add workspace.blood package.lock stores/pg/package.blood stores/pg/schema.blood stores/pg/codec.blood stores/pg/pg_tests.blood
git commit -m "feat(store.pg): scaffold flatline.store.pg schema, codecs, and offline tests"
```

---

### Task 2: `PgStore` Connection Pool Wrapper, Full 29-Op `Store.Postgres` Layer, and Live Conformance

**Files:**
- Create: `stores/pg/store.blood`
- Modify: `stores/pg/pg_tests.blood`

**Interfaces:**
- Consumes: All symbols from Task 1 (`stores/pg/schema.blood`, `stores/pg/codec.blood`) plus `flatline.workflow` (`Store`, `StoreError`, `WorkflowFilter`, `CreateWorkflowResult`, `CommitTransitionRequest`, `ReconciliationOutcome`, `make_timer_signal_id`, `next_cron_fire_ns`, `make_barrier_signal_id`, `make_intent_outbox_signal`) and `sql.pg` (`Pool`, `PoolConfig`, `Lease`).
- Produces (`stores/pg/store.blood`, `namespace flatline.store.pg`):
  - `pub struct PgStore` (wrapping `priv pool: sql.pg.Pool`; structurally `Shareable`, linearly tracked by `Pool`)
  - `pub fn PgStore.open(config: sql.pg.PoolConfig) -> PgStore needs { std.sys.Net, std.sys.Dns, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots } fails { flatline.workflow.StoreError }`
  - `pub fn PgStore.open_url(url: str) -> PgStore needs { std.sys.Net, std.sys.Dns, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots } fails { flatline.workflow.StoreError }`
  - `pub fn PgStore.from_pool(move pool: sql.pg.Pool) -> PgStore needs { std.sys.Net, std.sys.Dns, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots } fails { flatline.workflow.StoreError }`
  - `pub fn PgStore.stats(s: PgStore) -> pool.Stats`
  - `pub fn PgStore.clear(s: PgStore) needs { std.sys.Net, std.sys.Dns, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots } fails { flatline.workflow.StoreError }`
  - `pub fn PgStore.close(move s: PgStore) needs { std.sys.Net, std.sys.Poll }`
  - `pub layer Store.Postgres(store: PgStore): flatline.workflow.Store needs { std.sys.Net, std.sys.Dns, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots }`

- [ ] **Step 1: Add failing offline URL-validation test and live `@tag("pg")` schema, conformance, rollback/PgBouncer, and restart durability tests to `stores/pg/pg_tests.blood`**

Add helper `priv fn require_pg_url() -> str needs { std.sys.Env, std.test.Asserts }` that reads `std.sys.Env.var("FLATLINE_PG_URL")` and fails fast (`assert false`) if `.None` or empty.

Add tests:
1. Offline (no `@tag("pg")`):
   - `test "pg open_url rejects invalid URLs and unsupported sslmode cleanly"` — calls `PgStore.open_url("not-a-url")` and `PgStore.open_url("postgres://u:p@127.0.0.1:5432/db?sslmode=verify-ca")` under minimal host layers (`Net.Live`, `Dns.Live`, `Poll.Live`, `Clock.Live`, `Random.Live`, `TlsRoots.Empty`), asserting `.Err(StoreError.Backend { .. })` without leaking.
2. Live Postgres (`@tag("pg")`):
   - `@tag("pg") test "pg init_schema is idempotent and enforces u64.MAX ordering and COLLATE C"` — connects via `PgStore.open_url`, verifies `schema_meta.schema_version == "1"`, all 8 domain tables and 7 indexes exist in `pg_tables`/`pg_indexes`, nullable `dedupe_key` allows multiple `NULL`s and rejects duplicate non-empty keys (`23505`), `u64.MAX` sorts after `0` and is excluded by `<= 1000`, and `list_workflows` orders `"wf-A"`, `"wf-a"`, `"wf_a"` in bytewise `COLLATE "C"` order regardless of database locale.
   - `@tag("pg") test "pg store passes full flatline.store.conformance suite"` — opens `PgStore`, clears tables, provides `Net.Live`, `Dns.Live`, `Poll.Live`, `Random.Live`, `TlsRoots.Live`, `Clock.Test`, and `Store.Postgres(store)`, and runs `flatline.store.conformance.verify_store_conformance { store.clear() catch { _ => assert false } }`.
   - `@tag("pg") test "pg store rolls back failed transactions cleanly and works under PgBouncer stmt_cache Off"` — constructs `sql.pg.PoolConfig { pg: cfg, max_size: 1, stmt_cache: .Off }`, opens `PgStore.open(pool_cfg)`, triggers `Conflict`, `AlreadyExists`, `AlreadyProcessed`, `InvalidState`, and `NotFound` errors, verifies zero partial mutations committed, `store.stats().in_use == 0`, `store.stats().hits > 0` (connection reused on subsequent calls), and checks out the reused connection via `store.pool` asserting `lease.conn.cached_stmt_count() == 0` and `SELECT COUNT(*) FROM pg_prepared_statements` returns `0`.
   - `@tag("pg") test "pg store persists full durable state across close and reopen"` — Phase 1 creates workflow with `dedupe_key`, commits transition with 2 intents (one heartbeated with `progress_json`, one expiring), pauses a queue, schedules a `Cron` timer + a `std.u64.MAX` `OneShot` timer, enqueues + leases an `InFlight` signal and a `Pending` signal, creates a 2-child `BatchBarrier` with child-1 `DeadLettered`, then closes `PgStore`. Phase 2 opens a fresh `PgStore` against the same URL and positively asserts every artifact survived (including immutable `dedupe_key`, `tmr-max-restart` still `Scheduled` at `std.u64.MAX`, leased `InFlight` signal with owner/expiry, expired intent recovery -> `UnknownOutcome`, cron `SkipToNext` firing, barrier convergence `DeadLettered -> Succeeded`, paused queue state, and contiguous `audit_log`).

- [ ] **Step 2: Run offline test to verify RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg stores/pg/pg_tests.blood`
Expected: FAIL (unbound `PgStore`, `Store.Postgres`).

- [ ] **Step 3: Implement `stores/pg/store.blood`**

Implement `PgStore` and all 29 `Store` operations in `stores/pg/store.blood`:
- Pooled helpers `with_conn` and `with_tx` that acquire a `sql.pg.Lease`, execute inside `lease.conn` / `lease.conn.tx`, and unconditionally call `sql.pg.Pool.release(pool, move lease)` on every exit path before propagating errors.
- `PgStore.from_pool(move pool)`: runs `init_schema` via `with_conn`; on `.Err(err)`, closes `move pool` before failing `err`.
- `PgStore.open(config)` and `PgStore.open_url(url)`: validate URL/config, open `sql.pg.Pool`, delegate to `PgStore.from_pool`.
- `PgStore.clear(s)`: deletes all rows from the 8 domain tables inside one `with_tx` while preserving `schema_meta`.
- `PgStore.close(move s)`: unpacks `s.pool` and calls `sql.pg.Pool.close(move pool)`.
- Static non-zero `priv const STMT_*: u64` IDs for every fixed SQL query (`stmt_id = 0` + `PrepareMode.None` for dynamic `list_workflows`), passed with `pg.PrepareMode.Auto` so `pg.Conn` caches automatically on direct connections and executes unnamed automatically when `stmt_cache: .Off` / `prepare: .None`.
- Per-workflow audit lock: `priv const AUDIT_LOCK_SALT: i64 = 7731`; `lock_workflow_audit_tx(mut tx, workflow_id)` runs `SELECT pg_advisory_xact_lock(hashtextextended($1, $2))` before `SELECT MAX(seq) FROM audit_log WHERE workflow_id = $1` + `INSERT INTO audit_log`; multi-workflow sweeps (`recover_expired_tx`, `claim_due_timers_tx`) sort distinct `workflow_id`s and pre-acquire advisory locks in deterministic sorted order to prevent deadlocks.
- Postgres locking & race-free SQL semantics across all 29 ops:
  - `create_workflow`: run pure validation before acquiring a connection; check `dedupe_key` fast path and `workflow_id`; insert with `ON CONFLICT DO NOTHING RETURNING workflow_id`; on 0 rows returned, re-check `dedupe_key` (`Deduplicated`) else `AlreadyExists`.
  - `commit_transition` / `commit_noop_transition`: lock workflow row with `SELECT ... FROM workflows WHERE workflow_id = $1 FOR UPDATE`; lock `ack_signal_id` row with `SELECT workflow_id, status FROM signals WHERE signal_id = $1 FOR UPDATE`; enforce `dedupe_key` immutability (`""` preserves, non-empty mismatch fails `InvalidState`); insert intents/timers/barrier with `ON CONFLICT DO NOTHING` checking `rows_affected == 0` -> `AlreadyExists`.
  - `claim_next_due`: validate lease args before checkout; check `SELECT paused FROM queues WHERE queue = $1 FOR KEY SHARE`; select ready candidate with `WHERE queue = $1 AND status = 'Pending' AND next_attempt_at_ns <= $2 ORDER BY priority DESC, next_attempt_at_ns ASC, created_at_ns ASC, idempotency_key ASC LIMIT 1 FOR UPDATE SKIP LOCKED`; update locked row with saturating `attempt + 1`.
  - `claim_pending_signals`: validate lease args and `limit == 0` before checkout; select with `FOR UPDATE SKIP LOCKED` (workflow-scoped or global); update locked rows to `InFlight`.
  - `claim_due_timers`: select due `Scheduled` timers with `FOR UPDATE SKIP LOCKED`; pre-lock distinct `workflow_id`s in sorted order; update timers, insert outbox signals with `ON CONFLICT (signal_id) DO NOTHING`, append `TimerFired` audits.
  - `recover_expired`: select expired `InFlight` intents with `FOR UPDATE SKIP LOCKED`; pre-lock distinct `workflow_id`s in sorted order; transition to `UnknownOutcome`, insert canonical outbox signals with `ON CONFLICT (signal_id) DO NOTHING`, append `LeaseRecovered` audits.
  - Point-lookup mutators (`claim_intent`, `heartbeat_intent`, `update_intent`, `reconcile_intent_record`, `replay_dead_letter`, `cancel_timer`, `ack_signal`, `record_child_outcome`): lock target row with `FOR UPDATE` before state checks and mutations; `enqueue_signal` uses `INSERT ... ON CONFLICT (signal_id) DO NOTHING` returning `rows_affected > 0`; `set_queue_paused` and `barrier_children` use `ON CONFLICT (...) DO UPDATE`.
- Run pure validations (`validate_lease_args`, `validate_intent_fields`, `validate_timer`, `validate_initial_signal`, `validate_barrier`, `limit == 0`, empty `queue`/`dedupe_key`) BEFORE checking out a connection from the pool.

- [ ] **Step 4: Run offline checks AND live Docker PostgreSQL 16 conformance tests**

Start a disposable local PostgreSQL 16 container for verification (stopping/removing it once Task 3 finishes, or reusing it across Tasks 2–3):
```sh
docker run -d --rm --name flatline-pg-test \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=flatline_test \
  -p 127.0.0.1:54329:5432 postgres:16
# Wait until pg_isready -h 127.0.0.1 -p 54329 -U postgres succeeds
```

Run verification:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg stores/pg/pg_tests.blood
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:54329/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg stores/pg/pg_tests.blood
```
Expected: All exit `0`; `0` dead code; `Store.Postgres` passes the full `verify_store_conformance` suite, schema test, rollback + PgBouncer `stmt_cache: .Off` test, and close/reopen durability test against live Postgres 16.

- [ ] **Step 5: Commit**

```sh
git add stores/pg/store.blood stores/pg/pg_tests.blood
git commit -m "feat(store.pg): implement PgStore and 29-op Store.Postgres layer with conformance"
```

---

### Task 3: Multi-Worker `SKIP LOCKED` Concurrency Proofs, `flatline.runner` E2E, CI Postgres Job, and Docs

**Files:**
- Modify: `stores/pg/pg_tests.blood`
- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `PgStore`, `Store.Postgres` from Task 2; `flatline.runner` (`RunnerConfig`, `QueueConfig`, `ActivityExecutor`, `WorkflowDriver`, `ActivityContext`, `ActivityOutcome`, `run_until_cancelled`); `std.tasks.Tasks.Pool`, `std.tasks.CancelSource`.
- Produces: Multi-worker concurrency & E2E verification tests in `stores/pg/pg_tests.blood`, live Postgres 16 CI job in `.github/workflows/ci.yml`, updated workspace docs in `AGENTS.md` and `README.md`.

- [ ] **Step 1: Add multi-worker `Tasks.Pool` concurrency tests and `flatline.runner` + `Store.Postgres` E2E test to `stores/pg/pg_tests.blood`**

Add `@tag("pg")` tests sharing one `PgStore` (`max_size: 8`) across `std.tasks.Tasks.Pool(4)`:
1. `@tag("pg") test "pg store concurrent SKIP LOCKED claiming never double-claims intents, signals, timers, or expired leases"`
   - Seeds 24 `Pending` intents, 24 `Pending` signals, 16 due `OneShot` timers, and 16 expired `InFlight` intents across multiple workflows.
   - Forks 4 concurrent workers under `Tasks.Pool(4)` looping `claim_next_due`, `claim_pending_signals(..., limit: 2)`, `claim_due_timers(..., limit: 2)`, and `recover_expired(.None, ..., limit: 2)` until drained (never asserting inside `fork`; returning collected IDs from each worker).
   - Verifies outside `scope` that every worker returned `.Ok(...)`, total claimed counts equal `24`, `24`, `16`, and `16` respectively, and every collected key/ID across all workers is 100% unique (zero duplicates, zero lost items, zero deadlocks).
2. `@tag("pg") test "pg store serializes concurrent dedupe, OCC commit conflicts, same-workflow audits, and barrier convergence"`
   - **Dedupe race:** 4 concurrent workers call `create_workflow` with distinct `workflow_id`s and the SAME `dedupe_key`; asserts exactly `1` `Created` and `3` `Deduplicated` pointing to the winner's `workflow_id` (zero `Backend` errors).
   - **OCC race:** 4 concurrent workers call `commit_transition` against the same workflow at `expected_revision = 0 -> 1`; asserts exactly `1` `.Ok(())` and `3` `.Err(StoreError.Conflict { expected_revision: 0, actual_revision: 1 })`.
   - **Same-workflow audit race:** 4 concurrent workers each append 5 audit entries to the same `workflow_id`; asserts `audit_log` contains contiguous `seq == 1..N` with zero PK collisions.
   - **Barrier convergence race:** creates a 12-child `BatchBarrier` and forks 4 workers recording 3 children each concurrently (mixing `Succeeded` and `Failed`); asserts final barrier has `completed == true`, `revision == 1`, exact `succeeded + failed == 12`, and exactly 1 barrier completion signal enqueued.
3. `@tag("pg") test "pg store concurrent init_schema across fresh connections succeeds without catalog races"`
   - Forks 4 concurrent tasks each calling `PgStore.open_url(url)` + `PgStore.close` simultaneously; asserts all 4 succeed without errors.
4. `@tag("pg") test "pg runner executes multi-worker workflow end-to-end on Store.Postgres"`
   - Wires `Store.Postgres(store)` (`max_size: 8`) + `Tasks.Pool(4)` + `Clock.Live` with a real `ActivityExecutor` and `WorkflowDriver` (following `runner/runner_tests.blood`'s linear `ActivityContext` handling and LIFO `defer` shutdown pattern) executing a 2-step workflow (activity 1 -> outbox signal -> activity 2 -> completion), cancels `CancelSource` once the workflow reaches `status_tag == "Completed"`, asserts clean `run_until_cancelled` drain, `revision == 3`, both intents `Succeeded`, and full audit trail persisted in Postgres.

- [ ] **Step 2: Run the new concurrency & E2E tests against live Docker Postgres 16 (and `--tsan`)**

Ensure the disposable `flatline-pg-test` Postgres 16 container from Task 2 is running (or start it if stopped), then run:
```sh
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:54329/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg stores/pg/pg_tests.blood
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:54329/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg stores/pg/pg_tests.blood
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:54329/flatline_test?sslmode=disable" \
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tsan --tag pg stores/pg/pg_tests.blood
```
Expected: All live `@tag("pg")` tests pass cleanly under dev, `--release --guard=underflow`, and `--tsan` (zero race conditions, zero underflows, zero failures). Stop the disposable Docker container (`docker stop flatline-pg-test`) once verification completes.

- [ ] **Step 3: Update `.github/workflows/ci.yml`, `AGENTS.md`, and `README.md`**

- `.github/workflows/ci.yml`:
  - Update the existing `check-and-test` job's test step to pass `--skip-tag pg` on the offline workspace test commands:
    - `blood --frozen test --skip-tag pg`
    - `BLOOD_TEST_VM=1 blood --frozen test --skip-tag pg`
    - `blood --frozen test --engine vm --seeds 0:100`
    - `blood --frozen test --engine vm state/state_tests.blood`
    - `blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg`
  - Add a `postgres-conformance` job (`runs-on: ubuntu-24.04`, `services: postgres: image: postgres:16` with `pg_isready` health check) that installs Blood `0.0.25`, runs `blood pkg fetch`, and runs:
    - `FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" blood --frozen test --tag pg`
    - `FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" blood --frozen test --release --guard=underflow --tag pg`
- `AGENTS.md` and `README.md`:
  - Add `stores/pg/` (`flatline.store.pg`) to workspace layout/package summaries (noting `pkg/pg` pre-alpha crypto/TLS caution).
  - Update test commands to show `--skip-tag pg` for offline runs and `FLATLINE_PG_URL=... blood --frozen test --tag pg` for live Postgres conformance.

- [ ] **Step 4: Run the complete workspace finish gate (offline + live Postgres)**

Run:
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
Expected: All commands exit `0` with `0` dead code and all tests passing.

- [ ] **Step 5: Commit**

```sh
git add stores/pg/pg_tests.blood .github/workflows/ci.yml AGENTS.md README.md
git commit -m "feat(store.pg): add multi-worker SKIP LOCKED concurrency tests, Postgres CI, and docs"
```
