# Simulator (`flatline-sim`) Guide

Scope: `apps/sim/` (`flatline.sim`, `entry: "flatline.sim.main"`, `caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio, .Tty]`, `test_caps: [.Clock, .Env, .Fs, .Net, .Random, .Scheduler, .Stdio]`). Read [root AGENTS.md](../../AGENTS.md) and [packages/sim-core/AGENTS.md](../../packages/sim-core/AGENTS.md) first.

## Architecture and subcommands

- **CLI subcommands (`apps/sim/main.blood`, `apps/sim/cli/`):** `run`, `tui`, `statecharts`, `hub`, `worker`, `producer`, and `serve`.
- **Interactive cockpit (`apps/sim/tui/`):** Adaptive `80×24` / `120×36+` rounded `pkg/tui` + `pkg/terminal` layouts, 32-tick sparklines, live 8-account bank and 6-SKU conservation bars, 8-event chaos ring buffer, and `SimOp.CutState`-verified `d` power cut.
- **Storage & fault backends (`apps/sim/engine/`, `apps/sim/live/`):** Drives the 4 workflow families from `packages/sim-core/` across `Store.Memory`, `Store.Sqlite`, `std.sim.SimDisk`/`SimFs` power-cut SQLite (`SimOp.Cut`/`SimOp.CutCrash` periodic power cuts plus `SimFsFaults` `eio_at`/`read_eio_at`/`short_write_at` disk fault injection), and dual-pool `Store.Postgres` wrapped in `Store.Instrumented`, continuously checking the 6 simulation invariants.
- **Live HTTP boundary:** Changes to simulation frame JSON or live session endpoints in `apps/sim/live/http_routes.blood` and `apps/sim/live/http_server.blood` must stay aligned with `apps/web/src/engine/contracts.ts` and `apps/web/src/server/liveProxy.server.ts`. See [apps/web/AGENTS.md](../web/AGENTS.md) and [docs/portal-architecture.md](../../docs/portal-architecture.md).
- **Rail & ERP services (`apps/sim/rail/`, `apps/sim/erp/erp.blood`):** Railway multi-service order rail (`flatline.sim.rail.main`, `flatline.sim.pgauditor.main`) and single-process ERP stream (`flatline.sim.erp.main`); suites live under `apps/sim/tests/{sim,rail}/`.

## Pre-alpha crypto & transport caution

`flatline.sim` links `flatline.store.pg`, `pkg/http`, `pkg/tui`, `pkg/terminal`, `crypto.awslc`, and `tls.awslc`.

- Wire `crypto.awslc.{Sys, Live}` + `tls.awslc.{Sys, Live}` **once** at root `main()` (`apps/sim/main.blood`). Never wrap per-call helpers in `provide { tls.* }`.
- Plaintext tests provide fail-closed `tls.Disabled`. `apps/sim/tests/sim/sim_crash_soak_tests.blood` (`@tag("pg")`) exercises live PostgreSQL 16 dual-pool concurrent soak.
- Run `blood pkg fetch` before `--frozen` so pinned AWS-LC v5.19.0 + Argon2 static archives are cached.

## Verification commands

Run from the repository root:

```sh
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json
blood --frozen run flatline.sim.main -- tui --profile combined --seed 1 --store simfs
blood --frozen run flatline.sim.main -- statecharts --json
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg apps/sim
FLATLINE_PG_URL="postgres://postgres:postgres@127.0.0.1:5432/flatline_test?sslmode=disable" BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --tag pg apps/sim/tests/sim/sim_crash_soak_tests.blood
```

For portal proxy contract checks run `(cd apps/web && bun run test:proxy)` after modifying `apps/sim/live/http_routes.blood`.
