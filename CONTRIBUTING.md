# Contributing to Flatline

Flatline 0.1.1 targets Blood 0.0.28. Install that compiler, Clang 16+ and
Bun 1.5+. Run the following from the checkout root.

```sh
bun scripts/check-workspace.ts
blood --version
blood pkg fetch
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/state/state_tests.blood
```

## Where changes belong

| Location | Purpose |
| --- | --- |
| [packages](packages/) | Reusable Blood libraries (11 libraries). Store adapters and their shared conformance tests live in [packages/stores](packages/stores/). |
| [apps](apps/) | Operator and developer CLIs, demo and catalogue fixtures, benchmarks, simulation services (5 Blood apps) and the [Vessel portal](apps/web/). |
| [tools/agents](tools/agents/) | Bun TypeScript local kit installer, Codex hooks, benchmark and consumer fixtures. Use a disposable application for installation tests. |
| [scripts](scripts/) | Core Bun TypeScript validators (`check-workspace.ts`, `check-roadmap.ts`, `check-p0-trace.ts`, `check-core-verdict.ts`) and POSIX shell helpers. App-specific scripts live beside their app. |
| [verify](verify/) | Executable Bun TypeScript fault, upgrade, operations, rail, trial-kit and cluster verification harnesses, fixture templates, patches, `p0-assertions.tsv` and saved machine evidence. |
| [docs](docs/) | Pure Markdown documentation only — [index](docs/README.md), [direction](docs/direction.md), guides, reliability plans, coverage tables and ticket logs. |

Add each Blood member to [workspace.blood](workspace.blood). Keep library
dependencies within `packages/` or the external dependencies declared in
the manifest. Declare the smallest capability set the package needs. Keep
tests beside the code in `*_tests.blood` files. The portal owns its
`package.json` and `bun.lock`. Use the repository root as the Docker build context.

## Before opening a pull request

Start with a failing example. For workflow changes, check the stored state
and the emitted commands after a duplicate, a crash or a stale completion.
An uncertain external write must wait for explicit reconciliation.

```sh
bun scripts/check-workspace.ts
bun scripts/check-roadmap.ts
bun scripts/check-p0-trace.ts
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_NO_VERDICT_CACHE=1 BLOOD_TEST_VM=1 blood --frozen test --skip-tag pg
```

For portal or catalogue work, follow the [Vessel build](docs/vessel.md)
and [catalogue guide](docs/catalogue.md). Run `bun install --frozen-lockfile`
in `apps/web/` first. Regenerate changed fixtures and the offline CLI catalogue with
`bun --cwd apps/web run catalogue:generate`, then refresh the public API
with `bun --cwd apps/web run docs:generate`. Review the generated files
and include them with their source changes.

[CI](.github/workflows/ci.yml) also covers release guards, live disposable
databases, packaged images and recovery. Use isolated databases and synthetic
data for local drills. Include test commands, exclusions and any compatibility
impact in the pull request. Follow the [security policy](SECURITY.md) for
sensitive reports.

Contributions use the project's [MIT](LICENSE-MIT) or
[Apache 2.0](LICENSE-APACHE) licensing terms.
