import type { DocPage } from "../model.ts";
import { releaseGuidance, shell, test } from "../model.ts";
import { cliInstall } from "../start.ts";
import * as source from "../excerpts.ts";

export const agents: DocPage = {
  slug: "agents",
  title: "Develop with a coding agent",
  shortTitle: "Coding agents",
  summary:
    "A document service charges for each extraction. A worker sends a file, then disappears. Did the provider finish it? Your agent can identify which operation might be billed twice, find the guard that blocks a second request and test how the service recovers.",
  sections: [
    {
      id: "brief",
      heading: "The rule the agent has to protect",
      paragraphs: [
        "The worker sent the request. The provider may have acted. No receipt reached the store. Those three facts rule out a blind retry, even if the deadline is close.",
        "An agent can [search the catalogue](/statecharts/catalogue) by the failed action, follow a [system bundle](/docs#context) to the workflow and pin a [scenario brief](/docs/catalogue#handoff). Another agent can then challenge the same decision with a different failure.",
        "The same question comes up when [a parcel appears to be missing](/docs/catalogue). What record would settle who has it? The agent can implement that requirement. The business decides which source is authoritative.",
      ],
      table: { caption: "What a second agent can verify", columns: ["Question", "What the implementing agent records"], rows: [
        ["What could happen twice?", "The external effect, original key and workflow revision"],
        ["What decision prevents it?", "Source path, symbol, event, guard and resulting commands"],
        ["How would we catch a regression?", "A counterexample, exact command and non-zero executed count"],
        ["Where does the test stop?", "Fixture assumptions, missing provider evidence and the person authorised to decide"],
      ] },
    },
    {
      id: "inspect",
      heading: "How Blood helps the agent find the decision",
      diagram: { caption: "From a caller to a checked change", paths: [["Trace callers", "Reproduce failure", "Test the change", "Check effects"]] },
      examples: [{ label: "Read-only task for your coding agent", language: "text", code: `From the Flatline root, read AGENTS.md and both local Blood skills.
Trace reconcile_intent from its definition to the crash test.
Show which state blocks the second claim and what unlocks it.
Report paths, symbols, commands and the assertion that would fail.
Leave files unchanged. Use local fixtures only. Stop if the
toolchain differs from workspace.blood or a live service is needed.` }],
      paragraphs: [
        releaseGuidance,
        "Open a catalogue entry as JSON. Its `reference.compiler` field gives the qualified symbol, package and test capabilities, and Blood arguments for inspection, callers and a focused test. Run these in the matching checkout. The manifest lists capability ceilings. Check the function signature to see which services it needs.",
        "With Blood 0.0.28 installed and dependencies fetched, the agent can ask the toolchain for its own language guide, the function signature and its direct callers. The JSON output includes the source files and line numbers for each caller.",
      ],
      code: {
        label: "Inspect the language and this checkout",
        language: "sh",
        code: `blood --json guide ownership
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --callers flatline.workflow.reconcile_intent`,
      },
      callout: {
        tone: "info",
        title: "What Blood returns.",
        body: "The function takes the original request key and a ReconciliationOutcome. It needs a store and a clock. The caller list includes the workflow test that blocks a silent retry.",
      },
    },
    {
      id: "reproduce",
      guarantee: {
        given: "The original worker loses its ticket mid-flight and recovery processes the expired claim.",
        required: "Reject a new claim with IntentNotClaimable while the effect is UnknownOutcome. Resolve the original key explicitly.",
        forbidden: "An automatic retry or a fresh key to bypass reconciliation.",
        excludes: "Whether a real provider performed the operation.",
      },
      heading: "Why a second worker has to wait",
      examples: [source.claimed],
      paragraphs: [
        "The coding agent reproduces the interruption in `packages/workflow/tests/intent_recovery_tests.blood`. The same recovery rule applies to payments. Once the first worker’s lease expires, its replacement must still wait for the provider’s answer.",
      ],
      code: {
        label: "Run the focused recovery test",
        language: "sh",
        code: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm packages/workflow/tests/intent_recovery_tests.blood -k 'mid-flight crash recovers'`,
      },
      callout: {
        tone: "info",
        title: "The second claim is blocked.",
        body: "The test fixture deliberately drops a ticket to simulate a crash. The first worker disappears. After its lease expires, a second worker tries to claim the same activity and receives IntentNotClaimable. The test confirms that the original action succeeded and records the result without running the action again.",
      },
    },
    {
      id: "change",
      heading: "What if saving the receipt fails?",
      paragraphs: [
        "The worker received a result, but the store failed to save it. A proposed fix that repeats the extraction could bill the customer again. The agent needs a test that fails if the second worker can claim the same request.",
      ],
      examples: [
        { label: "A test-only change request", language: "text", code: `In packages/workflow/tests/intent_recovery_tests.blood inspect the receipt write fault test.
Check for an existing assertion before editing. If missing, extend
that test to try a second claim after recovery. Require
IntentNotClaimable with status UnknownOutcome for the same key.
Account for the linear ticket even on unexpected success.
Change no production code. Run both focused tests and show the diff.
Report executed case counts and any untested storage backends.` },
        test("Reproduce the receipt failure", "packages/workflow/tests/intent_recovery_tests.blood", "receipt write fault"),
        shell("Review the scope", "git diff -- packages/workflow/tests/intent_recovery_tests.blood"),
      ],
      callout: { tone: "info", title: "A check on the agent’s test.", body: "A reviewing agent can remove the guard in an isolated copy and check that the test catches a second claim. A filter that selects zero tests leaves the rule unverified." },
    },
    {
      id: "skills",
      heading: "Where the agent learns the project conventions",
      code: shell("Install the developer CLI", cliInstall),
      paragraphs: [
        "On macOS and Linux the installer uses curl, OpenSSL, tar and Python 3. Add `~/.local/bin` to PATH if needed. Run `flatline setup` to connect the free catalogue and Codex. Open `/hooks` to review the three user hooks, then start a new session. Read the [installation manifest](/flatline.json) for profiles and commands.",
        "Codex can surface guidance in new Blood sessions, delegated tasks and relevant prompts without changing AGENTS.md. The older checkout installer also supports `flatline init --profile guide` for explicitly requested project guidance. Planners can run `flatline --json recommend \"task\"` to compare approaches and inspect the example and failure test. Keep a simple predicate in Blood. Use flatline.state for in-memory event sequences, including repeated clicks, parsers and mode changes.",
        "For implementation preview `flatline --json init --profile state --dry-run`. Check package and capability changes, then apply without --dry-run. Select sqlite or pg for recovery across restarts. The installer checks the staged project and runs a decision test. Test your business rules separately.",
        "Use `blood --frozen --json test --list --skip-tag pg flatline.workflow.reconcile_intent` to find tests that reach reconciliation. Copy a complete test name from the result or use a file with `-k` for a shorter phrase. After a failure, run `blood --frozen --json test --failed` in the same workspace and inspect the assertion and rerun command.",
      ],
      bullets: [
        "blood-state-machines and flatline-architecture guide discovery. Use flatline-patterns to hand off decisions and flatline-review to check the implementation.",
        ".agents/skills/flatline/SKILL.md — Portable guide to decisions, command counts, retries and uncertain outcomes.",
        ".agents/skills/blood/SKILL.md — Official Blood 0.0.28 toolchain reference, references/, std.sig, and pkg.sig.",
        ".agents/skills/blood-engineering/SKILL.md — Verified Flatline playbook covering pkg/verify, pkg/schedule, linear + service/layer patterns, crypto/tls capability injection, std.sim determinism, and lint traps.",
        ".agents/skills/vesseljs/SKILL.md — Vessel React routes, rendering, production builds and integration checks.",
      ],
    },
    {
      id: "lint-rules",
      heading: "How agents check the wider impact",
      paragraphs: [
        "The agent records the revision, executed cases, failures and skips with its change. This selection excludes live PostgreSQL. Web checks depend on the WebAssembly build and portal dependencies. The [maintenance guide](https://github.com/blood-works/flatline/blob/main/docs/handbook.md) covers documentation drift.",
      ],
      code: {
        label: "Agent verification checklist",
        language: "sh",
        code: `blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
(cd apps/web && bun run check && bun run build && bun run test:wasm && bun run test:flows && bun run test:portal && bun run test:proxy)`,
      },
    },
    {
      id: "llms-txt",
      heading: "How another agent checks the same change",
      code: shell("Read one guide locally from the repository root", `bun -e '
  import { markdownFor } from "./apps/web/src/content/markdown.ts"
  console.log(markdownFor("/docs/agents"))
'`),
      paragraphs: [
        "In the [payment model](/lab/resilience.backoff?scenario=Unknown%20outcome), a change from `Investigating` to `Waiting` could let a timer authorise another attempt. A reviewing agent can deliberately introduce this defect in a private draft. If the checks stay green, the rule needs a better test.",
        "The agent can compare the [decision model](/api/lab/resilience.backoff) with a local draft using `bun apps/web/scripts/tools/lab.mjs resilience.backoff policy.blood Uncertain Wake`. Exit 0 means all pairs and named paths match, 1 indicates differences and 2 indicates verification could not finish. Separate native tests check commands and durable effects.",
        "The [agent index](/llms.txt) and [JSON guide index](/docs.json) identify relevant guarantees and examples. [Markdown](/markdown/docs/agents) carries the exact instructions. The [full handbook](/llms-full.txt) supports offline use.",
      ],
    },
  ],
};
