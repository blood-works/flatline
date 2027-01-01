# Flatline

Blood state machine & durable workflow library (`v0.1.1`), **Blood `0.0.28`** (`workspace.blood`, `package.lock`, Clang 16+), **Bun `1.5+`** (zero Python/Node/npm).

- **Lint/configs:** `blood-lint.json` (`lexicon: true`, allow `lex_stutter_error`, `banned_knob_name`); `.opencode/opencode*.json*`, `.gemini/settings.json`, `GEMINI.md`, `.geminiignore`.
- **Ecosystem:** `std` (`json`, `sync`, `sys.Clock`, `tasks`, `sim`, `time`, `Log`, `cli`, `linear`, `service`/`layer`); `pkg/*` (`verify`, `schedule`, `bsqlite`, `pg`, `sql`, `crypto`, `tls`, `ratelimit`, `metrics`, `otel`, `http`, `tui`, `terminal`).

## Safety and repo invariants

- **No silent `UnknownOutcome` retry:** Crashed/lease-expired `InFlight` activities park in `UnknownOutcome`; require `reconcile_intent`.
- **Linear ticket:** Consume `DispatchTicket` (`linear`, sealed to `flatline.workflow`) via `complete_activity`, `fail_activity*`, `dead_letter_activity`, or `mark_unknown_outcome`.
- **Fencing/OCC:** Match `expected_revision` (commits) and `expected_attempt` (intents).
- **Pre-alpha:** Blood `0.0.28` is unaudited (`crypto.awslc`, `tls.awslc`, `std.crypto`, `pkg/tls`). **11/16** pkgs (`state`, `patterns`, `workflow`, `conformance`, `sqlite`, `runner`, `telemetry`, `bench`, `sim-core`, `sim-wasm`, `dev-cli`) link zero Blood crypto/TLS/HTTP/TUI (`dev-cli` calls external tools incl. `curl`). `store.pg` threads `needs { crypto.Crypto, tls.Tls }` FFI-free; `admin` uses `pkg/http` only; `cli`/`demo`/`sim` wire AWS-LC `{Sys, Live}` once at `main()` (plaintext tests: `tls.Disabled`). Put prod APIs/TLS behind proxies.
- Keep `.swarm/` and `.swarm-worktrees/` untracked; do not commit unless asked.

## Compiler-first development

Start from invariant + failing example; keep input-only predicates simple; model state branching with `flatline.state` before storage. Query Blood first (`flatline --json recommend "task"`; disposable app for install tests):

```sh
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --callers flatline.workflow.reconcile_intent
blood --frozen --json test --list --skip-tag pg flatline.workflow.reconcile_intent
```

Use JSON diagnostics, `test --failed`, VM traces, replay tokens; report refusals, exclusions, cached runs, gaps. See [docs/agents.md](docs/agents.md).

## Progressive area guides

| Area | Guide / note |
| --- | --- |
| `packages/` | [packages/AGENTS.md](packages/AGENTS.md) |
| `packages/stores/` | [packages/stores/AGENTS.md](packages/stores/AGENTS.md) |
| `packages/sim-core/`, `sim-wasm/` | [packages/sim-core/AGENTS.md](packages/sim-core/AGENTS.md) |
| `apps/sim/` | [apps/sim/AGENTS.md](apps/sim/AGENTS.md) |
| `apps/demo/` | [apps/demo/AGENTS.md](apps/demo/AGENTS.md) |
| `apps/web/` | [apps/web/AGENTS.md](apps/web/AGENTS.md) |
| `verify/` | [verify/AGENTS.md](verify/AGENTS.md) |
| `apps/cli/` | `flatline.cli` (`caps`: `[.Clock,.Env,.Fs,.Net,.Process,.Random,.Scheduler,.Stdio,.Tty]`; `test_caps`: minus `.Tty`): `@derive(cli.Command)`, `pkg/tui`, root AWS-LC; `apps/cli/cli_tests.blood` `@tag("pg")` (`crypto.awslc.{Sys, Live}` + `tls.Disabled`) |
| `apps/dev-cli/` | `flatline.dev`: separate prefix; disposable-app install tests |
| `apps/bench/` | `flatline.bench`: 8 `bench_*` + `profile_main` (`0B` live heap); no crypto/TLS/HTTP |
| Docs/scripts | [docs/README.md](docs/README.md), `scripts/`, `tools/agents/` |

## Skills

Resolve under `.agents/skills/`; verify `blood/.version` == `workspace.blood`:

- [`blood`](.agents/skills/blood/SKILL.md), [`blood-engineering`](.agents/skills/blood-engineering/SKILL.md), [`flatline-architecture`](.agents/skills/flatline-architecture/SKILL.md), [`flatline-patterns`](.agents/skills/flatline-patterns/SKILL.md), [`blood-state-machines`](.agents/skills/blood-state-machines/SKILL.md), [`flatline`](.agents/skills/flatline/SKILL.md), [`flatline-review`](.agents/skills/flatline-review/SKILL.md)
- Web/UI: [`vesseljs`](.agents/skills/vesseljs/SKILL.md), [`flatline-frontend-design`](.agents/skills/flatline-frontend-design/SKILL.md), [`design-taste-frontend`](.agents/skills/design-taste-frontend/SKILL.md), [`flatline-layout-qa`](.agents/skills/flatline-layout-qa/SKILL.md), [`.agents/README.md`](.agents/README.md)

## Workspace commands

Run `blood pkg fetch` first. Core/PG16: [packages/AGENTS.md](packages/AGENTS.md). Compat (`0.1.1`/`0.0.28`→`1.0.0`): [docs/direction.md](docs/direction.md). CI: [ci.yml](.github/workflows/ci.yml).

```sh
bun scripts/check-workspace.ts && bun scripts/check-roadmap.ts && bun scripts/check-p0-trace.ts
bun test ./scripts/ ./verify/ ./tools/agents/
blood --frozen check && blood --frozen lint && blood --frozen lint --dead
OUT_DIR="$(mktemp -d)" && blood --frozen build flatline.cli.main -o "$OUT_DIR/flatline" && "$OUT_DIR/flatline" --version && blood --frozen build flatline.example.demo.main -o "$OUT_DIR/flatline-demo" && "$OUT_DIR/flatline-demo" --version && "$OUT_DIR/flatline-demo" --help >/dev/null && blood --frozen build flatline.sim.main -o "$OUT_DIR/flatline-sim" && "$OUT_DIR/flatline-sim" --version && "$OUT_DIR/flatline-sim" --help >/dev/null && "$OUT_DIR/flatline-sim" run --profile combined --seeds 0:5 --store simfs --json >/dev/null && rm -rf "$OUT_DIR"
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:100
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --skip-tag vm_only --skip-tag pg
blood --frozen bench --samples 5 --warmup-ms 20 --min-ms 20
blood --frozen profile flatline.bench.profile_main --alloc --heap-live --no-checksum
PG="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable"
FLATLINE_PG_URL="$PG" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg
FLATLINE_PG_URL="$PG" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --guard=underflow --tag pg
```
