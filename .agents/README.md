# Repository Agent Skills

All project skills live under `.agents/skills/` following the [Agent Skills](https://agentskills.io/) open standard (auto-discovered by OpenCode, Codex, and Gemini CLI).

## Installed skills

| Skill | Source | Pinned version | License | Purpose |
| --- | --- | --- | --- | --- |
| `blood` | Local Blood toolchain (`~/.blood/toolchains/v0.0.25/share/skill`) | `0.0.25` | See `LICENSE` | Official Blood syntax, `std.sig`/`pkg.sig`, ownership, diagnostics, CLI |
| `blood-engineering` | Repo-maintained companion skill (synthesizing MIT-licensed insights from `esshka/blood-skills`, `Alyhnte/blood-agent-skill`, and `k1lgor/blood-skill`, audited against `0.0.25` `std.sig`/`pkg.sig`) | `0.0.25` | MIT | `pkg/verify` & `pkg/schedule` exact APIs, `linear`/`service`/`layer` patterns, VM-vs-native concurrency, fuzzing/lint/perf tools, and PR review traps |

## Version authority

This repository targets **Blood 0.0.25** (`workspace.blood`). Always verify stdlib and first-party package signatures against the pinned local `0.0.25` toolchain via `blood map --sig`, `blood show`, and `blood guide`.
