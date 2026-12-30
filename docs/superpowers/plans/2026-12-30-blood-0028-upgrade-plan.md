# Flatline Blood `0.0.25 → 0.0.28` Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the entire 12-package Flatline workspace, local repo Blood skills & engineering guides, CI workflow, and documentation from Blood `0.0.25` to Blood `0.0.28` with zero lint findings, zero dead code, and every offline, benchmark, profile, binary, and live PostgreSQL 16 test gate green.

**Architecture:** Two cleanly gated tasks on a dedicated upgrade branch (`2026-12-30-blood-0028-upgrade`): Task 1 installs Blood `0.0.28`, syncs `.agents/skills/blood/` verbatim from the `0.0.28` toolchain, upgrades `workspace.blood`/`package.blood`/`blood.lock`, runs `blood rewrite` (`0.0.25 → 0.0.26 → 0.0.27 → 0.0.28`), and migrates all 12 packages + tests to pass every compiler, lint, dead-code, benchmark, profile, binary, and live PostgreSQL 16 gate. Task 2 updates all local repo engineering guides (`.agents/skills/blood-engineering/`), `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, and `CHANGELOG.md` to match the verified `0.0.28` behavior and re-verifies the workspace cleanly.

**Tech Stack:** Blood `0.0.28`, `blood toolchain`, `blood pkg update`/`lock`/`fetch`, `blood rewrite`, `tls.Tls`, `tls.Disabled`, `tls.awslc`, `crypto.Crypto`, `crypto.awslc`, `bsqlite` (`.Random`), `otel`, `tui`/`terminal`, `verify`, PostgreSQL 16 (Docker/Colima).

**Spec:** [docs/superpowers/specs/2026-12-30-blood-0028-upgrade-design.md](../specs/2026-12-30-blood-0028-upgrade-design.md)

## Global Constraints

- **Target toolchain:** Blood `0.0.28` (`workspace.blood` `toolchain: "0.0.28"`, CI Linux x86_64 SHA-256 `6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b`).
- **Strict lint & dead-code cleanliness:** `blood-lint.json` (`{"lexicon": true, "allow": ["lex_stutter_error"]}`) remains unchanged and must produce `ok: 0 lint findings` and `total: 0 dead (0 lines)` workspace-wide.
- **Core package isolation:** `flatline.state`, `flatline.workflow`, `flatline.patterns`, `flatline.runner`, `flatline.store.sqlite`, and `flatline.store.conformance` remain completely free of crypto/TLS/HTTP/TUI dependencies (`flatline.store.sqlite` gains `.Random` solely for `bsqlite`'s per-connection SQL RNG).
- **Backend-agnostic library crypto/TLS:** `flatline.store.pg` declares `needs { crypto.Crypto, tls.Tls }` on its Postgres operations and never hardcodes `tls.Unaudited`, `crypto.Unaudited`, `tls.awslc`, or `crypto.awslc` in library code. Only binary entry points (`ops/cli/main.blood`, `examples/demo/main.blood`) provide `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}`, and plaintext tests provide `tls.Disabled` (+ `crypto.awslc.{Sys, Live}` when authenticating against PostgreSQL 16).
- **Offline `--frozen` reproducibility:** After `blood pkg update` and `blood pkg fetch` populate `blood.lock` and native AWS-LC archives, every build/test/bench/profile command must succeed strictly offline with `blood --frozen`.
- **No silent-pass `@tag("pg")` tests:** Live PostgreSQL 16 tests fail fast if `FLATLINE_PG_URL` is unset or empty; offline runs use `--skip-tag pg`.
- **Safety & protocol invariants:** All 29 `flatline.workflow.Store` operations, formal `IntentProtocolModel` conformance, `UnknownOutcome` non-retry guarantees, linear `DispatchTicket` accountability, and OCC/attempt fencing remain unchanged.

## Review Focus

1. **Silent `{ CONST }` struct/variant pattern binding hazard (`0.0.26` #7118):** Audit every struct/variant pattern across all 12 packages to confirm no bare `{ CONST }` pattern silently turned into a catch-all variable binding instead of matching a constant or unit variant. *(Pinned by Task 1.)*
2. **Backend-agnostic `flatline.store.pg` + zero `Unaudited` crypto/TLS leakage (`0.0.27`/`0.0.28`):** Confirm `stores/pg/` never wires `Unaudited` or `awslc` inside library code, `ops/cli/main.blood` & `examples/demo/main.blood` wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root scope (never inside per-call helper functions), and plaintext tests use fail-closed `tls.Disabled`. *(Pinned by Task 1.)*
3. **Offline `--frozen` builds with AWS-LC static archives (`0.0.28` #12067):** Confirm `blood pkg fetch` prefetches pinned AWS-LC archives so both local `blood --frozen` commands and `.github/workflows/ci.yml` succeed offline without runtime downloads or OpenSSL dependencies. *(Pinned by Tasks 1 & 2.)*
4. **Expanded `0.0.27`/`0.0.28` lint & ownership rules (`banned_knob_name` `Ctx`/`Ctrl`/`Err`, `unwired_export`, `fork`-in-`scope`, `terminal` `0x0A` LF key change):** Confirm zero lint findings without weakening `blood-lint.json`, zero accidental public `v0.1.0` API breakage unless strictly required by `0.0.28`, and updated `ops/cli/cli_tests.blood` if legacy `0x0A` key behavior changed. *(Pinned by Task 1.)*
5. **Local repo skill & guide fidelity (`.agents/skills/blood/`, `.agents/skills/blood-engineering/`, `AGENTS.md`, `README.md`, `CHANGELOG.md`, `ci.yml`):** Confirm `.agents/skills/blood/.version` is `0.0.28` with verbatim `0.0.28` `std.sig`/`pkg.sig`/`SKILL.md`/`references/`, `.agents/skills/blood-engineering/` documents all verified `0.0.26`–`0.0.28` rules (removing stale `0.0.25` and `BLOOD_DAEMON` notes), and CI/docs match exact manifests, capabilities, and checksums. *(Pinned by Tasks 1 & 2.)*

---

## File Map

| File | Responsibility |
|---|---|
| `.agents/skills/blood/**` | Synced verbatim from `~/.blood/toolchains/v0.0.28/share/skill/` (`0.0.28` `SKILL.md`, `references/`, `examples/`, `std.sig`, `pkg.sig`, `.version`) |
| `workspace.blood`, `blood.lock`, all 12 `*/package.blood` | Pin `toolchain: "0.0.28"`, add `Grant { source: .Blood, ... }`, add `.Random` for `bsqlite`, wire `crypto`/`tls`/`crypto.awslc`/`tls.awslc` deps |
| `state/**`, `patterns/**`, `workflow/**`, `stores/**`, `runner/**`, `ops/**`, `examples/demo/**`, `bench/**` | Apply `0.0.25 → 0.0.28` rewrites and manual migrations (`otel.SpanStatus`/`parent_locality`, `tui.Color`, `verify.Spec` `std.Storable`, `needs { crypto.Crypto, tls.Tls }`, `0.0.28` ownership/lint compliance) |
| `.agents/skills/blood-engineering/{SKILL.md,references/testing-lint-perf.md,references/verify-and-schedule.md}` | Updated Blood `0.0.28` engineering playbook, `tls.Tls`/`crypto.Crypto` + `bsqlite` `.Random` + `0.0.26`–`0.0.28` traps, `std.sim` & seeded VM trials |
| `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, `CHANGELOG.md` | Blood `0.0.28` CI SHA-256 + `blood pkg fetch`, updated workspace/security docs, removed `BLOOD_DAEMON` notes |

---

### Task 1: Install Blood `0.0.28`, Sync Official Blood Skill, and Migrate All 12 Workspace Packages

**Files:**
- Modify/Replace: `.agents/skills/blood/**` (synced verbatim from `~/.blood/toolchains/v0.0.28/share/skill/`)
- Modify: `workspace.blood`, `blood.lock`, and affected `*/package.blood` manifests (`stores/sqlite`, `stores/pg`, `patterns`, `runner`, `ops/telemetry`, `ops/admin`, `ops/cli`, `examples/demo`, `bench`)
- Modify: `.blood` source & test files across `state/`, `patterns/`, `workflow/`, `stores/`, `runner/`, `ops/`, `examples/demo/`, `bench/` as required by `0.0.26`–`0.0.28` migrations and lint rules

**Interfaces:**
- Produces:
  - Installed and active `blood 0.0.28` toolchain (`blood --version` reports `blood 0.0.28`).
  - Synced `.agents/skills/blood/` (`.version` == `0.0.28`, refreshed `SKILL.md`, `references/`, `examples/`, `std.sig`, `pkg.sig`).
  - Migrated `workspace.blood` (`toolchain: "0.0.28"`, `Grant { source: .Blood, ... }`), `blood.lock`, and all 12 `package.blood` manifests.
  - Migrated `flatline.store.pg` APIs threading `needs { crypto.Crypto, tls.Tls }` cleanly (backend-agnostic), `ops/cli/main.blood` & `examples/demo/main.blood` wiring `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` at root scope, plaintext tests wiring `tls.Disabled` (+ `crypto.awslc.{Sys, Live}` for Postgres SCRAM-SHA-256).
  - Full 12-package workspace compiling, linting (`0` findings, `0` dead), testing, benchmarking, and profiling cleanly under Blood `0.0.28`.

- [ ] **Step 1: Install Blood `0.0.28` and sync `.agents/skills/blood/`**

Run:
```sh
blood toolchain install 0.0.28
blood toolchain default 0.0.28
blood --version
```
Verify `blood --version` prints `blood 0.0.28` and `~/.blood/toolchains/v0.0.28/share/skill/` exists.
Sync `.agents/skills/blood/` cleanly from `~/.blood/toolchains/v0.0.28/share/skill/` (`rsync -a --delete ~/.blood/toolchains/v0.0.28/share/skill/ .agents/skills/blood/` or equivalent) and verify `cat .agents/skills/blood/.version` prints `0.0.28`.

- [ ] **Step 2: Upgrade `workspace.blood`, `package.blood` manifests, and `blood.lock`, then run sequential `blood rewrite`**

Follow Blood `0.0.27`'s manifest upgrade order for workspaces with `Grant`:
1. Update `workspace.blood`: set `toolchain: "0.0.28"` and add `source: .Blood` to root `Grant` entries (or clear stale transitive `Grant` entries that become direct `Dep`s and let `BLOOD_TOOLCHAIN=local blood pkg lock` report the minimal required `Grant`s).
2. Update `package.blood` manifests:
   - Add `.Random` to `bsqlite` dep and `caps` in `stores/sqlite/package.blood`, and propagate `.Random` to `flatline.store.sqlite` dep entries / `test_caps` in `patterns/package.blood`, `runner/package.blood`, `ops/cli/package.blood`, `examples/demo/package.blood`, and `bench/package.blood`.
   - Add direct `crypto` and `tls` (`caps: [.Fs]`) deps to `stores/pg/package.blood` (plus `crypto.awslc` with `allow_ffi: true` in `test_deps` for live Postgres 16 SCRAM tests).
   - Add direct `crypto`, `crypto.awslc` (`allow_ffi: true`), `tls` (`caps: [.Fs]`), and `tls.awslc` (`allow_ffi: true, caps: [.Fs, .Random]`) deps to `ops/cli/package.blood` and `examples/demo/package.blood` (keeping `ffi: Ffi {}` if required by `0.0.28`).
   - Add any `tls` / `otel.http` dep adjustments required in `ops/telemetry/package.blood` / `ops/admin/package.blood` / `bench/package.blood` while keeping core packages (`state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/conformance`) completely free of crypto/TLS/HTTP/TUI deps.
3. Run:
   ```sh
   BLOOD_TOOLCHAIN=local blood pkg update
   BLOOD_TOOLCHAIN=local blood pkg lock
   BLOOD_TOOLCHAIN=local blood pkg fetch
   ```
   (Confirm AWS-LC static archive is cached locally so subsequent `blood --frozen` commands run 100% offline.)
4. Run Blood's three official rewrites in sequence and inspect every `.Note`:
   ```sh
   BLOOD_TOOLCHAIN=local blood rewrite --to 0.0.26 --from 0.0.25 --apply --allow-dirty
   BLOOD_TOOLCHAIN=local blood rewrite --to 0.0.27 --from 0.0.26 --apply --allow-dirty
   BLOOD_TOOLCHAIN=local blood rewrite --to 0.0.28 --from 0.0.27 --apply --allow-dirty
   ```

- [ ] **Step 3: Migrate all 12 packages for `0.0.26`–`0.0.28` API, capability, ownership, and lint changes**

Consult `.agents/skills/blood/{SKILL.md,std.sig,pkg.sig}` and the Blood release upgrade guides to resolve compiler errors, `.Note` messages and lint findings.
- **Core / `verify` (`state/`, `patterns/`, `workflow/`, `stores/conformance/`):** Add `std.Storable` bounds on `verify.Spec` helpers if required, update any `WitnessOrigin.Trial` pattern matches (`campaign_seed: Option<u64>`), audit all `{ CONST }` struct/variant patterns (`#7118`), and fix any `0.0.27` owned interior-mutable / mutated-literal-local checks.
- **SQLite (`stores/sqlite/`):** Ensure `bsqlite` random seeding works cleanly (check whether `bsqlite.Database.open` / `open_memory` or `Store.open` needs `.Random` / `seed_random` under `0.0.28`; add `std.sys.Random` to `needs` only if `bsqlite` requires it, and wire `std.sys.Random.Live` or `Fixed` at test roots).
- **PostgreSQL (`stores/pg/`):** Thread `needs { crypto.Crypto, tls.Tls }` through `Store.open`, `Store.open_url`, `Store.from_pool`, `Store.Postgres`, and `pg_store_*` helpers — keeping `stores/pg/` 100% backend-agnostic (zero `Unaudited` or `awslc` in library code). In `stores/pg/pg_tests.blood`, provide `crypto.awslc.{Sys, Live}` + `tls.Disabled` at test roots for plaintext `sslmode=disable` tests.
- **Telemetry (`ops/telemetry/`):** Migrate `otel.StatusCode` → `otel.SpanStatus`, `otel.Span.parent_is_remote` → `parent_locality: otel.Locality`, `otel.BatchConfig` changes (`max_queue` removal), and `otel.http` / `tls.Tls` if referenced.
- **Admin & CLI (`ops/admin/`, `ops/cli/`):** Migrate `tui.Color` / `PackedColor` palette changes (`0.0.26`), `terminal`/`tui` `Env` needs, `terminal` legacy `0x0A` LF key decoding change (`0.0.27` — update `cli_tests.blood` if affected), `fork`-in-`scope` `provide` placement (`0.0.27`), and wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root scope in `ops/cli/main.blood` (and `crypto.awslc.{Sys, Live}` + `tls.Disabled` in `ops/cli/cli_tests.blood`).
- **Demo & Bench (`examples/demo/`, `bench/`):** Wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root scope in `examples/demo/main.blood` (`tls.Disabled` in plaintext `demo_tests.blood` if needed), check `fork`-in-`scope` `provide` ordering in `examples/demo/main.blood`, and ensure `bench/benches.blood` and `bench/profile_main.blood` remain zero-`needs` / `0B` live heap at exit.
- **Lint (`0.0.27` `unwired_export` & `0.0.28` `banned_knob_name` `Ctx`/`Ctrl`/`Err`):** Keep `blood-lint.json` unchanged and resolve every new lint finding cleanly to `ok: 0 lint findings` and `total: 0 dead (0 lines)` (record any renamed private/test helpers in the report; do not silently rename public `v0.1.0` APIs without flagging it as a concern if lint forces one).

- [ ] **Step 4: Run the full Blood `0.0.28` verification gate (offline + bench + profile + builds + live PostgreSQL 16)**

Run strictly offline (`--frozen`) after `blood pkg fetch`:
```sh
blood --version
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --version | grep -Eq '(^|[[:space:]])0\.1\.0$' && "$OUT_DIR/flatline-demo" --help >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm state/state_tests.blood
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
```
Also run live PostgreSQL 16 `@tag("pg")` tests (`dev` + `--release --guard=underflow`, `9/9` pass) against a disposable `flatline-pg-test` `postgres:16` Docker container (cleaning up the container and any Colima SSH tunnel afterward).
Expected: Every command exits `0`, `blood --version` is `0.0.28`, `ok: 0 lint findings`, `total: 0 dead (0 lines)`, `HEAP LIVE (at exit): count 0  bytes 0B`, and live Postgres 16 passes `9/9` in both dev and release-underflow.

- [ ] **Step 5: Commit**

```sh
git add -A
git commit -m "chore(toolchain): upgrade workspace and official blood skill from 0.0.25 to 0.0.28"
```

---

### Task 2: Update Local Repo Engineering Guides, CI Workflow, and Release Docs for Blood `0.0.28`

**Files:**
- Modify: `.agents/skills/blood-engineering/SKILL.md`
- Modify: `.agents/skills/blood-engineering/references/testing-lint-perf.md`
- Modify: `.agents/skills/blood-engineering/references/verify-and-schedule.md`
- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 1's verified Blood `0.0.28` manifests, capabilities, APIs, `.agents/skills/blood/` signatures, and any exact `0.0.26`–`0.0.28` discoveries observed during migration.
- Produces: Fully accurate Blood `0.0.28` local engineering playbook (`.agents/skills/blood-engineering/**`), CI workflow (`.github/workflows/ci.yml` with `BLOOD_VERSION: "0.0.28"`, `BLOOD_LINUX_X86_64_SHA256: "6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b"`, and `blood pkg fetch` before `--frozen`), and updated `AGENTS.md`, `README.md`, and `CHANGELOG.md`.

- [ ] **Step 1: Update `.agents/skills/blood-engineering/` (`SKILL.md`, `references/testing-lint-perf.md`, `references/verify-and-schedule.md`) for Blood `0.0.28`**

Read all three files in full first, then update every `0.0.25` reference and add verified `0.0.26`–`0.0.28` rules observed in Task 1 and Blood's `UPGRADE.md` guides:
- Update frontmatter description and headings from `Blood 0.0.25` to `Blood 0.0.28`.
- Remove all `BLOOD_DAEMON` / `blood daemon` advice (removed in `0.0.26`).
- Document the critical `0.0.26`–`0.0.28` traps & idioms:
  - `{ CONST }` struct/variant pattern silent variable binding (`0.0.26` `#7118` — write `{ CONST: CONST }` to match constants/unit variants).
  - Explicit `tls.Tls` and `crypto.Crypto` capability injection (`0.0.27`/`0.0.28`): libraries thread `needs { crypto.Crypto, tls.Tls }`; binaries provide `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root scope; plaintext tests provide fail-closed `tls.Disabled`; never wrap per-call helpers in `provide`.
  - Root `Grant { source: .Blood, ... }` requirement (`0.0.27`) and `bsqlite` `.Random` capability (`0.0.27`).
  - `fork`-in-`scope` `provide` ordering rule (`0.0.27` `service_wiring`: open stateful/cleanup `provide` outside `scope`), owned interior-mutable values (`@interior_mut`), and mutated literal locals (`let cur = s.clone()`).
  - `0.0.27`/`0.0.28` `blood lint` rules (`banned_knob_name` `Ctx`/`Ctrl`/`Err` on non-public types/services/traits too, and `unwired_export`), plus `blood pkg fetch` before `--frozen` when packages use `Ffi.archives` (`awslc`).
  - `verify.Spec` `std.Storable` bound (`0.0.26`), `verify.WitnessOrigin.Trial.campaign_seed: Option<u64>` (`0.0.27`), seeded per-trial VM fiber scheduler (`0.0.28` `#12483`), and `std.sim` (`SimHost`, `SimClock`, `SimFs`/`SimDisk` crash & cut-sweep hooks) for deterministic workflow simulation.

- [ ] **Step 2: Update `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, and `CHANGELOG.md`**

- **`.github/workflows/ci.yml`:**
  - Set `BLOOD_VERSION: "0.0.28"` and `BLOOD_LINUX_X86_64_SHA256: "6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b"`.
  - Add a `Fetch pinned packages and native archives` step (`blood pkg fetch`) in both `check-and-test` and `pg-conformance` jobs right after installing Blood `0.0.28` so subsequent `blood --frozen` builds/tests have the pinned AWS-LC static archive cached offline (verify valid YAML).
- **`AGENTS.md`, `README.md`, `CHANGELOG.md`:**
  - Update pinned toolchain references from `Blood 0.0.25` to `Blood 0.0.28` (and remove the `BLOOD_DAEMON=1` note from `AGENTS.md`).
  - Update exact `caps` / `test_caps` descriptions to match Task 1's actual `package.blood` files verbatim (e.g. `.Random` on `stores/sqlite` and test caps, `crypto.awslc`/`tls.awslc` on `ops/cli` & `examples/demo`, `tls.Tls`/`crypto.Crypto` capability injection on `stores/pg`).
  - Update the pre-alpha maturity note to accurately reflect Blood `0.0.28` (`crypto.awslc`/`tls.awslc` replace pure-Blood OpenSSL/unaudited defaults in live binaries, `tls.Disabled` is used for plaintext tests, and Blood `0.0.28` + its crypto/TLS bindings remain early pre-alpha unaudited — core 6 packages remain completely free of crypto/TLS deps).
  - Add a concise note in `CHANGELOG.md` (`[Unreleased]` or `0.1.0` toolchain pin update — check whether `v0.1.0` is untagged yet: since `v0.1.0` is NOT tagged yet, update `[0.1.0]` directly to reflect Blood `0.0.28` cleanly!).

- [ ] **Step 3: Verify zero stale `0.0.25` / `BLOOD_DAEMON` references in live docs/skills and re-run workspace checks**

Run:
```sh
rg -n '0\.0\.25|BLOOD_DAEMON|blood daemon' AGENTS.md README.md CHANGELOG.md .github/ .agents/skills/ workspace.blood
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
```
Expected: zero stale `0.0.25` / `BLOOD_DAEMON` hits in live docs, skills, CI, or manifests (historical `docs/superpowers/` specs/plans are left untouched); `ok: check`, `ok: 0 lint findings`, `total: 0 dead (0 lines)`, and all offline tests pass.

- [ ] **Step 4: Commit**

```sh
git add .agents/skills/blood-engineering/ .github/workflows/ci.yml AGENTS.md README.md CHANGELOG.md
git commit -m "docs(toolchain): update engineering guides, CI, and docs for Blood 0.0.28"
```
