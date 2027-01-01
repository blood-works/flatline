# Storage Adapters & Conformance Guide

Scope: `packages/stores/{conformance,sqlite,pg}/`. Read [root AGENTS.md](../../AGENTS.md) and [packages/AGENTS.md](../AGENTS.md) first, especially the staged testing matrix for storage changes.

## Packages

- `packages/stores/conformance/` (`flatline.store.conformance`, `caps: [.Clock]`, `test_caps: [.Clock, .Scheduler]`): Reusable formal verification harness — `IntentProtocolModel`, pure `verify.Spec.conform` for `Store.Memory`, and effectful `verify_store_conformance` trace-replay harness for `Store.Sqlite`, `Store.Postgres`, and external `Store.Surreal`.
- `packages/stores/sqlite/` (`flatline.store.sqlite`, `caps: [.Fs, .Clock, .Random, .Stdio]`, `test_caps: [.Fs, .Env, .Clock, .Random, .Scheduler]`): Zero-ops durable 34-op `Store` handle and `Store.Sqlite` layer on `pkg/bsqlite` (`.Random` required by `bsqlite` `0.0.27` per-connection SQL RNG). Zero crypto, TLS, HTTP, or TUI deps.
- `packages/stores/pg/` (`flatline.store.pg`, `caps: [.Clock, .Fs, .Net, .Random]`, `test_caps: [.Clock, .Fs, .Net, .Random, .Env, .Scheduler]`): Multi-worker durable 34-op `Store` handle and `Store.Postgres` layer on `pkg/pg` + `pkg/sql.pg.Pool`. *(Pre-alpha caution: uses `pkg/pg`, `pkg/crypto`, and `pkg/tls`.)*

## Storage invariants

- **SQLite durability:** Verify WAL mode with `synchronous = FULL`, wrap multi-table mutations in `transaction_immediate`, and keep close/reopen durability tests green on file-backed databases (not just in-memory).
- **PostgreSQL concurrency:** Use advisory-locked idempotent schema initialization, `COLLATE "C"` ordering, `FOR UPDATE SKIP LOCKED` for concurrent claiming and recovery, and PgBouncer-compatible `stmt_cache: .Off`.
- **Order-preserving integer codec:** Both SQLite and PostgreSQL store `u64` keys/timestamps with an `@budget(max_heap_allocs: 0)`-guarded XOR-biased `u64 <-> i64` codec so signed SQL ordering matches unsigned ordering. Never substitute unchecked `to_i64()`/`to_u64()` casts.
- **FFI-free `flatline.store.pg` capability threading:** Keep the library FFI-free and backend-agnostic by threading `needs { crypto.Crypto, tls.Tls }` (`init_schema` and `Store.close` require `tls.Tls`; pool-acquiring ops require `crypto.Crypto, tls.Tls`). Binary entrypoints wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()`. In `packages/stores/pg/pg_tests.blood`, provide `crypto.Unaudited` + fail-closed `tls.Disabled` so tests remain FFI-free and VM-testable.
- **Shared store rules:** Any change to `packages/workflow/store.blood`, `packages/workflow/store_rules.blood`, or either adapter must preserve 34-op conformance and verify state, audit, and outbox effects on both success and rejection paths across file-backed SQLite and live PostgreSQL 16. Check [historical journal upgrades](../../docs/core-reliability.md) whenever persisted envelopes or recovery semantics change.

## Verification commands

Run from the repository root with disposable databases (never use `cached` verdicts for sign-off):

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg packages/stores
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg packages/stores/pg
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg packages/stores/pg
```

When editing `packages/stores/sqlite/`, also run the `simfs` power-cut simulation in [apps/sim/AGENTS.md](../../apps/sim/AGENTS.md).
