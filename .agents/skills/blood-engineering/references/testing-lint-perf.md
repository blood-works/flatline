# Blood `0.0.25` Testing, Fuzzing, Linting, Clones & Profiling Reference

All signatures and flags verified against Blood `0.0.25` (`std.sig`, `blood test -h`, `blood lint -h`).

## 1. Fake & Simulation Layers (Never Mock With Traits)

Each `provide { ... }` starts with fresh isolated state.

| Service | Test / Simulation Layer | Steering API |
|---|---|---|
| `std.sys.Clock` | `std.sys.Clock.Fixed`, `std.sys.Clock.Test` | Read via `std.sys.Clock.now() -> u64`; steer via `std.sys.Clock.Test.advance(d: std.time.Duration)`, `set_step(d)`, `reset()`, `reading() -> u64` (bundles `Clock.TestControl`) |
| `std.sys.Clock` (VM fibers) | `std.tasks.SimClock` (with `std.tasks.Tasks.Deterministic`) | Read via `std.sys.Clock.now() -> u64`; advances automatically with `std.tasks.sleep(d: std.time.Duration)?` (`std.time.{seconds,millis,nanos}`) **only under `--engine vm`** |
| `std.sys.Fs` | `std.sys.MemFs`, `Fs.Empty`, `std.r#test.TempDir` | `std.sys.write_text(p, s)?`; `TempDir.with_prefix(p)` + `defer std.r#test.TempDir.close_quiet(move td)` |
| `std.sys.Stdio` | `std.sys.Stdio.Capture`, `Stdio.Null`, `Stdio.BrokenPipe` | `Stdio.CaptureControl.{feed_text, stdout_text, stderr_text}` |
| `std.sys.Env` | `std.sys.Env.Test`, `Env.Fixed`, `Env.Empty` | `Env.TestControl.{set, unset, push_arg, clear_args}` |
| `std.sys.Random` | `std.sys.Random.Fixed` | Deterministic bytes |
| `std.tasks.Tasks` | `std.tasks.Tasks.Deterministic` | Cooperative fibers on `--engine vm`; inline synchronous on native |
| Full fault injection | `std.sim.SimHost` + `{ SimTapeStore(), SimClockStore(), SimNetStore(), SimDisk(), SimEnvStore() }` | `std.sim.Disk.faults(.{ eio_at: 2, space: 0 })`, `disk_crash`, `partition`/`heal` |

## 2. `std.Tape` Property Fuzzing & Shrinking

```blood
@derive(Eq, Show, std.Draw)
priv struct KeyInput { wf: str, rev: u64, idx: u64, act: str }

test "idempotency keys are injective" (seed: u64, mut t: std.Tape) {
    let a = t.draw<KeyInput>()
    let b = t.draw<KeyInput>()
    if a == b || a.wf.is_empty() || a.act.is_empty() || b.wf.is_empty() || b.act.is_empty() {
        return
    }
    let k1 = make_idempotency_key(a.wf, a.rev, a.idx, a.act)?
    let k2 = make_idempotency_key(b.wf, b.rev, b.idx, b.act)?
    assert k1 != k2
}
```

- Useful `std.Tape` draws: `t.pick(n: u64) -> u64` (`n >= 1`, range `0..n`), `t.uint_span(lo: u64, hi: u64) -> u64` (inclusive `lo..=hi`), `t.int_span(lo: i64, hi: i64) -> i64` (inclusive), `t.bool() -> bool`, `t.draw<T: std.Draw>() -> T`, `t.ascii(max: u64) -> str`, `t.utf8(max: u64) -> str`, `t.bytes(max: u64) -> Vec<u8>`, `t.vec<T>(max: u64) { mut t => ... } -> Vec<T>`, `t.assume(cond: bool)`, `t.show<T: std.Show>(name: str, val: T)` (type arg inferred when concrete).
- Run sweeps:
  - `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100`
  - `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --fuzz 15s`
  - Replay shrunk counterexample: `blood --frozen test --replay bt1_...`
  - Trace VM execution: `blood --frozen test --trace --replay bt1_...` (or `--trace TEST`)
- Note: `--seeds` skips tests without a `(seed: u64)` parameter.

## 3. VM vs Native Execution Differences

| Behavior | `--engine vm` (BIR VM) | Default / `--engine native` |
|---|---|---|
| `Tasks.Deterministic` | Cooperative virtual-time fibers (`carrier_limit = 64`) | Inline synchronous `fork`; first `race` arm can beat shorter `sleep` |
| `std.tasks.SimClock` | Moves with `std.tasks.sleep` | Frozen at `0`; skips sleeps |
| `PoolTasks` / real `Host` I/O | Refused (`test_engine_unavailable`) | OS threads / live syscalls |
| `(seed: u64, mut t: std.Tape)` | Auto-routed to VM even on plain `blood test` | Refused if `--engine native` explicitly forced |
| `@budget(max_steps)` | Counts `std` internals too | Skips `std` runtime/sync/task internals |
| `std.perf.steps()` | Counts VM steps | Always `0` |

## 4. Silent-Clone Trap Table (Climb: Borrow -> Move -> `.to_owned()` -> `.clone()`)

| Clones / Allocates | Zero-Copy / Move Replacement |
|---|---|
| `Vec.append_cloned(mut v, more)` | `Vec.append_move(mut v, move more)` / `append_copy` |
| `Vec.slice(v, a, b)` | `v.view_of()[a..b]` / `v.slice_mut(a, b)` |
| `v.get(i)` | `v.get_view(i)` (`Option<view T>`) or `v[i]` (traps OOB) |
| `v.find(p)` / `v.filter(p)` | `v.find_index(p)` / `v.retain(p)` or `for x in v` |
| `Map.get`, `lookup`, `get_str` | `m.get_view(k)` / `m.get_view_str(k)` (`std.SecureMap` has both; `std.BTreeMap` has `get_view`) |
| `Map.keys` / `values` / `entries` | `keys_view()`, `values_view()`, `for_each`, `into_entries()` |
| `OrderedMap.get` / `key_at` / `value_at` | `get_view(k)` / `key_view_at(i)` / `value_view_at(i)` |
| `Set.items()` | `s.items_view()` or `s.for_each` |
| `std.json.Value.get(k)` / `at(i)` | `Value.get_view(k)` / `Value.at_view(i)` or `std.json.Cursor` |
| `let tail = s[a..b]` | `let tail: view str = s[a..b]` (avoids owned `>23B` alloc) |
| `b.to_str()?.clone()` | `b.to_str()?` (already owns) or `Bytes.into_str(move b)?` |
| `v.remove(0)` in loop | `std.VecDeque.pop_front`, `for x in move v`, or `v.reverse()` + `pop()` |

- Borrowed keys: `contains`, `contains_str`, `remove`, `shift_remove`, `get`, `get_view` borrow their key — never pass `key.clone()`.
- Indexed slot extraction without `move v[i]` (`move_from_index`): `std.Vec.take(mut v, i)?`, `std.Vec.replace(mut v, i, move x)?`, or `std.mem.replace(mut v[i], move x)` (supports `linear` `?Discard`).
- `for x in vec` inside `defer` triggers `aliased_loop_source` if the enclosing scope mutates `vec` — use `for i in 0u64..vec.len()` or `while (try vec.pop()).ok() is .Some(x)`.

## 5. High-Signal `blood lint` Rules & `blood-lint.json`

Place `blood-lint.json` at the manifest root:

```json
{
  "lexicon": true
}
```

- **Bug-catching warnings:** `silent_catch`, `empty_catch_swallow`, `assertless_test` (prefix cross-file assertion helpers with `assert`/`expect`/`check`/`verify`), `conditional_assert`, `sleep_in_test` (fires on blocking/clock sleeps in tests — use `Clock.Test.advance` or VM `Tasks.Deterministic`), `unwired_export`, `wildcard_enum_match`, `duplicate_match_arm`, `blocking_sleep_in_task`, `bare_interp_access`, `clone_in_loop`, `needless_clone`, `lex_stutter_error`.
- **Autofixable (4 rules via `blood lint --fix --dry-run`):** `needless_clone`, `needless_get_cloned` (flags `.get_cloned()` where `.get_view()` suffices), `dead_provide_arena`, `redundant_self_copy`.
- **Dead code:** `blood --frozen lint --dead` (exit `1` on unreachable definitions).
- **Lexicon (`"lexicon": true`):** Applies to public items in non-test files. Avoid stutter (`Store.Error` / `StoreError` not `WorkflowStoreError` inside `store`), use `as_` (borrow) / `to_` (copy) / `into_` (consume) / `from_` (construct, never `try_from_`), spell out `Options`/`Config`/`Context` (never `Opts`/`Cfg`/`Ctx`).

## 6. Benchmarks, Profiling, Budgets & Sanitizers

- **Benchmarks:** `pub fn bench_step(mut b: std.perf.Bencher) -> u64` (no `needs`/`fails`/`requires`/generics), loop `while b.step() { ... }`, return `x.black_box()`. Run `blood bench [-k SUBSTR] [--compare REF]`.
- **Allocation budgets:** Put `@budget(max_heap_allocs: 0)` on a **private test wrapper**, not directly on a hot inner leaf (cross-unit calls emit TLS deadline save/restore frames and block auto-inlining). Arena allocations (`provide { std.mem.Arena }`) are uncounted.
- **Per-thread perf counters:** `std.perf.{heap_allocs, heap_bytes, buffer_copies}()` are monotonic cumulative counters — always compare deltas across a window.
- **Sanitizers & guards:** `blood --frozen test --release --guard=underflow` (catches unsigned wraparound), `--tsan` (native `PoolTasks` data races), `--asan` (FFI/native memory). Cannot combine `--guard` with `--fuzz` or sanitizers.
- **Profiling:** `blood profile ENTRY --alloc --heap-live` (`--save TAG` / `--compare TAG`).
