# Verification Harnesses Guide

Scope: `verify/` — executable Bun `1.5+` verification harnesses, fixtures, patches, trial kit, and saved evidence (zero Python). Read [root AGENTS.md](../AGENTS.md) and [docs/core-reliability.md](../docs/core-reliability.md) first.

## Folder layout

- `verify/cluster/`: Multi-worker failover, leader/activation drills, and baseline cluster harnesses (`cluster-harness.ts`, `cluster-baseline.ts`, `failover.ts`, `fl38.test.ts`, `r01.ts`, `r07-activation.ts`, `review-cluster.ts`).
- `verify/upgrades/`: Historical journal and definition-protocol upgrade checks (`definition-protocol.ts`, `test-journal-upgrade.ts`, `journal-writer-0.1.0.patch`).
- `verify/faults/`: Targeted fault-injection harnesses covering boundaries, collisions, commits, compensation, expiry, operations, races, retries, submissions, and transactions.
- `verify/trials/`: Application history, fault harness helpers, fixtures, and trial kit builder.
- `verify/rail/`: Rail auditor, PostgreSQL auditor, and recovery tests.
- `verify/operations/`: Journal health, restart pressure/contention, and review page harnesses.
- `verify/verdicts/`: Closed, fail-closed release scenario lists and verdict checkers (`fault-verdict.ts`, `history-verdict.ts`, `upgrade-verdict.ts`, `check-calibration.ts`, `check-restart.ts`, `qualification.test.ts`).
- `verify/evidence/`: Saved JSON/JSONL evidence artifacts (retain exact source commit and toolchain versions on historical measurements).
- Also at `verify/` root: `p0-assertions.tsv` (checked by `scripts/check-p0-trace.ts`), `trial-kit/`, `upgrade-probes/`, and `repros/`.

## Fail-closed verdict and P0–P3 rules

- **Never weaken closed scenario lists:** `verify/verdicts/fault-verdict.ts` (`REQUIRED`) and `scripts/check-core-verdict.ts` (`STORE_CASES`) enumerate required scenarios independently from test loops so a renamed, skipped, or dropped case fails loudly.
- **No silent skips or cached sign-offs:** A failed, timed-out, refused, empty, or incomplete run blocks its stage. Require `BLOOD_NO_VERDICT_CACHE=1` on Blood test runs that produce release evidence.
- **P0–P3 drill traceability:** Keep `verify/p0-assertions.tsv` aligned with `docs/p0-coverage.md`, `docs/p0-faults.md`, `docs/p0-operators.md`, and `docs/p0-versions.md` (and `docs/p1-coverage.md` / `docs/p2-coverage.md` for P1–P2 scope). Run `bun scripts/check-p0-trace.ts` and `bun scripts/check-roadmap.ts` after changing assertions or coverage tables.
- **Disposable databases only:** Storage, failover, and upgrade drills require disposable SQLite directories and PostgreSQL 16 databases (`FLATLINE_PG_URL`). Keep `.blood.in` templates compilable cleanly against pinned Blood `0.0.28`.
- **Keep historical evidence honest:** Record actual Flatline + Blood versions, commit SHA, selection, and results; do not rewrite historical evidence to match newer toolchains.

## Verification commands

Run from the repository root:

```sh
bun scripts/check-p0-trace.ts
bun scripts/check-roadmap.ts
bun test ./scripts/ ./verify/ ./tools/agents/
```
