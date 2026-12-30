# Flatline Blood `0.0.25 → 0.0.28` Toolchain Upgrade Design

**Date:** 2026-12-30
**Status:** Approved
**Target Toolchain:** Blood `0.0.28`

## Intent & Why

Flatline `v0.1.0` currently pins Blood `0.0.25`. Upgrading to Blood `0.0.28` before building our TigerBeetle-style workflow simulation suite avoids double-migration churn and brings three major ecosystem improvements:
1. **Explicit `tls.Tls` and `crypto.Crypto` capabilities (`0.0.27`):** Libraries remain backend-agnostic while callers choose their provider once at `main`/`test` (including fail-closed `tls.Disabled` for plaintext services/tests).
2. **Cross-platform static AWS-LC + Argon2 (`0.0.28`):** `crypto.awslc` and `tls.awslc` replace Linux-only OpenSSL across macOS arm64, Linux x86_64/arm64, and Windows without system OpenSSL dependencies.
3. **Simulation & compiler hardening (`0.0.26`–`0.0.28`):** Seeded per-trial VM fiber scheduling (`#12483`), stricter ownership/pattern/`fork`-in-`scope`/lint checks, and refreshed official `0.0.28` Blood skills and signatures.

## Approaches Considered

1. **Full sequential migration `0.0.25 → 0.0.28` via Blood `UPGRADE.md` & `blood rewrite` [Chosen]:** Installs `blood 0.0.28`, steps through `to-0.0.26`, `to-0.0.27`, and `to-0.0.28` rewrites, adopts capability-injected `tls.Tls`/`crypto.Crypto`, syncs `.agents/skills/blood/` verbatim from the `0.0.28` toolchain, and updates `.agents/skills/blood-engineering/`, CI, and docs.
2. **Stop at Blood `0.0.26`:** Rejected — leaves Flatline two releases behind on day one, misses `tls.Disabled` and cross-platform `tls.awslc`/`crypto.awslc`, and would require a second migration immediately.

## Goals, Non-Goals & Constraints

- **Goals:**
  - Upgrade `workspace.blood`, all 12 `package.blood` manifests, `blood.lock`, and `.github/workflows/ci.yml` to Blood `0.0.28` (`SHA-256` verified + `blood pkg fetch` for pinned AWS-LC static archives prior to `--frozen`).
  - Keep core packages (`state`, `workflow`, `patterns`, `runner`, `stores/sqlite`, `stores/conformance`) completely free of crypto/TLS/HTTP/TUI deps (`bsqlite` adds `.Random` per `0.0.27` seeded SQL RNG).
  - Keep `flatline.store.pg` backend-agnostic via `needs { crypto.Crypto, tls.Tls }`; wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` at binary entries (`ops/cli/main.blood`, `examples/demo/main.blood`) and fail-closed `tls.Disabled` (+ `crypto.awslc` for Postgres SCRAM-SHA-256) in plaintext tests.
  - Refresh local repo skills and engineering guides: sync `.agents/skills/blood/` verbatim from `~/.blood/toolchains/v0.0.28/share/skill/` and update `.agents/skills/blood-engineering/` (`SKILL.md`, `references/testing-lint-perf.md`, `references/verify-and-schedule.md`), `AGENTS.md`, `README.md`, and `CHANGELOG.md`.
  - Pass every offline, benchmark, live-heap profile (`0B`), binary build, and live PostgreSQL 16 `@tag("pg")` gate with `blood-lint.json` unchanged (`ok: 0 lint findings`, `total: 0 dead`).
- **Non-Goals:** Adding the new TigerBeetle-style simulation suite (Project 2, immediately after this upgrade merges) or tagging/publishing a GitHub Release yet.
- **Constraints:** Preserve all Flatline durability & safety invariants (`UnknownOutcome` reconciliation, linear `DispatchTicket`, OCC/monotonic `attempt` fencing, 29-op `Store` conformance); preserve Blood's pre-alpha unaudited crypto/TLS maturity warning even with AWS-LC bindings.

## Left to the Builder

- Exact `Grant` entries emitted by `blood pkg lock` for transitive deps under `0.0.28`.
- Minimal local symbol renames if Blood `0.0.28`'s expanded `banned_knob_name` (`Ctx`/`Ctrl`/`Err`) or `unwired_export` flags any private/internal items (prefer keeping public `v0.1.0` API names intact unless `0.0.28` lint requires otherwise).
