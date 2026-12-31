# Flatline agent skills

Codex, OpenCode and Gemini CLI share the skills under `.agents/skills/`. The loading rules live in [AGENTS.md](../AGENTS.md).

| Codex display name | Repository skill | When to use it |
| --- | --- | --- |
| Flatline · Blood 0.0.28 | [`$blood`](skills/blood/SKILL.md) | Blood source, manifests, diagnostics, syntax and API signatures |
| Flatline · Blood Engineering | [`$blood-engineering`](skills/blood-engineering/SKILL.md) | Alongside the toolchain skill for Flatline implementation, testing, verification, profiling and review |
| Taste · Frontend Design | [`$design-taste-frontend`](skills/design-taste-frontend/SKILL.md) | Default for interface design and critique, with layout studies, writing guidance and responsive review |
| Frontend Design | [`$frontend-design`](skills/frontend-design/SKILL.md) | Optional Anthropic reference for a second opinion when requested |
| Flatline · Frontend Design | [`$flatline-frontend-design`](skills/flatline-frontend-design/SKILL.md) | Apply the Flatline brand, explain operational failures, check technical claims and review responsive layouts |
| Flatline · VesselJS | [`$vesseljs`](skills/vesseljs/SKILL.md) | Build and review the React portal, prerendered docs, proxy and browser simulation |
| Flatline · Tripo 3D | [`$tripo-3d`](skills/tripo-3d/SKILL.md) | Plan, confirm costs and generate/convert `.glb` 3D assets via Tripo MCP for `web/src/scene/` |

If Codex lists several skills named `blood`, select the one rooted in this checkout. The [workspace](../workspace.blood) pins Blood **0.0.28**. Check the [snapshot version](skills/blood/.version) and `blood --version` from the repository root. Look up APIs in `skills/blood/std.sig` and `skills/blood/pkg.sig` or use `blood map --sig`, `blood show --docs` and `blood guide`.

## Maintenance

- [Taste Skill 2.6.0](https://github.com/Leonxlnx/taste-skill/releases/tag/v2.6.0) is the compact MIT-licensed release, `design-taste-frontend-2.6.0.zip` (SHA-256 `9b7262eb51a2d6c08e924ccf037743f3dc72870dd9405ddf4d73c56a29e67c02`). Verify the archive against the upstream checksum before extracting. Keep its scripts, subskills, fonts, licences and the local `agents/openai.yaml` together. Use Node 22+ for local studies. Keep generated studies outside the working tree. Run the browser tools only on trusted local previews with no live actions.

- [Frontend Design](https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills/frontend-design) is the upstream Anthropic skill at `719bc4d770751e89b8937629f83a2f87bcdef070`. Keep its [Apache 2.0 licence](skills/frontend-design/LICENSE.txt) and the local Codex metadata when updating it. Flatline-specific guidance lives separately in [Flatline Frontend Design](skills/flatline-frontend-design/SKILL.md).

- The official snapshot comes from `~/.blood/toolchains/v0.0.28/share/skill`. On upgrade, refresh the snapshot and signatures together, preserve the repository's `agents/openai.yaml` metadata and check both Blood skills against the new pin.
- The repository maintains the MIT-licensed engineering companion. It draws on `esshka/blood-skills`, `Alyhnte/blood-agent-skill` and `k1lgor/blood-skill`. Its references cover [verification and scheduling](skills/blood-engineering/references/verify-and-schedule.md) and [testing, linting and performance](skills/blood-engineering/references/testing-lint-perf.md).
- The repository maintains the VesselJS skill for [vessel-react](https://github.com/handotdev/vessel). When updating the npm pin, recheck the [build guide](../docs/vessel.md) against the installed package and [Vessel documentation](https://vesseljs.com/start).
- The repository vendors the MIT-licensed Tripo 3D skill (adapted from VAST's `tripo-3d` plugin skill) with Flatline's Three.js `.glb` asset conventions in [`skills/tripo-3d/`](skills/tripo-3d/SKILL.md). Antigravity uses the installed Tripo 3D plugin; in Codex, connect the same international MCP endpoint (`https://openapi-mcp.tripo3d.ai/mcp`) before running Tripo tools.
