# Flatline Repository Architecture & Context-Engineering Design

**Date:** 2027-01-01  
**Target Stack:** Flatline `v0.1.1` · Blood `0.0.28` · Bun `1.5.0` (zero Python, zero Node.js)  
**Selected Approach:** Approach A — In-Place Domain Subfolders + Progressive `AGENTS.md` Disclosure + CI Budgets  
**Status:** Approved (builder-checked & user-approved 2027-01-01; Wave 0 implemented)

---

## 1. Intent & Why Now

Flatline’s core engine, stores, simulator, portal, and verification suites have reached high functional rigor, and the repo has already completed its cleanup onto pure Markdown documentation (`docs/`), separated verification harnesses (`verify/`), and a 100% Blood `0.0.28` + Bun `1.5.0` toolchain.

However, the **internal file and folder architecture** has grown organically into a shape that actively degrades **context engineering** for both AI coding agents and human engineers:

1. **Silent truncation of root instructions:** Root [`AGENTS.md`](../../../AGENTS.md) is currently **25,839 bytes (146 dense lines)**. Harnesses with a 24 KiB rule budget silently truncate the final ~1.9 KiB — which is literally the `## Safety and repo invariants` section (never silently retry `UnknownOutcome`, linear `DispatchTicket` accountability, fencing/OCC rules, and pre-alpha crypto boundaries). Meanwhile, every session pays ~6,500 tokens up front for details about `apps/sim`, `apps/web`, `apps/bench`, `packages/telemetry`, and release policy even when editing a single pure state machine in `packages/state/`.
2. **Flat mega-directories (zero subdirectories):** Across almost every package and application, production code, unit tests, integration tests, and generated fixtures sit flat in a single directory:
   - `apps/demo/`: **144 flat files** (0 subdirs, 101,504 lines) — 7 demo app files buried among 137 catalogue/domain/DB test files.
   - `apps/web/src/catalogue/`: **115 flat files** (0 subdirs, 43,511 lines) — core lookup/search/compiler logic mixed beside 1.7–6.2 MiB generated tables and 69 domain stacks.
   - `apps/web/scripts/`: **60 flat files** (1 subdir `fixtures/`, 13,389 lines) — build generators, upstream extractors, runtime CLI tools, and 35 test suites mixed flat.
   - `apps/sim/`: **38 flat files** (0 subdirs, 16,072 lines) — TUI, live store/roles/HTTP, rail, ERP, VOPR engine, and tests all flat.
   - `packages/stores/{conformance,pg,sqlite}/`: **26–34 flat files each** (0 subdirs).
   - `packages/workflow/`, `packages/runner/`, `packages/patterns/`, `packages/sim-core/`: **11–22 flat files each** (0 subdirs).
3. **Oversized hand-authored monoliths:** Across **993 code files (334,554 lines)**, **151 hand-authored files exceed 400 lines (130,211 lines)**, with core files reaching 1,800–4,004 lines (`packages/sim-core/flows.blood` 4,004L, `packages/workflow/workflow_tests.blood` 3,889L, `packages/stores/conformance/conformance.blood` 3,881L, `packages/runner/runner_tests.blood` 3,515L, `packages/sim-core/session.blood` 3,468L, `packages/stores/pg/pg_tests.blood` 3,468L, `apps/sim/tui_sim.blood` 2,696L, `packages/stores/sqlite/store.blood` 2,672L, `packages/stores/pg/store.blood` 2,489L, `apps/sim/live_store.blood` 2,281L, `packages/workflow/store.blood` 1,873L, `verify/cluster/failover.ts` 1,392L, `tools/agents/install.ts` 1,158L). Reading one transaction or flow forces loading thousands of unrelated lines into context.
4. **Unisolated generated megafiles:** **42 generated files exceed 400 lines (87,006 lines)** — including `apps/web/src/catalogue/excerpts.ts` (6.25 MiB), `operations.ts` (3.23 MiB), `pagination.ts` (1.70 MiB), `apps/web/src/content/generated.ts` (387 KiB), `apps/demo/published_lifecycles_tests.blood` (7,780L), and 34 `db_*_tests.blood` suites. `.geminiignore` currently shields only `build/`, `.blood/`, and `.swarm*`, leaving multi-megabyte generated data exposed to default globs and searches.

This design transforms Flatline into a **hand-crafted, context-engineered repository** where:
- Any agent or engineer can navigate from a ≤ 5 KiB root `AGENTS.md` to a focused domain `AGENTS.md` and a single 200–450-line cohesive source file in 2 hops.
- Generated artifacts are structurally segregated and shielded from default context scans.
- Every structural invariant is enforced automatically in `scripts/check-workspace.ts` so the repository cannot silently regress into monoliths or flat dumps.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Progressive `AGENTS.md` disclosure:** Slim root `AGENTS.md` to **≤ 6 KiB (target ~4–5 KiB)** with Safety Invariants at the top, backed by 7 domain-scoped child `AGENTS.md` files (≤ 5 KiB each) covering Blood core, stores, sim-core, sim app, demo app, web portal, and `verify/`.
2. **Cohesive file sizing:** Decompose all hand-authored code files (Blood, TypeScript, CSS, shell) to a target of **200–450 lines** and an enforced hard ceiling of **600 lines** (with one narrow, bounded **800-line** tier for self-contained single-System Blood catalogue specimens that must stay single-file for Blood `priv` methods and `/api/source/:id`, plus explicit exclusions for generated files).
3. **Intuitive domain folder taxonomy:** Replace every flat 20–144-file directory with shallow, self-describing domain subfolders (**max depth 2** inside Blood packages/apps; **max depth 4** inside `apps/web/src/` to match VesselJS feature boundaries; **≤ 20 flat code files** per hand-authored directory outside explicitly registered 1-file-per-catalogue-domain folders).
4. **1:1 structural symmetry where concepts mirror:** `packages/stores/sqlite/` and `packages/stores/pg/` share the exact same subfolder and transaction-file names so agents comparing or fixing cross-store behavior map files 1:1.
5. **Generated artifact isolation:** Move all generated TypeScript tables and generated Blood test packs into explicit `generated/` or `tests/{db,lifecycles}/` directories, add `.geminiignore` shielding for multi-megabyte generated tables, and keep `--check` regeneration scripts 100% deterministic.
6. **Zero public API or Blood namespace breakage:** All 16 Blood workspace packages (`workspace.blood`), public Blood namespaces (`flatline.*`), CLI flags, HTTP/WASM contracts, and Vessel routes remain 100% backwards-compatible.
7. **Automated permanent guardrails:** Add file-size, directory-density, and `AGENTS.md`-budget checks to [`scripts/check-workspace.ts`](../../../scripts/check-workspace.ts), governed by a tracked shrinking allowlist during staged migration that reaches **0 hand-authored exceptions** upon completion.

### Non-Goals
- **No behavioral, protocol, or schema changes:** Every refactoring wave must preserve existing semantics, invariants, test counts, and wire formats.
- **No splitting into additional Blood workspace packages:** Keep the existing 16 `package.blood` manifests and capability boundaries intact.
- **No refactoring of third-party vendored skills** inside `.agents/skills/` (such as `design-taste-frontend/scripts/`).
- **No rewriting of generated data formats** (e.g., changing `excerpts.ts` or `operations.ts` from TypeScript modules to JSON/SQLite) — isolate and shield them cleanly first; format changes are out of scope unless needed later.

### Anti-Goals (Failure Modes to Actively Prevent)
- **Over-fragmentation ("micro-file soup"):** Never split cohesive code into 20-line single-function files or `utils.blood` / `helpers.blood` / `misc.ts` junk drawers. Follow Blood’s style guide: group by domain responsibility (`tx/intent.blood`, `flows/payment.blood`), avoid `util`/`common`/`misc`, and prefer 200–450-line cohesive units.
- **Broken path references or stale generated outputs:** Never leave `Dockerfile`, `source.server.ts`, `build-docs.mjs`, `test-agent-contracts.mjs`, `verify/p0-assertions.tsv`, `docs/p0-coverage.md`, or `scripts/detect-ci-changes.ts` pointing at old paths.
- **Big-bang unreviewable PR:** Never combine all 993 files into a single mega-PR. Deliver in 9 self-contained, CI-green waves.
- **Weakening tests or skipping PG16/VM/release checks:** Never delete or skip assertions during test splits; every wave preserves or increases executed test counts.

---

## 3. Verified Technical Constraints & Coupling Surfaces

### 3.1 Blood `0.0.28` Subfolder & Visibility Rules *(Empirically Verified)*
Tested directly against pinned Blood `0.0.28` in an isolated workspace:
- **Zero extra manifests:** Internal subdirectories inside a package (e.g. `tx/`, `memory/`, `tests/`) require **no** `package.blood` and inherit the parent package’s `namespace` (e.g. `namespace flatline.store.sqlite`).
- **Automatic discovery:** `blood --frozen check`, `blood --frozen lint`, `blood --frozen lint --dead`, and `blood --frozen test` recursively discover both regular `.blood` files and `*_tests.blood` files in nested subdirectories without requiring manual `batches` configuration.
- **Compiler `map` compatibility:** `blood --frozen --json map --sig` continues reporting `"module": "<package_dir>"` and `"file": "<package_dir>/<subdir>/<file>.blood"` — compatible with [`apps/web/scripts/build/build-docs.mjs`](../../../apps/web/scripts/build/build-docs.mjs)’s `s.module === folder && file.startsWith(folder + "/")` assertion.
- **Visibility rule (`blood guide style`):** Sibling files in the same package and namespace call `priv fn` free functions by short name across subfolders; **`priv` methods stay local to their defining file**. Therefore, shared internal helpers across split files MUST be `priv fn` free functions (matching existing style in `store.blood` where `claim_intent_tx`, `commit_transition_tx`, etc. are already `priv fn`).

### 3.2 Hard Path-Coupling Inventory
Every file move or split in this design must keep these 9 coupling surfaces synchronized in the same PR wave:

| Coupling Surface | What It Checks / Consumes | Lockstep Rule |
| --- | --- | --- |
| [`scripts/check-workspace.ts`](../../../scripts/check-workspace.ts) | Validates every relative Markdown link and every `apps\|packages/.../*.blood` path mentioned in root, `docs/**`, app READMEs, and skills | Update doc/skill references in the same wave a `.blood` file moves |
| [`apps/web/src/server/source.server.ts`](../../../apps/web/src/server/source.server.ts) & [`Dockerfile`](../../../Dockerfile) | Allowlists & packages full-source `.blood` files for `/api/source/:id` (`apps/demo/*_tests.blood`, `packages/patterns/*`, `packages/workflow/workflow_tests.blood`, `packages/sim-core/{flows,session}.blood`) | Update allowlist regex, `Dockerfile` `COPY` lines, and [`scripts/test-portal-image.sh`](../../../scripts/test-portal-image.sh) whenever a referenced source moves |
| [`apps/web/scripts/build/build-docs.mjs`](../../../apps/web/scripts/build/build-docs.mjs) | Extracts `PaymentSagaMachine`/`OrderFulfillmentMachine`/`DocPipelineMachine`/`BatchParentMachine` steps, `reconcile_intent` & `SagaTracker` tests, and `crash_pod_slot`/`run_interactive_reconcile_and_replay` into `generated.ts` | Update source paths in `build-docs.mjs` and rerun `bun run docs:generate` in the same wave |
| [`apps/web/scripts/build/build-catalogue-sources.mjs`](../../../apps/web/scripts/build/build-catalogue-sources.mjs) & `build-*-tests.mjs` | Generates `excerpts.ts`, `db_*_tests.blood`, `published_lifecycles_tests.blood`, `ofbiz_*_tests.blood`, and `packages/patterns/*_cases_tests.blood` | Update output/input paths in the generator scripts and rerun `bun run catalogue:generate` |
| [`apps/web/scripts/tests/catalogue/test-agent-contracts.mjs`](../../../apps/web/scripts/tests/catalogue/test-agent-contracts.mjs) | Verifies exact `blood` snippets from `SKILL.md` against `packages/workflow/`, checks `AGENTS.md` staged-testing block & compiler queries, and verifies all 14,727 catalogue `reference.file` / `reference.test` pointers via `blood show --sig` | Update `AGENTS.md` parser in Wave 0 and catalogue `reference.file`/`test` pointers in the wave that moves them |
| [`verify/p0-assertions.tsv`](../../../verify/p0-assertions.tsv) & [`docs/p0-coverage.md`](../../../docs/p0-coverage.md) | Checked by [`scripts/check-p0-trace.ts`](../../../scripts/check-p0-trace.ts) — every P0 case cites a source `.blood` or `.ts` file and exact assertion string; for TypeScript campaigns, `tsWitnesses()` currently traces single-file call graphs only | Update `Source` column in `verify/p0-assertions.tsv` and matching links in `docs/p0-coverage.md` whenever a cited test file splits/moves; in Wave 8 extend `tsWitnesses()` to resolve relative ES `import` edges across campaign submodules (matching `buildBloodFixtures` cross-file reachability) with fail-closed negative-control tests |
| [`apps/web/src/content/`](../../../apps/web/src/content/) (`docs.ts`, `operations.ts`, `guides.ts`, `handbook.ts`, `excerpts.ts`) | Contains test selector commands (`blood --frozen test <file> -k ...`) verified by `test-docs-blood.mjs` and `test-docs-runtime.mjs` | Update path arguments in content files and run `bun run test:docs` + `test:portal` |
| [`scripts/detect-ci-changes.ts`](../../../scripts/detect-ci-changes.ts) | Routes PR changes to CI jobs based on path prefixes/exact filenames (`apps/web/scripts/lab.test.mjs`, `apps/web/scripts/erp-stream.test.mjs`, etc.) | Update path matchers + [`scripts/detect-ci-changes.test.ts`](../../../scripts/detect-ci-changes.test.ts) whenever `apps/web/scripts/` moves |
| [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml) & [`apps/web/package.json`](../../../apps/web/package.json) | Invokes `apps/web/scripts/*` by path and runs `blood --frozen test` by package directory | Package-level `blood test packages/...` stays unchanged automatically; update `apps/web/scripts/*` paths in Wave 7 |

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Verdict |
| --- | --- | --- | --- |
| **A: In-Place Domain Subfolders + Progressive `AGENTS.md` + CI Budgets** | Keep the 16 Blood packages and public APIs untouched; reorganize internals into domain subfolders, decompose all >600L hand-authored files, isolate generated megafiles, introduce a 2-tier `AGENTS.md` hierarchy, and enforce budgets in `check-workspace.ts`. | Best architecture & agent context payoff with zero consumer API breakage; requires disciplined wave-by-wave lockstep updates to the 9 coupling surfaces above. | **Selected** |
| **B: Carve Into ~25 Separate Blood Packages** | Split giant packages (`workflow`, `sim-core`, `apps/sim`, `apps/demo` catalogue tests) into new workspace packages with separate `package.blood` manifests. | Strict compile-time dependency walls, but breaks public `flatline.*` imports/namespaces, multiplies manifest/grant/Dockerfile/docs boilerplate, and adds heavy downstream churn. | Rejected |
| **C: Zero-Path-Churn Internal Splitting Only** | Keep all referenced filenames intact (`flows.blood`, `workflow_tests.blood`, `apps/demo/*_tests.blood`, `apps/web/src/catalogue/*.ts`), rely mainly on `.geminiignore` and `AGENTS.md`. | Lowest short-term path churn, but leaves 144 flat files in `apps/demo/`, 115 flat files in `apps/web/src/catalogue/`, and multiple 3,500–4,000L monoliths permanently intact. | Rejected |

---

## 5. Target Architecture Specification (Approach A)

### 5.1 Progressive `AGENTS.md` Disclosure Hierarchy

#### Design Rules
- **Root [`AGENTS.md`](../../../AGENTS.md): hard budget ≤ 6,000 bytes (target ~4,200–5,000 bytes, ~95–115 lines).**
  - Ordered by criticality so even aggressive context trimmers always see the highest-stakes rules first:
    1. **Safety & Repo Invariants** (4 concise bullets: never silently retry `UnknownOutcome`, linear `DispatchTicket`, fencing/OCC, pre-alpha crypto boundary).
    2. **Pinned Toolchain & Lint** (`Flatline v0.1.1`, `Blood 0.0.28`, `Bun 1.5+`, zero Python/Node, `blood-lint.json`, ecosystem-first rule).
    3. **Compiler-First Inner Loop** (the 3 canonical `blood --frozen --json` commands + diagnostic workflow).
    4. **Skill Routing** (compact 6-row table mapping task type -> `.agents/skills/<name>/SKILL.md`).
    5. **Progressive Area Map** (compact table mapping top-level folder -> purpose + child `AGENTS.md` path to read *only when working in that area*).
    6. **Top-Level Verification Commands** (compact pre-merge command block + pointer to `packages/AGENTS.md` for staged core/PG16 testing and `docs/direction.md` for release compatibility).
- **Child `AGENTS.md` files (hard budget ≤ 5,000 bytes, target ~40–80 lines each):**

| Child `AGENTS.md` | Owns / Discloses Only When Needed |
| --- | --- |
| `packages/AGENTS.md` | Core Blood library map (`state`, `workflow`, `runner`, `patterns`, `telemetry`, `admin`), staged core-engine testing matrix & PG16 command, Blood subfolder/visibility conventions, release compatibility pointer (`docs/core-reliability.md`) |
| `packages/stores/AGENTS.md` | Symmetric `sqlite/` & `pg/` `tx/` architecture, schema v2 / 5-marker metadata rules, `conformance/` harness, disposable PG16 test rules, FFI-free `crypto.Crypto`/`tls.Tls` threading |
| `packages/sim-core/AGENTS.md` | Shared simulation families (`flows/`), interactive `session/`, `world/`, `oracle/` invariants, and cross-check contract with `packages/sim-wasm/` + `apps/web/src/engine/` |
| `apps/sim/AGENTS.md` | VOPR simulator, `tui/`, `live/` cluster roles & HTTP, `rail/` & `erp/` services, Railway/PostgreSQL auditor soak rules |
| `apps/demo/AGENTS.md` | Clear separation between the 7-file order-fulfillment app (`main`, `server`, `workflow`, `ui/`) and the catalogue verification suites (`tests/{db,lifecycles,stacks,domains}/`) + generator ownership |
| `apps/web/AGENTS.md` | VesselJS (`vessel-react@0.2.0-alpha.32`) rendering boundaries, zero-JS docs budgets, Bun-only scripts layout (`build/`, `extract/`, `tests/`, `tools/`), catalogue `generated/` rules (never hand-edit), Docker build/probe |
| `verify/AGENTS.md` | Bun verification harness layout (`cluster/`, `upgrades/`, `faults/`, `trials/`, `rail/`, `operations/`, `verdicts/`, `evidence/`), fail-closed verdict gates, P0–P3 drill rules |

- **Contract alignment:** Update [`apps/web/scripts/tests/catalogue/test-agent-contracts.mjs`](../../../apps/web/scripts/tests/catalogue/test-agent-contracts.mjs) so it validates:
  - Compiler-first queries in root `AGENTS.md`,
  - Staged core-engine test commands in `packages/AGENTS.md` (with `BLOOD_NO_VERDICT_CACHE=1` and `FLATLINE_PG_URL`),
  - And all `AGENTS.md` byte budgets & links in [`scripts/check-workspace.ts`](../../../scripts/check-workspace.ts).
- **Root [`GEMINI.md`](../../../GEMINI.md)** continues pointing at `@AGENTS.md`, so Gemini immediately benefits from the ~5x reduction in root context (~25.8 KiB -> ~4.5 KiB) with zero truncation!

---

### 5.2 Automated Context-Engineering Guardrails & `.geminiignore`

Add a declarative budget configuration file `scripts/architecture-budget.json` enforced by [`scripts/check-workspace.ts`](../../../scripts/check-workspace.ts):

1. **Hand-authored file-size ceiling:**
   - **Target:** 200–450 lines per cohesive file.
   - **Hard CI cap:** **600 lines** for all hand-authored `.blood`, `.ts`, `.tsx`, `.mjs`, `.js`, `.css`, `.sh` files outside the bounded tiers below.
   - **Bounded single-System catalogue specimen tier (`singleSystemSpecimenMaxLines: 800`):** *(Architect call)* Self-contained single-System Blood catalogue specimens under `apps/demo/tests/domains/` (currently `erp_receipt_tests.blood` 693L and `fx_settlement_tests.blood` 607L) stay single-file up to 800 lines so they preserve idiomatic Blood file-scoped `priv` methods and the portal’s single-file `/api/source/:id` + `excerpts.ts` contract without artificial rewrites. Multi-system `*_stack_tests.blood` files still split 1-system-per-file below 600L.
   - **Exempt categories (explicitly declared in `scripts/architecture-budget.json`):**
     - `generatedGlobs`: generated data tables and generated Blood test packs (`apps/web/src/catalogue/generated/**`, `apps/web/src/content/generated.ts`, `apps/demo/tests/db/**`, `apps/demo/tests/lifecycles/**`, `packages/patterns/tests/cases/**`, `apps/cli/catalogue_pack.blood`).
     - `excludedGlobs`: vendored third-party skills (`.agents/skills/design-taste-frontend/**`).
     - `legacyAllowlist`: map of `{ "<path>": <current_max_lines> }` for existing oversized files **strictly shrinking** wave by wave — a file in `legacyAllowlist` cannot grow above its recorded line count, and is removed from the allowlist in the wave that splits it. At Wave 8 completion, `legacyAllowlist` MUST be `{}` (empty)!
   - **Declarative database catalogue modules:** Split `dbRelational.ts`, `dbDocument.ts`, and `dbDistributed.ts` cleanly by engine family under `apps/web/src/catalogue/databases/` so every file sits well below 600 lines with zero exemptions.
2. **Directory density & depth ceilings:** *(Architect call)*
   - **Hard density cap:** No hand-authored directory outside `generatedGlobs` and `flatRegistryDirs` may contain more than **20 flat code files** (enforcing Blood’s style rule: *"Fold three or more `x_*` files into `x/`"*).
   - **`flatRegistryDirs` (explicitly 1-file-per-catalogue-entry, flat by design for 1-hop lookup by domain name):** `apps/web/src/catalogue/stacks`, `apps/demo/tests/stacks`, and `apps/demo/tests/domains`.
   - **Depth caps:** **Max depth 2** inside Blood packages and apps (`packages/*`, `apps/{sim,demo,cli,bench}`), and **max depth 4** inside `apps/web/src/` (matching VesselJS’s existing `src/features/<feature>/{components,services,state}/` boundary in `docs/portal-architecture.md`).
3. **`AGENTS.md` progressive-disclosure budget:**
   - Root `AGENTS.md`: **≤ 6,000 bytes**.
   - Any child `AGENTS.md`: **≤ 5,000 bytes**.
   - Every child `AGENTS.md` must be linked from root `AGENTS.md` (no orphan instruction files).
4. **`.geminiignore` shielding for generated megafiles:**
   - Extend [`.geminiignore`](../../../.geminiignore) to exclude multi-megabyte generated data files from default agent glob/search scans (while remaining readable when directly opened by path):
     ```gitignore
     build/
     .blood/
     .swarm/
     .swarm-worktrees/
     apps/web/src/catalogue/generated/
     apps/web/src/content/generated.ts
     apps/demo/tests/db/
     apps/demo/tests/lifecycles/
     apps/cli/catalogue_pack.blood
     ```

---

### 5.3 Target Folder & File Architecture by Area

*(All proposed new file names below are shown relative to their owning package/directory.)*

#### A. Core Blood Libraries (`packages/`)

1. **`packages/workflow/`** (currently 22 flat files; `store.blood` 1,873L, `engine.blood` 837L, `workflow_tests.blood` 3,889L):
   - Root stays thin & declarative: `package.blood`, `envelope.blood`, `intent.blood`, `coordination.blood`, `child.blood`, `definition.blood`, `operator.blood`, `retry.blood`, `store_rules.blood`, `store.blood` (public `Store` service contract, request/response structs, `StoreError`, `plan_recovery`/`recovery_audit` ~300L).
   - `memory/`: `state.blood` (`MemoryState`, `MemoryStore`, fault injection, helpers), `workflow.blood`, `intent.blood`, `timer.blood`, `signal.blood`, `barrier.blood`, `layer.blood` (`Store.Memory` wiring).
   - `engine/`: `lifecycle.blood` (start/transition/noop), `activity.blood` (dispatch/claim/complete/fail/heartbeat), `reconcile.blood` (reconcile/DLQ/quarantine), `signals.blood` (signal/timer/barrier dispatch).
   - `tests/`: split `workflow_tests.blood` (3,889L) into focused suites (`lifecycle_tests.blood`, `intent_recovery_tests.blood`, `signal_timer_tests.blood`, `barrier_child_tests.blood`, `upcast_codec_tests.blood`, `reconcile_dlq_tests.blood`, `doc_machine_tests.blood`) + move existing sibling `*_tests.blood` (`handbook_tests.blood`, etc.) into `tests/`.

2. **`packages/stores/sqlite/` and `packages/stores/pg/`** — **1:1 Symmetric Layout** (currently 26 & 29 flat files; `store.blood` 2,672L & 2,489L; `sqlite_tests.blood` 2,244L & `pg_tests.blood` 3,468L):
   - Both packages adopt the **exact same tree** (staying ≤ 20 files per folder and ≤ depth 2):
     - Root: `package.blood`, `store.blood` (`Store` handle, `open`/`open_memory`/`open_url`/`clear`/`close`, `Store.{Sqlite,Postgres}` layer ~250–350L), `sql.blood` (connection/query/error wrappers ~150L), `codec.blood` (integer/status/row codecs ~300–450L), `schema.blood`, `protocol.blood`, `definition.blood`, `shape.blood`.
     - `tx/`: `workflow.blood`, `intent.blood`, `timer.blood`, `signal.blood`, `barrier.blood`, `operator.blood` (each ~250–450L of `priv fn *_tx` functions).
     - `tests/core/`: core CRUD, lease, signal, start, closure, membership, definition, recovery, concurrency, reopen, and runner E2E tests (~12–14 files, splitting `sqlite_tests.blood` / `pg_tests.blood` into ~350–500L suites).
     - `tests/faults/`: `fault_*`, `operator_*`, `protocol`, `shape`, `invariant`, `join_order`, `retention`, and `driver_receipt` tests (~10–13 files).

3. **`packages/stores/conformance/`** (currently 34 flat files; `conformance.blood` 3,881L):
   - `model/`: `types.blood` (`ProtoStatus`, `ProtoState`, `ProtoAction`), `transitions.blood` (`IntentProtocolModel` impl), `names.blood` (`verify.Named` impl).
   - `sut/`: `memory.blood` (`MemorySut`), `replay.blood` (`verify_store_conformance` trace replay), `invariants.blood`.
   - `suites/protocol/`: `start.blood`, `closure.blood`, `membership.blood`, `signal_identity.blood`, `signal_race.blood`, `signal_progress.blood`, `lease.blood`, `definition.blood`, `retention.blood`, `join_order.blood`, `shape.blood` (~11–13 files).
   - `suites/faults/`: `fault_agreement.blood`, `fault_progress.blood`, `fault_catalogue.blood`, `operator.blood`, `operator_race.blood`, `operator_repair.blood`, `protocol.blood` (~10–12 files).
   - `tests/`: `conformance_tests.blood`, `fault_catalogue_tests.blood`, etc. (≤ 6 files).

4. **`packages/sim-core/`** (currently 11 flat files; `flows.blood` 4,004L, `session.blood` 3,468L, `world.blood` 1,265L, `oracle.blood` 1,151L):
   - Root: `package.blood`, `types.blood` (split if >500L into `types.blood` + `events.blood`).
   - `flows/`: `shared.blood` (output payloads & `SubmitResult`), `payment.blood` (`PaymentSagaMachine`), `order.blood` (`OrderFulfillmentMachine`), `doc.blood` (`DocPipelineMachine`), `batch.blood` (`BatchParentMachine` + `BatchChildMachine`), `statecharts.blood` (Mermaid exports). *(Bonus: portal `/api/source/retail.order-fulfilment` now serves only `order.blood` instead of 4,004 lines of all 4 families!)*
   - `session/`: `state.blood`, `step.blood`, `actions.blood`, `chaos.blood` (`crash_pod_slot`, `run_interactive_reconcile_and_replay`), `inspect.blood`, `frame.blood`.
   - `world/`: `state.blood`, `bank.blood`, `inventory.blood`, `docs.blood`, `batch.blood`, `dispatch.blood`.
   - `oracle/`: `invariants.blood`, `accounting.blood`, `liveness.blood`.
   - `tests/`: split `sim_flows_tests.blood` (1,051L) into per-family tests + move `sim_core_tests.blood`, `sim_oracle_tests.blood`, `signal_delivery_tests.blood`, `progress_tests.blood`.

5. **`packages/runner/`** (currently 17 flat files; `runner_tests.blood` 3,515L, `worker.blood` 527L, `runtime.blood` 495L):
   - Root: `package.blood`, `types.blood`, `config.blood` (extract config/validation), `worker.blood` (~380L), `heartbeat.blood` (extract lease heartbeat loop), `runtime.blood` (~380L), `maintenance.blood`.
   - `tests/`: split `runner_tests.blood` (3,515L) into `lifecycle_tests.blood`, `heartbeat_lease_tests.blood`, `ratelimit_budget_tests.blood`, `maintenance_signal_tests.blood`, `drain_e2e_tests.blood`, plus move existing 10+ `*_tests.blood` files into `tests/`.

6. **`packages/patterns/`** (currently 16 flat files; 4 test files 1.3k–2.0k lines):
   - Root: `package.blood`, `saga.blood`, `pipeline.blood`, `waiter.blood`, `operation.blood`, `page.blood`.
   - `tests/`: move `operation_tests.blood`, `waiter_tests.blood`, `page_tests.blood`, split `saga_tests.blood` (1,287L) and `pipeline_tests.blood` (1,721L) into unit + model-check files, split `e2e_legal_pipeline_tests.blood` (1,987L) and `e2e_financial_saga_tests.blood` (1,942L) into `tests/e2e/{legal_*,financial_*}_tests.blood`, and move generated `*_cases_tests.blood` into `tests/cases/`.

7. **`packages/telemetry/`** (currently 4 files; `telemetry.blood` 1,250L, `telemetry_tests.blood` 910L):
   - Root: `package.blood`, `config.blood`, `recorder.blood` (metrics/OTLP/Prometheus export).
   - `layer/`: `workflow.blood`, `intent.blood`, `coordination.blood` (`Store.Instrumented` op wrappers).
   - `tests/`: split `telemetry_tests.blood` (910L) into `metrics_tests.blood`, `otel_tests.blood`, `conformance_tests.blood` + `fault_progress_tests.blood`.

8. **`packages/admin/` & `packages/state/` & `packages/sim-wasm/`:**
   - `packages/admin/`: split `admin_tests.blood` (877L) into `tests/{query,actions,http}_tests.blood`.
   - `packages/state/`: already ≤ 459L — move `state_tests.blood` into `tests/` only if desired, or keep minimal 3-file package as-is.
   - `packages/sim-wasm/`: `lib.blood` (535L) is already under the 600L ceiling; optionally split ABI buffer helpers from session exports (`abi.blood` + `lib.blood`) if helpful.

#### B. Blood Applications (`apps/{sim,demo,cli,bench}/`)

1. **`apps/sim/`** (currently 38 flat files; `tui_sim.blood` 2,696L, `live_store.blood` 2,281L, `live_roles.blood` 1,613L, `main.blood` 903L, `live_http.blood` 715L, `engine.blood` 709L):
   - Root: `package.blood`, `main.blood` (CLI dispatch ~250L; extract subcommand runners into `cli/`).
   - `engine/`: split `engine.blood` (709L) into `runner.blood` + `soak.blood` + `profiles.blood`.
   - `tui/`: split `tui_sim.blood` (2,696L) into `state.blood`, `theme.blood`, `widgets.blood`, `layout.blood`, `render.blood`, `loop.blood`.
   - `live/`: split `live_store.blood` (2,281L) into `types.blood`, `memory.blood`, `sqlite.blood`, `pg.blood`; split `live_roles.blood` (1,613L) into `config.blood`, `worker.blood`, `producer.blood`, `hub.blood`; split `live_http.blood` (715L) into `http_routes.blood` + `http_server.blood`.
   - `rail/`: fold all `rail_*.blood` + `erp.blood` cleanly into `rail/` & `erp/`.
   - `tests/`: move all `sim_*_tests.blood` and `rail_*_tests.blood` here; split `sim_cli_tests.blood` (1,017L) and `sim_live_tests.blood` (929L) under 500L each.

2. **`apps/demo/`** (currently 144 flat files!):
   - Root shrinks to **only the Demo app** (7 files): `package.blood`, `main.blood`, `server.blood`, `workflow.blood`, `definition.blood`, `definition_input.blood`, plus `ui/` (`styles.blood`, `layout.blood`, `scripts.blood`, `render.blood` splitting 1,443L `ui.blood`).
   - `tests/`:
     - `tests/app/`: split `demo_tests.blood` (1,018L) into `api_tests.blood` + `recovery_tests.blood`.
     - `tests/db/`: all 34 generated `db_*_tests.blood` suites (shielded in `.geminiignore`).
     - `tests/lifecycles/`: generated `published_lifecycles_tests.blood`, `ofbiz_lifecycles_tests.blood`, `ofbiz_status_tests.blood`, `ofbiz_rule_cases_tests.blood` (shielded in `.geminiignore`).
     - `tests/stacks/`: the 41 `*_stack_tests.blood` suites (flat domain registry; split the 5 dual-system >600L files — `imaging`, `repository`, `cloud`, `freight`, `lending` — cleanly into 1 System per file under 580L).
     - `tests/domains/`: the 57 domain `*_tests.blood` suites (flat domain registry; self-contained single-System specimens `erp_receipt_tests.blood` 693L and `fx_settlement_tests.blood` 607L remain single-file under the 800L `singleSystemSpecimenMaxLines` tier).

3. **`apps/cli/` & `apps/bench/`:**
   - `apps/cli/`: root keeps `package.blood`, `main.blood`, `init.blood`, `catalogue.blood`, `catalogue_pack.blood`, `recommend.blood`; add `commands/` (split 743L `commands.blood` into `inspect.blood`, `mutate.blood`, `render.blood`), `tui/` (split 837L `tui_app.blood` into `state.blood`, `render.blood`, `loop.blood`), `tests/` (split 1,231L `cli_tests.blood` into `sqlite_tests.blood`, `pg_tests.blood`, `format_tests.blood` + move `catalogue_tests.blood` & `recommend_tests.blood`).
   - `apps/bench/`: split `profile_main.blood` (654L) into `profile_main.blood` + `workloads.blood`.

#### C. Web Portal (`apps/web/`)

1. **`apps/web/src/catalogue/`** (currently 115 flat files -> clean 5-part layout, every non-registry folder ≤ 18 files):
   - Root: core domain engine only (~15 files: `library.ts`, `search.ts`, `brief.ts`, `compiler.ts`, `references.ts`, `specified.ts`, `pilot.ts`, `protocols.ts`, `model.ts`, etc.).
   - `domains/`: the 17 non-`*Stack.ts` domain modules (`business.ts`, `checkout.ts`, `finance.ts`, `standards.ts`, `syncFeeds.ts`, `syncWrites.ts`, `coordination.ts`, `connectivity.ts`, `digital.ts`, `exchange.ts`, etc.).
   - `generated/`: all 8 generated data files (`excerpts.ts`, `operations.ts`, `pagination.ts`, `ofbizTables.ts`, `ofbizEntities.ts`, `ofbizServices.ts`, `lifecycleTables.ts`, `waiters.ts`) — shielded in `.geminiignore`.
   - `databases/`: `dbTypes.ts`, `dbCatalogue.ts`, `dbPostgres.ts`, plus split `dbRelational.ts` (848L), `dbDocument.ts` (728L), `dbDistributed.ts` (638L) cleanly by database engine family so every file is <400L!
   - `stacks/`: all 69 `*Stack.ts` domain definitions (explicitly registered in `flatRegistryDirs` in `architecture-budget.json`).
2. **`apps/web/src/content/` & `apps/web/src/features/`:**
   - Split `docs.ts` (729L) into per-chapter modules (`chapters/quickstart.ts`, `chapters/agents.ts`, `chapters/architecture.ts`, `chapters/apiReference.ts`, `llms.ts`, thin `docs.ts` index).
   - Split `features/flows/renderer.ts` (640L) into `renderer/{canvas,nodes,edges,index}.ts` and `features/docs/DocsShell.css` (650L) into `DocsShell.css` + `DocsProse.css` (preserving zero-JS HTML budgets verified by `vessel explain`).
   - Tidy `features/reliability/` (currently 27 flat files beside existing `components/`, `services/`, `state/`): fold loose presentation/chart/helper files into `components/`, `services/`, and `state/` so `features/reliability/` root drops to ≤ 12 files, updating the matching bundle-contributor path regexes in `test-portal.mjs` in lockstep.
3. **`apps/web/scripts/`** (currently 60 flat files -> clean categorized folders, every folder ≤ 15 files):
   - `build/`: all 11 `build-*.mjs` / `build-wasm.sh` scripts.
   - `extract/`: all 6 `extract-*.ts` scripts.
   - `tests/portal/`: portal, access, proxy, flows, examples, replay, offline, motion-charts, simulation-session, feed-lifecycle, wasm-abi (~14 files; split `test-portal.mjs` 722L & `test-proxy.mjs` 733L <450L).
   - `tests/catalogue/`: catalogue, catalogue-rendering, catalogue-cli, catalogue-references, lab, docs-blood, docs-runtime, agent-contracts, cli (~12 files; split `catalogue.test.mjs` 917L <450L).
   - `tests/ops/`: reliability-ui, history, deployment, probe, throughput, network-counts, railway-feed, railway-preview, erp-stream, database-{sqlite,postgres,document}, tigerbeetle (~15 files; split `test-database-sqlite.ts` 725L & `test-tigerbeetle.ts` 637L <450L).
   - `tools/`: `lab.mjs`, `check-lab.mjs`, `compile-join.mjs`, `erp-stream.mjs`, `export-systems.ts`, `fetch-cli.sh`, `probe.mjs`, `audit-portal.mjs` (8 files).
   - `fixtures/`: existing test fixtures.

#### D. Verification Harnesses, Tooling & Core Scripts (`verify/`, `tools/agents/`, `scripts/`)

1. **`verify/cluster/`:** split `failover.ts` (1,392L) -> `failover/{harness,scenarios,assertions,cli}.ts`; split `cluster-harness.ts` (1,023L) -> `harness/{nodes,store,metrics,index}.ts`; split `cluster-baseline.ts` (996L), `review-cluster.ts` (741L), `r07-activation.ts` (711L), `fl38.test.ts` (747L), `review-cluster.test.ts` (624L) into focused <450L modules.
2. **`verify/faults/`:** split `fault_transactions.ts` (1,051L) into `transactions/{runner,historical,boundaries,cli}.ts` behind the existing thin `fault_transactions.ts` entrypoint.
3. **`verify/upgrades/`:** split `definition-protocol.ts` (968L) and `test-journal-upgrade.ts` (856L) into `<450L` runner/fixture/case modules behind their existing thin CLI entrypoints.
4. **`verify/trials/`:** split `application-history.ts` (691L), `_fault-harness.ts` (641L), `review-trials.ts` (619L) under 450L.
5. **`tools/agents/`:** split `install.ts` (1,158L) into `install/{cli,targets,skills,codex,verify}.ts`.
6. **`scripts/` & P0 cross-file TS reachability:** *(Architect call)* Split `check-p0-trace.ts` (642L) into `p0-trace/{parser,ts-graph,blood-graph,checks,cli}.ts` and extend `tsWitnesses()` to resolve relative ES `import` edges across submodules within a campaign directory (matching `buildBloodFixtures`'s existing cross-file Blood reachability), adding fail-closed negative-control tests in `p0-trace/` proving that an unimported/unreachable submodule helper is still rejected. Keep `check-workspace.ts`, `check-core-verdict.ts`, and `detect-ci-changes.ts` modular and well under 600L.

---

## 6. Phased Wave Execution Order (9 Standalone, Green PR Waves)

Every wave lands as an independent, fully verified PR on `main` (off `main`, never mixed with unrelated work), shrinking `scripts/architecture-budget.json`'s `legacyAllowlist` monotonically to `{}`:

| Wave | Scope | Primary Context Payoff | Key Verification Gate |
| --- | --- | --- | --- |
| **Wave 0** | Progressive `AGENTS.md` (root ≤ 6 KiB + 7 child `AGENTS.md`s), `scripts/architecture-budget.json`, budget checks in `check-workspace.ts`, updated `test-agent-contracts.mjs` & `.geminiignore` | Fixes root `AGENTS.md` truncation immediately; establishes permanent guardrails before moving any code | `check-workspace.ts`, `test:agents`, `bun test ./scripts/ ./verify/ ./tools/agents/` |
| **Wave 1** | Generated & directory isolation in `apps/demo/tests/{db,lifecycles,stacks,domains}/` + split `apps/demo/ui.blood` + lockstep updates to `source.server.ts`, `Dockerfile`, catalogue generators & `excerpts.ts` | Cuts `apps/demo/` root from **144 -> 7 files**; isolates 65k+ lines of generated tests | Full `test:catalogue`, `test:agents`, `test:portal`, `Dockerfile` + `test-portal-image.sh`, `blood --frozen test apps/demo` |
| **Wave 2** | `apps/web/src/catalogue/{domains,generated,databases,stacks}/` + `apps/web/src/content/` + `apps/web/src/features/{flows,docs,reliability}/` splits | Cuts `catalogue/` root from **115 -> ~15 files**, `features/reliability/` from **27 -> ≤ 12 files**; isolates 12 MiB of generated TS tables | `bun run check`, `build`, `explain` (0B docs JS), `test:catalogue`, `test:portal`, `test:flows`, `test:architecture` |
| **Wave 3** | Symmetric `packages/stores/{sqlite,pg}/` (`tx/` + `tests/{core,faults}/`) + `packages/stores/conformance/` (`model/`, `sut/`, `suites/{protocol,faults}/`, `tests/`) | Splits 4 massive Blood files (12k+ lines) into 1:1 mirrored SQLite/PG modules with every folder ≤ 15 files | Core suite + live PG16 conformance (`--tag pg`), VM tests, release underflow guards, `check-p0-trace.ts` |
| **Wave 4** | `packages/workflow/` (`memory/`, `engine/`, `tests/`) + `packages/runner/` (`worker/`, `tests/`) | Splits `store.blood` (1.9k), `workflow_tests.blood` (3.9k), `runner_tests.blood` (3.5k) | Core suite + PG16, `test:agents`, `test:docs`, `test:docs-runtime`, `check-p0-trace.ts` |
| **Wave 5** | `packages/sim-core/` (`flows/`, `session/`, `world/`, `oracle/`, `tests/`) + `packages/patterns/` + `packages/telemetry/` + `packages/admin/` | Splits 4.0k `flows.blood`, 3.5k `session.blood`, 1.3k `telemetry.blood`, 2.0k pattern E2E suites; improves `/api/source/*` portal excerpts | WASM build + ABI test, `test:flows`, `test:portal`, `Dockerfile` + `test-portal-image.sh`, `blood --frozen test --skip-tag pg` |
| **Wave 6** | Blood apps: `apps/sim/` (`tui/`, `live/`, `rail/`, `engine/`, `tests/`) + `apps/cli/` (`commands/`, `tui/`, `tests/`) + `apps/bench/` | Splits 2.7k `tui_sim.blood`, 2.3k `live_store.blood`, 1.6k `live_roles.blood`, 1.2k `cli_tests.blood` | `flatline-sim` VOPR + rail recovery + PG auditor, `erp-stream.test.mjs`, `test-catalogue-cli.mjs`, `Dockerfile.*` |
| **Wave 7** | `apps/web/scripts/` (`build/`, `extract/`, `tests/{portal,catalogue,ops}/`, `tools/`) + split >600L web test suites (`catalogue.test.mjs`, `test-portal.mjs`, `test-proxy.mjs`, `test-database-sqlite.ts`, `test-tigerbeetle.ts`) | Organizes 60 flat web scripts cleanly (every folder ≤ 15 files); updates `apps/web/package.json`, `.github/workflows/ci.yml`, `detect-ci-changes.ts` | Full web portal, catalogue, lab, handbook, runtime handbook, database-catalogue, `Dockerfile` |
| **Wave 8** | TypeScript harnesses & tooling: `verify/{cluster,faults,upgrades,trials}/`, `tools/agents/install/`, `scripts/p0-trace/` (with cross-file relative-import TS reachability + negative controls) + remove final `legacyAllowlist` entries (assert empty `{}`) | Eliminates every remaining >600L hand-authored TS file; locks CI to **0 allowlisted exceptions** | `bun test ./scripts/ ./verify/ ./tools/agents/`, fault/upgrade/cluster harnesses, `check-workspace.ts`, `check-p0-trace.ts`, full CI |

---

## 7. What Is Left to the Implementation Planner & Builder

- Exact function-by-function allocation within each proposed subfolder (e.g. which helper `priv fn` goes in `tx/intent.blood` vs `sql.blood`), subject to the 200–450L target and 600L hard ceiling.
- Exact test grouping names inside each `tests/` subfolder, subject to preserving 100% of existing test cases, `@tag("pg")` / `@tag("vm_only")` annotations, and `verify/p0-assertions.tsv` selectors.
- Exact `legacyAllowlist` bootstrap script in Wave 0 (can be generated deterministically from the current file-line scan so Wave 0 enforces a strict no-regression ratchet immediately).
- Internal TypeScript helper exports inside split `verify/` and `tools/agents/` subfolders (keeping CLI entrypoints like `verify/faults/fault_transactions.ts` and `tools/agents/install.ts` at their exact existing paths as thin entry modules so CI/docs commands do not break!).
