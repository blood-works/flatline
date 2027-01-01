# Wave 0: Progressive AGENTS.md & Architecture Guardrails Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate root `AGENTS.md` truncation via a 2-tier progressive disclosure tree, shield multi-megabyte generated files in `.geminiignore`, and install automated file-size, directory-density, depth, and `AGENTS.md`-budget guardrails in `scripts/check-workspace.ts` as the foundation for Waves 1–8.

**Architecture:** Extract all structural budget logic into a pure, unit-tested Bun TypeScript module (`scripts/architecture-budget.ts`) driven by a declarative ratchet config (`scripts/architecture-budget.json`) and wired into `scripts/check-workspace.ts`. Shrink root `AGENTS.md` from 25.8 KiB to ≤ 6 KiB (Safety Invariants first) and split area-specific rules into 7 scoped child `AGENTS.md` files (≤ 5 KiB each), updating `apps/web/scripts/test-agent-contracts.mjs` and `scripts/detect-ci-changes.ts` in lockstep.

**Tech Stack:** Bun `1.5.0` (`bun test`, `node:fs`, `node:path`), Blood `0.0.28` (`blood --frozen`), Vessel portal agent-contract verifier (`apps/web/scripts/test-agent-contracts.mjs`).

**Spec:** [2027-01-01-repo-architecture-context-engineering-design.md](../specs/2027-01-01-repo-architecture-context-engineering-design.md)

## Global Constraints

- Pinned toolchain: Flatline `v0.1.1`, Blood `0.0.28`, Bun `1.5.0` — zero Python and zero Node.js/npm anywhere.
- Root `AGENTS.md` must be **≤ 6,000 UTF-8 bytes** with `## Safety and repo invariants` placed first (never truncated).
- Every child `AGENTS.md` must be **≤ 5,000 UTF-8 bytes** and explicitly linked from root `AGENTS.md`.
- Hand-authored code ceiling: **600 lines** (target 200–450L); bounded single-System catalogue specimen tier: **800 lines**; legacy oversized files tracked in a strictly non-growing `legacyAllowlist` that reaches `{}` by Wave 8.
- Directory density ceiling: **≤ 20 flat code files** per hand-authored directory outside `generatedGlobs`, `flatRegistryDirs`, and a strictly non-growing `legacyDenseDirAllowlist` (which reaches `{}` by Wave 8).
- Subdirectory depth ceiling: **max depth 2** inside Blood packages/apps (`packages/*`, `apps/{sim,demo,cli,bench}`); **max depth 4** inside `apps/web/src/`.
- Pure Markdown only under `docs/`; all relative Markdown links and all `apps|packages/.../*.blood` references in docs and `AGENTS.md` files must exist on disk.
- No behavioral, protocol, Blood API, or schema changes in Wave 0; `bun scripts/check-workspace.ts`, `bun test ./scripts/ ./verify/ ./tools/agents/`, and `(cd apps/web && bun run test:agents)` must all pass with `BLOOD_NO_VERDICT_CACHE=1`.

## Review Focus

1. **Stale allowlist entries (ratchet decay):** A file or directory listed in `legacyAllowlist` or `legacyDenseDirAllowlist` that has been deleted OR already dropped to/below the ceiling (`<= 600` lines / `<= 20` files) must cause `checkArchitectureBudgets` to fail so old exemptions cannot linger silently. *(Tested in Task 1)*
2. **Allowlist creep (+1 line or +1 flat file):** A tracked legacy file growing by even 1 line above its allowlisted maximum (or a tracked dense directory adding 1 flat code file) must fail immediately. *(Tested in Task 1)*
3. **UTF-8 multi-byte `AGENTS.md` sizing & orphan detection:** Byte budgets must count UTF-8 bytes (`Buffer.byteLength`), not JS string `.length`, and any unlinked child `AGENTS.md` anywhere under the repo must fail. *(Tested in Task 1)*
4. **Depth boundary precision (Blood depth 2 vs `apps/web/src/` depth 4):** Depth 2 inside a Blood package (`tests/core/a_tests.blood`) and depth 4 inside `apps/web/src/` (`features/flows/renderer/canvas.ts`) must pass, while depth 3 in Blood (`tests/core/deep/a_tests.blood`) and depth 5 in `apps/web/src/` must fail. *(Tested in Task 1)*
5. **Single-system specimen cap enforcement:** Files in `singleSystemSpecimens` must be bounded at `<= 800` lines (failing at 801 lines or if missing), while any unlisted file over 600 lines still fails at 601 lines. *(Tested in Task 1)*

---

## File Structure (Wave 0)

- **Create:** `scripts/architecture-budget.ts` — pure validator module (`ArchitectureBudget`, `loadArchitectureBudget`, `checkArchitectureBudgets`, `generateBaselineBudget`) with zero side effects on import.
- **Create:** `scripts/architecture-budget.test.ts` — Bun unit tests covering every budget rule and all 5 Review Focus failure modes using isolated temp directories.
- **Create:** `scripts/architecture-budget.json` — declarative Wave 0 baseline budget & shrinking ratchet allowlist generated from the live repo state.
- **Modify:** `scripts/check-workspace.ts` — wire `checkArchitectureBudgets(ROOT, loadArchitectureBudget(ROOT))` and include all discovered `AGENTS.md` files in the guide link/source validator.
- **Modify:** `AGENTS.md` — replace 25.8 KiB monolith with ≤ 5 KiB progressive-disclosure root index (Safety Invariants first).
- **Create:** `packages/AGENTS.md`, `packages/stores/AGENTS.md`, `packages/sim-core/AGENTS.md`, `apps/sim/AGENTS.md`, `apps/demo/AGENTS.md`, `apps/web/AGENTS.md`, `verify/AGENTS.md` — focused domain guides (≤ 5 KiB each).
- **Modify:** `apps/web/scripts/test-agent-contracts.mjs` — validate root `AGENTS.md` compiler queries and `packages/AGENTS.md` staged core-engine test block.
- **Modify:** `scripts/detect-ci-changes.ts` & `scripts/detect-ci-changes.test.ts` — route nested `**/AGENTS.md` edits cleanly to `web_portal` + `agent_regressions` (preventing doc-only child `AGENTS.md` edits from triggering 122 PG16 upgrade probes).
- **Modify:** `.geminiignore` — shield multi-megabyte generated catalogue tables and generated Blood test packs from default agent glob/search scans.

---

### Task 1: Architecture Budget Validator Module (`scripts/architecture-budget.ts`)

**Files:**
- Create: `scripts/architecture-budget.ts`
- Create: `scripts/architecture-budget.test.ts`

**Interfaces:**
- Consumes: `node:fs`, `node:path` (standard Bun runtime APIs only).
- Produces:
  ```ts
  export interface ArchitectureBudget {
    maxHandAuthoredLines: number;
    singleSystemSpecimenMaxLines: number;
    maxFlatCodeFilesPerDir: number;
    maxBloodPackageDepth: number;
    maxWebSrcDepth: number;
    rootAgentsMaxBytes: number;
    childAgentsMaxBytes: number;
    codeExtensions: string[];
    skipDirs: string[];
    generatedGlobs: string[];
    excludedGlobs: string[];
    flatRegistryDirs: string[];
    singleSystemSpecimens: string[];
    legacyAllowlist: Record<string, number>;
    legacyDenseDirAllowlist: Record<string, number>;
  }
  export function loadArchitectureBudget(root: string): ArchitectureBudget;
  export function checkArchitectureBudgets(root: string, budget: ArchitectureBudget): string[];
  export function discoverAgentsFiles(root: string, skipDirs?: readonly string[]): string[];
  ```

- [ ] **Step 1: Write the failing unit test suite in `scripts/architecture-budget.test.ts`**

Create `scripts/architecture-budget.test.ts` using `bun:test` with temp-directory fixtures (`mkdtempSync` + `afterEach` cleanup) testing:
1. Clean fixture repository passes with `checkArchitectureBudgets(dir, budget) === []`.
2. Hand-authored code file at 600 lines passes; 601 lines fails with filename and line count.
3. `generatedGlobs` and `excludedGlobs` files over 600 lines pass; `singleSystemSpecimens` passes at 800 lines, fails at 801 lines, and fails if missing from disk.
4. `legacyAllowlist` passes when file lines `===` recorded cap (`> 600`), fails when file grows by `+1` line, fails when file drops to `<= 600` (stale allowlist entry), and fails when file no longer exists.
5. `maxFlatCodeFilesPerDir` passes at 20 files, fails at 21 files; `flatRegistryDirs` exempts declared registry dirs; `legacyDenseDirAllowlist` fails on `+1` file, stale entry (`<= 20`), or deleted dir.
6. Depth rules: inside Blood packages (`packages/foo/...`, `apps/sim/...`) depth 2 (`tests/core/a_tests.blood`) passes and depth 3 (`tests/core/deep/a_tests.blood`) fails; inside `apps/web/src/` depth 4 (`features/flows/renderer/canvas.ts`) passes and depth 5 fails; `apps/web/app/` routes are exempt from the Blood depth cap.
7. `AGENTS.md` rules: UTF-8 multi-byte characters counted by byte length (a string with `< 6000` UTF-16 code units but `> 6000` UTF-8 bytes fails); child `AGENTS.md > 5000` bytes fails; child `AGENTS.md` not linked from root `AGENTS.md` fails as orphan.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test scripts/architecture-budget.test.ts`  
Expected: FAIL (`Cannot find module "./architecture-budget.ts"`).

- [ ] **Step 3: Implement `scripts/architecture-budget.ts`**

Implement `loadArchitectureBudget`, `discoverAgentsFiles`, and `checkArchitectureBudgets` using simple, deterministic POSIX path glob matching (`**`, `*`) without external dependencies:
- Walk repo once skipping `budget.skipDirs`.
- Measure line count identically to `buf === "" ? 0 : buf.split("\n").length`.
- Measure `AGENTS.md` size via `Buffer.byteLength(content, "utf8")` and verify every discovered non-root `AGENTS.md` path appears as a Markdown link target in root `AGENTS.md`.
- Compute Blood package depth relative to each workspace member directory read from `workspace.blood` (excluding `apps/web`), and `apps/web/src/` depth relative to `apps/web/src/`.
- Enforce strict ratchet checks on both `legacyAllowlist` and `legacyDenseDirAllowlist` (no growth, no stale entries below threshold, no missing paths).
- Include a CLI `--print-baseline` mode under `if (import.meta.main)` to emit sorted `legacyAllowlist` and `legacyDenseDirAllowlist` JSON from the live checkout so Wave 0's baseline config is 100% deterministic.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test scripts/architecture-budget.test.ts`  
Expected: PASS (all test cases green, 0 failures).

- [ ] **Step 5: Commit Task 1**

```bash
git add scripts/architecture-budget.ts scripts/architecture-budget.test.ts
git commit -m "chore(arch): add tested architecture-budget validator module"
```

---

### Task 2: Baseline `scripts/architecture-budget.json` & Wire Into `scripts/check-workspace.ts`

**Files:**
- Create: `scripts/architecture-budget.json`
- Modify: `scripts/check-workspace.ts`

**Interfaces:**
- Consumes: `loadArchitectureBudget`, `checkArchitectureBudgets`, `discoverAgentsFiles` from `./architecture-budget.ts`.
- Produces: Integrated CI preflight enforcement via `bun scripts/check-workspace.ts`.

- [ ] **Step 1: Generate the Wave 0 baseline `scripts/architecture-budget.json`**

Run `bun scripts/architecture-budget.ts --print-baseline` and save `scripts/architecture-budget.json` with:
- `maxHandAuthoredLines: 600`
- `singleSystemSpecimenMaxLines: 800`
- `maxFlatCodeFilesPerDir: 20`
- `maxBloodPackageDepth: 2`
- `maxWebSrcDepth: 4`
- `rootAgentsMaxBytes: 6000`
- `childAgentsMaxBytes: 5000`
- `generatedGlobs`: current + target Wave 1–2 generated patterns (`apps/web/src/catalogue/generated/**`, `apps/web/src/catalogue/{excerpts,operations,pagination,ofbizTables,ofbizEntities,ofbizServices,lifecycleTables,waiters}.ts`, `apps/web/src/content/generated.ts`, `apps/demo/db_*_tests.blood`, `apps/demo/{published_lifecycles,ofbiz_lifecycles,ofbiz_status,ofbiz_rule_cases}_tests.blood`, `apps/demo/tests/{db,lifecycles}/**`, `packages/patterns/*_cases_tests.blood`, `packages/patterns/tests/cases/**`, `apps/cli/catalogue_pack.blood`)
- `excludedGlobs`: `[".agents/skills/design-taste-frontend/**"]`
- `flatRegistryDirs`: `["apps/web/src/catalogue/stacks", "apps/demo/tests/stacks", "apps/demo/tests/domains"]`
- `singleSystemSpecimens`: `["apps/demo/tests/domains/erp_receipt_tests.blood", "apps/demo/tests/domains/fx_settlement_tests.blood"]`
- `legacyAllowlist`: exact baseline line counts for the remaining 68 oversized hand-authored files
- `legacyDenseDirAllowlist`: exact baseline file counts for the 9 dense directories (`apps/demo`, `apps/web/src/catalogue`, `apps/web/scripts`, `apps/sim`, `packages/stores/conformance`, `packages/stores/pg`, `apps/web/src/features/reliability`, `packages/stores/sqlite`, `packages/workflow`).

- [ ] **Step 2: Wire `scripts/architecture-budget.ts` into `scripts/check-workspace.ts`**

Edit `scripts/check-workspace.ts`:
- Import `{ checkArchitectureBudgets, discoverAgentsFiles, loadArchitectureBudget }` from `./architecture-budget.ts`.
- Add all discovered `AGENTS.md` files (excluding root which is already in root `*.md`) to the `guides` array so every child `AGENTS.md` gets automatic broken-link and missing-`.blood`-path checking.
- Append `...checkArchitectureBudgets(ROOT, loadArchitectureBudget(ROOT))` to `errors` before exit.
- Keep `scripts/check-workspace.ts` well under 300 lines.

- [ ] **Step 3: Run `bun scripts/check-workspace.ts` to verify expected red state on oversized root `AGENTS.md`**

Run: `bun scripts/check-workspace.ts`  
Expected: FAIL **only** on root `AGENTS.md` exceeding `6000` bytes (25,839 bytes), confirming file-size, directory-density, and depth baselines all pass with zero false positives!

- [ ] **Step 4: Commit Task 2 (after Task 3 brings `check-workspace.ts` green, or keep Task 2 + Task 3 atomic so every commit passes `check-workspace.ts`)**

*(Note: Keep `check-workspace.ts` green at every commit — proceed straight into Task 3 before committing, or commit `scripts/architecture-budget.json` alongside Task 3.)*

---

### Task 3: Progressive `AGENTS.md` Disclosure Tree & Agent Contract Alignment

**Files:**
- Modify: `AGENTS.md`
- Create: `packages/AGENTS.md`
- Create: `packages/stores/AGENTS.md`
- Create: `packages/sim-core/AGENTS.md`
- Create: `apps/sim/AGENTS.md`
- Create: `apps/demo/AGENTS.md`
- Create: `apps/web/AGENTS.md`
- Create: `verify/AGENTS.md`
- Modify: `apps/web/scripts/test-agent-contracts.mjs`

**Interfaces:**
- Consumes: Existing skills under `.agents/skills/*/SKILL.md` and docs under `docs/*.md`.
- Produces:
  - Root `AGENTS.md` (`≤ 6,000` UTF-8 bytes) with `## Safety and repo invariants` first, compiler-first `blood --frozen --json` queries, skill routing table, progressive links to all 7 child `AGENTS.md` files, and compact verification commands.
  - 7 domain child `AGENTS.md` files (`≤ 5,000` UTF-8 bytes each), with `packages/AGENTS.md` holding the verified `## Staged testing for core engine changes` matrix and `FLATLINE_PG_URL` core suite block.
  - Updated `apps/web/scripts/test-agent-contracts.mjs` validating root `AGENTS.md` queries + `packages/AGENTS.md` staged core-engine commands.

- [ ] **Step 1: Write all 7 domain child `AGENTS.md` files (`≤ 5,000` bytes each)**

Distill the area-specific detail out of the old 25.8 KiB root `AGENTS.md` (preserving every single invariant, capability rule, pre-alpha caution, and command without losing any operational fact):
1. `packages/AGENTS.md`: core library summary (`state`, `workflow`, `runner`, `patterns`, `telemetry`, `admin`), Blood `0.0.28` subfolder & `priv fn` visibility rules, `## Staged testing for core engine changes` table + disposable PG16 core suite command block, and release compatibility pointer (`docs/direction.md`, `docs/core-reliability.md`).
2. `packages/stores/AGENTS.md`: `conformance`, `sqlite`, and `pg` rules — WAL + `synchronous=FULL`, `transaction_immediate`, `FOR UPDATE SKIP LOCKED`, PgBouncer `stmt_cache: .Off`, XOR-biased `u64 <-> i64` codec, FFI-free `needs { crypto.Crypto, tls.Tls }`, disposable PG16 conformance commands.
3. `packages/sim-core/AGENTS.md`: shared simulation flows/world/oracle/session invariants (`no_double_execution`, `money_conserved`, `inventory_conserved`, `unknown_outcome_soundness`, `store_invariants`, `liveness_drained`), WASM ABI boundary with `packages/sim-wasm/lib.blood`, `packages/sim-wasm/error_slot.c`, and `apps/web/src/engine/wasmBridge.ts`.
4. `apps/sim/AGENTS.md`: VOPR simulator, `flatline-sim` CLI subcommands, TUI cockpit, `SimDisk`/`SimFs` power cuts, dual-pool PG soak, live HTTP boundary with `apps/web/src/server/liveProxy.server.ts`, AWS-LC root wiring caution.
5. `apps/demo/AGENTS.md`: demo order-fulfillment app (`OrderMachine`, `/admin`, `/metrics`, offline Web Control Room in `apps/demo/ui.blood`) vs. catalogue verification test suites and generator ownership (`apps/web/scripts/build-*.mjs`).
6. `apps/web/AGENTS.md`: VesselJS (`vessel-react@0.2.0-alpha.32`), Bun `1.5+` workflow (`bun install --frozen-lockfile`, `bun run check/build/test:*`), zero-JS docs budgets (`vessel.config.json`), WASM build ordering, catalogue generated files (never hand-edit), Docker build & `scripts/test-portal-image.sh`.
7. `verify/AGENTS.md`: harness folder layout (`cluster/`, `upgrades/`, `faults/`, `trials/`, `rail/`, `operations/`, `verdicts/`, `evidence/`), fail-closed verdict gates, P0–P3 drill rules, `bun test ./scripts/ ./verify/ ./tools/agents/`.

- [ ] **Step 2: Rewrite root `AGENTS.md` (target ~4,200–5,000 bytes, hard cap ≤ 6,000 bytes)**

Structure in strict priority order:
1. Header + Pinned toolchain & lint (`v0.1.1`, Blood `0.0.28`, Bun `1.5+`, `blood-lint.json`, ecosystem-first rule).
2. **`## Safety and repo invariants`** (first major section — never truncated!): `UnknownOutcome`, `DispatchTicket`, fencing/OCC, pre-alpha crypto boundary (`11/16` packages crypto-free), `.swarm*` rule.
3. **`## Compiler-first development`** (exact 3 `blood --frozen --json` queries validated by `test-agent-contracts.mjs` + diagnostic/reporting rule).
4. **`## Progressive area guides`** (Markdown table linking all 7 child `AGENTS.md` files + `apps/cli/`, `apps/dev-cli/`, `apps/bench/`, `docs/README.md`, `scripts/`).
5. **`## Skills`** (compact task-to-skill routing table referencing `.agents/skills/*/SKILL.md`).
6. **`## Workspace commands`** (compact pre-merge check/lint/test/build/portal commands + pointer to `packages/AGENTS.md` for staged core/PG16 tests and `docs/direction.md` for release compatibility).

- [ ] **Step 3: Update `apps/web/scripts/test-agent-contracts.mjs`**

Update lines 54–68 of `apps/web/scripts/test-agent-contracts.mjs`:
- Parse compiler-first `blood --frozen --json` queries from root `AGENTS.md` (scanning all `` ```sh `` blocks under `## Compiler-first development`).
- Parse `## Staged testing for core engine changes` from `packages/AGENTS.md` and keep the exact same assertions (`export BLOOD_NO_VERDICT_CACHE=1`, `export FLATLINE_PG_URL="${FLATLINE_PG_URL:?`, and both `blood --frozen test` lines).

- [ ] **Step 4: Run workspace validator and agent-contract suite**

Run:
```sh
bun scripts/check-workspace.ts
wc -c AGENTS.md packages/AGENTS.md packages/stores/AGENTS.md packages/sim-core/AGENTS.md apps/sim/AGENTS.md apps/demo/AGENTS.md apps/web/AGENTS.md verify/AGENTS.md
(cd apps/web && bun run test:agents)
```
Expected:
- `check-workspace.ts` exits `0` (`Checked 16 Blood members, ...`).
- Root `AGENTS.md` ≤ 6,000 bytes; every child `AGENTS.md` ≤ 5,000 bytes.
- `bun run test:agents` prints `Verified ... agent commands, 3 source excerpts, 14727 catalogue entries and 1465 compiler symbols including crash replay.`

- [ ] **Step 5: Commit Tasks 2 & 3 together**

```bash
git add scripts/architecture-budget.json scripts/check-workspace.ts AGENTS.md packages/AGENTS.md packages/stores/AGENTS.md packages/sim-core/AGENTS.md apps/sim/AGENTS.md apps/demo/AGENTS.md apps/web/AGENTS.md verify/AGENTS.md apps/web/scripts/test-agent-contracts.mjs
git commit -m "docs,arch: add progressive AGENTS.md tree and workspace architecture budgets"
```

---

### Task 4: `.geminiignore` Generated-Noise Shielding & CI Path Routing for Child `AGENTS.md`

**Files:**
- Modify: `.geminiignore`
- Modify: `scripts/detect-ci-changes.ts`
- Modify: `scripts/detect-ci-changes.test.ts`

**Interfaces:**
- Consumes: `classifyChanges` in `scripts/detect-ci-changes.ts`.
- Produces: Clean PR path routing for nested `**/AGENTS.md` files and `.geminiignore` shielding for multi-megabyte generated data tables.

- [ ] **Step 1: Write failing test in `scripts/detect-ci-changes.test.ts`**

Add test `"nested AGENTS.md edits trigger web_portal and agent_regressions without PG upgrades or Blood suites"` asserting:
- `classifyChanges("pull_request", ["packages/AGENTS.md", "verify/AGENTS.md"])` sets `web_portal: true`, `agent_regressions: true`, `blood_suites: false`, `pg_upgrades: false`, `containers: false`, `dev_cli: false`.
- `classifyChanges("pull_request", ["scripts/architecture-budget.json"])` keeps `run_all: false`, `blood_suites: false`, `pg_upgrades: false` (since preflight always runs `check-workspace.ts` and `bun test ./scripts/`).

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test scripts/detect-ci-changes.test.ts`  
Expected: FAIL (`packages/AGENTS.md` currently falls through to fail-closed `allFlags(true)`).

- [ ] **Step 3: Update `scripts/detect-ci-changes.ts` and `.geminiignore`**

- In `scripts/detect-ci-changes.ts`: before package/app prefix checks, handle `file === "AGENTS.md" || file.endsWith("/AGENTS.md")` -> set `flags.web_portal = true; flags.agent_regressions = true; flags.handbook = true; continue;` (note: keeps root `AGENTS.md` behavior consistent and ensures `test:agents` always runs when any `AGENTS.md` changes!).
- Update `.geminiignore` to shield current and target Wave 1–2 generated megafiles (`apps/web/src/catalogue/{excerpts,operations,pagination,ofbizTables,ofbizEntities,ofbizServices,lifecycleTables,waiters}.ts`, `apps/web/src/catalogue/generated/`, `apps/web/src/content/generated.ts`, `apps/demo/db_*_tests.blood`, `apps/demo/{published_lifecycles,ofbiz_lifecycles,ofbiz_status,ofbiz_rule_cases}_tests.blood`, `apps/demo/tests/{db,lifecycles}/`, `apps/cli/catalogue_pack.blood`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test scripts/detect-ci-changes.test.ts`  
Expected: PASS (all tests green).

- [ ] **Step 5: Commit Task 4**

```bash
git add .geminiignore scripts/detect-ci-changes.ts scripts/detect-ci-changes.test.ts
git commit -m "chore(context): shield generated megafiles in .geminiignore and route child AGENTS.md in CI"
```

---

### Task 5: Wave 0 Full Verification, Design/Plan Commit & PR Handoff

**Files:**
- Commit: `docs/superpowers/specs/2027-01-01-repo-architecture-context-engineering-design.md`
- Commit: `docs/superpowers/plans/2027-01-01-wave-0-context-engineering-foundation.md`

- [ ] **Step 1: Run complete Wave 0 local verification suite (zero `node` needed)**

```sh
set -eu
bun scripts/check-workspace.ts
bun scripts/check-roadmap.ts
bun scripts/check-p0-trace.ts
bun test ./scripts/ ./verify/ ./tools/agents/
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
(cd apps/web && bun run check && bun run test:agents && bun run build && bun run test:portal)
```
Expected: All commands exit `0`; `bun test` shows `0 fail`; `check-workspace.ts` validates all 8 `AGENTS.md` files, all 68 allowlisted legacy files, and all 9 allowlisted dense directories cleanly.

- [ ] **Step 2: Commit spec and Wave 0 plan, push branch, and open PR**

```bash
git add docs/superpowers/specs/2027-01-01-repo-architecture-context-engineering-design.md docs/superpowers/plans/2027-01-01-wave-0-context-engineering-foundation.md
git commit -m "docs(arch): add context-engineering design spec and Wave 0 implementation plan"
git push -u origin arch/context-engineering-wave-0
gh pr create --base main --head arch/context-engineering-wave-0 --title "Wave 0: Progressive AGENTS.md disclosure and architecture guardrails"
```

---

## Subsequent Waves Roadmap (Separate Per-Wave Plans After Wave 0 Merges)

Each wave branches off updated `main`, shrinks `scripts/architecture-budget.json` monotonically, and gets its own focused plan before implementation:

| Wave | Branch | Files Removed from `legacyAllowlist` | Dense Dirs Cleared |
| --- | --- | ---: | --- |
| **Wave 1** | `arch/wave-1-demo-isolation` | 7 (`ui.blood`, `demo_tests.blood`, 5 dual-system `*_stack_tests.blood`) | `apps/demo` (144 -> 7) |
| **Wave 2** | `arch/wave-2-web-catalogue-features` | 6 (`dbRelational`, `dbDocument`, `dbDistributed`, `docs.ts`, `DocsShell.css`, `renderer.ts`) | `apps/web/src/catalogue` (115 -> 15), `apps/web/src/features/reliability` (27 -> ≤ 12) |
| **Wave 3** | `arch/wave-3-stores-symmetric` | 5 (`sqlite/{store,sqlite_tests}`, `pg/{store,pg_tests}`, `conformance/conformance.blood`) | `packages/stores/{sqlite,pg,conformance}` |
| **Wave 4** | `arch/wave-4-workflow-runner` | 4 (`workflow/{store,engine,workflow_tests}`, `runner/runner_tests`) | `packages/workflow` |
| **Wave 5** | `arch/wave-5-sim-core-patterns-telemetry` | 12 (`sim-core/{flows,session,world,oracle,types,sim_flows_tests}`, `patterns/*`, `telemetry/*`, `admin_tests`) | — |
| **Wave 6** | `arch/wave-6-blood-apps` | 12 (`apps/sim/*`, `apps/cli/*`, `apps/bench/profile_main.blood`) | `apps/sim` |
| **Wave 7** | `arch/wave-7-web-scripts` | 5 (`catalogue.test.mjs`, `test-proxy.mjs`, `test-portal.mjs`, `test-database-sqlite.ts`, `test-tigerbeetle.ts`) | `apps/web/scripts` |
| **Wave 8** | `arch/wave-8-verify-tools-scripts` | 17 (`verify/*`, `tools/agents/install.ts`, `scripts/check-p0-trace.ts` + cross-file TS P0 witness tracing) | **0 remaining (`legacyAllowlist: {}`)** |
