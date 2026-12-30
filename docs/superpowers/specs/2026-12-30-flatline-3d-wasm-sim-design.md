# Flatline 3D Tactical C2 WASM Simulation & Full-Stack Vessel Showcase — Design

**Date:** 2026-12-30
**Status:** Approved (local-first build & verification before Railway deployment)
**Target Toolchain:** Blood `0.0.28` (`--target wasm32-unknown-unknown --emit cdylib` + native Linux/macOS binary), Vessel (`vessel-react` `0.2.0-alpha.x`), Three.js (WebGL2), Node.js `22.24+`, Railway (`Dockerfile` + `railway.toml`)

---

## 1. Intent & Why

Flatline's terminal simulator (`flatline-sim tui`) proves correctness across 578 stress seeds, but raw terminal counters do not show *causality* or how Flatline fits into a real mission-critical engineering stack.

We will build a **realistic, high-stress Frontline Tactical C2 Event-Routing 3D Simulation & Permanent 24/7 Live Platform** — inspired by **Anduril Lattice** and **`sim.tigerbeetle.com`** — demonstrating a concrete production pipeline any engineering team can drop straight into their stack:

```
Cross-Comms Frontline Producers   ──►   Flatline Ingestion API & Vault   ──►   Relay Worker Pods   ──►   Tactical Consumer Centres
• Embedded Field Teams (Supplies/Ammo)  • Deduplicated HTTP/JSON ingress       • OCC state machines      • Logistics Centres & Bases (800k)
• Armour Divisions (Fuel/Ordnance)      • Rate limiting & backpressure         • Linear DispatchTickets  • Ammo & Supply Depots (240 units)
• Air Wing / JTAC (CAS Air Support)     • Atomic WAL Command Vault             • UnknownOutcome shield   • CAS Air Support & Command Centres
• Sector Command Posts (Clearance)      • Multi-queue priority routing         • Auto-Reconciler + DLQ   • Joint Sector Command Bus
```

Running at native high refresh rates (**60–120–144Hz ProMotion**), powered by:
1. **In-Browser Real Blood `0.0.28` Engine (WebAssembly):** Gives every visitor a private, 0 ms-latency, deterministic 120Hz 3D tactical pipeline where battlefield events stream into the API, commit in the Command Vault, run across Field Relay Pods, and route exactly-once to downstream consumers — click any active Relay Pod to sever comms mid-flight and watch Flatline's **amber `UnknownOutcome` shield** block duplicate consumer delivery until telemetry reconciles ground truth.
2. **Permanent 24/7 Multi-Service Blood Backend Mesh on Railway (PostgreSQL 16):** Multiple deployed native Blood services built from ONE shared `flatline-sim` binary with role subcommands communicating over Railway private networking (`*.railway.internal`) and shared **Railway PostgreSQL 16** (`flatline.store.pg` + `FOR UPDATE SKIP LOCKED`):
   - **`frontline-producer`** (`flatline-sim producer`) — Independent Blood HTTP client continuously emitting multi-unit frontline cross-comms (Embedded Teams, Armour Divisions, Air Wing/JTAC, Sector HQ) into the hub and receiving return completion/status callbacks.
   - **`flatline-hub`** (`flatline-sim hub`) — Blood HTTP Ingestion API, Consumer Router, live cluster node registry, `/live/events`, `/live/stats`, `/live/chaos`, `/metrics`, and `/admin/v1/...`.
   - **`flatline-worker-1` & `flatline-worker-2`** (`flatline-sim worker`) — Independent competing Blood worker services polling Postgres 16 with real linear `DispatchTicket`s, heartbeats, and failover recovery.
   - **`vessel-web`** — Public HTTPS Vessel frontend (Blood HTTP server + Node allowlisted proxy + 120Hz Three.js Blood WASM app + live cluster node badges & 24/7 telemetry).
   - *(Local dev keeps `flatline-sim serve` all-in-one mode on SQLite WAL+FULL or Postgres so running locally takes one command.)*

A systems architect or engineer landing on the page should immediately see:
1. **Proven 24/7 Live Endurance (at a glance):** A live telemetry ribbon across the top displaying real continuous server uptime, millions of real cumulative transitions/events processed, real-time `events/s` & `wf/s`, crashes survived, and `0` invariant violations.
2. **Why Flatline exists (in 3 seconds):** Watch frontline field-ops missions traverse a 3D topographic terrain map through a hardened Command Vault and Field Relay Pods — click any active Relay Pod to sever comms mid-sortie and watch Flatline's **amber `UnknownOutcome` lockout shield** block a catastrophic duplicate launch until telemetry reconciles ground truth.
3. **How Flatline integrates into a real tech stack:** Click any 3D mission, relay pod, or the Command Vault to inspect the real Blood state machine phase, OCC `revision`, `attempt` fencing, linear `DispatchTicket` lease, `idempotency_key`, Mermaid statechart, and raw JSON snapshot — and open the **Live 24/7 Server Drawer** to dispatch real missions, inspect real persisted SQLite/Postgres envelopes & audit logs, reconcile real `UnknownOutcome`s, and inspect live Prometheus `/metrics`.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Real Blood `0.0.28` engine in WebAssembly:** Compile Flatline's actual `state`, `patterns`, `workflow`, 4 mission/workflow state machines, 6-invariant `oracle`, and steppable interactive session to `wasm32-unknown-unknown` (`flatline_sim.wasm`) — zero mocked workflow logic in JS.
- **Truthful mid-flight interactive state:** Interactive 3D mode holds **real linear `DispatchTicket`s** open across multiple ticks with real lease TTLs, so clicking an active Field Relay Pod literally severs *that* active ticket and drives real lease expiry → `UnknownOutcome` → Reconciler probe.
- **Credible Tactical C2 visual clarity:** Sleek dark-glass 3D topographic terrain diorama (procedural elevation mesh + contour lines, Forward Operating Bases, Field Relay Pods, glowing sortie arcs, hardened Command Vault with WAL ring, conserved Asset Depots & Grid Power Nodes) — looks like real defense/field-ops C4ISR infrastructure, never an arcade cartoon.
- **Buttery 120–144Hz rendering:** Fixed-timestep WASM stepping decoupled from continuous `requestAnimationFrame` interpolation; GPU `THREE.InstancedMesh` with zero per-frame JS heap allocations and throttled React HUD updates (~12Hz).
- **Escalating operational stress scenarios:** 5 realistic operational profiles (`Green Grid` → `Comms Blackout` → `EW / Signal Storm` → `EMP Power Cut` → `Custom Stress Sandbox`) plus click-to-inspect Stack Inspector & live sabotage controls.
- **Permanent 24/7 Multi-Service Blood Mesh on Railway:** Deploy multiple real Blood services (`frontline-producer`, `flatline-hub`, `flatline-worker-1`, `flatline-worker-2`, plus `vessel-web` and Railway PostgreSQL 16) built from one `flatline-sim` binary with role subcommands (`producer`, `hub`, `worker`, plus local all-in-one `serve`). Persist **lifetime rollup telemetry** (`started_at_ns`, `uptime_sec`, `events_ingested`, `workflows_completed`, `transitions_processed`, `consumer_deliveries`, `return_acks_delivered`, `crashes_survived`, `unknown_reconciled`, `dlq_replayed`, `double_executions`, `invariant_violations`, per-node heartbeat health, rolling `wf/s` & `events/s`) in Postgres 16 while pruning terminal rows beyond a rolling window so DB size stays flat forever.
- **Full-stack Vessel + Railway showcase (Option 2 — Multi-Service Mesh):** Built with **Vessel** (`vessel-react`, Blood native HTTP frontend + Node routes), proxying securely to `flatline-hub` over Railway private networking (`http://flatline-hub.railway.internal:8081`).
- **Two-way multi-entity battlefield 3D map:** Multiple distinct 3D tactical entities positioned across a realistic topographic terrain (Embedded Teams Alpha & Bravo, 1st Armour Division, Sector HQ ↔ Central Command Vault & Orbiting Field Relay Nodes ↔ Logistics Centres & Bases, Ammo/Supply Depots, CAS Airfield & Command Centre, Joint Command Bus) with animated **outbound request arcs** AND **inbound return webhook / ACK / reconciler beams**.
- **Zero regression to existing Flatline packages:** Preserves all existing CLI flags, tests, `0` lint findings (`blood-lint.json` unchanged), and `0` dead code; `examples/demo` stays unmodified.

### Non-Goals
- Multi-user synchronized 3D canvas state (each browser tab owns a private deterministic WASM session so visitors never interrupt each other's stress tests).
- Static CDN export (`npm run export` is not required since Railway hosts the full Vessel server + native Blood backend container cleanly).
- Rebuilding all 15 endpoints of `examples/demo/ui.blood` in React (Live Backend uses a focused Stack-Integration Drawer).
- Production authentication / multi-tenant data retention on the public demo backend.

### Anti-Goals (Failure even if technically working)
- **Visual soup on load:** Flooding frame 1 with 50 fast particles before the viewer reads the topology. Scenario 1 (`Green Grid`) starts calm and crystal-clear.
- **Faked mid-flight crashes or JS-computed state:** Every amber shield, reconciliation outcome, revision bump, and conservation check *must* originate from real Blood `flatline.workflow` execution in WASM.
- **Frame jank / React render loops:** Calling React `setState` inside `requestAnimationFrame` or allocating Three.js objects per frame.
- **Unbounded SQLite growth or frozen shared live demo:** Public visitors filling container disk or leaving a shared queue permanently paused.

---

## 3. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **Option 1 — Vessel + In-Browser Blood WASM (Static)** | Real Blood `.wasm` + Vessel exported to static CDN. | Zero server cost, but no live native Blood backend, real SQLite WAL+FULL server persistence, or live `/metrics`. | Subsumed by Option 2 |
| **Option 2 — Vessel Container (Railway) + In-Browser Blood WASM + Live Native Flatline Backend** | Private 120Hz 3D WASM tactical sim in every browser **plus** native Blood `flatline-demo` (`SQLite WAL + synchronous = FULL`) running as a loopback sidecar inside the same Railway container behind `app/api/live/[...path]/route.ts`. | Single long-lived Railway container keeps native SQLite state live across refreshes and showcases the full Blood stack (Vessel Blood HTTP + Blood WASM + native Blood workflow backend). | **Selected by user** |
| **Option 3 — Backend-Streamed 3D Sim (No WASM)** | Stream ticks over WebSockets from a backend process. | Network jitter hurts 120Hz interaction and forces shared or per-tab server processes. | Rejected |
| **Option 4 — Blood `pkg/ui` WASM + Raw WebGL FFI** | Hand-roll 3D scene/lighting/raycasting in raw WebGL FFI. | `pkg/ui` is 2D; massive effort and weaker 3D polish vs. Three.js. | Rejected |

---

## 4. Architecture & Builder-Settled Engineering Decisions

### 4.1 Non-Nested Blood Workspace Split *(Architect's Call)*

Blood workspace members cannot nest inside a parent directory containing `package.blood` (like `sim/`). We add **two clean sibling packages** at repo root and register them in [workspace.blood](../../../workspace.blood):

1. **`sim-core/` (`package flatline.sim.core`, `caps: [.Clock, .Scheduler]`, zero crypto/TLS/HTTP/TUI/SQLite/PG):**
   - Owns shared deterministic simulation types (`Rng`, `Config`, `FaultConfig`, `Report`, `LiveSnapshot`, `InvariantViolation`, `Error`), `ExternalWorld` (8 **Logistics Centres & Forward Bases** totaling `800,000` conserved fuel/ordnance/supply credits, 6 **Forward Supply & Ammo Depots** totaling `240` conserved kits/sorties across Available / Allocated / Dispatched, and idempotency double-execution oracle), the 4 workflow state machines & drivers (mapped cleanly to **Armour & Base Logistics Transfer Saga**, **Embedded Team Ammo/Supply/Medevac Dispatch**, **CAS Air Support & ISR Telemetry Triage**, and **Joint Command Centre Sector Clearance** `BatchParent`+`BatchChild`), continuous 6-invariant `oracle`, and `Session`.
   - Depends only on: `flatline.state`, `flatline.patterns`, `flatline.workflow`, `flatline.runner`, `verify`, `schedule`, `ratelimit`. (Expands zero-crypto/TLS/HTTP/TUI isolation to **10 of 15** workspace packages.)
   - **Split-phase real linear `DispatchTicket` interactive runner *(Architect's Call)*:**
     - Existing headless VOPR paths (`run_memory`, `run_campaign`, `SimFs` / disk SQLite / Postgres soaks) continue running through synchronous `flatline.runner.poll_queue_once` with zero behavior change.
     - Interactive 3D mode uses `Session.step_interactive_tick()` holding a bounded table of **live open linear `DispatchTicket`s** (`ActivePodSlot` per worker pod, `1..=8` pods across the 4 queues) claimed via `flatline.workflow.claim_next_activity` and heartbeated across `2–4` virtual ticks before settling via `complete_activity` / `fail_activity*` / `mark_unknown_outcome`.
     - Clicking an active Relay Pod in 3D invokes `inject_crash_pod(pod_idx)` which **literally drops that pod's live linear `DispatchTicket`** via `drop_ticket_for_crash_sim` (optionally after executing the external effect so both `CrashBeforeEffect` and `CrashAfterEffect` occur truthfully!). On lease expiry, Flatline's real `reap_expired_leases` moves the intent to `UnknownOutcome` and emits the real outbox signal.
   - **Visual Event Stream (`VisualEvent`):** Enabled via `Config.enable_visual_events = true` (off by default for zero overhead on headless CLI stress runs). Each tick returns a `FramePacket` containing `{ snapshot, events, active_missions, worker_pods }`:
     - `MissionSpawned`, `VaultCommitted`, `PodClaimed`, `PodHeartbeat`, `PodCrashed`, `UnknownShieldRaised`, `ReconcilerProbed`, `ExternalEffectApplied`, `WebhookDelivered`, `DlqParked`, `DlqReplayed`, `VaultPowerCut`, `QueueToggled`, `MissionFinished`.
   - **Deep Inspection (`inspect_workflow(id)`):** Returns `WorkflowInspectDetail` (workflow type, phase, revision, raw JSON state payload, all `ActivityIntent` rows with `attempt`, `status`, `lease_owner`, `idempotency_key`, and recent `AuditEntry` records) straight from `flatline.workflow.Store`.
   - **Vault Power-Cut Simulation in WASM *(Architect's Call)*:** Uses `Store.Memory` with authentic WAL-checkpoint semantics (uncommitted volatile writes & open pod `DispatchTicket` leases are terminated on power cut while every committed transaction in `Store.Memory` survives intact; reaper then reconciles interrupted in-flight work). During Phase 0 WASM spike, we will also verify whether pure-Blood `bsqlite` + `SimFs` compiles cleanly under `wasm32` within `< 1.5 MiB` gzipped and `< 2 ms/tick`; if so, we may expose it as an optional toggle, otherwise `Store.Memory` + WAL power-cut stays the locked WASM path while the live Railway native `flatline-demo` backend proves real `bsqlite` `WAL + synchronous = FULL` on disk.

2. **`sim-wasm/` (`package flatline.sim.wasm`, `caps: [.Clock, .Scheduler]`, `ffi: Ffi { common: Link { ld_flags: ["--export-memory"] } }`):**
   - Thin `@export` WebAssembly ABI bridge compiled via:
     `BLOOD_WASM_LD=$(which wasm-ld) blood --frozen build flatline.sim.wasm --target wasm32-unknown-unknown --emit cdylib --release -o web/public/flatline_sim.wasm`
   - **Explicit `ClockState` persistence across WASM calls *(Architect's Call)*:** Because `std.sim.SimClockStore` is a scoped layer rather than a `std.Storable` struct, the `std.hot.try_box_new` handle stores `{ session, memory_state, mono_ns, wall_base_ns }` (using `MemoryStore.into_state` / `from_state` or a storable handle wrapper) and re-provides `SimClockStore` + `SimClock` + `Store.Memory` cleanly inside each `@export` entrypoint.
   - **Versioned Exported ABI (UTF-8 JSON over linear memory via `blood_alloc`/`blood_free`):**
     - `sim_abi_version() -> u32`
     - `sim_create(scenario_id: u32, seed_lo: u32, seed_hi: u32) -> u64`
     - `sim_create_custom(cfg_ptr: u32, cfg_len: u32) -> u64`
     - `sim_destroy(handle: u64)`
     - `sim_step(handle: u64, ticks: u32) -> u64` *(returns packed `(ptr << 32) | len` of `FramePacket` JSON)*
     - `sim_action(handle: u64, action_kind: u32, arg0: u32, str_ptr: u32, str_len: u32) -> u64` *(crash pod `arg0`, trigger power cut, inject duplicate webhook, spawn mission of type `arg0`, toggle queue pause, manually trigger reconcile/DLQ replay)*
     - `sim_inspect(handle: u64, id_ptr: u32, id_len: u32) -> u64` *(returns `WorkflowInspectDetail` JSON)*
     - `sim_statecharts() -> u64` *(returns `@derive(verify.Statechart)` Mermaid strings for all 4 workflows)*
     - `sim_last_error() -> u64`
     - `sim_free_buf(ptr: u32, len: u32)`

3. **`sim/` (`package flatline.sim`, native CLI + TUI + `SimFs` / disk SQLite / Postgres soak + multi-service `hub` / `worker` / `producer` / `serve` subcommands):**
   - Imports `flatline.sim.core` (updating internal module references inside `sim/`), keeping all existing `flatline-sim` CLI subcommands (`run`, `tui`, `statecharts`), 578-seed soak behavior, and all native/VM/PG tests passing unchanged.
   - Adds 4 role subcommands powered by `pkg/http` (`http.Api` server + `http.Client`), `flatline.admin`, `flatline.telemetry`, `flatline.store.pg`, and `flatline.store.sqlite`:
     - **`flatline-sim hub` (`--pg URL | --sqlite PATH`, `--port 8081`, `--max-retained-workflows 500`):** Ingestion API (`POST /live/events`), two-way webhook/callback endpoint (`POST /live/callbacks`), live visitor interference endpoint (`POST /live/chaos` — supports `crash_worker` targeting a specific worker node, `comms_jam`, `dup_flood`, and auto-recovering 15s `queue_outage`), live cluster stats (`GET /live/stats` including per-node worker/producer heartbeat status, cumulative lifetime counters, per-consumer delivery & return-ACK counts, rolling `events/s` & `wf/s`), **cursor-based visual frame delta feed (`GET /live/frame?since_seq=N`, served from a 200 ms in-memory cache so 1,000+ simultaneous web viewers trigger ~5 DB reads/sec total)**, `GET /health`, `GET /metrics` (Prometheus 0.0.4), and mounted `/admin/v1/...`. Runs periodic terminal-row pruning while preserving durable `live_rollup` lifetime counters forever.
     - **`flatline-sim worker` (`--pg URL`, `--worker-id relay-1`, `--hub-url URL`):** Independent competing Blood worker process polling shared Railway Postgres 16 (`FOR UPDATE SKIP LOCKED`) with real linear `DispatchTicket`s, lease heartbeats, external consumer routing + return webhook callbacks, automatic `UnknownOutcome` reconciliation, and worker heartbeat registration so the live HUD shows real multi-worker node status and failover when interrupted!
     - **`flatline-sim producer` (`--hub-url URL`, `--target-rps 12`, `--producer-id frontline-comms`):** Independent Blood HTTP client (`pkg/http` `http.Client`) simulating multiple embedded frontline entities (Recon Team Alpha, Team Bravo, 1st Armour, Sector HQ) streaming continuous cross-comms JSON events to `flatline-hub` and tracking two-way return acknowledgements.
     - **`flatline-sim serve` (`--sqlite PATH | --pg URL`, `--port 8081`, `--target-rps 12`):** Convenient single-process local dev mode running hub + 2 worker fibers + producer fiber in one command (so local dev needs no Postgres or multiple terminals).

### 4.2 Vessel React Architecture & Marketing Site Structure (`web/`)

Built with **Vessel (`vessel-react`, TypeScript, React, Three.js WebGL2)** inside `web/` using a clean **5-layer separation of concerns** (idiomatic Vessel `*.server.ts` boundaries, `*.module.css` + CSS design tokens, zero-JS HTML rendering for `/docs`, and an imperative `useSyncExternalStore` bridge so React never touches the 120Hz WebGL frame loop):

```text
web/
├── app/                                # Layer 1: Thin Vessel file-based routes & loaders only
│   ├── layout.tsx                      # Markup-only root shell & sticky top nav (keeps /docs HTML-only)
│   ├── page.tsx                        # Marketing landing page + BattlefieldPlatform + MarketingSections
│   ├── llms.txt/route.ts               # Agent-readable plain-text index of Flatline docs & skills
│   ├── docs/
│   │   ├── layout.tsx                  # Zero-JS docs sidebar layout
│   │   ├── page.tsx                    # Docs landing page (Quickstart + Architecture overview)
│   │   └── [...slug]/page.tsx          # Dynamic docs pages (workflows, agents, api-reference, railway)
│   └── api/live/[...path]/route.ts     # Thin handler delegating to src/server/liveProxy.server.ts
├── public/
│   └── flatline_sim.wasm               # Compiled Blood 0.0.28 WebAssembly simulation core (gitignored, built)
├── src/
│   ├── styles/
│   │   ├── tokens.css                  # Design tokens (obsidian palette, semantic status hues, tabular mono)
│   │   └── global.css                  # Reset, typography, focus rings, reduced-motion media rules
│   ├── server/                         # Layer 5: Server-only modules (never bundled to browser)
│   │   └── liveProxy.server.ts         # Allowlist, traversal guard, 64KiB cap, 20/min rate limiter, auto-resume
│   ├── engine/                         # Layer 2: Framework-agnostic TS domain & external store (0 React imports)
│   │   ├── contracts.ts                # Canonical FramePacket, VisualEvent, LiveClusterStats, WorkflowInspectDetail
│   │   ├── wasmBridge.ts               # Blood 0.0.28 WASM loader (blood_alloc/free, memory.grow refresh, trap guard)
│   │   ├── dataSource.ts               # Unified SimDataSource interface + WasmSandboxSource + LiveClusterSource
│   │   └── simController.ts            # External store (useSyncExternalStore-compatible), 12Hz HUD throttle, lifecycle
│   ├── scene/                          # Layer 3: Imperative 120–144Hz Three.js WebGL2 engine (0 React imports)
│   │   ├── coordinates.ts              # Deterministic 3D tactical map positions & landmark registry
│   │   ├── terrain.ts                  # Procedural dark topographic heightmap + contour lines + grid
│   │   ├── landmarks.ts                # Frontline Emitters, Command Vault + WAL Ring, Relay Pods, Consumer Bases
│   │   ├── arcs.ts                     # InstancedMesh two-way outbound/inbound Bezier arcs & packets
│   │   ├── effects.ts                  # InstancedMesh sparks, EMP vault arcs, Amber UnknownOutcome shields, Reconciler beams
│   │   └── SimViewport.ts              # Main RAF loop, raycasting, context-lost guard, ResizeObserver, dispose()
│   ├── content/
│   │   └── docs.ts                     # Typed documentation registry (quickstart, architecture, workflows, agents, api)
│   ├── ui/                             # Layer 4a: Reusable design-system primitives (*.module.css)
│   │   ├── Badge.tsx / Panel.tsx / MetricTile.tsx / CodeBlock.tsx / ErrorBoundary.tsx
│   └── features/                       # Layer 4b: Feature-sliced React components
│       ├── battlefield/
│       │   ├── useSimHud.ts            # useSyncExternalStore hook reading throttled (~12Hz) SimController state
│       │   ├── ViewportCanvas.tsx      # Memoized canvas host binding SimViewport ↔ SimController once
│       │   ├── BattlefieldPlatform.tsx # Top-level interactive island (ErrorBoundary + Canvas + HUD overlays)
│       │   ├── ClusterRibbon.tsx       # Live service pills (hover highlights 3D landmark) + uptime/ev/s/0-dup
│       │   ├── ControlDeck.tsx         # [LIVE CLUSTER ↔ WASM SANDBOX], scenarios, speed, sabotage actions
│       │   ├── StackInspector.tsx      # Real Blood phase/revision/attempt/DispatchTicket/JSON/Mermaid + /metrics
│       │   └── ChallengeChecklist.tsx  # Dismissible 4-step "Try to Break Flatline" interactive checklist
│       ├── marketing/
│       │   └── MarketingSections.tsx   # Below-the-fold architecture, 578-seed proof, stack integration, CTA to /docs
│       └── docs/
│           └── DocsShell.tsx           # Clean server-rendered documentation sidebar, prose, and agent guide blocks
└── scripts/
    ├── build-wasm.sh                   # Builds sim-wasm → public/flatline_sim.wasm
    ├── test-wasm-abi.mjs               # Node WASM ABI + latency + negative-handle test
    ├── test-proxy.mjs                  # Server proxy security/rate-limit/503 test
    └── test-scene-math.mjs             # Pure scene geometry, pool bounds, and SimController unit tests
```

- **Unified Single-Canvas Architecture (`● LIVE CLUSTER` ↔ `⚡ PRIVATE WASM SANDBOX`):**
  - Both modes feed the **exact same `FramePacket` + `VisualEvent` schema** through `SimController` into the **exact same 120Hz `SimViewport` Three.js renderer**.
  - `ViewportCanvas` subscribes imperatively to `SimController.onRawFrame(...)` (0 React re-renders per frame!), while HUD components read `useSimHud()` (`useSyncExternalStore`) throttled to ~12Hz with immediate flush on user actions, mode switches, or invariant violations.
  - `app/layout.tsx` remains stateless markup around `children` so `/docs` and `/docs/[...slug]` compile as **zero-JS static HTML** in Vessel (verified via `npm run explain`).
  - `app/page.tsx` runs a fast 300 ms SSR `load()` health probe against `FLATLINE_BACKEND_URL` so initial paint knows immediately whether `LIVE CLUSTER` is available without layout flash, falling back cleanly to `PRIVATE WASM SANDBOX` when offline.
- **Allowlisted Server Proxy (`web/src/server/liveProxy.server.ts` + `web/app/api/live/[...path]/route.ts`) *(Architect's Call for public safety)*:**
  - Proxies to `process.env.FLATLINE_BACKEND_URL ?? "http://127.0.0.1:8081"`:
    - `GET`: `health`, `live/stats`, `live/frame`, `metrics`, `admin/v1/workflows`, `admin/v1/workflows/<id>`, `admin/v1/workflows/<id>/audit`, `admin/v1/statecharts`, `admin/v1/unknown-outcomes`, `admin/v1/dlq`.
    - `POST`: `live/events`, `live/chaos`, `admin/v1/intents/<key>/reconcile`, `admin/v1/dlq/<key>/replay`, `admin/v1/queues/<queue>/pause`, `admin/v1/queues/<queue>/resume`.
  - Rejects path traversal (`..`, encoded slashes), caps request bodies at `64 KiB`, enforces `AbortSignal.any([request.signal, AbortSignal.timeout(5000)])`, enforces per-IP sliding-window write rate limiting (`20` writes/min), and auto-schedules a 15s/30s resume timer on paused queues.
  - Returns clean HTTP `503` JSON `{ backend_available: false }` when the hub is offline.

### 4.3 Multi-Service Railway Deployment (`Dockerfile.blood`, `Dockerfile.web`, `railway.toml`)

Two lean, fast-caching Dockerfiles at repo root let Railway build and deploy the full multi-service Blood mesh cleanly:
1. **`Dockerfile.blood`** (shared by `flatline-hub`, `flatline-worker-1`, `flatline-worker-2`, and `frontline-producer`):
   - `blood-builder`: glibc Linux + Clang 16+ + pinned Blood `0.0.28` (verified SHA-256) → `blood pkg fetch` → `blood --frozen build flatline.sim.main --release -o /out/flatline-sim`.
   - `runtime`: Tiny glibc image with `/app/flatline-sim` only; each Railway service sets its start command (`flatline-sim hub`, `flatline-sim worker --worker-id relay-alpha`, `flatline-sim worker --worker-id relay-beta`, `flatline-sim producer --hub-url http://flatline-hub.railway.internal:8081`).
2. **`Dockerfile` (default for `vessel-web`):**
   - `wasm-builder`: Blood `0.0.28` + `lld` (`wasm-ld`) → builds `flatline_sim.wasm` (`--target wasm32-unknown-unknown --emit cdylib --release`).
   - `web-builder`: Node `22.24+` → `cd web && npm ci` → copies `flatline_sim.wasm` into `web/public/` → `npm run build` (Vessel production build).
   - `runtime`: Slim glibc Linux + Node `22.24+` + Vessel `.vessel/build` + `web/public/flatline_sim.wasm`. Reads `FLATLINE_BACKEND_URL` (set to `http://flatline-hub.railway.internal:8081` on Railway, or `http://127.0.0.1:8081` locally) and `PORT`.
- **Railway Topology (provisionable directly via the Railway plugin):**
  - `postgres` — Railway Managed PostgreSQL 16 (`DATABASE_URL` shared by `flatline-hub`, `flatline-worker-1`, `flatline-worker-2`).
  - `flatline-hub` — Private service (`port 8081`, healthcheck `/health`).
  - `flatline-worker-1` & `flatline-worker-2` — Competing Blood worker nodes (`FOR UPDATE SKIP LOCKED` on Postgres 16).
  - `frontline-producer` — Continuous cross-comms Blood HTTP producer streaming into `flatline-hub.railway.internal:8081`.
  - `vessel-web` — Public HTTPS Vessel service serving the 120Hz 3D WASM app + live multi-service cluster HUD & proxy.
- **Local Single-Command Dev:** `scripts/dev-local.sh` runs `flatline-sim serve --sqlite /tmp/flatline-dev.db --port 8081` alongside `cd web && npm run dev` with zero Postgres setup required.

---

## 5. 3D Tactical C2 Visual Language, Scenarios & 120Hz Performance

### 5.1 Spatial Map Topology (Multi-Entity Two-Way Battlefield Network)

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ● LIVE MESH: hub ✓ · worker-1 ✓ · worker-2 ✓ · producer 18 ev/s · UP 4d · 0 DUP │
│ FLATLINE C2 [1·Green 2·Blackout 3·EW Storm 4·EMP 5·Sandbox] [120 FPS·0.3ms WASM] │
├──────────────────────────────────────────────────────────────────────────────────┤
│                                                                                  │
│  NORTH RIDGE: [Recon Team Alpha] ═══╗       ╔═══► [LOGISTICS BASES (8 · 800k)]   │
│    (Ammo / Medevac requests ◄═══ACK)║       ║ (◄── Clearing Webhooks)            │
│                                     ▼       ║                                    │
│  WEST CORRIDOR: [1st Armour Div] ──►╭───────────╮──►[AMMO & SUPPLY DEPOTS (240)] │
│    (Fuel/Ordnance ◄───Confirm/Undo) │  FLATLINE │   (◄── Sortie Telemetry ACK)   │
│                                     │  COMMAND  │                                │
│  EAST VALLEY: [Embedded Team B] ───►│   VAULT   │──►[CAS AIRFIELD & COMMAND HQ]  │
│    (CAS/ISR calls ◄──Duty Sign-Off) │ (WAL/PG16)│   (◄── Officer Approval Hook)  │
│                                     │  + 4 Pods │                                │
│  SOUTH OUTPOST: [Sector HQ] ───────►╰─────┬─────╯──►[JOINT SECTOR COMMAND BUS]   │
│    (Corridor sweep ◄───Converged)         │         (◄── BatchBarrier Cleared)   │
│                                     [RECONCILER]                                 │
│                          Two-way probe ◄──┴──► verifies sink ground truth        │
│                                                                                  │
│  [✓ Try to Break Flatline: Kill Relay · EMP Cut · Jam Comms · Inspect JSON]      │
├──────────────────────────────────────────────────────────────────────────────────┤
│ INVARIANTS: ✓ Bases 800,000 · ✓ Depots 240 · ✓ 0 Double-Exec · ✓ Two-Way Synced  │
│ INTERFERENCE: [💥 Kill Relay] [⚡ EMP Cut] [📡 Jam Comms] [+ Request Support]     │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Visual Clarity & Two-Way Comms Causality
- **Topographic Battlefield Terrain:** Procedural dark-slate 3D elevation heightmap (`#070b14`) with crisp luminous contour lines, tactical grid coordinates, and distinct 3D physical landmarks for every frontline unit, relay pod, vault, logistics base, ammo depot, airfield, and command HQ — high contrast, low clutter, razor sharp.
- **Two-Way Animated Event Comms:**
  - **Outbound Request Arcs (high-altitude arcs):** Distinct silhouettes/colors fly from the requesting Frontline Entity (Recon Alpha, Team Bravo, 1st Armour, Sector HQ) → Command Vault (WAL ring commit pulse!) → active Field Relay Pod (`DispatchTicket` lease halo) → target Consumer Centre (Logistics Base, Ammo Depot, CAS Airfield, Joint Command Bus).
  - **Inbound Return Arcs (counter-flowing lower return arcs):** Clearing webhooks, sortie telemetry confirmations, Duty-Commander approvals, Reconciler truth probes, and final mission acknowledgements visibly fly **BACK** from Consumer Centres → Command Vault → originating Frontline Entity!
- **4 Distinct Frontline Request Silhouettes & Colors:**
  - **Armour Division Logistics Saga** (fuel/ordnance transfers across 8 Logistics Bases): Emerald octahedron (`#10b981`)
  - **Embedded Team Supply / Ammo / Medevac Dispatch** (finite allocation across 6 Forward Depots): Cyan chevron/capsule (`#06b6d4`)
  - **CAS Air Support & ISR Telemetry Triage** (edge confidence routing + Command Centre sign-off SLA): Violet prism (`#a855f7`)
  - **Joint Sector Clearance Sweep** (converging Armour + Air + Logistics + Comms `BatchBarrier`): Gold icosahedron (`#f59e0b`)
- **Unmistakable Visual Proofs:**
  1. **Intent-Before-Dispatch:** Every mission routes into the **Command Vault** first; a crisp cyan **WAL Commit Ring** expands across the vault base *before* the mission launches along an elevated parabolic arc to a Field Relay Pod.
  2. **Linear `DispatchTicket` Lease Halo:** Active Field Relay Pods hold an orbiting holographic lease ring that visibly shrinks as virtual lease TTL ticks down and flashes on heartbeat renewal.
  3. **Click-to-Kill → Amber `UnknownOutcome` Lockout → Reconciler Probe:** Clicking an active Field Relay Pod (or hitting **Kill Relay** / `C`) sparks an EMP flash, drops the live linear ticket, and locks the in-flight mission inside a **pulsing Amber Hexagonal Shield** (`UNKNOWN OUTCOME · DUPLICATE LAUNCH BLOCKED`). A high-speed cyan **Reconciler Probe** sweeps from the Command Vault to the Asset Depot / Grid Node to confirm external ground truth (`CONFIRMED EXECUTED` vs `CONFIRMED NOT EXECUTED`), then settles cleanly with **zero duplicate dispatches**.
  4. **EMP / Storage Power Cut (`⚡`):** Clicking the Command Vault (or hitting **EMP Cut** / `D`) dims terrain lights for 450 ms, arcs electricity across the vault, drops open volatile leases, then sweeps emerald light outward as the WAL restores 100% of committed missions.
  5. **Physical Conservation Bars:** 8 glowing **Grid Power Columns** (`800,000` conserved beam) and 6 **Forward Depot Asset Racks** (`240` conserved units stacked as Available / Reserved / Deployed) animate live without ever drifting.
  6. **Contextual Ops Ticker (Scenario 1):** Dismissible one-line narrative ticker narrating live causal events so first-time viewers understand every stage within 5 seconds.

### 5.3 Five Operational Stress Scenarios
1. **`Green Grid` (Default):** Calm Grid Power & Airlift sorties (`0%` auto-faults, steady pace, endless streaming horizon) so the viewer sees normal durable execution and can click pods/vault manually.
2. **`Comms Blackout`:** Frequent mid-flight relay kills before & after external effects — spotlights `UnknownOutcome` lockout shields and telemetry reconciliation.
3. **`EW / Signal Storm`:** All 4 frontline workflows active under burst spikes, duplicate telemetry webhooks, queue stalls, retries, and dead-letter replays.
4. **`EMP Power Cut`:** Periodic Vault power cuts + storage faults + relay blackouts + burst traffic simultaneously.
5. **`Custom Stress Sandbox`:** Seed picker, fault-rate sliders, per-queue pause switches, manual mission dispatch, and speed `0.25×`–`8×`.

### 5.4 High-Refresh-Rate (120–144Hz+) Performance Rules
- **Decoupled simulation vs. render loop:** Fixed-timestep accumulator steps `sim_step(handle, 1)` on tick boundaries (`< 0.5 ms` per tick in WASM), while `requestAnimationFrame` interpolates 3D Bezier sortie arcs, spinning halos, particles, and camera damping at full display VSync (**60/120/144Hz**).
- **GPU Instancing & Zero Per-Frame Allocations:** Mission meshes, arc pulses, sparks, and depot stock cubes render via pre-allocated `THREE.InstancedMesh` with scratch `Matrix4`/`Vector3`/`Color` objects — **zero heap allocations inside `animate()`**, `< 60` draw calls total.
- **Tuned Post-Processing:** Crisp DPR clamp (`Math.min(devicePixelRatio, 2)`), lightweight half-res selective bloom with an `Ultra / Balanced` quality toggle, and live `FPS · WASM ms` telemetry readout.
- **Imperative Three.js Viewport:** Mounted once into a canvas ref; React HUD updates via throttled ~12Hz subscriptions (or immediate on click/violation) so React never re-renders on every VSync frame.

---

## 6. Verification & CI Strategy

1. **Phase 0 WASM Link Spike (First Milestone):** Install `lld` (`wasm-ld`) locally; compile `flatline.sim.wasm` via `blood --frozen build flatline.sim.wasm --target wasm32-unknown-unknown --emit cdylib --release`; verify `.wasm` size, `WebAssembly.instantiate` in Node, and sub-millisecond `sim_step` latency (and test optional `bsqlite` WASM feasibility).
2. **Blood Workspace Gates:** `blood --frozen check`, `blood --frozen lint` (`0` findings), `blood --frozen lint --dead` (`0` dead), native & VM offline suites (`BLOOD_NO_VERDICT_CACHE=1`), new `sim-core` unit tests for split-phase linear tickets, `VisualEvent`s, `inject_crash_pod`, `inject_vault_power_cut`, and `inspect_workflow`.
3. **Node WASM ABI Smoke Test:** Runs all 5 scenarios + crash/power-cut/inspect/reconcile actions against compiled `web/public/flatline_sim.wasm`, asserting `0` violations, `0` double executions, conserved `800,000` & `240`, and clean `sim_destroy`.
4. **Local-First Multi-Service & Browser E2E Verification (Before Any Railway Deploy):**
   - `npm run check` and `npm run build` in `web/`.
   - Start all Blood services locally (`flatline-sim serve` on SQLite AND multi-process `hub` + `worker-alpha` + `worker-beta` + `producer` locally!) alongside Vessel (`npm run dev` / `npm start`), open the live URL in the browser, verify zero console errors, verify `LIVE CLUSTER` mode streams real two-way arcs from the local Blood services onto the 120Hz 3D map, verify clicking a Relay Pod / Jam / Request Support works in BOTH `LIVE CLUSTER` and `PRIVATE WASM SANDBOX` modes, verify clicking any 3D entity/packet opens real Blood JSON/statechart inspection, and verify `/docs` renders cleanly.
5. **Docker & CI Readiness (Deploy to Railway Later):**
   - Ship `Dockerfile.blood`, `Dockerfile`, and `railway.toml` ready for deployment when requested, and wire `lld` + `flatline.sim.wasm` build + Node WASM ABI test + `web` check/build into `.github/workflows/ci.yml`.
