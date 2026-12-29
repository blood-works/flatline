# Blood `0.0.25` Ecosystem Notes for Flatline

Verified against the local Blood `0.0.25` toolchain and first-party packages (`commit 427981f4d5a53da52eaa1f70b75170bd23c2de46`). Use this as a quick reference during planning and implementation so Flatline leans into Blood's stdlib and packages instead of reinventing them.

## First-party packages to reuse

### `pkg/verify` (`source: .Blood`, `caps: []`)
Zero capabilities, zero transitive dependencies, pure Blood:
- `verify.Model<S, A>`: `init(m, mut out)`, `actions(m, s, mut out)`, `step(m, s, a) -> Option<S> from {}`, `check(m, s, mut broken)`
- `verify.Named<A>`: `action_name(m, a) -> str`
- `verify.spec<M, S, A>(move m)` -> `Spec.explore` (exhaustive BFS safety + deadlock), `Spec.liveness` / `Spec.liveness_of` (Tarjan SCC temporal properties under `Weak`/`Strong` fairness), `Spec.conform` / `Spec.refine` (conformance against an implementation), `Spec.linearizable` (Wing-Gong), `verify.breaks` (fail-first mutation gates)
- **`@derive(verify.Statechart)`** (`verify/statechart.blood`, `verify/mermaid.blood`): compile-time `@deriver` that projects enums and phase structs (`initial: true`, `terminal: true`, `label`, `to`, `via`) onto Mermaid `stateDiagram-v2` diagrams via `Spec.render_statechart(space)`, marking unreachable nodes on `Proved` spaces.

### `pkg/schedule` (`source: .Blood`, `caps: [.Clock]`)
Zero-allocation composable retry/repeat schedules (only `run.blood` needs `Clock`; `Driver` is pure):
- Builders: `schedule.exponential(base_ns)`, `.capped(max_ns)?`, `.with_recurs(n)?`, `.jittered(Jitter.Full | Equal | Decorrelated | Range { min_bps, max_bps })?`, `.max_elapsed(limit_ns)?`, `schedule.ms(n)`, `schedule.secs(n)`
- Pure deterministic stepping: `Driver.new_at(move s, now_ns)` + `Driver.step(mut d, now_ns, entropy, delay_hint_ns) -> Step` (`Step.Continue { delay_ns, next_at_ns, step }` | `Step.Done`)
- `schedule.RetryBudget` (`new`, `with_initial`, `try_spend`, `record_success`, `close`) for retry-storm protection.

### Milestone 2+ storage & telemetry packages (already in Blood `0.0.25`)
- `pkg/bsqlite` / `pkg/pg` / `pkg/kv` (or Claret for SurrealDB 4) behind `flatline.workflow.Store`
- `pkg/ratelimit` (token-bucket throttling for external provider quotas)
- `pkg/log`, `pkg/metrics`, `pkg/otel`

## Standard library primitives to reuse

- **`std.json` (`@derive(std.Json)`):** `std.json.encode<T>`, `std.json.decode<T>`, `std.json.Cursor` (zero-copy RFC 8259 scanner) for versioned snapshot & audit envelopes.
- **`linear struct` / `linear enum`:** Construction and destructuring are sealed to the declaring package and exact namespace; callers outside must pass values by `move` to consuming functions. Note: `linear` types cannot be used in `fails { E }` (`Discard` required), and generic helpers over linear types need `<T: ?Discard>`.
- **`service` / `layer` (`needs` / `provide`):** Scoped dependency injection (not delimited/resumable algebraic effects). Service ops are non-generic. Stateful layers accept `view`/`move` params (`mut` is refused as `layer_captures_borrow`) and automatically release untaken `Shared<Mutex<T>>` `move` params on exit when `T: Discard`.
- **Time & deterministic VM simulation:**
  - `std.sys.Clock.now() -> u64`, `std.time.{nanos, millis, seconds}`
  - Native fake clock: `std.sys.Clock.Test` + `Clock.Test.advance(d)` / `Clock.Fixed`
  - Deterministic VM fibers (`blood test --engine vm`): `std.tasks.Tasks.Deterministic` + `std.tasks.SimClock` + `std.tasks.sleep` + `scope` / `fork` / `CancelToken`.

## Blood `0.0.25` constraints shaping Flatline

- **No user proc-macros, no `dyn` trait objects, no associated types, no generic trait methods.** Use explicit type parameters on traits (`Machine<S, E, Cmd>`), closed enums, nested enums for sub-states, and non-generic `service` interfaces.
- **No capturing stored closures.** Capturing closures (`T -> R`) are second-class (inline parameters only, can forward `fails E`); stored `fn(T) -> R` cannot capture state, `needs`, or `fails`. This favours pure `match` + returned `Command` enums over callback transition tables.
- **`requires` / `ensures` are mostly runtime contracts**, not a general static theorem prover — rely on `pkg/verify` for exhaustive model checking.
- **`PoolTasks` uses OS threads natively and runs inline on `wasm32`** (`Tasks.width() == 1`; `Channel.recv` waiting on another task never returns on WASM). Keep `flatline.state` pure and `caps: []` for WASM portability; use bounded worker pools (not 1-actor-per-document threads) for Milestone 2's `runner`.
- **No guaranteed tail-call elimination:** use `loop` + `continue(...)` rather than recursive state loops.
- **Pre-alpha crypto & TLS:** `std.crypto`, `pkg/tls`, and `pkg/http.tls` are unaudited; avoid depending on them in Flatline's core (idempotency keys use deterministic length-prefixed strings instead of hashes).
