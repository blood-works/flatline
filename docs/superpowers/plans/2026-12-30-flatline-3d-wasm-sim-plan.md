# Flatline 3D Tactical C2 WASM Simulation, Multi-Service Blood Mesh & Vessel Site — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify locally a unified 120–144Hz Three.js 3D Tactical C2 simulation & marketing/docs website powered by **Vessel**, backed by BOTH an in-browser **Blood `0.0.28` WebAssembly** core (`flatline_sim.wasm`) and a **multi-service native Blood backend mesh** (`flatline-sim hub`, `worker`, `producer`, plus local all-in-one `serve`), complete with Railway-ready container files for later deployment.

**Architecture:** Split pure deterministic simulation logic out of `sim/` into a non-nested sibling Blood package `sim-core/` (`flatline.sim.core`) with a split-phase multi-tick real linear `DispatchTicket` interactive runner and typed `VisualEvent` / `FramePacket` emission. Compile a thin `sim-wasm/` (`flatline.sim.wasm`) `@export` facade to `wasm32-unknown-unknown --emit cdylib` for private 120Hz browser sandboxing, extend `sim/` (`flatline.sim`) with `hub`, `worker`, `producer`, and `serve` subcommands exposing a 200 ms cached `GET /live/frame?since_seq=N` cursor delta stream and safe `POST /live/chaos` interference, and mount both sources behind one shared `FramePacket` contract into a single imperative 120Hz Three.js WebGL2 battlefield canvas inside `web/` (Vessel React + TypeScript + `/docs` starter hub).

**Tech Stack:** Blood `0.0.28` (`--target wasm32-unknown-unknown --emit cdylib` via `wasm-ld` / Homebrew `lld`, plus native builds), `pkg/http` (`http.Api` + `http.Client`), `flatline.store.sqlite` & `flatline.store.pg`, Vessel (`vessel-react` `0.2.0-alpha.x`), React, TypeScript, Three.js (WebGL2 `InstancedMesh`), Node.js `22.24+`.

**Spec:** [docs/superpowers/specs/2026-12-30-flatline-3d-wasm-sim-design.md](../specs/2026-12-30-flatline-3d-wasm-sim-design.md)

## Global Constraints

- **Pinned Blood toolchain:** Blood `0.0.28` (`workspace.blood`, `package.lock`); all workspace packages versioned `"0.1.0"`.
- **Strict workspace hygiene:** `blood-lint.json` (`{"lexicon": true, "allow": ["lex_stutter_error"]}`) stays unchanged; `blood --frozen check`, `blood --frozen lint` (`0` findings), and `blood --frozen lint --dead` (`0` dead) must pass after every Blood task.
- **Non-nested Blood workspace members:** `sim-core/` (`flatline.sim.core`) and `sim-wasm/` (`flatline.sim.wasm`) are sibling root directories alongside `sim/` (`flatline.sim`), keeping `sim-core/` and `sim-wasm/` strictly free of crypto, TLS, HTTP, TUI, SQLite, and Postgres (`caps: [.Clock, .Scheduler]`), expanding zero-crypto/TLS/HTTP/TUI isolation to 10 of 15 workspace packages.
- **Zero regression to existing packages:** `examples/demo`, `workflow` (29-op `Store`), `stores/sqlite`, `stores/pg`, and all existing `flatline-sim run | tui | statecharts` flags & 198 offline tests must continue passing without regression.
- **No faked simulation state:** Every `UnknownOutcome` shield, lease countdown, reconciliation verdict, revision bump, and conservation invariant (`800_000` bases, `240` depots, `0` double executions) must originate from real Blood `flatline.workflow` transitions.
- **High-refresh-rate performance:** Three.js render loop uses `THREE.InstancedMesh` + pre-allocated scratch math objects (zero allocations in `animate()`, `< 60` draw calls, DPR `<= 2`); React HUD updates via throttled ~12Hz subscriptions (never `setState` inside `requestAnimationFrame`).
- **Local-first execution:** Build and verify all Blood services, WASM binary, and Vessel site locally first; prepare `Dockerfile.blood`, `Dockerfile`, and `railway.toml` without deploying to Railway yet.
- **Security hygiene:** Zero `innerHTML` / unsafe HTML sinks; Vessel proxy strictly allowlists endpoints, rejects path traversal, caps request bodies at `64 KiB`, enforces `5s` `AbortSignal.timeout`, rate-limits writes (`20`/min per IP), and auto-resumes paused queues.

## Review Focus

1. **Idle / out-of-range pod click & unknown workflow inspect (`sim-core`):** Clicking an idle or out-of-range pod index or inspecting a pruned/non-existent `workflow_id` must return a clean result or `Error` without panicking, leaking linear `DispatchTicket`s, or breaking invariants (pinned in Task 1).
2. **WASM handle lifecycle, `memory.grow` view invalidation & malformed JSON (`sim-wasm` + `wasmBridge.ts`):** Invalid or double-destroyed `u64` handles, malformed custom-config bytes, and `WebAssembly.Memory` growth during large frames must never trap, leak buffers, or leave JS reading detached `Uint8Array` views (pinned in Tasks 2 & 4).
3. **Cursor `since_seq` gap/reset & lifetime rollup durability across prune/restart (`sim` live hub):** Requesting `GET /live/frame?since_seq=N` when `N` is older than pruned history (or ahead of current seq after restart) must return a coherent baseline snapshot + `cursor_reset: true`, while `flatline_live_rollup` lifetime counters survive DB reopen and terminal-row pruning (pinned in Task 3).
4. **Proxy security & offline hub fallback (`web/app/api/live/[...path]/route.ts`):** Path traversal (`..`, `%2e%2e`), disallowed paths, bodies > `64 KiB`, write bursts > `20`/min, and unreachable `flatline-hub` must return exact `400`/`403`/`413`/`429`/`503` responses without crashing Vessel (pinned in Task 4).
5. **Mode switching, resize-to-zero & WebGL resource cleanup (`web/src/scene/` + `page.tsx`):** Rapidly toggling `LIVE CLUSTER ↔ PRIVATE WASM SANDBOX`, resizing to `0×0`, or unmounting `SimViewport` must cancel RAF loops cleanly, dispose GPU buffers, and never spawn duplicate pollers or WASM instances (pinned in Tasks 5 & 6).

---

### Task 1: Split `sim-core/` Package & Build Truthful Split-Phase Interactive 3D Engine

**Files:**
- Modify: `workspace.blood` (add `"sim-core"`)
- Create: `sim-core/package.blood` (`package flatline.sim.core`, `version: "0.1.0"`, `caps: [.Clock, .Scheduler]`)
- Create: `sim-core/types.blood` (moved & extended from `sim/types.blood`: `ScenarioId`, `VisualEvent`, `PodSlotView`, `MissionBrief`, `WorkflowInspectDetail`, `FramePacket`, `Config.enable_visual_events`)
- Create: `sim-core/world.blood` (moved from `sim/world.blood` + consumer delivery / return ACK counters & clean tactical entity labels)
- Create: `sim-core/flows.blood` (moved from `sim/flows.blood` + `statechart_entries()` helper)
- Create: `sim-core/oracle.blood` (moved from `sim/oracle.blood`)
- Create: `sim-core/session.blood` (core `Session` + `InteractiveSession` holding live multi-tick linear `DispatchTicket`s in `ActivePodSlot`s, `step_interactive_tick`, `inject_crash_pod`, `inject_vault_power_cut`, `inject_duplicate_webhook`, `toggle_queue_pause`, `spawn_mission`, `inspect_workflow`, `ScenarioId` presets)
- Create: `sim-core/sim_core_tests.blood`
- Modify: `sim/package.blood`, `sim/engine.blood`, `sim/main.blood`, `sim/tui_sim.blood`, `sim/sim_*_tests.blood` (remove duplicated moved files `sim/types.blood`, `sim/world.blood`, `sim/flows.blood`, `sim/oracle.blood`; import `flatline.sim.core`)

**Interfaces:**
- Consumes: `flatline.state`, `flatline.patterns`, `flatline.workflow` (`claim_next_activity`, `heartbeat_activity`, `complete_activity`, `fail_activity`, `mark_unknown_outcome`, `drop_ticket_for_crash_sim`, `reap_expired_leases`, `Store`), `flatline.runner`, `verify`, `schedule`, `ratelimit`.
- Produces (in `namespace flatline.sim.core`):
  - `ScenarioId` enum (`GreenGrid`, `CommsBlackout`, `EwStorm`, `EmpPowerCut`, `Sandbox`) + `Config.for_scenario(scenario: ScenarioId, seed: u64) -> Config`
  - `VisualEvent` enum (`MissionSpawned`, `VaultCommitted`, `PodClaimed`, `PodHeartbeat`, `PodCrashed`, `UnknownShieldRaised`, `ReconcilerProbed`, `ExternalEffectApplied`, `WebhookDelivered`, `ReturnAckDelivered`, `DlqParked`, `DlqReplayed`, `VaultPowerCut`, `QueueToggled`, `MissionFinished`)
  - `PodSlotView`, `MissionBrief`, `WorkflowInspectDetail`, `FramePacket` (`@derive(Eq, Show, std.Json)`)
  - `linear struct InteractiveSession` with:
    - `InteractiveSession.new(config: Config) -> InteractiveSession`
    - `InteractiveSession.step_tick(mut s: InteractiveSession) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock, std.sim.ClockCtrl } fails { Error }`
    - `InteractiveSession.inject_crash_pod(mut s: InteractiveSession, pod_idx: u64) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock } fails { Error }`
    - `InteractiveSession.inject_vault_power_cut(mut s: InteractiveSession) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock } fails { Error }`
    - `InteractiveSession.inject_duplicate_webhook(mut s: InteractiveSession) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock } fails { Error }`
    - `InteractiveSession.toggle_queue_pause(mut s: InteractiveSession, queue: str) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock } fails { Error }`
    - `InteractiveSession.spawn_mission(mut s: InteractiveSession, family_idx: u64) -> FramePacket needs { flatline.workflow.Store, std.sys.Clock } fails { Error }`
    - `InteractiveSession.inspect_workflow(s: InteractiveSession, workflow_id: str) -> WorkflowInspectDetail needs { flatline.workflow.Store } fails { Error }`
    - `InteractiveSession.close(move s: InteractiveSession)` (consumes any open linear `DispatchTicket`s safely via `drop_ticket_for_crash_sim` so linear teardown never leaks)
  - All existing `Session`, `ExternalWorld`, `FaultInjector`, `verify_invariants`, workflow machine/submit/driver symbols re-housed cleanly in `flatline.sim.core`.

- [ ] **Step 1: Create `sim-core/package.blood`, register `"sim-core"` in `workspace.blood`, and move shared `types`, `world`, `flows`, `oracle`, and headless `Session` into `sim-core/`**

Update `sim/` to depend on `flatline.sim.core` and reference `flatline.sim.core.*` (keeping `flatline-sim` CLI flags, TUI rendering, and JSON output schemas identical).

- [ ] **Step 2: Write failing tests in `sim-core/sim_core_tests.blood` for `InteractiveSession`**

Add tests pinning:
1. `interactive session holds real multi-tick linear DispatchTicket across ticks before completing` — asserts after tick 1..N a pod slot reports `active == true` and `Store.get_intent(...)` is literally `InFlight`, then completes cleanly with `MissionSpawned` → `VaultCommitted` → `PodClaimed` → `ExternalEffectApplied` → `ReturnAckDelivered` → `MissionFinished`.
2. `inject_crash_pod literally drops open linear ticket, transitions to UnknownOutcome, blocks double execution, and reconciles` — steps until a pod slot is active, calls `inject_crash_pod(pod_idx)`, asserts `PodCrashed` + `UnknownShieldRaised`, steps forward, asserts `ReconcilerProbed`, `double_executions == 0`, `bank_total == 800_000`, `total_stock == 240`, `violations.is_empty()`.
3. `inject_vault_power_cut drops volatile pod leases and recovers all committed workflows cleanly` — asserts `VaultPowerCut` emitted, `disk_crashes_survived` increments, all invariants hold.
4. `all 5 scenarios run 60 ticks with zero invariant violations` — iterates `GreenGrid`, `CommsBlackout`, `EwStorm`, `EmpPowerCut`, `Sandbox`.
5. **(Review Focus #1)** `idle pod crash, out-of-range pod index, and unknown workflow inspect fail or degrade gracefully without leaking linear tickets` — calls `inject_crash_pod(99)` (arms fallback / no panic), `inject_crash_pod(0)` on empty store, and `inspect_workflow("does-not-exist")` (asserts `Error.Store(StoreError.NotFound)` or `Error.InvalidConfig`, never trap), then `InteractiveSession.close(move s)`.

- [ ] **Step 3: Run tests to confirm RED before implementing `InteractiveSession`**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim-core/sim_core_tests.blood`
Expected: FAIL (missing `InteractiveSession` / new types).

- [ ] **Step 4: Implement `InteractiveSession`, `VisualEvent`, `FramePacket`, `WorkflowInspectDetail`, and 5 scenarios in `sim-core/types.blood` & `sim-core/session.blood`**

Hold open linear `DispatchTicket`s in a `Vec<ActivePodSlot>` (bounded `4` pods mapped 1-to-1 to the 4 workflow queues; `PodSlotView` exposes `pod_idx`, `queue`, `node_name`, `active`, `workflow_id`, `activity`, `attempt`, `lease_remaining_pct`, `crashed_cooldown`). On `step_interactive_tick`, advance virtual clock, renew heartbeats for tickets with `ticks_remaining > 1`, settle tickets reaching `0` (executing external effect + emitting `ReturnAckDelivered` / `WebhookDelivered`), reap expired leases (raising `UnknownShieldRaised`), run reconciliation (emitting `ReconcilerProbed`), and check all 6 invariants. On `InteractiveSession.close`, consume every remaining linear ticket cleanly.

- [ ] **Step 5: Run full Blood offline verification on `sim-core` and `sim`**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
```
Expected: `ok: check`, `ok: 0 lint findings`, `total: 0 dead`, all existing `198` + new `sim-core` tests PASS on both native and VM.

- [ ] **Step 6: Commit Task 1**

```bash
git add workspace.blood sim-core/ sim/
git commit -m "refactor(sim): extract flatline.sim.core with split-phase linear DispatchTicket interactive session"
```

---

### Task 2: Blood `0.0.28` WebAssembly Core (`sim-wasm/`) & Node ABI Proof

**Files:**
- Modify: `workspace.blood` (add `"sim-wasm"`)
- Create: `sim-wasm/package.blood` (`package flatline.sim.wasm`, `version: "0.1.0"`, `caps: [.Clock, .Scheduler]`, `ffi: Ffi { common: Link { ld_flags: ["--export-memory"] } }`)
- Create: `sim-wasm/lib.blood` (boxed `WasmSessionState` via `std.hot.try_box_new` holding `{ session: InteractiveSession, store_state: MemoryState, mono_ns: u64, wall_base_ns: i64 }` + 10 `@export` functions)
- Create: `sim-wasm/wasm_tests.blood` (native/VM tests exercising the exact boxed session lifecycle & JSON codecs)
- Create: `web/scripts/build-wasm.sh` (locates `wasm-ld`, builds `flatline.sim.wasm` `--target wasm32-unknown-unknown --emit cdylib --release` → `web/public/flatline_sim.wasm`, prints raw & gzip byte size)
- Create: `web/scripts/test-wasm-abi.mjs` (Node.js automated WASM instantiation, ABI contract, performance `< 2 ms` median tick, and negative-handle safety suite)

**Interfaces:**
- Consumes: `flatline.sim.core` (`InteractiveSession`, `ScenarioId`, `Config`, `FramePacket`, `WorkflowInspectDetail`, `statechart_entries`), `flatline.workflow` (`MemoryStore`, `MemoryState`, `Store.Memory`), `std.hot` (`try_box_new`, `try_box_take`, `try_box_put`, `try_box_drop`), `std.sim` (`SimClockStore`, `SimClock`, `ClockCtrl`).
- Produces (`web/public/flatline_sim.wasm` exported symbols):
  - `blood_alloc(size: u32, align: u32) -> u32`, `blood_free(ptr: u32, size: u32)`, `memory`
  - `sim_abi_version() -> u32` (returns `1`)
  - `sim_create(scenario_id: u32, seed_lo: u32, seed_hi: u32) -> u64`
  - `sim_create_custom(cfg_ptr: u32, cfg_len: u32) -> u64`
  - `sim_destroy(handle: u64)`
  - `sim_step(handle: u64, ticks: u32) -> u64` (returns packed `(ptr << 32) | len` or `0` on error)
  - `sim_action(handle: u64, action_kind: u32, arg0: u32, str_ptr: u32, str_len: u32) -> u64` (`0=crash_pod`, `1=power_cut`, `2=dup_webhook`, `3=toggle_queue`, `4=spawn_mission`)
  - `sim_inspect(handle: u64, id_ptr: u32, id_len: u32) -> u64`
  - `sim_statecharts() -> u64`
  - `sim_last_error() -> u64`
  - `sim_free_buf(ptr: u32, len: u32)`

- [ ] **Step 1: Ensure `wasm-ld` is available locally (`brew install lld` if missing)**

Run: `command -v wasm-ld || ls /opt/homebrew/opt/lld/bin/wasm-ld || brew install lld`
Expected: Executable `wasm-ld` path confirmed.

- [ ] **Step 2: Write failing native unit tests in `sim-wasm/wasm_tests.blood` and Node ABI test `web/scripts/test-wasm-abi.mjs`**

`web/scripts/test-wasm-abi.mjs` assertions:
1. Instantiates `web/public/flatline_sim.wasm`, calls `__wasm_call_ctors()` if exported, asserts `sim_abi_version() === 1`.
2. Runs all 5 scenarios (`0..4`) for 40 ticks each, asserting `violations.length === 0`, `double_executions === 0`, `bank_total === 800000`, `stock_available + stock_reserved + stock_shipped === 240`, and median `sim_step` time `< 5 ms` (target `< 1 ms`).
3. Exercises `sim_action` (`crash_pod`, `power_cut`, `dup_webhook`, `toggle_queue`, `spawn_mission`), `sim_inspect`, and `sim_statecharts` (4 Mermaid `stateDiagram-v2` strings).
4. **(Review Focus #2)** Calls `sim_step(0n, 1)`, `sim_step(999999n, 1)`, `sim_create_custom` with invalid JSON `"{bad"`, and double `sim_destroy(h); sim_destroy(h); sim_step(h, 1)` — asserts graceful `0n` return + non-empty `sim_last_error()` with zero WASM traps, and refreshes `Uint8Array` views after `memory.buffer` changes.

- [ ] **Step 3: Implement `sim-wasm/package.blood`, `sim-wasm/lib.blood`, and `web/scripts/build-wasm.sh`**

Use `std.hot.try_box_new` / `try_box_take` / `try_box_put` / `try_box_drop` so `linear InteractiveSession` moves safely in and out of the box per export call with zero global mutable state. Re-hydrate `SimClockStore` with stored `mono_ns`/`wall_base_ns` and `MemoryStore.from_state(move store_state)` inside each call, saving updated `mono_ns` and `MemoryStore.into_state` back before returning. Also run a quick check recording whether `bsqlite` links on `wasm32` (documenting size/latency decision in task report; keep `Store.Memory` + WAL rollback as default).

- [ ] **Step 4: Build `.wasm` and run both Blood tests and Node WASM ABI test**

Run:
```sh
blood --frozen check && blood --frozen lint && blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim-wasm/wasm_tests.blood
bash web/scripts/build-wasm.sh
node web/scripts/test-wasm-abi.mjs
```
Expected: `web/public/flatline_sim.wasm` built cleanly (record exact raw & gzip size), `test-wasm-abi.mjs` prints PASS with median tick latency `< 2 ms` and `0` traps.

- [ ] **Step 5: Commit Task 2**

```bash
git add workspace.blood sim-wasm/ web/scripts/build-wasm.sh web/scripts/test-wasm-abi.mjs
git commit -m "feat(wasm): add flatline.sim.wasm Blood 0.0.28 WebAssembly ABI and Node smoke suite"
```

*(Note: add `web/public/flatline_sim.wasm` to `.gitignore` so compiled binaries aren't committed to git; build scripts & Dockerfiles build it deterministically.)*

---

### Task 3: Multi-Service Blood Backend Mesh (`flatline-sim hub`, `worker`, `producer`, `serve`)

**Files:**
- Modify: `sim/package.blood` (add `http`, `flatline.admin` deps; confirm `caps` still accurate)
- Create: `sim/live_store.blood` (auxiliary tables `flatline_live_rollup`, `flatline_live_nodes`, `flatline_live_events`, `flatline_live_chaos_cmd` for both SQLite and Postgres 16 via raw SQL helpers on the opened store handle — zero changes to the 29-op `flatline.workflow.Store` contract! — plus bounded terminal workflow pruning & `since_seq` delta query)
- Create: `sim/live_http.blood` (`@derive(http.Api)` `LiveApi` exposing `GET /health`, `GET /live/stats`, `GET /live/frame`, `GET /metrics`, `POST /live/events`, `POST /live/chaos`, `POST /live/callbacks`, and mounted `/admin` `flatline.admin.Api.Http.Routes`; includes 200 ms in-memory frame cache for `/live/frame`)
- Create: `sim/live_roles.blood` (`run_hub`, `run_worker`, `run_producer` using Blood `pkg/http` `http.Client`, and all-in-one local `run_serve` running hub + 2 worker fibers `worker-alpha`/`worker-beta` + producer fiber)
- Modify: `sim/main.blood` (add `Hub`, `Worker`, `Producer`, `Serve` variants to `Subcommand`)
- Create: `sim/sim_live_tests.blood`
- Create: `scripts/dev-local.sh` (one-command local dev launcher supporting both `--mode serve` SQLite all-in-one and `--mode mesh` multi-process against local Postgres/SQLite)

**Interfaces:**
- Consumes: `flatline.sim.core` (`FramePacket`, `VisualEvent`, `LiveSnapshot`, workflow submit/driver/executor helpers), `flatline.store.sqlite`, `flatline.store.pg`, `flatline.runner`, `flatline.telemetry`, `flatline.admin`, `http` (`http.Api`, `http.Client`).
- Produces (HTTP JSON API on `flatline-sim hub` / `serve`, default port `8081`):
  - `GET /health` -> `"ok"`
  - `GET /metrics` -> Prometheus 0.0.4 text
  - `GET /live/stats` -> `LiveClusterStats` JSON (`started_at_ns`, `uptime_sec`, `store_backend`, `events_ingested`, `workflows_completed`, `transitions_processed`, `consumer_deliveries`, `return_acks_delivered`, `crashes_survived`, `unknown_reconciled`, `dlq_replayed`, `double_executions`, `invariant_violations`, `events_per_sec`, `workflows_per_sec`, `nodes: Vec<ClusterNodeStatus>`, `active_interference: Option<str>`)
  - `GET /live/frame?since_seq=N` -> `LiveFrameResponse` JSON (`seq`, `cursor_reset: bool`, `stats: LiveClusterStats`, `frame: FramePacket`)
  - `POST /live/events` -> body `{ family: str, simulate_crash?: bool, emitter_label?: str }` -> `{ workflow_id, family, status_tag }`
  - `POST /live/chaos` -> body `{ kind: "crash_worker" | "comms_jam" | "dup_flood" | "queue_outage", target?: str }` -> `{ accepted: bool, detail: str, auto_recover_sec: u64 }`
  - `POST /live/callbacks` -> two-way return webhook/ACK ingestion (`{ workflow_id, kind, status }`)
  - `/admin/v1/...` -> full mounted `flatline.admin.Api.Http.Routes`

- [ ] **Step 1: Write failing tests in `sim/sim_live_tests.blood`**

Pin:
1. `live rollup persists lifetime totals across store close/reopen while terminal workflow pruning bounds hot rows` — inserts > `max_retained` terminal workflows, runs prune, reopens SQLite store, asserts hot workflow rows `<= max_retained` while `events_ingested` / `workflows_completed` lifetime rollup totals stay intact.
2. **(Review Focus #3)** `live frame cursor handles normal delta, stale pruned since_seq, and future since_seq with cursor_reset` — tests `since_seq == 0`, mid-stream `since_seq`, pruned-away `since_seq`, and `since_seq > latest_seq`, verifying coherent `FramePacket` + `cursor_reset` flag and 200 ms cache hit behavior.
3. `POST /live/events, POST /live/chaos, GET /live/stats, and GET /live/frame HTTP handlers round-trip cleanly` — uses `LiveApi` against `Store.Sqlite` (in-memory) verifying real mission submission, chaos trigger + auto-recovery expiry, two-way callback ACK increment, and Prometheus `/metrics`.
4. `local serve multi-fiber loop processes workflows across 2 worker IDs (worker-alpha, worker-beta) with zero double executions` — runs short bounded smoke loop asserting both workers claim work, live nodes register heartbeats, and `double_executions == 0`.

- [ ] **Step 2: Run tests to confirm RED**

Run: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim/sim_live_tests.blood`
Expected: FAIL (symbols not yet defined).

- [ ] **Step 3: Implement `sim/live_store.blood`, `sim/live_http.blood`, `sim/live_roles.blood`, `sim/main.blood`, and `scripts/dev-local.sh`**

Keep `flatline_live_events` pruned to `2,000` rows, `flatline_live_rollup` single-row durable cumulative counters, and `flatline_live_nodes` heartbeat table (`node_id`, `role`, `status`, `active_workflow_id`, `last_heartbeat_ns`, `handled_count`). Implement `flatline-sim producer` with Blood `pkg/http` `http.Client` posting continuous cross-comms events to `--hub-url` and handling retries cleanly. Implement `flatline-sim hub` with a 200 ms cached `LiveFrameResponse` builder. Implement `flatline-sim worker` polling `Store` with `--worker-id` and checking `flatline_live_chaos_cmd` for targeted `crash_worker` commands so visitors clicking "Jam worker-alpha" trigger a real mid-flight `UnknownOutcome` + failover to `worker-beta`!

- [ ] **Step 4: Run Blood workspace check, lint, dead-code scan, tests, and native binary smoke**

Run:
```sh
blood --frozen check && blood --frozen lint && blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" && "$OUT_DIR/flatline-sim" --help && rm -rf "$OUT_DIR"
```
Expected: `0` lint findings, `0` dead code, all tests PASS, `flatline-sim --help` lists `run`, `tui`, `statecharts`, `hub`, `worker`, `producer`, `serve`.

- [ ] **Step 5: Commit Task 3**

```bash
git add sim/ scripts/dev-local.sh
git commit -m "feat(sim): add multi-service Blood hub, worker, producer, and local serve mesh with 200ms cached live frame feed"
```

---

### Task 4: Vessel 5-Layer React Foundation, Server Proxy, External `SimController` Store & Zero-JS `/docs` Hub (`web/`)

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/vessel.config.json`, `web/.gitignore` (ignoring `node_modules/`, `.vessel/`, `dist/`, `public/flatline_sim.wasm`)
- Create: `web/src/styles/tokens.css`, `web/src/styles/global.css` (obsidian tactical palette, semantic status tokens, tabular monospace numerals, focus & reduced-motion rules)
- Create: `web/src/server/liveProxy.server.ts` (server-only allowlist validator, path traversal guard, `64 KiB` body cap, `5s` `AbortSignal.timeout`, per-IP `20`/min sliding-window write rate limiter, 15s/30s queue auto-resume timer, `503` offline JSON)
- Create: `web/app/api/live/[...path]/route.ts` (thin Vessel route delegating `GET`/`POST` to `liveProxy.server.ts`)
- Create: `web/src/engine/contracts.ts` (canonical TS types matching Blood `sim-core` `FramePacket`, `VisualEvent`, `LiveClusterStats`, `LiveFrameResponse`, `WorkflowInspectDetail`, `SimAction`, `SimMode`)
- Create: `web/src/engine/wasmBridge.ts` (type-safe `/flatline_sim.wasm` loader with `memory.grow`-safe view refresh, `blood_alloc`/`blood_free`, and trap guard)
- Create: `web/src/engine/dataSource.ts` (unified `SimDataSource` interface + `WasmSandboxSource` + `LiveClusterSource` polling `/api/live/live/frame?since_seq=N` every 350 ms with `cursor_reset` resync & offline fallback)
- Create: `web/src/engine/simController.ts` (framework-agnostic external store compatible with `useSyncExternalStore`: owns active `SimDataSource`, throttles HUD snapshots to ~12Hz with immediate flush on actions/mode-switch/violations, tracks 4-step challenge checklist, emits raw frames imperatively to `SimViewport` without React re-renders)
- Create: `web/src/content/docs.ts` & `web/src/features/docs/DocsShell.tsx` (`DocsShell.module.css`) — typed docs registry (`quickstart`, `architecture`, `workflows`, `agents`, `api-reference`)
- Create: `web/src/ui/Badge.tsx`, `web/src/ui/Panel.tsx`, `web/src/ui/MetricTile.tsx`, `web/src/ui/CodeBlock.tsx`, `web/src/ui/ErrorBoundary.tsx` (+ `*.module.css`)
- Create: `web/app/layout.tsx` (stateless markup-only shell + top nav so `/docs` compiles as zero-JS HTML in Vessel!), `web/app/docs/layout.tsx`, `web/app/docs/page.tsx`, `web/app/docs/[...slug]/page.tsx`, `web/app/llms.txt/route.ts`, and initial `web/app/page.tsx`
- Create: `web/scripts/test-proxy.mjs` (unit + integration tests for `liveProxy.server.ts` & `simController.ts`)

**Interfaces:**
- Consumes: `web/public/flatline_sim.wasm` (Task 2), `flatline-sim hub/serve` HTTP endpoints (Task 3).
- Produces:
  - `SimController` in `web/src/engine/simController.ts` (`subscribeHud(cb)`, `getHudSnapshot()`, `subscribeRawFrame(cb)`, `setMode(mode)`, `setScenario(id, seed)`, `setSpeed(mult)`, `setPaused(p)`, `triggerAction(action)`, `inspectWorkflow(id)`, `clearSelection()`, `highlightService(id)`, `dispose()`)
  - `src/ui/*` design-system primitives, `src/server/liveProxy.server.ts`, zero-JS `/docs` + `/docs/[...slug]` + `/llms.txt`.

- [ ] **Step 1: Scaffold Vessel project in `web/` (`create-vessel-app` / `vessel-react` + `three` + `@types/three`) and configure `.gitignore`**

Run `npx --yes create-vessel-app@latest web` (or initialize clean `vessel-react` TypeScript config matching `vesseljs.com/start.md`) and install `three` & `@types/three`. Ensure `web/public/flatline_sim.wasm` is built via `bash web/scripts/build-wasm.sh` and gitignored.

- [ ] **Step 2: Write failing tests in `web/scripts/test-proxy.mjs` (Review Focus #4 + `SimController` lifecycle)**

Pin:
1. `liveProxy.server.ts` rejects path traversal (`../etc/passwd`, `admin%2f..%2fsecret`) with `400`.
2. Rejects disallowed routes (`GET /api/live/internal/debug`, `POST /api/live/metrics`) with `403`.
3. Rejects POST bodies > `64 KiB` with `413`.
4. Rate-limits > `20` writes/min from the same IP with `429`.
5. Returns clean `503` JSON `{ backend_available: false }` when upstream `FLATLINE_BACKEND_URL` is unreachable.
6. Proxies valid `GET /api/live/live/stats`, `GET /api/live/live/frame?since_seq=0`, and `POST /api/live/live/events` cleanly to a local upstream.
7. `SimController` rapidly switching `live ↔ wasm` stops the old source before starting the next, flushes HUD immediately on mode change, and leaks zero timers on `dispose()`.

- [ ] **Step 3: Implement the 5-layer foundation (`styles/`, `server/`, `engine/`, `content/`, `ui/`, `features/docs/`, `app/layout.tsx`, `app/docs/*`, `app/llms.txt/route.ts`, `app/api/live/[...path]/route.ts`, `app/page.tsx`)**

Keep `app/layout.tsx` and `app/docs/**` strictly stateless server-rendered markup (`useHydrated()` only inside interactive islands under `features/battlefield/`), zero `innerHTML` anywhere, CSS Modules (`*.module.css`) + `tokens.css`.

- [ ] **Step 4: Run Vessel typecheck, production build, `explain` zero-JS verification on `/docs`, and proxy/controller tests**

Run:
```sh
cd web && npm run check && npm run build && npm run --silent explain -- /docs --json && node scripts/test-proxy.mjs
```
Expected: `npm run check` exit `0`, `npm run build` exit `0`, `explain /docs` confirms lean/HTML-only delivery, and all 7 proxy/controller assertions PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add .gitignore web/
git commit -m "feat(web): scaffold 5-layer Vessel React site with zero-JS /docs hub, secure server proxy, and SimController store"
```

---

### Task 5: 120–144Hz Three.js Tactical C2 3D Battlefield Viewport (`web/src/scene/`)

**Files:**
- Create: `web/src/scene/coordinates.ts` (3D world coordinates & metadata for all 4 Frontline Emitters, Central Command Vault, 4 Orbiting Field Relay Pods, and 4 Consumer Centres + 8 Logistics Bases + 6 Supply/Ammo Depots)
- Create: `web/src/scene/terrain.ts` (procedural dark-slate topographic elevation heightmap `#070b14` + luminous elevation contour lines + tactical coordinate grid + ambient/directional/rim lighting)
- Create: `web/src/scene/landmarks.ts` (stylized Anduril-Lattice geometric 3D landmarks: Frontline Emitter beacons, Hardened Command Vault + expanding WAL Commit Ring, 4 Orbiting Field Relay Pods with animated shrinking `DispatchTicket` lease halos & node hover rings, 8 live-scaling Logistics Base power/fuel columns with emerald `800,000` conservation plane, 6 live-stacked Ammo/Supply Depot racks totaling `240` units, CAS Airfield radar dish, and Joint Command Bus tower)
- Create: `web/src/scene/arcs.ts` (pre-allocated `THREE.InstancedMesh` pools for 4 distinct mission silhouettes + glowing high-altitude outbound request arcs & lower counter-flowing inbound return webhook / ACK / confirmation arcs — zero per-frame allocations)
- Create: `web/src/scene/effects.ts` (pre-allocated `THREE.InstancedMesh` crash sparks, vault EMP lightning arcs + 450 ms arena dip, pulsing Amber Hexagonal `UnknownOutcome` Lockout Shields with floating overlays, and cyan two-way Reconciler Truth Probe beams)
- Create: `web/src/scene/SimViewport.ts` (imperative WebGL2 renderer, `OrbitControls` with smooth damping + `R` reset, DPR clamp `<= 2`, optional selective bloom `Ultra`/`Balanced` toggle, 3D raycast picking for click-to-kill pods / click-to-cut vault / click-to-inspect missions & nodes, `highlightLandmark(serviceId)`, `ResizeObserver` zero-size guard, `webglcontextlost`/`restored` handling, and clean `dispose()`)
- Create: `web/scripts/test-scene-math.mjs` (unit tests for Bezier arc math, coordinate projection, zero-size guard, and bounded instance pool wrap-around)

**Interfaces:**
- Consumes: `web/src/engine/contracts.ts` (`FramePacket`, `VisualEvent`, `PodSlotView`, `LiveSnapshot`).
- Produces: `SimViewport` class in `web/src/scene/SimViewport.ts`:
  - `constructor(container: HTMLElement, callbacks: { onClickPod(idx: number): void, onClickVault(): void, onSelectMission(workflowId: string): void, onTelemetry(fps: number, drawCalls: number): void })`
  - `ingestFrame(packet: FramePacket): void`
  - `highlightLandmark(serviceId: string | null): void`
  - `setQuality(mode: "ultra" | "balanced"): void`
  - `resetCamera(): void`
  - `clearVisuals(): void`
  - `dispose(): void`

- [ ] **Step 1: Write unit tests in `web/scripts/test-scene-math.mjs` (Review Focus #5 math & pool bounds)**

Pin:
1. All 4 frontline emitter IDs, 4 relay pods, vault, and 4 consumer centre coordinates resolve deterministically without `NaN`.
2. Outbound vs inbound quadratic/cubic Bezier arc positions stay strictly separated in altitude (`outbound.y > inbound.y` at `t = 0.5`) so two-way comms never visually collide.
3. Fixed-capacity instanced particle/arc ring pools overwrite oldest entries cleanly when > 200 concurrent events arrive without allocating or throwing.

- [ ] **Step 2: Implement `coordinates.ts`, `terrain.ts`, `landmarks.ts`, `arcs.ts`, `effects.ts`, and `SimViewport.ts`**

Enforce strict 120–144Hz discipline:
- Zero `new THREE.Vector3/Matrix4/Color/Object3D` inside `animate()` (hoist all scratch objects to class fields).
- Keep total draw calls `< 60` via `InstancedMesh` batching.
- Guard `ResizeObserver` against `width === 0 || height === 0`.
- Attach `webglcontextlost` (`e.preventDefault()`) and `webglcontextrestored` handlers.
- Dispose every geometry, material, render target, and `ResizeObserver` in `dispose()`.

- [ ] **Step 3: Run scene tests + Vessel TypeScript check & production build**

Run:
```sh
cd web && node scripts/test-scene-math.mjs && npm run check && npm run build
```
Expected: All tests PASS, `0` TypeScript errors, clean Vessel build.

- [ ] **Step 4: Commit Task 5**

```bash
git add web/src/scene/ web/scripts/test-scene-math.mjs
git commit -m "feat(web): build 120Hz Three.js WebGL2 multi-entity two-way Tactical C2 3D battlefield viewport"
```

---

### Task 6: Feature-Sliced Battlefield HUD, Marketing Landing Page, Local Multi-Service E2E Proof, Railway Dockerfiles & CI

**Files:**
- Create: `web/src/features/battlefield/useSimHud.ts` (`useSyncExternalStore` hook subscribed to `SimController.subscribeHud` / `getHudSnapshot`)
- Create: `web/src/features/battlefield/ViewportCanvas.tsx` (`React.memo` canvas host binding `SimViewport` ↔ `SimController.subscribeRawFrame` once — zero React re-renders on VSync!)
- Create: `web/src/features/battlefield/ClusterRibbon.tsx` (+ `.module.css`) — live service topology pills (`frontline-comms`, `flatline-hub`, `worker-alpha`, `worker-beta`, `store`), hover-to-highlight 3D landmark, live uptime clock, cumulative events/deliveries, rolling `ev/s`, `0 DOUBLE-EXEC`
- Create: `web/src/features/battlefield/ControlDeck.tsx` (+ `.module.css`) — `[ ● LIVE CLUSTER ] ↔ [ ⚡ PRIVATE WASM SANDBOX ]` toggle, 5 operational scenario pills, speed `0.25×`–`8×` + pause + seed input in WASM mode, sabotage controls (`💥 Kill Relay`, `⚡ EMP Cut`, `📡 Jam/Dup Comms`, `+ Request Support`), and `Ultra/Balanced` FPS badge
- Create: `web/src/features/battlefield/StackInspector.tsx` (+ `.module.css`) — slide-over engineering drawer showing clicked 3D mission's real Blood phase, OCC `revision`, `attempt`, `DispatchTicket` lease, `idempotency_key`, raw JSON envelope, Mermaid statechart viewer, live Prometheus `/metrics` panel, and copy-ready `curl` / TypeScript integration snippets
- Create: `web/src/features/battlefield/ChallengeChecklist.tsx` (+ `.module.css`) — dismissible 4-step `"Try to Break Flatline"` checklist ticking off live via `SimController`
- Create: `web/src/features/battlefield/BattlefieldPlatform.tsx` (+ `.module.css`) — wraps `<ErrorBoundary>`, `<ViewportCanvas>`, `<ClusterRibbon>`, `<ControlDeck>`, `<StackInspector>`, `<ChallengeChecklist>` cleanly with `useHydrated()`
- Create: `web/src/features/marketing/MarketingSections.tsx` (+ `.module.css`) — below-the-fold server-rendered Flatline marketing landing sections (Safety Guarantees, 578-seed VOPR proof table, Multi-Service Blood Architecture diagram, Quickstart CLI/API snippets, and CTA to `/docs`)
- Modify: `web/app/page.tsx` (thin Vessel route running 300 ms SSR `load()` cluster health check and composing `<BattlefieldPlatform>` + `<MarketingSections>`)
- Create: `Dockerfile.blood`, `Dockerfile`, `railway.toml` (Railway-ready multi-service container definitions — NOT deployed yet)
- Modify: `.github/workflows/ci.yml` (add `lld` + `flatline.sim.wasm` build + Node WASM ABI test + `web` `npm ci && npm run check && npm run build`)

**Interfaces:**
- Consumes: `SimViewport` (Task 5), `SimController` & `src/ui/*` (Task 4), `flatline-sim serve / hub / worker / producer` (Task 3).
- Produces: Complete locally running full-stack Flatline 3D Tactical C2 marketing site + zero-JS `/docs` hub + `/llms.txt` + Railway-ready Dockerfiles & CI gates.

- [ ] **Step 1: Implement `web/src/features/battlefield/*`, `web/src/features/marketing/MarketingSections.tsx`, and wire `web/app/page.tsx`**

Confirm `ViewportCanvas` is wrapped in `React.memo`, subscribes imperatively to `SimController.subscribeRawFrame`, and never re-renders during 120Hz animation; confirm `BattlefieldPlatform` renders inside `<ErrorBoundary>` with a clean non-WebGL fallback message.

- [ ] **Step 2: Write `Dockerfile.blood`, `Dockerfile`, `railway.toml`, and update `.github/workflows/ci.yml`**

Pin Blood `0.0.28` SHA-256 matching `.github/workflows/ci.yml`, configure `railway.toml` healthcheck `/api/live/health` and build settings, and keep Railway deploy purely declarative (no remote deploy commands executed).

- [ ] **Step 3: Run full local multi-service + browser E2E verification**

Start the real Blood backend locally (`flatline-sim serve --sqlite /tmp/flatline-local-e2e.db --port 8081 --target-rps 10` AND verify multi-process `hub` + `worker-alpha` + `worker-beta` + `producer` locally!) + Vessel (`cd web && npm run build && FLATLINE_BACKEND_URL=http://127.0.0.1:8081 npm start -- --port 3100`), then verify live in a real browser:
1. Open `http://127.0.0.1:3100/` — verify zero console errors, WebGL2 canvas renders smoothly, `LIVE CLUSTER` badge green with ticking uptime & `ev/s` and live two-way arcs from the real Blood server.
2. Click `+ Request Support` and `💥 Kill Relay` in `LIVE CLUSTER` mode — verify real HTTP `200`/`201` calls and live stats keep advancing with `0` double executions.
3. Switch to `⚡ PRIVATE WASM SANDBOX` — verify `flatline_sim.wasm` boots with zero console errors, click a 3D Field Relay Pod to verify Amber `UnknownOutcome` Shield + Reconciler Probe, click Command Vault for EMP Power Cut, click a mission orb to open `StackInspector` with real Blood JSON & statechart, verify `ChallengeChecklist` ticks off.
4. Rapidly toggle `LIVE ↔ WASM` 3 times (Review Focus #5) — verify zero console errors and stable frame rate.
5. Visit `http://127.0.0.1:3100/docs`, `/docs/agents`, and `/llms.txt` — verify Developer & AI Agent docs pages render cleanly with zero-JS HTML delivery and working navigation back to `/`.
6. Stop local dev servers cleanly.

- [ ] **Step 4: Run complete workspace finish gate**

Run:
```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
bash web/scripts/build-wasm.sh
node web/scripts/test-wasm-abi.mjs
cd web && npm run check && npm run build && node scripts/test-proxy.mjs && node scripts/test-scene-math.mjs
```
Expected: Every Blood, WASM, proxy, scene, and Vessel check passes with `0` errors, `0` lint findings, `0` dead code.

- [ ] **Step 5: Commit Task 6**

```bash
git add web/ Dockerfile.blood Dockerfile railway.toml .github/workflows/ci.yml
git commit -m "feat(web): complete 3D Tactical C2 marketing HUD, Stack Inspector, Railway Dockerfiles, and CI"
```
