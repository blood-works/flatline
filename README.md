<h1 align="center">
  <img src="assets/flatline-github.png" width="100%" alt="Flatline — Crash-resilient workflows written in Blood.">
</h1>

<p align="center">
  <a href="https://flatline-erp.up.railway.app/">Website</a> ·
  <a href="https://flatline-erp.up.railway.app/statecharts/catalogue">Catalogue</a> ·
  <a href="https://flatline-erp.up.railway.app/academy">Academy</a> ·
  <a href="https://flatline-erp.up.railway.app/reliability">Live simulation</a> ·
  <a href="https://flatline-erp.up.railway.app/docs">Handbook</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Flatline gives coding agents the context they need to build software that handles crashes, retries, and outages properly. It pairs a searchable catalogue of real-world failure patterns with a state machine and durable workflow library written in [Blood](https://github.com/anomalyco/blood).

*Development release (`v0.1.1`, Blood `0.0.28`, Bun `1.5+`). Public APIs may change before `1.0`, and Blood's crypto and TLS libraries have not been audited yet. Read [SECURITY.md](SECURITY.md) before connecting Flatline to live external systems.*

---

## The problem Flatline solves

Coding agents are good at writing the happy path. Ask one to build an order service, a payment worker, or an API sync job, and it will usually get the normal case working in minutes.

The trouble starts when things go wrong in production:

- **Lost replies:** A worker charges a customer's card and crashes before saving the bank's response. If another worker retries the job, the customer is charged twice.
- **Duplicate messages:** A webhook or warehouse scan arrives twice. If the handler does not track what already happened, the system ships two parcels.
- **Rolling upgrades:** You deploy a new version of your app while old orders are still in progress. Without careful database upgrades, half-finished orders break or get overwritten by older servers.

Flatline tackles both halves of this problem:

1. **Before your agent writes code**, Flatline gives it access to **14,727 real-world failure patterns** across 65 industries — payments, banking, order fulfilment, API syncing, and batch processing — showing what can go wrong, which service owns each rule, and which tests prove it.
2. **When the code runs**, Flatline saves each step to SQLite or PostgreSQL before touching external systems. If a worker disappears mid-flight, that single uncertain job pauses and waits for confirmation instead of silently retrying, while every other order keeps moving.

```mermaid
flowchart TD
    task["1. You give a coding agent a business rule"]
    cat["2. Flatline supplies real failure scenarios and patterns"]
    blood["3. Blood checks every state transition and caller"]
    store["4. Flatline saves each step before calling external systems"]
    ok["Reply saved — order ships once"]
    crash["Worker crashes — payment pauses for confirmation"]

    task --> cat --> blood --> store
    store --> ok
    store --> crash
```

---

## Try it in two minutes

### Install the CLI and connect your coding agent

```sh
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

This installs the signed `flatline` CLI in `~/.local/bin` on macOS and Linux without `sudo`. Run `flatline setup` to connect Codex hooks, local skills, and the free online catalogue over MCP (`/mcp`) without modifying your project's `AGENTS.md`.

You can also ask for design advice and search patterns offline with no account:

```sh
# Ask what you actually need before adding any libraries
flatline recommend "charge a card and handle a lost bank reply"

# Search real failure patterns and inspect their architecture
flatline catalogue search "lost debit" --industry Payments
flatline catalogue show banking.interbank-close --format architecture
```

If a task is just a plain calculation or `if/else`, `flatline recommend` tells your agent to write ordinary code and add no dependencies at all.

### Add only what your project needs

You do not need a workflow server or even a database to start. Use `flatline init --profile ... --dry-run` to preview the smallest set of packages for the job:

- **Just rules in memory** (parsers, UI modes, repeated button clicks): add `flatline.state` — no database, no network, no I/O.
- **A CLI, script, or single-process app that needs crash recovery**: add `flatline.workflow` and `flatline.store.sqlite` — runs in one process with no background daemon.
- **A multi-worker service**: add `flatline.runner`, `flatline.store.pg` (PostgreSQL), `flatline.telemetry` (metrics and traces), and `flatline.admin` (HTTP admin API).

---

## Why Blood?

- **Agents ask the compiler instead of guessing with text search.** Before changing a retry or recovery rule, an agent can ask Blood directly for every caller of a function (`blood --frozen --json show --callers flatline.workflow.reconcile_intent`), what permissions it requires, and which tests exercise it.
- **Forgotten error paths fail to compile.** When a worker picks up a job, Flatline hands it a one-time ticket (`DispatchTicket`). Blood's compiler refuses to build code that forgets to record whether that job succeeded, failed, or needs manual review.
- **The same code runs in tests, models, and the browser.** Because state machine rules do no I/O, the exact same Blood code runs in unit tests, automated model checks, and our interactive browser lab ([State Academy](https://flatline-erp.up.railway.app/academy) and [online editor](https://flatline-erp.up.railway.app/lab/resilience.backoff)). Documentation pages ship zero initial JavaScript alongside `/llms.txt` and `/docs.json` for agents.

---

## Watch it run live on Railway

Instead of only claiming crash safety on paper, we run a **14-service European order network** continuously on Railway in Amsterdam at **[flatline-erp.up.railway.app/reliability](https://flatline-erp.up.railway.app/reliability)** ([live service map](https://flatline-erp.up.railway.app/reliability#deployment) · [verified history](https://flatline-erp.up.railway.app/reliability#history)).

```mermaid
flowchart TD
    subgraph channels["Order Channels (3 services)"]
        c1["Web Store · Marketplace · Trade"]
    end

    subgraph core["Core Fulfilment (4 services)"]
        erp["ERP — up to 50,000 open orders"]
        wh["Manchester · Rotterdam · Leipzig warehouses"]
    end

    subgraph lanes["Payments & Shipping (4 services)"]
        pay["Payments → Bank API"]
        ship["Dispatch → Carrier API"]
    end

    subgraph audit["Independent Auditor"]
        auditor["Blood Auditor"]
        pg18["PostgreSQL 18 (with backup & restore)"]
    end

    portal["Live Web Portal"]

    c1 --> erp
    erp <--> wh
    wh --> pay --> ship --> erp

    channels -.->|"records"| auditor
    core -.->|"records"| auditor
    lanes -.->|"records"| auditor
    auditor <--> pg18

    erp -->|"live feed"| portal
    auditor -->|"verified totals"| portal
```

- **11 independent order services:** Web Store, Marketplace, Trade, an ERP handling up to 50,000 open orders, three warehouses, Payments, Bank, Dispatch, and Carrier. Each keeps its own SQLite database and checks whether the next service already processed a message before sending it again.
- **Deliberate faults all day:** Every 20 seconds, one service refuses new work for 3.5 seconds. Every 53rd message drops its reply after the receiver has already saved it — forcing real recovery without duplicate orders.
- **An independent auditor:** A separate Blood service watches all 11 peers, recalculates every price and stock count, and saves verified checkpoints to PostgreSQL 18. In a [live backup-and-restore drill](docs/auditor-recovery-2026-12-31.md) covering **8.88 million simulated orders**, restoring PostgreSQL to an exact point in time matched the live database down to the last checksum with **0 mismatches**. *(All traffic is synthetic; no real money or customer accounts are involved.)*

---

## What is verified today — and what is still open

- **Safe database upgrades:** When you upgrade Flatline from an older version (`0.1.0` to `0.1.1`), saved workflows on disk must migrate cleanly without breaking half-finished orders or letting older servers overwrite new data. We verify this automatically across 122 upgrade checks on both SQLite and PostgreSQL ([upgrade guide](docs/p0-versions.md)).
- **Crash, power-loss, and contention testing:** We test killing real worker processes mid-flight (`SIGKILL`), simulating sudden disk power cuts on SQLite, running competing processes against the same database, and using PostgreSQL's own server clock so clock drift between machines cannot cause duplicate runs.
- **Automated test suite and speed:** The repository runs **1,953 Blood tests** (native, deterministic VM, release underflow checks, and live PostgreSQL 16) plus **142** Bun verification tests, with zero lint warnings and zero dead code. Core operations run in nanoseconds to microseconds (`0.76 ns`–`1.88 µs` on Apple arm64) and exit with `0B` leaked heap memory.
- **What remains open before `1.0`:** Core correctness and single-node operational checks pass locally, but two gates remain before `1.0`: (1) independent engineers outside the core team building real apps against our public APIs and auditing the results, and (2) multi-node high-availability PostgreSQL cluster trials on hosted infrastructure. Everything is tracked openly in [docs/direction.md](docs/direction.md) and [docs/core-tickets/progress.md](docs/core-tickets/progress.md).

<details>
<summary>Measured benchmarks and simulation details</summary>

#### Local `-O3` microbenchmarks (Apple arm64, Blood `0.0.28`)

`blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20`

| Benchmark | Median | p95 | Peak RSS |
| --- | ---: | ---: | ---: |
| `bench_sqlite_u64_codec` | `0.76 ns/iter` | `0.80 ns/iter` | `1.9 MiB` |
| `bench_patterns_saga_lifecycle` | `30.24 ns/iter` | `30.71 ns/iter` | `1.9 MiB` |
| `bench_patterns_confidence_route_and_batch` | `30.83 ns/iter` | `31.09 ns/iter` | `1.8 MiB` |
| `bench_workflow_idempotency_key` | `36.81 ns/iter` | `39.01 ns/iter` | `1.9 MiB` |
| `bench_state_run_events` | `48.58 ns/iter` | `49.93 ns/iter` | `1.9 MiB` |
| `bench_workflow_retry_schedule` | `69.03 ns/iter` | `71.99 ns/iter` | `1.9 MiB` |
| `bench_workflow_envelope_json_roundtrip` | `1,199.2 ns/iter` | `1,262.9 ns/iter` | `2.0 MiB` |
| `bench_store_memory_transition_and_claim` | `1,875.2 ns/iter` | `1,960.5 ns/iter` | `2.2 MiB` |

- **Heap profile (`blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum`):** `wall 11.83 ms`, `HEAP LIVE (at exit): count 0, bytes 0B, peak 1.2 MiB`.
- **Chaos simulation (`v0.1.0` 4-backend campaign):** 578 seeds, 41,597 workflows, 144,482 transitions, 300 simulated SQLite power cuts survived, 0 double executions, 0 invariant violations.
- **Local contention checks (macOS arm64, 256 workflows):** All 8 restart schedules pass (`pg 1w/256` in `10.79s`, `sqlite 32w/256` in `4.23s` with zero busy exits) and all 3 combined-load schedules pass. *Local synthetic tests cannot predict production capacity; measure on your own workload and hardware.*

</details>

---

## Workspace packages

The [Blood workspace](workspace.blood) contains **16 packages** (11 libraries in [`packages/`](packages/) and 5 apps in [`apps/`](apps/)) plus the web portal in [`apps/web/`](apps/web/).

### Libraries (`packages/`)

| Package | Path | What it does |
| --- | --- | --- |
| `flatline.state` | [`packages/state/`](packages/state/) | Pure state machines with zero I/O, model checking, and Mermaid diagram export. |
| `flatline.patterns` | [`packages/patterns/`](packages/patterns/) | Reusable patterns for multi-step rollbacks (sagas), confidence routing, batch joins, and human-in-the-loop prompts. |
| `flatline.workflow` | [`packages/workflow/`](packages/workflow/) | Core durable workflow engine: atomic saves, one-time job tickets, `UnknownOutcome` recovery, timers, cron, signals, barriers, and a single-process runner. |
| `flatline.store.sqlite` | [`packages/stores/sqlite/`](packages/stores/sqlite/) | Embedded SQLite backend built for crash and power-loss durability, busy-lock retries, and fast read-only views. |
| `flatline.store.pg` | [`packages/stores/pg/`](packages/stores/pg/) | Multi-worker PostgreSQL 16 backend using database server timestamps and non-blocking job claiming. |
| `flatline.store.conformance` | [`packages/stores/conformance/`](packages/stores/conformance/) | Shared verification suite that checks storage backends against the protocol model and injects crashes around every write. |
| `flatline.runner` | [`packages/runner/`](packages/runner/) | Background worker runtime with bounded queues, lease heartbeats, retry backoff, multi-version dispatch, and cluster-wide admission hooks. |
| `flatline.telemetry` | [`packages/telemetry/`](packages/telemetry/) | Drop-in observability wrapper emitting structured logs, OpenTelemetry traces, and 9 Prometheus metrics (including live queue-age and stuck-work gauges). |
| `flatline.admin` | [`packages/admin/`](packages/admin/) | Embeddable HTTP/JSON admin API for inspecting workflows, confirming stuck jobs, replaying dead letters, and pausing queues. |
| `flatline.sim.core` | [`packages/sim-core/`](packages/sim-core/) | Shared simulation models and invariant checks used by both native and browser demos. |
| `flatline.sim.wasm` | [`packages/sim-wasm/`](packages/sim-wasm/) | WebAssembly bridge that runs Flatline simulations inside the browser. |

### Applications (`apps/`)

| Package | Path | What it does |
| --- | --- | --- |
| `flatline.dev` | [`apps/dev-cli/`](apps/dev-cli/) | Signed developer CLI (`flatline`) for agent setup, Codex hooks, MCP catalogue access, architecture advice, and project setup. |
| `flatline.cli` | [`apps/cli/`](apps/cli/) | Operator CLI and terminal dashboard for inspecting SQLite or PostgreSQL databases and browsing the offline catalogue. |
| `flatline.sim` | [`apps/sim/`](apps/sim/) | The 11-service Railway order simulation, the independent PostgreSQL 18 auditor, and a local terminal chaos simulator. |
| `flatline.example.demo` | [`apps/demo/`](apps/demo/) | Standalone local order-fulfilment example with a built-in dark-mode web control room. |
| `flatline.bench` | [`apps/bench/`](apps/bench/) | Microbenchmarks and memory-leak profiler. |

The repository also includes [`apps/web/`](apps/web/) (the Bun + Vessel web portal hosting the handbook, 14,727-entry catalogue, State Academy, browser Blood editor, and live Railway feed), [`docs/`](docs/README.md) (pure Markdown documentation), [`verify/`](verify/) (automated crash, upgrade, and recovery test suites), [`scripts/`](scripts/) (workspace checks), and [`tools/agents/`](tools/agents/) (agent installer and benchmarks).

---

## Run it locally

Requires **Blood `0.0.28`**, **Clang 16+**, and **Bun `1.5+`**. From the repository root:

```sh
# Fetch locked dependencies once
blood pkg fetch

# Run workspace checks, compiler checks, lints, and offline tests
bun scripts/check-workspace.ts && bun scripts/check-roadmap.ts && bun scripts/check-p0-trace.ts
bun test ./scripts/ ./verify/ ./tools/agents/
blood --frozen check && blood --frozen lint && blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg

# Start the web portal locally (streams live read-only feeds from Railway by default)
(cd apps/web && bun install --frozen-lockfile && bun run dev -- --no-open)
```

<details>
<summary>More commands: VM tests, release builds, Railway recovery drills, WASM portal, and PostgreSQL 16</summary>

```sh
# Deterministic VM tests, 100-seed fuzzing, and release underflow checks
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg

# Local terminal chaos simulator and standalone order demo
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo

# 11-service order rail and PostgreSQL 18 auditor recovery drills
RUN_DIR="$(mktemp -d)" \
  && blood --frozen build flatline.sim.rail.main --release -o "$RUN_DIR/flatline-rail" \
  && bun verify/rail/test-rail-recovery.ts "$RUN_DIR/flatline-rail" \
  && bun verify/rail/test-rail-auditor.ts "$RUN_DIR/flatline-rail" \
  && blood --frozen build flatline.sim.pgauditor.main --release -o "$RUN_DIR/flatline-auditor" \
  && bun verify/rail/test-rail-pg-auditor.ts "$RUN_DIR/flatline-rail" "$RUN_DIR/flatline-auditor" \
  && rm -rf "$RUN_DIR"

# Real-process crash (SIGKILL) and SQLite contention watchdog
bun verify/operations/test-process-kill-watchdog.ts

# Browser WebAssembly module and full Vessel portal test suite
bash apps/web/scripts/build/build-wasm.sh
bun apps/web/scripts/tests/portal/test-wasm-abi.mjs
(cd apps/web && bun run check && bun run build && bun run test:flows && bun run test:portal && bun run test:access && bun run test:proxy && bun run test:architecture)

# Live PostgreSQL 16 tests (dev and release)
PG="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable"
FLATLINE_PG_URL="$PG" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="$PG" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```

</details>

---

## Security and maturity

Flatline `0.1.1` targets **Blood `0.0.28`**, which is early pre-alpha software. Blood's crypto and TLS libraries have not been audited yet.

- **11 of the 16 packages** do not use Blood's crypto, TLS, HTTP, or terminal packages at all — verified automatically in CI by [`scripts/package-boundaries.ts`](scripts/package-boundaries.ts).
- **The remaining 5 packages** (`store.pg`, `admin`, `cli`, `demo`, `sim`) are optional network, HTTP, or terminal layers. Keep production TLS termination and public APIs behind an established reverse proxy, keep admin routes on private networks, and report security issues privately per [SECURITY.md](SECURITY.md).

---

## Further reading

- [Developer handbook](docs/handbook.md) · [Agent setup and Codex hooks](docs/agents.md) · [Developer CLI guide](apps/dev-cli/README.md)
- [Statechart catalogue](docs/catalogue.md) · [Free catalogue access and MCP](docs/catalogue-access.md) · [Vessel portal and Railway setup](docs/vessel.md) · [PostgreSQL 18 restore drill](docs/auditor-recovery-2026-12-31.md)
- [Architecture and roadmap to 1.0](docs/direction.md) · [Reliability progress](docs/core-tickets/progress.md) · [Safe database upgrades](docs/p0-versions.md) · [Handling stuck jobs](docs/p0-operators.md)
- [Full documentation index](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## Licence

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
