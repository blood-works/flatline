# Flatline

Native Blood state machine and durable workflow library (`v0.1.1`), targeting **Blood `0.0.28`** (`workspace.blood`, `package.lock`, Clang 16+) and **Bun `1.5+`** (zero Python, Node, or npm).

- **Lint & configs:** `blood-lint.json` (`lexicon: true`, allow `lex_stutter_error`, incl. `banned_knob_name`); `.opencode/opencode*.json*`, `.gemini/settings.json`, `GEMINI.md`, `.geminiignore`.
- **Ecosystem first:** Prefer `std` (`json`, `sync`, `sys.Clock`, `tasks`, `sim`, `time`, `Log`, `cli`, `linear`, `service`/`layer`) and `pkg/*` (`verify`, `schedule`, `bsqlite`, `pg`, `sql`, `crypto`, `tls`, `ratelimit`, `metrics`, `otel`, `http`, `tui`, `terminal`).

## Safety and repo invariants

- **Never silently retry `UnknownOutcome`:** Crashed/lease-expired `InFlight` activities park in `UnknownOutcome` and require explicit `reconcile_intent`.
- **Linear ticket:** `DispatchTicket` is `linear` and sealed to `flatline.workflow`; consume via `complete_activity`, `fail_activity*`, `dead_letter_activity`, or `mark_unknown_outcome`.
- **Fencing & OCC:** Match `expected_revision` on commits and `expected_attempt` on intent updates.
- **Pre-alpha caution:** Blood `0.0.28` is pre-alpha; `crypto.awslc`, `tls.awslc`, `std.crypto`, and `pkg/tls` are unaudited. **11 of 16** packages (`state`, `patterns`, `workflow`, `conformance`, `sqlite`, `runner`, `telemetry`, `bench`, `sim-core`, `sim-wasm`, `dev-cli`) link zero Blood crypto/TLS/HTTP/TUI (`dev-cli` invokes external tools incl. `curl`). The optional 5 (`store.pg`, `admin`, `cli`, `demo`, `sim`) wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` once at root `main()` (plaintext tests use `tls.Disabled`). Put production external APIs/TLS behind established proxies.
- Keep `.swarm/` and `.swarm-worktrees/` untracked; leave changes uncommitted unless asked.

## Compiler-first development

Start with the business invariant and a failing example. Keep input-only predicates simple; model state-dependent branching with `flatline.state` before adding storage. Query the pinned compiler before editing (`flatline --json recommend "task"` for guidance; test installers in disposable apps only):

```sh
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --callers flatline.workflow.reconcile_intent
blood --frozen --json test --list --skip-tag pg flatline.workflow.reconcile_intent
```

Replace the symbol above; use JSON diagnostics, `test --failed`, VM traces, and replay tokens. Report refusals, exclusions, cached results, and gaps. See [docs/agents.md](docs/agents.md).

## Progressive area guides

| Area | Guide / note |
| --- | --- |
| `packages/` (core libs) | [packages/AGENTS.md](packages/AGENTS.md) |
| `packages/stores/` | [packages/stores/AGENTS.md](packages/stores/AGENTS.md) |
| `packages/sim-core/`, `sim-wasm/` | [packages/sim-core/AGENTS.md](packages/sim-core/AGENTS.md) |
| `apps/sim/` (`flatline-sim`) | [apps/sim/AGENTS.md](apps/sim/AGENTS.md) |
| `apps/demo/` | [apps/demo/AGENTS.md](apps/demo/AGENTS.md) |
| `apps/web/` (VesselJS portal) | [apps/web/AGENTS.md](apps/web/AGENTS.md) |
| `verify/` (harnesses & verdicts) | [verify/AGENTS.md](verify/AGENTS.md) |
| `apps/cli/` (`flatline.cli`) | `@derive(cli.Command)` + `pkg/tui`; root AWS-LC; `@tag("pg")` tests |
| `apps/dev-cli/` (`flatline.dev`) | Separate prefix from operator CLI; test installer in disposable app |
| `apps/bench/` (`flatline.bench`) | 8 `bench_*` + `profile_main` (`0B` live heap); crypto/TLS/HTTP-free |
| Docs & scripts | [docs/README.md](docs/README.md) (pure Markdown), `scripts/`, `tools/agents/` |

## Skills

Resolve under `.agents/skills/` by path; check `.agents/skills/blood/.version` matches `workspace.blood`.

| Task | Skills |
| --- | --- |
| Blood code, manifests, errors | [`blood`](.agents/skills/blood/SKILL.md), [`blood-engineering`](.agents/skills/blood-engineering/SKILL.md) |
| Machines, workflows, review | [`flatline-architecture`](.agents/skills/flatline-architecture/SKILL.md), [`flatline-patterns`](.agents/skills/flatline-patterns/SKILL.md), [`blood-state-machines`](.agents/skills/blood-state-machines/SKILL.md), [`flatline`](.agents/skills/flatline/SKILL.md), [`flatline-review`](.agents/skills/flatline-review/SKILL.md) |
| Web portal & WASM | [`vesseljs`](.agents/skills/vesseljs/SKILL.md) (+ Blood skills if spanning sim) |
| UI design, QA, UX | [`flatline-frontend-design`](.agents/skills/flatline-frontend-design/SKILL.md), [`design-taste-frontend`](.agents/skills/design-taste-frontend/SKILL.md), [`flatline-layout-qa`](.agents/skills/flatline-layout-qa/SKILL.md), [`.agents/README.md`](.agents/README.md) |

## Workspace commands

Run `blood pkg fetch` once before `--frozen`. Staged core/PG16 tests: [packages/AGENTS.md](packages/AGENTS.md). Release compatibility (`0.1.1`/`0.0.28`, target `1.0.0` together): [docs/direction.md](docs/direction.md). Full CI builds: [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

```sh
bun scripts/check-workspace.ts && bun scripts/check-roadmap.ts && bun scripts/check-p0-trace.ts
bun test ./scripts/ ./verify/ ./tools/agents/
blood --frozen check && blood --frozen lint && blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
```
