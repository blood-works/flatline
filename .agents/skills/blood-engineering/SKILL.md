---
name: blood-engineering
description: Use alongside the repository Blood skill to implement, test, verify, profile or review Flatline Blood 0.0.28 code. Covers state machines, durable workflows, stores, runners, simulation, pkg/verify, pkg/schedule, linear types, service layers, crypto/TLS wiring and VM versus native execution.
---

# Blood 0.0.28 Engineering Playbook

For toolchain upgrades, releases or compatibility claims, follow [Release compatibility](../../../AGENTS.md#release-compatibility). Verify the exact Flatline and Blood pair. Treat 0.x as development. Target 1.0.0 together once Blood is stable and Flatline passes its independent API, upgrade and recovery checks.

Read the [repository Blood skill](../blood/SKILL.md) alongside this playbook. Use [Flatline’s project instructions](../../../AGENTS.md) for package boundaries, workflow safety invariants and frozen build and test commands.

**Authority rule:** Never guess Blood APIs from memory or other versions. When this guide and the installed `0.0.28` compiler disagree, the compiler, `.agents/skills/blood/{std,pkg}.sig`, `blood map --sig`, `blood show --docs`, and `blood guide <topic>` win.

Follow the [consumer skill](../flatline/SKILL.md) for compiler discovery, impact tests and failure replay. Use the [agent workflow](../../../docs/agents.md) for the repository checks.

## High-Impact `0.0.28` Traps (Read Before Coding or Reviewing)

| Trap | What Goes Wrong | Exact `0.0.28` Fix |
|---|---|---|
| **Silent `{ CONST }` pattern binding (`0.0.26` #7118)** | `{ CONST }` in struct/variant patterns (`match`, `is`, `let`, `catch`, `quote`) **always** binds a local variable named `CONST` instead of comparing a `const` or unit variant | Write `{ CONST: CONST }` explicitly whenever matching a `const` or unit variant inside a braced pattern |
| **Explicit `crypto.Crypto` & `tls.Tls` wiring (`0.0.27`/`0.0.28`)** | `pg`/`sql.pg`/`http`/`jwt`/`grpc`/`redis` require `crypto.Crypto` and/or `tls.Tls`; wrapping per-call helpers in `provide { tls.* }` fails TLS handles at runtime; `service_wiring` rejects `provide { crypto.awslc.Sys }` in a non-FFI package when `crypto.awslc` is only in `test_deps` (and VM tests cannot run C FFI) | Libraries stay FFI-free, depend on `crypto` / `tls` (`caps: [.Fs]`), and thread `needs { crypto.Crypto, tls.Tls }`; binaries wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` **once at root `main()`**; plaintext tests provide fail-closed `tls.Disabled` (FFI-free library tests pair `crypto.Unaudited` + `tls.Disabled`; binary-package tests exercise `crypto.awslc.{Sys, Live}`) |
| **Root `Grant.source` & `bsqlite` `.Random` (`0.0.27`)** | `Grant` without `source:` exits `rc=2`; `bsqlite`/`sql.sqlite` fail manifest checks without `.Random` and SQL `random()`/`randomblob()` fail `Error.UnseededRandom` unless seeded | Add `source: .Blood` (or `.Git { url, path? }`) to every root `Grant`; grant `.Random` on `bsqlite`/`sql.sqlite` deps and package `caps`/`test_caps` |
| **Owned `@interior_mut` & mutated literal locals (`0.0.27`)** | Implicit copies/unverified moves of owned `@interior_mut` values fail ownership; mutating any field/element of a literal/const local promotes the whole local to owned (`let cur = s; cur = "${v}"` fails if `s` is borrowed) | Explicitly `move`, borrow directly, or share via `std.sync.Shared`; clone borrowed `str` before reassigning owned/interpolated strings (`let cur = s.clone()`) |
| **Scalar view peeling (`0.0.26` #9371) & undeclared pkg refs (#8925)** | Calling `.to_owned()` on peeled scalar views (`u64`, `bool` from `get_view`) fails; referencing a workspace package in `*_tests.blood` without listing it in `test_deps` is rejected | Use peeled scalars directly without `.to_owned()`; declare every package referenced by tests in `test_deps` |
| **`0.0.26`/`0.0.27` package API renames (`otel`, `tui`)** | `otel.StatusCode`, `otel.Span.parent_is_remote`, and `tui.COLOR_DEFAULT` are removed; `otel.http` is split out of `otel` (`otel` caps are now `[.Clock, .Env, .Random]`) | Use `otel.SpanStatus` (`.Ok` / `.Error(msg)`), `parent_locality: otel.Locality`, and `ui.tokens.PackedColor.default()` |
| **Dot-calls never supply `move`** | `t.join()`, `budget.close()`, `store.close()` fail `convention_mismatch` on `move` params | Call qualified with explicit `move` for local bindings (`std.tasks.Task.join(move t)`, `schedule.RetryBudget.close(move b)`, `Store.close(move s)`); rvalue expressions satisfy `move` params implicitly |
| **`.show()` returns `()`, not `str`** | `e.show()` fails (`std.Show.show(x, mut s: str)`) | Use `std.text.show(e)` or string interpolation `"$e"` (for expressions/fields write `"${e.field}"`) |
| **`*_test.blood` is NOT auto-excluded** | Singular `*_test.blood` is compiled into library/binary builds; conversely, putting `pub fn` APIs in `*_tests.blood` excludes them from builds | Put tests in `*_tests.blood` (`*_spec.blood` / `tests.blood`) and keep production `pub fn` APIs in non-test files |
| **`priv fn Type.method` is file-scoped** | Sibling `*_tests.blood` fails to call `priv fn Type.helper` (`unbound_name` / missing impl) | Use a free `priv fn helper(...)` and call it **unqualified** by short name from sibling files in the same package + exact `namespace` |
| **`str.clear()` taints `Pure` tests** | Calls `std.rt.str_clear`, demoting reachable tests to uncacheable `HostEffectful` | Reassign `s = ""` (zero-alloc 23B SSO) or reuse `std.bytes.Bytes` (`b.clear()` is pure) |
| **Unseeded `Map` / `Set` / `OrderedMap`** | HashDoS-vulnerable on untrusted keys | Use `std.SecureMap<K, V>` (`new()` needs `std.sys.Random` only at construction; supports `get_view`/`get_view_str`) or `std.BTreeMap<K, V>` (`caps: []`, supports `get_view`) |
| **Unchecked numeric `to_*()` casts** | `(-1i64).to_u64()` silently wraps (never traps) | Guard `n < 0` with typed `fail`, `Option`, `requires n >= 0` (clause order: `-> U from {..} needs {..} fails {..} requires cond ensures { r => .. }`), or clamp `std.num.max(n, 0).to_u64()` |
| **String slicing traps & silent allocs** | `s[0..4]` traps `bounds_check` (short string) or `utf8_boundary` (UTF-8); unannotated `let p = s[..n]` may allocate | Clamp + snap: `let end = s.floor_char_boundary(std.num.min(s.len(), 4))`; annotate `let p: view str = s[..end]` (return `p.to_owned()` for `-> str`, or `-> view str from { param }` if borrowing a param) |
| **Silent-clone collection defaults** | `Vec.get`, `Map.get`, `lookup`, `keys`/`values`, `Value.get` clone on every hit; `.get(k.clone())` double-clones | Borrow keys (never `.clone()` lookup keys) and prefer `get_view` / `get_view_str` / `keys_view` / `for_each` / `append_move` |
| **Cached verdicts hide unchanged runs** | `blood test` replays `cached=N` (`executed=0`) on pure tests | Pass `BLOOD_NO_VERDICT_CACHE=1` for fresh verification; note exit code `2` means **zero tests matched** (never a pass) |
| **`is .Some(x)` copies; `Option.None` inference** | Mutating `x` from `if opt is .Some(x)` mutates a copy; bare `.None` can fail inference | Bind `let x = ...` or `match` / `let .Some(x) = opt else { ... }`; annotate `let v: Option<T> = .None` when needed |

## `service`, `layer`, `Shared<Mutex<T>>`, and `linear` Resources

### Stateful `shareable service` + `layer` Pattern
- Mark services callable inside `scope`/`fork` or `par_*` as `pub shareable service Store`.
- **Never take a `mut` layer param** (`layer_captures_borrow`). Take `move handle: Shared<Mutex<State>>` (`std.sync.Shared.new_mutex(move st)`, duplicate handle via `s.share()`) and mutate inside `Shared.with_mutex(handle) { mut st => ... }?` (include `?` if the closure can `fail`).
- **Layer `defer` cannot call generic functions** (such as `Shared.release_mutex`). For `Shared<Mutex<T>>` where `T: Discard + Portable`, `provide` **automatically releases** untaken `move` params and `let` fields on exit. Only wrap `Shared.release_mutex_with` in a non-generic helper if `T` itself holds `linear` fields.
- **`fork`-in-`scope` `provide` ordering (`0.0.27` `service_wiring`):** `fork { ... }` cannot use a stateful or cleanup-bearing (`defer`/`errdefer`) layer opened inside its enclosing `scope { ... }`. Always open `provide { ... }` **outside** `scope { ... }`, open an inner `scope` inside `provide`, or shadow with a fresh inner `provide`. Detached workers also reject stateless layers with `defer`/`errdefer`.
- Outside the layer, close handles explicitly: `defer Store.close(move store)` or `defer Shared.release_mutex(move h)`.
- Only roots (`main`, `test`, local-`ffi` `@export`/`@c_fn`) wire host/FFI layers; helpers declare the minimal `needs { ... }` set (`service_wiring`). Outside authorized roots, raw non-bridge `extern service`s in a layer's `needs` must be threaded through the enclosing body's own `needs`. In `0.0.28` (#12323), `std.Unsafe` may be listed beside sibling providers in the same `provide { ... }` block.

Opening of [the memory layer](../../../packages/workflow/store.blood). Wire it outside the task scope.

```blood
pub layer Store.Memory(move handle: std.sync.Shared<std.sync.Mutex<MemoryState>>): Store {
    fn create_workflow(
        env: SnapshotEnvelope,
        dedupe_key: Option<str>,
        audit: AuditEntry,
    ) -> CreateWorkflowResult fails { StoreError } {
        std.sync.Shared.with_mutex(handle) { mut st =>
            create_workflow_in_state(mut st, env, dedupe_key, audit)?
        }
    }
```

### Capability Injection for `crypto.Crypto` & `tls.Tls` (`0.0.28`)
- **Library packages** (e.g. `flatline.store.pg`): depend on `crypto` and `tls` (`caps: [.Fs]`), stay FFI-free, and thread `needs { crypto.Crypto, tls.Tls }` (`init_schema` and `Store.close` need `tls.Tls`; pool-acquiring ops need `crypto.Crypto, tls.Tls`).
- **Binary entrypoints** (e.g. `flatline.cli`, `flatline.example.demo`): depend on `crypto.awslc` (`allow_ffi: true`) and `tls.awslc` (`allow_ffi: true, caps: [.Fs, .Random]`), and wire once at root `main()`:
  See [the CLI providers](../../../apps/cli/main.blood) for the complete provider list.
- **Plaintext tests:** provide fail-closed `tls.Disabled` instead of `tls.awslc.Live` / `tls.Unaudited`. Remember: `blood pkg fetch` must run before `blood --frozen` so pinned AWS-LC static archives are cached in `~/.cache/blood/v1/pkgs/native/`.

### Handling `linear` Values Across `?`
`linear` types (`DispatchTicket`, `Shared<T>`, `Task<T, E>`, `std.os.Fd`, `TempDir`, and structs containing linear fields like `schedule.RetryBudget`) cannot appear in `fails { E }` (`invalid_error_type`) and must be consumed on **every** path (`linear_not_consumed`).

1. **Unconditional cleanup handles (`Shared`, `RetryBudget`, `TempDir`, `Store`):** register `defer Type.close(move h)` immediately after creation — `defer` satisfies linearity across `?` while letting the body borrow `h`.
2. **Branch-dependent consumption inside the home namespace (`DispatchTicket`):** destructure/consume `move ticket` (`let DispatchTicket { .. } = move ticket` or a home helper) into discardable parts **before** any `?` call.
3. **Branch-dependent consumption outside the home namespace:** never use bare `?` while holding a live `linear` value. Run fallible work inside `try` (borrowing only read accessors), then `match move res` so every arm consumes `move ticket`:

For a lost reply, use the [executable publication example](../../../packages/workflow/handbook_tests.blood).

```blood
        let ticket = begin_activity(key, "worker-a", 5_000_000_000)?
        let parked = mark_unknown_outcome(move ticket, "reply lost")?
        assert parked.status == ActivityStatus.UnknownOutcome
```

See [the worker outcome branches](../../../packages/runner/worker.blood) for the full match.
Only classify confirmed safe failures as retryable. An ambiguous result must stay
parked. Query the current signature including the exhaustion action before editing.

```sh
blood --frozen --json show --sig flatline.workflow.fail_activity
blood --frozen --json show --sig flatline.workflow.mark_unknown_outcome
```

- Avoid naming a `test` starting with `TypeName.` when accessing `priv` struct fields or destructuring `linear` types (it can move the test outside the type's home).

## Deterministic Concurrency & `std.sim`: VM vs Native Rules

- `fork { ... }` MUST live inside `scope { ... }` (or `scope(max_concurrency = N)` with literal `N`; use `std.tasks.for_n_bounded` for runtime limits).
- Consume every `Task<T, E>` with `std.tasks.Task.join(move t)?` (`Task.join` returns `Result<T, E>`, so `?` propagates `E` in tests or `fails { E }`), `Task.join_ok(move t)` (when `E = NoError`), or `Task.cancel(move t)`.
- Time APIs: `std.sys.Clock.now() -> u64` (works under live `Clock`, `Clock.Test`, `Clock.Fixed`, `std.tasks.SimClock`, and `std.sim.SimClock`); durations via `std.time.seconds(n: i64)`, `std.time.millis(n: i64)`, `std.time.nanos(ns: u64)`; fiber sleep via `std.tasks.sleep(d: std.time.Duration) needs { std.tasks.Tasks } fails { std.tasks.Cancelled }`.
- **Critical VM vs Native difference for `Tasks.Deterministic` + `SimClock`:**
  - Under **`blood test --engine vm`**: `Tasks.Deterministic` runs cooperative fibers (seeded per `verify.simulate` trial in `0.0.28` #12483); `std.tasks.sleep(...)` advances virtual time instantaneously and moves `std.tasks.SimClock` (paired automatically in the same `provide`).
  - Under **native `blood test`** (the default!): `Tasks.Deterministic` runs `fork` **inline synchronously**, **`SimClock` stays frozen at `0`**, and `sleep` does not advance `SimClock`.
  - **Rule:** If a test relies on `SimClock` advancing via `std.tasks.sleep`, either give it `(seed: u64, mut _t: std.Tape)` so plain `blood test` auto-routes it to the VM (note: this also opts the test into `--seeds` sweeps, and `--engine native` refuses it with `test_engine_unavailable`), **or** use `std.sys.Clock.Test` + `std.sys.Clock.Test.advance(std.time.seconds(6))` when the test must pass on both native and VM engines.
- **Deterministic fault & crash simulation (`std.sim`):** Pair `std.sim.SimHost` (`SimClock`, `SimRandom`, `std.sys.SimFs`, `SimNet`, `SimPoll`, `SimSysEnv`, `Stdio.Null`, `Process.Test`) with `{ SimTapeStore(), SimClockStore(), SimNetStore(), SimDisk(), SimEnvStore() }` for deterministic disk faults (`Env.disk_faults`, `Env.disk_crash`), network partitions (`Env.partition_both`/`heal_all`), and exhaustive crash-cut sweeps (`CutSweepTarget` + `sim_fs_cut_sweep()`).

From the seed-driven [mid-flight crash test](../../../packages/workflow/workflow_tests.blood) with a five-second lease.

```blood
        scope {
            let s = fork {
                std.tasks.sleep(std.time.seconds(6))?
            }
            std.tasks.Task.join(move s)?
        }

        let recovered = recover_expired_intents(.Some("wf-1"), 16)?
        assert recovered.len() == 1
        assert recovered[0].idempotency_key == key
        assert recovered[0].status == ActivityStatus.UnknownOutcome
```

## Verification & PR Review Gate ("Green, But Proves Nothing")

Before claiming tests or verification pass, check every row:

1. **Pure `pkg/verify` drivers assert NOTHING:** `try_explore`, `try_liveness*`, `try_conform`, `try_refine*`, `try_linearizable`, `try_campaign`, `verify.check`, `verify.check_compare`, `verify.simulate*`, `verify.campaign`, `verify.breaks`, and `ReachTracker.check_all` return values silently. Always call `.assert_proved()`, `.assert_ok()`, `.assert_caught()`, `verify.assert_all_break(...)`, or `rt.assert_all()`. (Note: `assertless_test` lint does NOT catch a dropped `verify.*` call!)
2. **`Spec.explore` drops `Model.step == .None` + defaults `deadlock: false`:** A broken model whose `step` always returns `.None` can return `Proved { states: 1, edges: 0 }`. Always assert `states_len()` / `generated_edges()`, use `Spec.try_campaign` / `Spec.walk` (`ModelJudge`) when asserting `FailureKind.StepNone`, and pin `kind: .Some(...)` in `verify.breaks`.
3. **Never say "proved" for `.Sampled` or `.Bounded`:** `assert_ok()` accepts `.Sampled`; require `assert_proved()` and `space.is_exhausted()` for exhaustive proofs.
4. **No silent error drops or trapping external inputs:** No `catch { _ => () }`, no discarded `Task.join`, no unchecked `[i]` / `s[a..b]` / `n.to_u64()` on untrusted input, and no `{ CONST }` pattern bindings meant as constant comparisons (`#7118`).
5. **Visibility, naming & `0.0.28` lint:** Every new item is `pub` or `priv`; cross-file assertion helpers start with `assert`/`expect`/`check`/`verify`; avoid `Ctx`/`Ctrl`/`Err`/`Opts`/`Cfg` suffixes on **both public and private** types, services, and traits (`0.0.28` `banned_knob_name` #12433); mark test-only helpers `priv` (`0.0.27` `unwired_export` #11570); `blood --frozen lint` and `blood --frozen lint --dead` are clean.

## Built-In `0.0.28` Dev Tools

| Tool | Command / Pattern | Best Use |
|---|---|---|
| **Prefetch locked packages & native archives** | `blood pkg fetch` (before any `blood --frozen` command) | Downloads pinned `package.lock` packages and `Ffi.archives` (e.g. AWS-LC into `~/.cache/blood/v1/pkgs/native/<sha256>/`) so offline `--frozen` builds/tests succeed |
| **Property fuzzing & shrinking** | `test "x" (seed: u64, mut t: std.Tape)` + `@derive(std.Draw)` + `blood --frozen test --engine vm --fuzz 30s` or `--seeds 0:200` | Key injectivity, JSON envelope round-trips, saturating arithmetic, corrupt-input safety; save printed `--replay bt1_...` |
| **Deterministic crash & cut-sweep sim** | `std.sim.SimHost` + `std.sim.SimDisk` + `std.sim.sim_fs_cut_sweep()` | Reproducible disk crashes, `EIO`/ENOSPC injection, network partitions, and SQLite/workflow crash recovery |
| **VM execution trace** | `blood --frozen test --trace TEST` (or `--trace --replay bt1_...`) | Step-by-step frames & last 256 events on failing VM tests |
| **Dead-code & API naming audit** | `blood --frozen lint --dead` + `blood-lint.json` (`{"lexicon": true}`) | Milestone gates, catching dead helpers, `unwired_export`, and `banned_knob_name` (`Ctx`/`Ctrl`/`Err`/`Opts`/`Cfg`) |
| **Autofix safe perf lints** | `blood --frozen lint --fix --dry-run` | Previews fixes for `needless_clone`, `needless_get_cloned`, `dead_provide_arena`, `redundant_self_copy` |
| **Sanitizers & underflow guard** | `blood --frozen test --release --guard=underflow` / `--tsan` / `--asan` | Unsigned underflow, multi-threaded `PoolTasks` data races, FFI memory bugs |
| **Benchmarks & alloc profiling** | `blood bench` (`fn bench_x(mut b: std.perf.Bencher) -> u64`) + `blood profile ENTRY --alloc --heap-live` + `@budget(max_heap_allocs: 0)` on test wrappers | Measuring throughput and proving zero-alloc hot paths |

## Deep References (Load Only When Needed)

- **Exact `0.0.28` `pkg/verify` & `pkg/schedule` APIs, `MachineModel<M, S, Cmd>` / `std.Storable`, `WitnessOrigin.Trial.campaign_seed`, `render_statechart`, `conform`, `liveness`, `breaks`, `RetryBudget`, and all 8 silent-pass traps:** [references/verify-and-schedule.md](references/verify-and-schedule.md)
- **Test/sim layers (`Clock.Test`, `MemFs`, `SimHost`/`SimDisk`/`sim_fs_cut_sweep`, `tls.Disabled`/`crypto.awslc`), `std.Tape` fuzzing, `0.0.28` `blood lint` rules, silent-clone table, and VM-vs-native details:** [references/testing-lint-perf.md](references/testing-lint-perf.md)
