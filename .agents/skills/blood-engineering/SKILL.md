---
name: blood-engineering
description: Use when writing, verifying, testing, fuzzing, profiling, or reviewing Blood 0.0.25 code involving pkg/verify, pkg/schedule, linear types, services/layers, deterministic VM concurrency, or blood test and lint diagnostics
---

# Blood 0.0.25 Engineering Playbook

Companion to the official `blood` skill (`.agents/skills/blood/`). Focuses on the non-obvious `0.0.25` traps, exact `pkg/verify` and `pkg/schedule` APIs, `linear` + `service`/`layer` patterns, VM-vs-native concurrency rules, and review/tooling workflows that agents miss without guidance.

**Authority rule:** Never guess Blood APIs from memory or other versions. When this guide and the installed `0.0.25` compiler disagree, the compiler, `.agents/skills/blood/{std,pkg}.sig`, `blood map --sig`, `blood show --docs`, and `blood guide <topic>` win.

## High-Impact `0.0.25` Traps (Read Before Coding or Reviewing)

| Trap | What Goes Wrong | Exact `0.0.25` Fix |
|---|---|---|
| **Dot-calls never supply `move`** | `t.join()`, `budget.close()`, `store.close()` fail `convention_mismatch` on `move` params | Call qualified with explicit `move` for local bindings (`std.tasks.Task.join(move t)`, `schedule.RetryBudget.close(move b)`, `MemoryStore.close(move s)`); rvalue expressions satisfy `move` params implicitly |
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
- Outside the layer, close handles explicitly: `defer MemoryStore.close(move store)` or `defer Shared.release_mutex(move h)`.
- Only roots (`main`, `test`, local-`ffi` `@export`/`@c_fn`) wire host layers; helpers declare the minimal `needs { ... }` set (`service_wiring`).

```blood
pub shareable service Store { fn load(id: str) -> str fails { StoreError } }

pub layer Store.Memory(move handle: Shared<Mutex<MemoryState>>): Store {
    fn load(id: str) -> str fails { StoreError } {
        Shared.with_mutex(handle) { mut st =>
            let .Some(v) = st.rows.get_view_str(id) else { fail StoreError.NotFound { key: id.clone() } }
            v.to_owned()
        }?
    }
}
// Wire at root: `provide { Store.Memory(store.handle()) } { ... }` (store.handle() calls `s.state.share()`)
```

### Handling `linear` Values Across `?`
`linear` types (`DispatchTicket`, `Shared<T>`, `Task<T, E>`, `std.os.Fd`, `TempDir`, and structs containing linear fields like `schedule.RetryBudget`) cannot appear in `fails { E }` (`invalid_error_type`) and must be consumed on **every** path (`linear_not_consumed`).

1. **Unconditional cleanup handles (`Shared`, `RetryBudget`, `TempDir`, `MemoryStore`):** register `defer Type.close(move h)` immediately after creation — `defer` satisfies linearity across `?` while letting the body borrow `h`.
2. **Branch-dependent consumption inside the home namespace (`DispatchTicket`):** destructure/consume `move ticket` (`let DispatchTicket { .. } = move ticket` or a home helper) into discardable parts **before** any `?` call.
3. **Branch-dependent consumption outside the home namespace:** never use bare `?` while holding a live `linear` value. Run fallible work inside `try` (borrowing only read accessors), then `match move res` so every arm consumes `move ticket`:

```blood
let ticket = begin_activity(key, "w1", 5_000_000_000)?
let res = try call_work(ticket.payload_json())
match move res {
    .Ok(out) => complete_activity(move ticket, out)?,
    .Err(err) => {
        let _ = fail_activity(move ticket, policy, true, std.text.show(err), 1, .None)?
        fail err
    },
}
```

- Avoid naming a `test` starting with `TypeName.` when accessing `priv` struct fields or destructuring `linear` types (it can move the test outside the type's home).

## Deterministic Concurrency: VM vs Native Rules

- `fork { ... }` MUST live inside `scope { ... }` (or `scope(max_concurrency = N)` with literal `N`; use `std.tasks.for_n_bounded` for runtime limits).
- Consume every `Task<T, E>` with `std.tasks.Task.join(move t)?` (`Task.join` returns `Result<T, E>`, so `?` propagates `E` in tests or `fails { E }`), `Task.join_ok(move t)` (when `E = NoError`), or `Task.cancel(move t)`.
- Time APIs: `std.sys.Clock.now() -> u64` (works under live `Clock`, `Clock.Test`, `Clock.Fixed`, and `SimClock`); durations via `std.time.seconds(n: i64)`, `std.time.millis(n: i64)`, `std.time.nanos(ns: u64)`; fiber sleep via `std.tasks.sleep(d: std.time.Duration) needs { std.tasks.Tasks } fails { std.tasks.Cancelled }`.
- **Critical VM vs Native difference for `Tasks.Deterministic` + `SimClock`:**
  - Under **`blood test --engine vm`**: `Tasks.Deterministic` runs cooperative fibers; `std.tasks.sleep(...)` advances virtual time instantaneously and moves `std.tasks.SimClock` (paired automatically in the same `provide`).
  - Under **native `blood test`** (the default!): `Tasks.Deterministic` runs `fork` **inline synchronously**, **`SimClock` stays frozen at `0`**, and `sleep` does not advance `SimClock`.
  - **Rule:** If a test relies on `SimClock` advancing via `std.tasks.sleep`, either give it `(seed: u64, mut _t: std.Tape)` so plain `blood test` auto-routes it to the VM (note: this also opts the test into `--seeds` sweeps, and `--engine native` refuses it with `test_engine_unavailable`), **or** use `std.sys.Clock.Test` + `std.sys.Clock.Test.advance(std.time.seconds(6))` when the test must pass on both native and VM engines.

```blood
// Virtual-time fiber test (auto-routes to VM; runs cleanly under `--engine vm`)
test "lease expires after virtual sleep" (seed: u64, mut _t: std.Tape) {
    provide { std.tasks.Tasks.Deterministic, std.tasks.SimClock } {
        let t0 = std.sys.Clock.now()
        scope {
            let f = fork { std.tasks.sleep(std.time.seconds(6))? }
            std.tasks.Task.join(move f)?
        }
        assert std.sys.Clock.now() - t0 >= 6_000_000_000
    }
}
```

## Verification & PR Review Gate ("Green, But Proves Nothing")

Before claiming tests or verification pass, check every row:

1. **Pure `pkg/verify` drivers assert NOTHING:** `try_explore`, `try_liveness*`, `try_conform`, `try_refine*`, `try_linearizable`, `try_campaign`, `verify.check`, `verify.check_compare`, `verify.simulate*`, `verify.campaign`, `verify.breaks`, and `ReachTracker.check_all` return values silently. Always call `.assert_proved()`, `.assert_ok()`, `.assert_caught()`, `verify.assert_all_break(...)`, or `rt.assert_all()`. (Note: `assertless_test` lint does NOT catch a dropped `verify.*` call!)
2. **`Spec.explore` drops `Model.step == .None` + defaults `deadlock: false`:** A broken model whose `step` always returns `.None` can return `Proved { states: 1, edges: 0 }`. Always assert `states_len()` / `generated_edges()`, use `Spec.try_campaign` / `Spec.walk` (`ModelJudge`) when asserting `FailureKind.StepNone`, and pin `kind: .Some(...)` in `verify.breaks`.
3. **Never say "proved" for `.Sampled` or `.Bounded`:** `assert_ok()` accepts `.Sampled`; require `assert_proved()` and `space.is_exhausted()` for exhaustive proofs.
4. **No silent error drops or trapping external inputs:** No `catch { _ => () }`, no discarded `Task.join`, no unchecked `[i]` / `s[a..b]` / `n.to_u64()` on untrusted input.
5. **Visibility & naming:** Every new item is `pub` or `priv`; cross-file assertion helpers start with `assert`/`expect`/`check`/`verify`; `blood --frozen lint` and `blood --frozen lint --dead` are clean.

## Untapped Built-In `0.0.25` Dev Tools

| Tool | Command / Pattern | Best Use |
|---|---|---|
| **Property fuzzing & shrinking** | `test "x" (seed: u64, mut t: std.Tape)` + `@derive(std.Draw)` + `blood --frozen test --engine vm --fuzz 30s` or `--seeds 0:200` | Key injectivity, JSON envelope round-trips, saturating arithmetic, corrupt-input safety; save printed `--replay bt1_...` |
| **VM execution trace** | `blood --frozen test --trace TEST` (or `--trace --replay bt1_...`) | Step-by-step frames & last 256 events on failing VM tests |
| **Dead-code & API naming audit** | `blood --frozen lint --dead` + `blood-lint.json` (`{"lexicon": true}`) | Milestone gates, catching dead helpers and unidiomatic public names |
| **Autofix safe perf lints** | `blood --frozen lint --fix --dry-run` | Previews fixes for `needless_clone`, `needless_get_cloned`, `dead_provide_arena`, `redundant_self_copy` |
| **Sanitizers & underflow guard** | `blood --frozen test --release --guard=underflow` / `--tsan` / `--asan` | Unsigned underflow, multi-threaded `PoolTasks` data races, FFI memory bugs |
| **Benchmarks & alloc profiling** | `blood bench` (`fn bench_x(mut b: std.perf.Bencher) -> u64`) + `blood profile ENTRY --alloc --heap-live` + `@budget(max_heap_allocs: 0)` on test wrappers | Measuring throughput and proving zero-alloc hot paths |
| **Warm compiler daemon (0.0.25 only)** | `BLOOD_DAEMON=1` (`blood daemon start\|status\|stop`) | Optional local speedup on `0.0.25` (removed in `0.0.26` — do not hardcode in scripts) |

## Deep References (Load Only When Needed)

- **Exact `0.0.25` `pkg/verify` & `pkg/schedule` APIs, `render_statechart`, `conform`, `liveness`, `breaks`, `RetryBudget`, and all 8 silent-pass traps:** [references/verify-and-schedule.md](references/verify-and-schedule.md)
- **Test/sim layers (`Clock.Test`, `MemFs`, `SimHost`), `std.Tape` fuzzing, `blood lint` rules, silent-clone table, and VM-vs-native details:** [references/testing-lint-perf.md](references/testing-lint-perf.md)
