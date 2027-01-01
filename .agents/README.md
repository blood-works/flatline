# Flatline agent skills

Codex, OpenCode and Gemini CLI share the skills under `.agents/skills/`. The loading rules live in [AGENTS.md](../AGENTS.md).

For compiler upgrades, release planning and stability claims, follow the [shared release policy](../AGENTS.md#release-compatibility). Always identify the tested Flatline and Blood versions together.

| Codex display name | Repository skill | When to use it |
| --- | --- | --- |
| Flatline · Blood 0.0.28 | [`$blood`](skills/blood/SKILL.md) | Blood source, manifests, diagnostics, syntax and API signatures |
| Blood state machines | [`$blood-state-machines`](skills/blood-state-machines/SKILL.md) | In-memory branching, repeated events and guarded transitions |
| Flatline Architecture | [`$flatline-architecture`](skills/flatline-architecture/SKILL.md) | Discover stateful work and select the smallest design before coding |
| Flatline Patterns | [`$flatline-patterns`](skills/flatline-patterns/SKILL.md) | Choose examples and define orchestration boundaries |
| Flatline Review | [`$flatline-review`](skills/flatline-review/SKILL.md) | Challenge failure handling and test claims |
| Flatline for Blood | [`$flatline`](skills/flatline/SKILL.md) | Portable skill for downstream state machines, workflows and recovery |
| Flatline · Blood Engineering | [`$blood-engineering`](skills/blood-engineering/SKILL.md) | Alongside the toolchain skill for Flatline implementation, testing, verification, profiling and review |
| Taste · Frontend Design | [`$design-taste-frontend`](skills/design-taste-frontend/SKILL.md) | Default for interface design and critique, with layout studies, writing guidance and responsive review |
| Remove generic UI patterns | [`$frontend-design-deslop`](skills/frontend-design-deslop/SKILL.md) | Remove AI styling, empty copy and redundant controls |
| Visual composition | [`$ui-visual-composition`](skills/ui-visual-composition/SKILL.md) | Tighten spacing, layout, type and visual hierarchy |
| Design systems | [`$design-systems-frontend-architecture`](skills/design-systems-frontend-architecture/SKILL.md) | Keep tokens, breakpoints and common components consistent |
| Usability review | [`$ux-usability-foundations`](skills/ux-usability-foundations/SKILL.md) | Check task flow, feedback and recovery from errors |
| UX writing | [`$ux-writing-content-design`](skills/ux-writing-content-design/SKILL.md) | Improve labels, actions, instructions and status messages |
| Interaction patterns | [`$interaction-patterns-components`](skills/interaction-patterns-components/SKILL.md) | Refine control behaviour, states and user feedback |
| Navigation and structure | [`$information-architecture-navigation`](skills/information-architecture-navigation/SKILL.md) | Organise navigation, search results and page sections |
| Accessible interfaces | [`$accessibility-inclusive-design`](skills/accessibility-inclusive-design/SKILL.md) | Review focus, reflow, motion and accessible alternatives |
| Flatline · Layout QA | [`$flatline-layout-qa`](skills/flatline-layout-qa/SKILL.md) | Verify responsive spacing, alignment and live data states |
| Frontend Design | [`$frontend-design`](skills/frontend-design/SKILL.md) | Optional Anthropic reference for a second opinion when requested |
| Flatline · Frontend Design | [`$flatline-frontend-design`](skills/flatline-frontend-design/SKILL.md) | Apply the Flatline brand, explain operational failures, check technical claims and review responsive layouts |
| Flatline · VesselJS | [`$vesseljs`](skills/vesseljs/SKILL.md) | Build and review the React portal, prerendered docs, proxy and browser simulation |
| Flatline · Tripo 3D | [`$tripo-3d`](skills/tripo-3d/SKILL.md) | Plan, confirm costs and generate/convert `.glb` 3D assets via Tripo MCP for `apps/web/src/scene/` |

If Codex lists several skills named `blood`, select the one rooted in this checkout. The [workspace](../workspace.blood) pins Blood **0.0.28**. Check the [snapshot version](skills/blood/.version) and `blood --version` from the repository root. Look up APIs in `skills/blood/std.sig` and `skills/blood/pkg.sig` or use `blood map --sig`, `blood show --docs` and `blood guide`.

## Maintenance

- [Frontend Agent Skills](https://github.com/hueyexe/frontend-agent-skills/tree/2841c079dd8a9c634882227194dc42e25227710d) supplies the seven MIT-licensed guides from Visual composition through Accessible interfaces. Retain each skill’s references, licence and local Codex metadata. Load only the guide relevant to the problem.
- [Frontend Design Deslop](https://github.com/samber/cc-skills/tree/e5d716ee487337a59875121469094e8fa0e84fbe/skills/frontend-design-deslop) supplies the MIT-licensed design references. The repository maintains a focused entry point for an existing portal and local Codex metadata. Keep the reference files and attribution together when updating.
- Flatline Layout QA uses the existing Taste browser check on a local Vessel preview. It requires no additional portal dependency.

- [Taste Skill 2.6.0](https://github.com/Leonxlnx/taste-skill/releases/tag/v2.6.0) is the compact MIT-licensed release, `design-taste-frontend-2.6.0.zip` (SHA-256 `9b7262eb51a2d6c08e924ccf037743f3dc72870dd9405ddf4d73c56a29e67c02`). Verify the archive against the upstream checksum before extracting. Keep its scripts, subskills, fonts, licences and the local `agents/openai.yaml` together. Use Node 22+ for local studies. Keep generated studies outside the working tree. Run the browser tools only on trusted local previews with no live actions.

- [Frontend Design](https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills/frontend-design) is the upstream Anthropic skill at `719bc4d770751e89b8937629f83a2f87bcdef070`. Keep its [Apache 2.0 licence](skills/frontend-design/LICENSE.txt) and the local Codex metadata when updating it. Flatline-specific guidance lives separately in [Flatline Frontend Design](skills/flatline-frontend-design/SKILL.md).

- The official snapshot comes from `~/.blood/toolchains/v0.0.28/share/skill`. On upgrade, refresh the snapshot and signatures together, preserve the repository's `agents/openai.yaml` metadata and check both Blood skills against the new pin.
- The repository maintains the MIT-licensed engineering companion. It draws on `esshka/blood-skills`, `Alyhnte/blood-agent-skill` and `k1lgor/blood-skill`. Its references cover [verification and scheduling](skills/blood-engineering/references/verify-and-schedule.md) and [testing, linting and performance](skills/blood-engineering/references/testing-lint-perf.md).
- The repository maintains the VesselJS skill for [vessel-react](https://github.com/handotdev/vessel). When updating the npm pin, recheck the [build guide](../docs/vessel.md) against the installed package and [Vessel documentation](https://vesseljs.com/start).
- The repository vendors the MIT-licensed Tripo 3D skill (adapted from VAST's `tripo-3d` plugin skill) with Flatline's Three.js `.glb` asset conventions in [`skills/tripo-3d/`](skills/tripo-3d/SKILL.md). Antigravity uses the installed Tripo 3D plugin; in Codex, connect the same international MCP endpoint (`https://openapi-mcp.tripo3d.ai/mcp`) before running Tripo tools.
