# Release implementation tickets

[Queue and evidence rules](README.md) · [Core plan](../core-reliability.md) · [Upstream context](../workflow-engine-issues.md)

Apply these checks on every candidate. Preserve partial results and state what is excluded.

## FL-41

**Candidate checks** · Release · Release

On each candidate, verify toolchain compatibility, frozen checks, lint, native and VM tests, guarded builds, fault tests, simulation, both databases, upgrades, WASM and the portal. Stop on incomplete or contradictory evidence.

[Plan and constraints](../core-reliability.md#every-release)

**Start in** [workflows/ci.yml](../../.github/workflows/ci.yml), [scripts/check-workspace.ts](../../scripts/check-workspace.ts), [scripts/check-core-verdict.ts](../../scripts/check-core-verdict.ts).

**Reproduce.** Freeze the candidate and execute the documented release selections. Include native, VM, guards, both stores, fault, migration, simulation, WASM and portal results.

**Required result.** Match source hashes and compiler versions across reports. Reject omissions, cached required results or contradictions. A development selection cannot stand in for release evidence.

## FL-42

**Upgrade verdict** · Release · Release and reviewer

Compare historical and candidate behaviour on both databases for each supported upgrade. Require an explicit migration and reviewed expectations for every intended difference.

[Plan and constraints](../core-reliability.md#behavioural-compatibility-on-every-release)

**Start in** [verify/upgrades/test-journal-upgrade.ts](../../verify/upgrades/test-journal-upgrade.ts), [scripts/check-core-verdict.ts](../../scripts/check-core-verdict.ts).

**Reproduce.** Compare the preceding and all supported historical writers against the candidate. Change a command in a copy of the reference trace as a negative control.

**Required result.** Require a named result for every supported pair and interruption point on each durable backend. Review intentional differences with their migration and rollback limits.

## FL-43

**Readiness decision** · Release · Release and independent reviewer

Require documented API and upgrade readiness, independent trials and stable Blood before considering 1.0. Tagging, publication and deployment require separate approval.

[Plan and constraints](../core-reliability.md#every-release)

**Start in** [README.md](../../README.md), [CHANGELOG.md](../../CHANGELOG.md), [workspace.blood](../../workspace.blood).

**Reproduce.** Review public APIs, compatibility guarantees, recovery instructions, known exclusions and independent trials against the proposed release description.

**Required result.** Document outstanding risks and the exact Flatline and Blood pair. Require a stable compiler and Flatline’s own evidence before 1.0. No publication or deployment follows automatically.
