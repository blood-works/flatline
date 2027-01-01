# Flatline Documentation

Flatline `0.1.1` development workspace targeting **Blood `0.0.28`** (Clang 16+) and **Bun `1.5.0`** across the entire workspace, CI, and Vessel web portal (zero Python; no Node binary and no npm CLI; Bun 1.5 is the JS runtime).

This directory contains **100% pure Markdown documentation** (enforced by [`scripts/check-workspace.ts`](../scripts/check-workspace.ts)). Executable verification harnesses, test fixtures, patches, and saved machine evidence live in [`verify/`](../verify/), core repository validators live in [`scripts/`](../scripts/), and the agent kit lives in [`tools/agents/`](../tools/agents/).

## Start Here

| Document | Purpose |
| --- | --- |
| [Repository README](../README.md) | Overview, architecture diagram, quick demos, simulation/benchmark results, and the 16-package workspace table. |
| [Direction & Current State](direction.md) | Current codebase state, completed engine/store/runner/admin/CLI/telemetry hardening, Blood + Bun tooling posture, honest open gaps, and roadmap to Flatline `1.0.0` alongside Blood `1.0.0`. |
| [Developer Handbook](handbook.md) | Start from a failing business rule, reproduce a lost reply locally, step through browser replays, edit decision rules, and maintain handbook examples. |
| [Developing Flatline with Blood](agents.md) | Compiler-first agent workflow, CLI recommendations, Codex hook discovery, minimal package installation, and catalogue-to-compiler handoff. |
| [Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md) · [Changelog](../CHANGELOG.md) | Workspace rules, PR verification gates, pre-alpha crypto/TLS deployment boundaries, and version history. |

## Architecture, Catalogue & Portal

| Document | Purpose |
| --- | --- |
| [Blood `0.0.28` Ecosystem Notes](blood-ecosystem.md) | Standard library and first-party Blood packages reused by Flatline (`pkg/verify`, `pkg/schedule`, `pkg/bsqlite`, `pkg/pg`, `pkg/otel`, `pkg/metrics`, `pkg/http`, `pkg/tui`) and language constraints shaping the design. |
| [Statechart Catalogue](catalogue.md) | Browse, query, replay, and maintain the offline CLI and portal statechart catalogue (sync stacks, banking/interbank, TigerBeetle, FX/ERP, database operations, OFBiz, and lifecycle models). |
| [Free Catalogue Access](catalogue-access.md) | Passkey signup, CLI device grants, authenticated read-only MCP endpoint (`/mcp`), and local SMTP/WebAuthn test configuration. |
| [Portal Architecture](portal-architecture.md) | Request flow, feature boundaries, state ownership, zero-JS HTML loading policy, offline reading cache, and Vessel bundle budgets in [`apps/web/`](../apps/web/). |
| [Build the Vessel Portal](vessel.md) | Building `flatline_sim.wasm`, running `vessel-react@0.2.0-alpha.32` locally, the European order simulation, Railway service layout, independent PostgreSQL 18 auditor, and Docker packaging. |
| [Auditor Recovery Drill (2026-12-31)](auditor-recovery-2026-12-31.md) | Production SQLite-to-PostgreSQL 18 cutover and point-in-time recovery (PITR) drill checksums and read-only verification query. |
| [Developer CLI Guide](../apps/dev-cli/README.md) | `flatline.dev` CLI installation, Codex setup, signed release feed updates, and acceptance verification. |

## Core Reliability, Evidence & Tickets

| Document | Purpose |
| --- | --- |
| [Core Reliability Plan](core-reliability.md) | Master P0–P3 execution checklist, workstream acceptance criteria, local integration logs, behavioural compatibility requirements, and the 95-row upstream regression matrix (`C001–C095`). |
| [Workflow Engine Issues Register](workflow-engine-issues.md) | Machine-generated register of 100 upstream state-machine/workflow engine issues (60 open + 40 closed across Restate, Temporal, Camunda, Azure, Airflow, XState, Effect, Statig, SMLang, Apalis, Stateright). Generated from [`apps/web/src/content/workflowIssues.ts`](../apps/web/src/content/workflowIssues.ts) via `bun apps/web/scripts/build/build-docs.mjs`. |
| [Starting and Recovering a Workflow](p0-operators.md) | Atomic `start_workflow` identity rules, paginated review of `UnknownOutcome` and `DeadLetter` intents, `OperatorEvidence`, and `quarantine_workflow`. |
| [Journal Upgrades and Compatibility](p0-versions.md) | Schema version 2 upgrade boundary, 5-marker metadata enforcement, SQLite startup locking, historical order importer rules, definition versioning, and `RetryProfile` freezing. |
| [Core Fault Rehearsals](p0-faults.md) | Transaction-cut SQL fault matrix, verifier agreement, independent order catalogue, compensation authority, business operation identity, and snapshot ledger. |
| [P0 Coverage Index](p0-coverage.md) | Traceability map joining all 74 P0 cases (`C001–C070`, `C096`, `C098–C100`) and 12 upgrade fixtures (`U01–U12`) to named tests and [`verify/p0-assertions.tsv`](../verify/p0-assertions.tsv). |
| [P1 Worker & Store Evidence](p1-coverage.md) | Coverage of all 23 P1 operational cases (`C071–C092`, `C097`), 1/8/32-worker restart and latency comparisons, concurrent-load contention record, lifetime retention, and model bounds. |
| [P2 Local Reliability Qualification](p2-coverage.md) | 256-workflow calibration, deterministic SimFS replay, 42-state concurrent history model, stalled-queue detection, historical fork comparisons, and trial-kit rehearsals. |

### Ticket Register (`docs/core-tickets/`)

| Document | Scope |
| --- | --- |
| [Ticket Queue & Evidence Rules](core-tickets/README.md) | Index of all 43 tickets (`FL-01–FL-43`), traceability conventions, and handoff record format. |
| [Roadmap Progress & Sign-Off History](core-tickets/progress.md) | Machine-checked summary table (`bun scripts/check-roadmap.ts`), P2/P3 work log, restart follow-up, and chronological sign-off history. |
| [P0 Tickets (`FL-01–FL-22`)](core-tickets/p0.md) | Correctness, lease authority, signals, operator recovery, invariants, child membership, sagas, definitions, database protocol, and `U01–U12` upgrade fixtures (74 cases). |
| [P1 Tickets (`FL-23–FL-28`)](core-tickets/p1.md) | Worker progress, restart backlog, lifetime retention, cancelled submissions, store performance, and model verification (23 cases). |
| [P2 Tickets (`FL-29–FL-34`)](core-tickets/p2.md) | Capacity calibration, model scope, independent accounting, long-history divergence, and independent application trials. |
| [P3 Tickets (`FL-35–FL-40`)](core-tickets/p3.md) | Distributed runtime and PostgreSQL HA cluster rehearsals `R01–R07` and cluster cases `C093–C095` (3 cases). |
| [Release Tickets (`FL-41–FL-43`)](core-tickets/release.md) | Candidate checks, behavioural upgrade verdict, and 1.0 readiness decision. |
| [Application Trial Review](core-tickets/trial-review.md) | Combined history + provider ledger review procedure (`bun verify/trials/review-trials.ts`) for `FL-32` and `FL-34`. |
| [Named Child Ordering (`FL-13`)](core-tickets/child-order.md) | Counterexample and integrated regression for premature parent release from open or cancelled named children. |
| [Event Coverage & Invariants (`FL-10`/`FL-11`)](core-tickets/reproduction.md) | Counterexample and integrated regression for unmodelled inputs, runtime invariant enforcement, and unpaid payment bands. |
| [Upgrade Probes](core-tickets/upgrade-probes/README.md) · [Follow-Up Checks](core-tickets/upgrade-probes/follow-up.md) | Independent `0.1.0 -> 0.1.1` upgrade probe findings, receipt checks, migration cuts, and returning-worker controls (harnesses in [`verify/upgrade-probes/`](../verify/upgrade-probes/)). |
| P2 & P3 Work Logs (`docs/core-tickets/work/`) | Offline preparation and blocker logs for [FL-32](core-tickets/work/FL-32.md), [FL-33](core-tickets/work/FL-33.md), [FL-34](core-tickets/work/FL-34.md), [FL-35](core-tickets/work/FL-35.md), [FL-36](core-tickets/work/FL-36.md), [FL-37](core-tickets/work/FL-37.md), [FL-38](core-tickets/work/FL-38.md), [FL-39](core-tickets/work/FL-39.md), and [FL-40](core-tickets/work/FL-40.md). |

## Agent Evaluations

| Document | Purpose |
| --- | --- |
| [Fresh-Agent Repair Benchmark](agent-benchmark.md) | Paired Blood-only vs. Flatline-assisted repair benchmark (`bun tools/agents/benchmark.ts`), downstream consumer task (`bun tools/agents/consumer.ts`), and saved results in [`verify/evidence/agent-trials.json`](../verify/evidence/agent-trials.json). |
| [Discovery Trials with New Blood Packages](agent-discovery.md) | Codex user-hook discovery trials, opt-in live runner (`bun tools/agents/test_codex_discovery.test.ts`), and deterministic installer verification (`bun tools/agents/test_install.ts`). |

## Repository Layout Map

| Directory | Contents & Ownership |
| --- | --- |
| [`packages/`](../packages/) | 11 reusable Blood libraries (`state`, `workflow` with 34-op `Store`, `stores/conformance`, `stores/sqlite`, `stores/pg`, `runner`, `patterns`, `telemetry`, `admin`, `sim-core`, `sim-wasm`). |
| [`apps/`](../apps/) | 5 Blood executables (`cli`, `dev-cli`, `demo`, `bench`, `sim`) plus the Vessel/React web portal (`apps/web/`). |
| [`docs/`](./) | Pure Markdown documentation only — guides, architecture, reliability plans, coverage tables, and ticket logs. |
| [`scripts/`](../scripts/) | 6 Bun TypeScript core validators (`check-workspace.ts`, `check-roadmap.ts`, `check-roadmap.test.ts`, `check-p0-trace.ts`, `check-core-verdict.ts`, `check-core-verdict.test.ts`) plus 3 POSIX shell helpers (`dev-local.sh`, `install-blood-linux.sh`, `test-portal-image.sh`). |
| [`verify/`](../verify/) | All executable Bun verification harnesses, `.blood.in` fixture templates, patches, `p0-assertions.tsv`, the trial kit (`verify/trial-kit/`), and saved machine evidence (`verify/evidence/`). |
| [`tools/agents/`](../tools/agents/) | Bun TypeScript local installer, Codex hook handler, benchmark, and consumer harnesses. |
| [`.agents/`](../.agents/) | Shared agent skills and metadata for Codex, OpenCode, and Gemini CLI (see [`.agents/README.md`](../.agents/README.md)). |
