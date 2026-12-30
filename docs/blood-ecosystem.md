# Blood `0.0.28` Ecosystem Notes for Flatline

Verified against the local Blood `0.0.28` toolchain and first-party packages (`v0.0.28`, commit `c3b7430d145ebedb7248e0b92a86780d14c8c211`). Use this as a quick reference during planning and implementation so Flatline leans into Blood's stdlib and packages instead of reinventing them.

## First-party packages to reuse

### `pkg/verify` (`source: .Blood`, `caps: []`)
Zero capabilities, zero transitive dependencies, pure Blood:
- `verify.Model<S, A>`: `init(m, mut out)`, `actions(m, s, mut out)`, `step(m, s, a) -> Option<S> from {}`, `check(m, s, mut broken)`
- `verify.Named<A>`: `action_name(m, a) -> str`
- `verify.spec<M, S, A>(move m)` -> `Spec.explore` (exhaustive BFS safety + deadlock), `Spec.liveness` / `Spec.liveness_of` (Tarjan SCC temporal properties under `Weak`/`Strong` fairness), `Spec.conform` / `Spec.refine` / `Spec.refine_out` (`std.Storable` required on `A`, `I`, `Snap` in `0.0.26`+), `Spec.linearizable` (Wing-Gong), `verify.simulate` / `verify.simulate_with` (VM fiber scheduler seeded per trial in `0.0.28`), `verify.breaks` (fail-first mutation gates)
- **`@derive(verify.Statechart)`** (`verify/statechart.blood`, `verify/mermaid.blood`): compile-time `@deriver` that projects enums and phase structs (`initial: true`, `terminal: true`, `label`, `to`, `via`) onto Mermaid `stateDiagram-v2` diagrams via `verify.Spec.render_statechart(sp.model, suite, found)`, marking unreachable nodes on `Proved` spaces.
- Wrapper note (`0.0.26`+): Generic `Model` adapters like `flatline.state.MachineModel<M, S, Cmd>` carry `S` in `Self` (unconstrained `impl` params are rejected) and require `S: std.Clone + std.Storable` for `Vec.push` in `init`.

### `pkg/schedule` (`source: .Blood`, `caps: [.Clock]`)
Zero-allocation composable retry/repeat schedules (only `run.blood` needs `Clock`; `Driver` is pure):
- Builders: `schedule.exponential(base_ns)`, `.capped(max_ns)?`, `.with_recurs(n)?`, `.jittered(Jitter.Full | Equal | Decorrelated | Range { min_bps, max_bps })?`, `.max_elapsed(limit_ns)?`, `schedule.ms(n)`, `schedule.secs(n)`
- Pure deterministic stepping: `Driver.new_at(move s, now_ns)` + `Driver.step(mut d, now_ns, entropy, delay_hint_ns) -> Step` (`Step.Continue { delay_ns, next_at_ns, step }` | `Step.Done`)
- `schedule.RetryBudget` (`new`, `with_initial`, `try_spend`, `record_success`, `close`) for retry-storm protection.

### Storage, transport, crypto/TLS & telemetry packages (Blood `0.0.28`)
- `pkg/bsqlite` (`caps: [.Clock, .Fs, .Random, .Stdio]` — `.Random` added in `0.0.27` for per-connection SQL RNG) / `pkg/pg` + `pkg/sql.pg` (`needs { crypto.Crypto, tls.Tls }`) / `pkg/kv` behind `flatline.workflow.Store`
- `pkg/crypto` + `pkg/tls` (FFI-free capability services threaded by libraries like `flatline.store.pg`) paired with `pkg/crypto.awslc` + `pkg/tls.awslc` (AWS-LC v5.19.0 + Argon2 pinned static archives wired once at binary `main()`) and fail-closed `tls.Disabled` for plaintext tests
- `pkg/ratelimit` (token-bucket throttling for external provider quotas)
- `pkg/log`, `pkg/metrics`, `pkg/otel` (`caps: [.Clock, .Env, .Random]` — `otel.http` split out in `0.0.26`; uses `otel.SpanStatus`)
- `pkg/http` (`@derive(http.Api)`), `pkg/tui`, `pkg/terminal`, `pkg/ui.tokens` (`PackedColor.default()`)

## Standard library primitives to reuse

- **`std.json` (`@derive(std.Json)`):** `std.json.encode<T>`, `std.json.decode<T>`, `std.json.Cursor` (zero-copy RFC 8259 scanner) for versioned snapshot & audit envelopes.
- **`linear struct` / `linear enum`:** Construction and destructuring are sealed to the declaring package and exact namespace; callers outside must pass values by `move` to consuming functions. Note: `linear` types cannot be used in `fails { E }` (`Discard` required), and generic helpers over linear types need `<T: ?Discard>`.
- **`service` / `layer` (`needs` / `provide`):** Scoped dependency injection (not delimited/resumable algebraic effects). Service ops are non-generic. Stateful layers accept `view`/`move` params (`mut` is refused as `layer_captures_borrow`), automatically release untaken `Shared<Mutex<T>>` `move` params on exit when `T: Discard`, and must be provided **outside** any `scope { fork { ... } }` that uses them (`0.0.27`).
- **Time & deterministic VM / `std.sim` simulation:**
  - `std.sys.Clock.now() -> u64`, `std.time.{nanos, millis, seconds}`
  - Native fake clock: `std.sys.Clock.Test` + `Clock.Test.advance(d)` / `Clock.Fixed`
  - Deterministic VM fibers (`blood test --engine vm`): `std.tasks.Tasks.Deterministic` (seeded per `verify.simulate` trial in `0.0.28`) + `std.tasks.SimClock` + `std.tasks.sleep` + `scope` / `fork` / `CancelToken`
  - Deterministic host/disk/network fault simulation (`std.sim`): `std.sim.SimHost`, `std.sim.SimClock`, `std.sim.SimDisk`, `std.sys.SimFs`, `std.sim.SimOp.{Cut, CutState, CutCrash}`, `std.sim.SimFsFaults`, and `std.sim.sim_fs_cut_sweep()` (`CutSweepTarget`).

## Blood `0.0.28` constraints shaping Flatline

- **No user proc-macros, no `dyn` trait objects, no associated types, no generic trait methods.** Use explicit type parameters on traits (`Machine<S, E, Cmd>`), closed enums, nested enums for sub-states, and non-generic `service` interfaces.
- **No capturing stored closures.** Capturing closures (`T -> R`) are second-class (inline parameters only, can forward `fails E`); stored `fn(T) -> R` cannot capture state, `needs`, or `fails`. This favours pure `match` + returned `Command` enums over callback transition tables.
- **`requires` / `ensures` are mostly runtime contracts**, not a general static theorem prover — rely on `pkg/verify` for exhaustive model checking.
- **`PoolTasks` uses OS threads natively and runs inline on `wasm32`** (`Tasks.width() == 1`; `Channel.recv` waiting on another task never returns on WASM). Keep `flatline.state` pure and `caps: []` for WASM portability; use bounded worker pools (not 1-actor-per-document threads) in `flatline.runner`.
- **No guaranteed tail-call elimination:** use `loop` + `continue(...)` rather than recursive state loops.
- **Pre-alpha crypto & TLS:** `std.crypto`, `pkg/tls`, `pkg/crypto.awslc`, and `pkg/tls.awslc` remain early pre-alpha and unaudited; keep **8 of 13** workspace packages (`state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/conformance`, `ops/telemetry`, and `bench`) completely free of crypto, TLS, HTTP, and TUI deps (idempotency keys use deterministic length-prefixed strings instead of hashes), while the 5 optional packages (`stores/pg`, `ops/admin`, `ops/cli`, `examples/demo`, and `sim`) isolate `pkg/pg`, `pkg/http`, `pkg/tui`/`pkg/terminal`, and root `main()` AWS-LC wiring.
