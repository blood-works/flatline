import { highlight } from "./highlight.ts";
import { linksFor, caseStudy } from "../catalogue/brief.ts";
import { catalogue } from "./catalogue.ts";
import type { DocPage } from "./model.ts";
import { releaseGuidance, shell, test, version } from "./model.ts";
import { start, cliInstall } from "./start.ts";
import { payment, machines, durable, routing } from "./guides.ts";
import { packages, packageIndex, tools, verification, storage, cookbook } from "./handbook.ts";
import { portal, markdownPath } from "./portal.ts";
import { operations } from "./operations.ts";
import { workflowIssues } from "./workflowIssues.ts";
import * as source from "./excerpts.ts";

const actionCodes = "0 crash a worker, 1 cut power, 2 duplicate a webhook, 3 toggle a queue, 4 start a workflow";

export const DOC_PAGES: readonly DocPage[] = [
  {
    slug: "quickstart",
    title: "One checkout, two requests",
    shortTitle: "Bun and Blood",
    summary:
      "A customer taps Buy, the page stalls and they tap again. The checkout can send the order twice. The business still owes them one order. Here’s how an agent connects a Bun application to Flatline to make that happen.",
    sections: [
      {
        id: "bun",
        heading: "The checkout remembers the order number",
        paragraphs: [
          "Before the first request, the application gives this purchase a stable order ID. Both taps carry it. A new ID on every tap would make two requests look like two purchases.",
          "Bun can host the TypeScript checkout. In this example it sends JSON to the [Blood order service](/docs/payment-recovery#demo). Flatline uses the ID to find the existing workflow when the same order arrives again. The agent can test both sides of that HTTP boundary independently.",
        ],
        diagram: { caption: "One identity across the application", paths: [["Bun client", "POST /orders", "Blood handler", "Flatline workflow"]] },
        guarantee: {
          given: "A fresh synthetic order service and two sequential submissions of the same bun-42 payload.",
          required: "Both responses identify order:bun-42. The deduplicated flags are false then true.",
          forbidden: "A second workflow ID or a second response claiming a new order.",
          excludes: "Concurrent submissions, reuse with a different payload, real payments and persistence across restarts.",
        },
        code: { language: "js", label: "Bun · Two submissions of the same synthetic order", code: `const order = { order_id: "bun-42", customer_id: "local", amount_cents: 1250 };

async function submit() {
  const response = await fetch("http://127.0.0.1:8080/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(order),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Order request failed " + response.status);
  return response.json();
}

const first = await submit();
const repeat = await submit();
if (first.workflow_id !== "order:bun-42" || repeat.workflow_id !== first.workflow_id ||
    first.deduplicated !== false || repeat.deduplicated !== true) {
  throw new Error("Expected one order and one duplicate");
}
console.log(JSON.stringify([first, repeat]));` },
        callout: { tone: "info", title: "Where the guarantee ends.", body: "The demo uses one local store. A production application needs a trusted customer identity, an order key scoped to that customer and a policy for conflicting amounts. A real timeout leaves the outcome unresolved." },
      },
      {
        id: "deduplicate",
        heading: "What the customer sees",
        paragraphs: [
          "The second tap takes the customer back to the same order. In a separate [local example](/docs/payment-recovery#demo), the agent checks that both responses identify `order:agent-42`. The second response can show a later stage because work continued between taps.",
        ],
        diagram: { caption: "Two identical submissions", paths: [
          ["First request", "Create workflow", "order:agent-42"],
          ["Same order ID", "Return existing ID", "order:agent-42"],
        ] },
        examples: [
          shell("Send two identical local requests", `for n in 1 2; do
  curl -fsS http://127.0.0.1:8080/orders \\
    -H 'Content-Type: application/json' \\
    -d '{"order_id":"agent-42","customer_id":"local","amount_cents":1250}'
  echo
done`),
          shell("Inspect the resulting workflow", "curl -fsS http://127.0.0.1:8080/admin/v1/workflows/order%3Aagent-42"),
        ],
        callout: { tone: "info", title: "What did the test establish?", body: "A repeated submission returns the same workflow. A bank can still process a charge and lose the reply. [Payment recovery](/docs/payment-recovery#unknown) covers that separate risk." },
      },
      {
        id: "prerequisites",
        heading: "What the agent needs in its workspace",
        paragraphs: [
          "The [Blood 0.0.28 compiler](https://github.com/anomalyco/blood/releases/tag/v0.0.28), Clang 16 or newer and the locked packages let a coding agent reproduce the decision locally. Bun 1.5+ runs the HTTP client, repo verification scripts, and the Vessel React web portal.",
        ],
        bullets: [
          "A wasm32-capable Clang and wasm-ld for WebAssembly.",
          "Bun 1.5+ for the Vessel React web portal, catalogue scripts, and ABI smoke tests.",
          "Optional PostgreSQL 16 for multi-worker concurrency and @tag(\"pg\") verification.",
        ],
        code: {
          label: "Check the toolchain and first decision",
          language: "sh",
          code: `git clone https://github.com/blood-works/flatline.git
cd flatline
blood --version
clang --version
blood pkg fetch
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/state/state_tests.blood -k 'prevents duplicate start'`,
        },
      },
      {
        id: "build-wasm",
        heading: "How the agent reproduces a failure",
        paragraphs: [
          "The browser and native simulators share `flatline.sim.core`. The agent can replay a failure with synthetic inputs while the [Academy lesson](/academy/worker-crash) illustrates what happens to the order.",
        ],
        code: {
          label: "Compile flatline_sim.wasm and run ABI smoke suite",
          language: "sh",
          code: `bash apps/web/scripts/build-wasm.sh
bun apps/web/scripts/test-wasm-abi.mjs`,
        },
      },
      {
        id: "live-cluster",
        heading: "Two workers, one queue",
        paragraphs: [
          "Start two workers and a local producer against a disposable SQLite service. Have the agent [read a frame and inspect parked work](/docs/api-reference#http-proxy) to see which worker owns each activity. This setup discards its records at shutdown.",
        ],
        code: {
          label: "Run the SQLite cluster and the Vessel site",
          language: "sh",
          code: `# Terminal 1 runs the SQLite cluster
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081

# Terminal 2 connects the site to the cluster
cd apps/web
bun install --frozen-lockfile
bun run build
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" bun run start -- --host 127.0.0.1 --port 3000`,
        },
        callout: {
          tone: "warn",
          title: "Local simulation only.",
          body: "Blood 0.0.28 is pre-alpha. Its cryptography and TLS bindings remain unaudited. Use an established proxy for production TLS termination.",
        },
      },
    ],
  },
  {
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
          "The coding agent reproduces the interruption in `packages/workflow/workflow_tests.blood`. The same recovery rule applies to payments. Once the first worker’s lease expires, its replacement must still wait for the provider’s answer.",
        ],
        code: {
          label: "Run the focused recovery test",
          language: "sh",
          code: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm packages/workflow/workflow_tests.blood -k 'mid-flight crash recovers'`,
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
          { label: "A test-only change request", language: "text", code: `In packages/workflow/workflow_tests.blood inspect the receipt write fault test.
Check for an existing assertion before editing. If missing, extend
that test to try a second claim after recovery. Require
IntentNotClaimable with status UnknownOutcome for the same key.
Account for the linear ticket even on unexpected success.
Change no production code. Run both focused tests and show the diff.
Report executed case counts and any untested storage backends.` },
          test("Reproduce the receipt failure", "packages/workflow/workflow_tests.blood", "receipt write fault"),
          shell("Review the scope", "git diff -- packages/workflow/workflow_tests.blood"),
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
          "The agent can compare the [decision model](/api/lab/resilience.backoff) with a local draft using `bun apps/web/scripts/lab.mjs resilience.backoff policy.blood Uncertain Wake`. Exit 0 means all pairs and named paths match, 1 indicates differences and 2 indicates verification could not finish. Separate native tests check commands and durable effects.",
          "The [agent index](/llms.txt) and [JSON guide index](/docs.json) identify relevant guarantees and examples. [Markdown](/markdown/docs/agents) carries the exact instructions. The [full handbook](/llms-full.txt) supports offline use.",
        ],
      },
    ],
  },
  catalogue,
  tools,
  machines,
  durable,
  payment,
  routing,
  storage,
  verification,
  workflowIssues,
  operations,
  cookbook,
  {
    slug: "architecture",
    title: "How Flatline works",
    shortTitle: "Architecture",
    summary:
      "An order moves from a click to a stock reservation. The machine decides what to request. The store commits that decision with the intent. A worker can now fail halfway through the call and leave the next worker enough information to stop safely.",
    sections: [
      {
        id: "safety-invariants",
        heading: "How workers recover interrupted work",
        diagram: { caption: "Who owns each decision?", paths: [["Machine decides", "Store commits", "Worker executes", "Store records"]] },
        code: source.reserve,
        paragraphs: [
          "Use the in-memory store for tests and simulations. Choose SQLite or PostgreSQL when a replacement worker needs to recover the previous worker’s decisions after a restart.",
        ],
        table: {
          caption: "Three rules for handling a change of worker",
          columns: ["Rule", "How Flatline applies it", "Why it matters"],
          rows: [
            [
              "Verify an uncertain outcome",
              "When an InFlight lease expires, recovery records UnknownOutcome. Use reconcile_intent(key, expected_attempt, outcome, evidence) to record the verified result for the attempt you reviewed.",
              "A missing reply does not establish that a payment failed. Record the operator and evidence reference. A second charge needs evidence that the first never ran and cannot arrive late.",
            ],
            [
              "Account for each ticket",
              "Blood’s linear DispatchTicket must be consumed once, through complete_activity, a fail_activity variant or mark_unknown_outcome.",
              "The compiler can catch a worker that would return without handling its ticket. A process crash still requires recovery.",
            ],
            [
              "Reject stale updates",
              "Flatline compares expected_revision on workflow commits and expected_attempt on activity updates.",
              "A worker that comes back late cannot overwrite a newer decision.",
            ],
          ],
        },
      },
      {
        id: "layers",
        heading: "Choose the packages you need",
        code: shell("Inspect native APIs in the installed workspace", `blood --frozen --json show --sig flatline.workflow.apply_event
blood --frozen --json show --sig flatline.workflow.claim_next_activity
blood --frozen --json show --sig flatline.workflow.complete_activity`),
        paragraphs: [
          "Start with flatline.state to test your business rules without a database or network access. Add flatline.workflow and a store to save decisions. Use flatline.runner when you need workers to share queues.",
        ],
        table: {
          caption: "Key packages in the Flatline workspace",
          columns: ["Package", "Capabilities", "Responsibility"],
          rows: [
            ["flatline.state", "[]", "Deterministic Machine contract, pkg/verify Model bridge, @derive(verify.Statechart)"],
            ["flatline.patterns", "[]", "LIFO SagaTracker, ConfidencePolicy routing, converging BatchTracker"],
            ["flatline.workflow", "[.Clock]", "30-op Store service, DispatchTicket, injective intent/signal/timer keys, Store.Memory"],
            ["flatline.store.sqlite", "[.Fs, .Clock, .Random, .Stdio]", "WAL + synchronous=FULL single-node durable Store on pkg/bsqlite"],
            ["flatline.store.pg", "[.Clock, .Fs, .Net, .Random]", "FOR UPDATE SKIP LOCKED multi-worker Store threading crypto/tls capabilities"],
            ["flatline.runner", "[.Clock, .Scheduler]", "Bounded multi-queue worker runtime with heartbeating, rate limiting, and drain"],
            ["flatline.sim.core", "[.Clock, .Scheduler]", "Shared deterministic simulation core driving both flatline.sim and flatline.sim.wasm"],
            ["flatline.admin", "[.Clock, .Fs, .Net, .Process, .Random, .Scheduler]", "Embeddable @derive(http.Api) HTTP/JSON admin service mounted at /admin"],
          ],
        },
      },
      {
        id: "web-boundary",
        heading: "Vessel portal and live cluster proxy",
        diagram: { caption: "Where the simulation data comes from", paths: [
          ["Seeded statechart", "WASM bridge", "Memory store"],
          ["Live simulations", "/api/reliability", "European order flow"],
          ["Local API client", "/api/live", "Simulation hub"],
        ] },
        code: shell("Check the HTML delivery budget after building", `cd apps/web
bun run --silent explain -- /docs --json
bun run --silent explain -- /docs/api-reference --json`),
        paragraphs: [
          "The [statecharts](/statecharts) run local examples. The browser loads WebAssembly when a seeded example approaches the viewport. [Live simulations](/reliability) shows measured order traffic from the separate ERP simulation. The developer guides render as HTML and CSS.",
          "Browser requests to /api/live/* pass through apps/web/src/server/liveProxy.server.ts, which enforces strict GET/POST route allowlists, path-traversal rejection, 64 KiB body caps, a 20 writes/min per-IP sliding-window limiter, 5-second upstream abort timeouts, and automatic queue resume timers after public pause calls.",
        ],
        callout: {
          tone: "ok",
          title: "Zero-JS docs delivery",
          body: "vessel.config.json enforces maxInitialJsBytes: 0 on /docs and /docs/[...slug]. Neither app/layout.tsx nor DocsShell imports client hooks, keeping reference pages pure HTML + CSS.",
        },
      },
    ],
  },
  {
    slug: "workflows",
    title: "Workflows in the simulator",
    shortTitle: "Simulation",
    summary:
      "Transfers, orders, document reviews and batch jobs compete for workers. The simulator tracks money, stock and unfinished work as workers fail and recover.",
    sections: [
      {
        id: "families",
        heading: "Four workflows share one system",
        code: shell("Print the native statecharts as JSON", "blood --frozen run flatline.sim.main -- statecharts --json"),
        paragraphs: [
          "The simulated world starts with 800,000 units across eight bank accounts and 40 items in each of six product lines. Transfers move money between accounts. Orders reserve stock and release it if a later step fails.",
        ],
        table: {
          caption: "Queues and recovery rules for each workflow",
          columns: ["Workflow type", "Queue", "How it works", "What to check"],
          rows: [
            [
              "sim.payment.saga",
              "sim.payments",
              "Double-entry transfer saga + clearing webhook / SLA timer",
              "Money conservation (available + pending_clearing = 800,000)",
            ],
            [
              "sim.order.fulfillment",
              "sim.orders",
              "Inventory reserve -> card auth -> ship with LIFO compensation",
              "SKU conservation (available + reserved + shipped = 240)",
            ],
            [
              "sim.doc.pipeline",
              "sim.docs",
              "Confidence-routed OCR + human review webhook / SLA timeout",
              "Escalated/rejected paths never corrupt indexed document counts",
            ],
            [
              "sim.batch.etl",
              "sim.batch.parent / sim.batch.child",
              "Fan-out/fan-in BatchBarrier converging child outcomes",
              "Parent transitions once after all expected child intents report",
            ],
          ],
        },
      },
      {
        id: "oracles",
        guarantee: {
          given: "The combined SimFs simulation for seeds 0 through 4.",
          required: "seeds_run = 5, all_drained = true, disk_crashes_survived > 0, total_double_executions = 0 and total_violations = 0. Retain the seed and replay_command on failure.",
          forbidden: "A duplicate external effect or an invariant violation in these simulations.",
          excludes: "Production uptime, real disk failure rates, load capacity and recovery deadlines.",
        },
        heading: "What the simulator checks",
        diagram: { caption: "One simulated disk interruption", paths: [["SQLite write", "Simulated cut", "Reopen image", "Check invariants"]] },
        code: shell("Run five seeds on simulated storage", `blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json`),
        callout: { tone: "info", title: "How an agent interprets the simulation.", body: "The agent checks that every workload finishes, at least one simulated power cut occurs and no external effect happens twice. The [recorded results](/evidence/storage.txt) describe that workload only." },
        paragraphs: [
          "After each step or injected fault, the simulator checks for unexpected changes in the accounts, inventory and workflow records. At the end of a batch run, it also checks for unfinished work.",
        ],
        bullets: [
          "no_double_execution: ExternalWorld records idempotency keys and increments double_executions on any duplicate non-idempotent side effect (must stay 0).",
          "money_conserved: Sum across all 8 accounts plus clearing escrow remains exactly 800,000.",
          "inventory_conserved: Sum of available + reserved + shipped across all 6 SKUs remains exactly 240.",
          "unknown_outcome_soundness: Crashed in-flight activities enter UnknownOutcome and never silently retry.",
          "store_invariants: Monotonic attempt fencing and matching expected_revision across all envelopes.",
          "liveness_drained: In headless batch runs (flatline-sim run), all workflows converge to terminal states once fault storms subside.",
        ],
      },
      {
        id: "scenarios",
        heading: "Simulation scenarios",
        examples: [test("Check compensation, settlement and timers", "packages/patterns/e2e_financial_saga_tests.blood"),
          test("Run the simulator’s invariant tests", "packages/sim-core/sim_oracle_tests.blood")],
        paragraphs: [
          "Run a [private WebAssembly session](/docs/api-reference#session) or pass the scenario’s numeric ID to sim_create. The presets use the same settings as flatline.sim.core.Config.for_scenario(scenario, seed).",
        ],
        bullets: [
          "Normal load (ID 0) runs steady traffic with no injected crashes and a 5% chance of duplicate webhooks.",
          "Lost replies (ID 1) sets an 18% chance of a worker crash after an external action. Flatline holds uncertain results in UnknownOutcome until a check resolves them.",
          "Mixed faults (ID 2) combines queue pauses with a 25% chance of duplicate submissions or webhooks and a 20% chance of transient failure.",
          "Power failure (ID 3) interrupts active workers every 20 ticks to simulate a power cut.",
          "Sandbox (ID 4) has no background traffic. Start individual workflows and introduce faults one step at a time.",
        ],
      },
    ],
  },
  {
    slug: "api-reference",
    title: "Native, WASM and HTTP APIs",
    shortTitle: "API reference",
    summary:
      "Choose the interface for your task. Use Blood to change a workflow, WebAssembly to simulate failures locally or the HTTP proxy to inspect a connected simulation hub.",
    sections: [
      packageIndex,
      {
        id: "native",
        heading: "Look up a native operation",
        paragraphs: [
          "The Blood library runs inside your application. Read the exact signatures, required services and failure types from the locked workspace. The [durable workflow examples](/docs/durable-workflows) show calls in context.",
        ],
        table: { caption: "Common operations in packages/workflow/engine.blood", columns: ["Task", "Function", "Check"],
          rows: [
            ["Create", "init_workflow_deduped", "Created or Deduplicated with the existing ID"],
            ["Read", "load_state", "Revision and decoded state for the requested schema"],
            ["Transition", "apply_event", "Decision, revision and scheduled_keys"],
            ["Claim", "claim_next_activity", "Optional linear ticket for a due activity"],
            ["Renew", "heartbeat_activity", "Current owner, attempt and new expiry"],
            ["Settle", "complete_activity, fail_activity, dead_letter_activity, mark_unknown_outcome", "Consume the ticket on every path"],
            ["Recover", "recover_expired_intents", "Expired InFlight work becomes UnknownOutcome"],
            ["Reconcile", "reconcile_intent", "Verified external evidence for this key and attempt"],
            ["Replay", "replay_dead_letter", "DeadLetter only, with the reviewed attempt, actor and evidence reference"],
            ["Coordinate", "send_signal, schedule_timer, complete_child_workflow", "Signal identity, timer deadline or child outcome"],
          ] },
        code: shell("Inspect the recovery boundary", `blood --frozen --json show --sig flatline.workflow.recover_expired_intents
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --sig flatline.workflow.replay_dead_letter`),
      },
      {
        id: "session",
        heading: "Step a private simulation",
        paragraphs: [
          "An agent with Bun 1.5+ can exercise the [local WASM build](/docs/quickstart#build-wasm) without a server. The expected first frame has a cursor and no background missions.",
        ],
        diagram: { caption: "Session and buffer ownership", paths: [["Create handle", "Step and copy", "Destroy session", "Dispose bridge"]] },
        code: shell("Run one tick without a server", `bun - <<'JS'
import { readFile } from "node:fs/promises"
import { loadWasmBridge } from "./apps/web/src/engine/wasmBridge.ts"
const bridge = await loadWasmBridge({
  loadBytes: () => readFile("apps/web/public/flatline_sim.wasm")
})
let handle = 0n
try {
  handle = bridge.createSession("Sandbox", 1)
  const frame = bridge.step(handle, 1)
  console.log(frame.scenario, frame.cursor_seq, frame.missions.length)
} finally {
  bridge.destroySession(handle)
  bridge.dispose()
}
JS`),
      },
      {
        id: "wasm-abi",
        heading: "Freestanding WASM ABI (flatline_sim.wasm)",
        paragraphs: [
          "ABI version 1 has zero host imports. Session handles are opaque u64 values. Read sim_last_error immediately on failure. All variable-length UTF-8 outputs return a packed u64 ((ptr << 32) | len) that callers must copy and free via sim_free_buf(ptr, len). Always recreate Uint8Array views after any call in case memory.grow() ran.",
        ],
        table: {
          caption: "Exported functions in packages/sim-wasm/lib.blood",
          columns: ["Export", "Signature", "Behavior"],
          rows: [
            ["memory", "WebAssembly.Memory", "Recreate views after calls that can grow memory"],
            ["blood_alloc", "(size, align) -> ptr", "Allocate input bytes, alignment 16 in the bridge"],
            ["blood_free", "(ptr, size) -> void", "Release caller-allocated input after the call"],
            ["sim_abi_version", "() -> u32", "Returns binary ABI version (1)"],
            ["sim_create", "(scenario_id, seed_lo, seed_hi) -> u64", "Creates session handle; returns 0 on error"],
            ["sim_create_custom", "(cfg_ptr, cfg_len) -> u64", "Creates session from UTF-8 JSON Config"],
            ["sim_destroy", "(handle) -> void", "Closes linear DispatchTickets safely; idempotent on 0/stale"],
            ["sim_step", "(handle, ticks) -> u64", "Steps virtual clock and returns packed FramePacket JSON"],
            ["sim_action", "(handle, action_kind, arg0, str_ptr, str_len) -> u64", actionCodes],
            ["sim_inspect", "(handle, id_ptr, id_len) -> u64", "Returns packed WorkflowInspectDetail JSON"],
            ["sim_statecharts", "() -> u64", "Returns packed array of 4 Mermaid statechart entries"],
            ["sim_last_error", "() -> u64", "Returns packed UTF-8 error message from last failure"],
            ["sim_free_buf", "(ptr, len) -> void", "Frees an output buffer allocated by a sim_* export"],
          ],
        },
      },
      {
        id: "http-proxy",
        heading: "Read the live cluster through the proxy",
        code: shell("Read a frame and inspect parked work", `base=http://127.0.0.1:3000/api/live
curl -fsS "$base/health"
curl -fsS "$base/live/frame?since_seq=0"
curl -fsS "$base/admin/v1/intents/unknown-outcomes"`),
        paragraphs: [
          "Use the [local cluster](/docs/quickstart#live-cluster). Vessel removes the /api/live prefix. The second live in /api/live/live/frame belongs to the hub. A healthy portal can still return 503 for an unavailable hub.",
        ],
        table: {
          caption: "Allowlisted upstream routes",
          columns: ["Method", "Proxy Path", "Upstream Target"],
          rows: [
            ["GET", "/api/live/health", "GET /health"],
            ["GET", "/api/live/metrics", "GET /metrics (Prometheus 0.0.4)"],
            ["GET", "/api/live/live/stats", "GET /live/stats (LiveClusterStats)"],
            ["GET", "/api/live/live/frame?since_seq=N", "GET /live/frame (200 ms cached delta)"],
            ["POST", "/api/live/live/events", "POST /live/events (submit payment/order/doc/batch)"],
            ["POST", "/api/live/live/chaos", "POST /live/chaos (crash_worker, comms_jam, dup_flood, queue_outage)"],
            ["GET", "/api/live/admin/v1/workflows", "GET /admin/v1/workflows"],
            ["GET", "/api/live/admin/v1/workflows/:id", "GET /admin/v1/workflows/:id"],
            ["GET", "/api/live/admin/v1/workflows/:id/audit", "GET /admin/v1/workflows/:id/audit"],
            ["GET", "/api/live/admin/v1/workflows/:id/statechart", "GET /admin/v1/workflows/:id/statechart"],
            ["GET", "/api/live/admin/v1/statecharts/:type", "GET /admin/v1/statecharts/:type"],
            ["GET", "/api/live/admin/v1/barriers/:id", "GET /admin/v1/barriers/:id"],
            ["GET", "/api/live/admin/v1/queues/:queue", "GET /admin/v1/queues/:queue"],
            ["GET", "/api/live/admin/v1/intents/unknown-outcomes", "GET /admin/v1/intents/unknown-outcomes"],
            ["GET", "/api/live/admin/v1/intents/dead-letters", "GET /admin/v1/intents/dead-letters"],
            ["GET", "/api/live/admin/v1/statecharts", "GET /admin/v1/statecharts"],
            ["POST", "/api/live/admin/v1/intents/reconcile", "POST /admin/v1/intents/reconcile"],
            ["POST", "/api/live/admin/v1/intents/replay-bulk", "POST /admin/v1/intents/replay-bulk"],
            ["POST", "/api/live/admin/v1/intents/replay", "POST /admin/v1/intents/replay"],
            ["POST", "/api/live/admin/v1/queues/:queue/pause", "POST /admin/v1/queues/:queue/pause (auto-resumes after 15s)"],
            ["POST", "/api/live/admin/v1/queues/:queue/resume", "POST /admin/v1/queues/:queue/resume"],
          ],
        },
        callout: {
          tone: "warn",
          title: "Restricted endpoints",
          body: "The proxy excludes POST /live/callbacks. Only send writes to a disposable cluster you control. The proxy rejects unsafe segments (400), unlisted targets (403), oversized bodies (413 above 64 KiB) and excess writes (429 above 20 per minute per IP). A queue pause schedules a best-effort resume after 15 seconds. Verify queue state after any interruption.",
        },
      },
    ],
  },
];

const chapters = [start, ...DOC_PAGES];
export const guides = [...chapters, ...packages];

// Prepare inline code, links and diagram paths in the loader so the guides
// remain plain HTML and the Markdown export can use the original prose.
export type Inline = { text: string; code?: boolean; href?: string };
function inline(text: string): Inline[] {
  return text.split(/(`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/)[^\s)]+\))/g).map((part, i) => {
    if (i % 2 === 0) return { text: part };
    if (part.startsWith("`")) return { code: true, text: part.slice(1, -1) };
    const end = part.indexOf("](");
    return { text: part.slice(1, end), href: part.slice(end + 2, -1) };
  });
}

export function loadDoc(slug: string) {
  const guide = guides.find((page) => page.slug === slug);
  const reference = slug.startsWith("api/");
  const index = chapters.findIndex((p) => p.slug === (reference ? "api-reference" : slug));
  if (!guide || index < 0) throw new Response(null, { status: 404 });

  const navItems = chapters.map(({ slug, shortTitle }, position) => ({
    href: slug ? `/docs/${slug}` : "/docs", shortTitle, active: position === index,
  }));

  const page = {
    start: !slug,
    version,
    markdown: markdownPath(slug ? "/docs/" + slug : "/docs"),
    reference,
    title: guide.title,
    packageParts: reference ? guide.title.split(/(?<=\.)/) : null,
    summary: guide.summary,
    diagram: guide.diagram ?? null,
    sections: guide.sections.map(({ id, heading, paragraphs, bullets, code, examples, diagram, table, callout }) => ({
      id, heading, table: table ?? null,
      cases: linksFor(slug, id).map(item => ({
        ...item,
        steps: caseStudy(item.id, item.scenario).steps.map((step, n) => ({
          ...step, key: id + "-" + item.id + "-" + n, href: item.replay + "&step=" + (n + 1),
        })),
      })),
      headingParts: reference ? heading.split(/(?<=[._])/) : [heading],
      paragraphs: paragraphs.map(inline),
      bullets: bullets?.map(inline) ?? null,
      diagram: diagram ?? null,
      snippets: [...(code ? [code] : []), ...(examples ?? [])].map(({code, ...item}) => ({
        ...item, tokens: highlight(code, item.language),
      })),
      callout: callout ? { tone: callout.tone, title: inline(callout.title), body: inline(callout.body) } : null,
    })),
  };
  return { page, navItems, prev: navItems[index - 1] ?? null, next: navItems[index + 1] ?? null };
}

export function buildLlmsTxt() {
  const api = chapters.find((p) => p.slug === "api-reference")!;
  const table = (id: string) => api.sections.find((s) => s.id === id)!.table!;
  return [
    "# Flatline 0.1.1",
    "",
    "> Native state machines and durable workflows for Blood 0.0.28. Give a coding agent one business rule, a catalogue pattern and a counterexample to test.",
    "",
    "## New Blood projects",
    "- [Installation manifest](/flatline.json) and [agent guide](/markdown/docs/agents). Install with `" + cliInstall + "`, then run `flatline setup`. Review the three user hooks in Codex with `/hooks`. Blood projects need no AGENTS.md edits.",
    "- Run `flatline --json recommend TASK` before selecting packages. Choose plain Blood for simple conditions and flatline.state for in-memory decisions driven by event history. Preview any change with `flatline --json init --profile state --dry-run`, substituting the chosen profile.",
    "",
    "## Agent verification",
    "- " + releaseGuidance,
    "- Read verification and guides[].sections[].guarantee in [docs.json](/docs.json). Each gives expected behaviour, forbidden effects and limits. Follow cases[].brief for the catalogue scenario and match commands to the Markdown examples.",
    "- Keep test results with the change. Tell the owner what changes for users, whether the agreed deadline and cost targets hold, and which decisions remain open. Avoid treating missing measurements as successes.",
    "- [Bun checkout](/markdown/docs/quickstart) uses an optional HTTP client. Start a fresh local fixture from [the demo section](/markdown/docs/payment-recovery), then evaluate the JS example as a module with Bun. Keep all requests on loopback.",
    "",
    "## Build a workflow",
    "- [Start with a business rule](/markdown/docs). [Find a system](/catalogue/v1/search?q=order&level=System), fetch its [bundle](/catalogue/v1/retail.order-system.bundle.json) and trace architecture.links to the smallest relevant decision.",
    "- Inspect records[].reference.scope and sources[record.sourceIndex]. Pin a [scenario](/catalogue/v1/retail.order-system.brief.json?scenario=Duplicate%20checkout%20messages), name prohibited effects and [query Blood for callers](/markdown/docs/agents). Run the cited test before adapting the design. Add a failing case for the new requirement and verify recovery.",
    "- [State Academy](/markdown/academy) teaches states, events and recovery through practical lessons. [Developer handbook](/markdown/docs) covers implementation.",
    "",
    "## Working safely",
    "- Read AGENTS.md and .agents/skills/{blood,blood-engineering}/SKILL.md in the [checkout](https://github.com/blood-works/flatline). For web changes also read .agents/skills/vesseljs/SKILL.md.",
    "- Use the repository root, fetch locked dependencies once and run frozen checks. Report executed tests, skips and remaining risks.",
    "- Never silently retry UnknownOutcome. Require verified evidence and explicit reconcile_intent. A coding assignment gives no authority to modify a live system.",
    "- Consume every DispatchTicket. Check expected_revision on commits and expected_attempt on updates.",
    "- Blood is pre-alpha. Its cryptography and TLS bindings remain unaudited. The synthetic examples give no uptime guarantee.",
    "",
    "## Statechart catalogue",
    "- [Pagination profiles](/statecharts/catalogue?evidence=Pagination) bind a shared PageRule reducer to published request and result fields. Inspect [a two-provider inventory](/catalogue/v1/mirror.analytics-inventory.bundle.json) for receipt checks, restart and publication policy.",
    "- [Follow parcel 64 from a missing scan to a test](/markdown/docs/catalogue). For a new case, search by the failed action and record the catalogue ID, evidence type and scenario name.",
    "- [Edit a chart in Blood](/lab/resilience.backoff?scenario=Unknown%20outcome). GET /api/lab/{id} for the starter function, states, events and expected paths. POST only {source} as JSON for Blood 0.0.28 WebAssembly. Run bun apps/web/scripts/lab.mjs {id} policy.blood locally for a JSON comparison. This verifies state transitions only.",
    "- Append &step=N to a named scenario brief to get checkpoint.state and checkpoint.lastTransition after N events. Open checkpoint.replay to inspect the same step in a browser. The catalogue path is a synthetic example. A separate browser crash run has its own seed, workflow ID and evidence.",
    "- Fetch /catalogue/v1/{id}.brief.json?scenario={URL-encoded name} for one trace with guards, commands, expected effects, owners and test scope. [Missing scan example](/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan). Omitting the scenario selects the first example. Use resources.scenarios to choose a different one.",
    "- Treat catalogue examples as synthetic. A cited test may cover only a related mechanism. Identify the exact assertion, report test counts and describe missing adapter evidence. Stop if a real side effect or live evidence is required.",
    "- [System designs](/statecharts/catalogue?level=System) compose [workflows](/statecharts/catalogue?level=Workflow) from [machines](/statecharts/catalogue?level=Machine). Follow components[].id down and usedBy up. Run `flatline --json catalogue search \"\" --level System` offline.",
    "- [Publication index](/catalogue/v1/publications.json) links cited sections to record IDs and parent workflows and systems. [OFBiz source index](/statecharts/catalogue/ofbiz) and [JSON](/catalogue/v1/ofbiz.json) cover the framework and optional plugin release. Use ofbiz.status-change to check a reported move, ofbiz.rule-match for eligibility using supplied condition results, and eca.requirement-report for six selected commit rules. Static declarations alone do not prove execution.",
    "- [ERP sales completion](/catalogue/v1/ofbiz.sales-close.bundle.json) joins order and delivery audits. Read the SQLite recovery test in the root record’s durability field for early delivery, version checks, lease expiry and atomic acknowledgement.",
    "- [Payment runs](/docs/catalogue#payment-runs) connects an [Airwallex batch](/catalogue/v1/airwallex.batch-payments.bundle.json), a posted bank debit and [Xero readback](/catalogue/v1/finance.batch-reconciliation.bundle.json). Check the fee separately and preserve a late return across restart.",
    "- [Two-way ERP sync](/catalogue/v1/xero.contact-sync.bundle.json) covers contact edits, conflicts and webhook replay. [Post-funded FX](/catalogue/v1/fx.postfunded-settlement.bundle.json) checks both wallet legs.",
    "- [Multi-currency receipts and ERP sync](/docs/catalogue#receipts) covers Wise transfer returns, Stripe bank reconciliation, Business Central invoice sync and the [ERPNext split receipt](/catalogue/v1/erpnext.receivable-sync.bundle.json).",
    "- [Banking systems](/catalogue/v1/search?industry=Banking&level=System) include a [wire reconciliation bundle](/catalogue/v1/banking.interbank-close.bundle.json). Follow the [$100 wire](/docs/catalogue#interbank) from Fedwire to TigerBeetle and a camt.053 statement. Distinguish a [fee adjustment](/catalogue/v1/tigerbeetle.fee-correction.bundle.json) from a [payment return](/catalogue/v1/fedwire.return-case.bundle.json).",
    "- [TigerBeetle banking patterns](/catalogue/v1/search?q=TigerBeetle&level=System) cover card holds, linked FX settlement, liquidity sweeps and [transfer recovery](/catalogue/v1/tigerbeetle.transfer-recovery.bundle.json). Follow the [lost reply](/docs/catalogue#ledger) through three SQLite reopens.",
    "- [FX settlement, banking and accounting](/catalogue/v1/finance.json) links published rules, workflows and Blood tests. Trace [one supplier payment](/catalogue/v1/finance.supplier-settlement.bundle.json). Inspect the [late payout failure](/catalogue/v1/finance.supplier-settlement.brief.json?scenario=Late%20payout%20failure) and the root durability test before proposing a correction.",
    "- [Database operations](/catalogue/v1/databases.json) maps engines and editions to systems, workflows and individual decisions. Start with [a serializable command](/catalogue/v1/db.pg-write-service.bundle.json). Read support.code for receipt fencing and sources for the reducers. A lost commit reply requires authoritative reconciliation.",
    "- [Published lifecycles](/catalogue/v1/lifecycles.json) maps pinned Sylius, Plone, Apache Helix and ROS 2 definitions to named actions, guards and Blood machines. Begin with sylius.checkout-register, plone.release-register, helix.read-inventory or ros.cancel-register. Check plone.publication for SQLite recovery across two actions with the same destination.",
    "- [API sync and integration](/catalogue/v1/sync.md) covers initial imports, change feeds, webhook repair, conflicting writes, retry and SQLite restart behaviour.",
    "- [Polling machines](/statecharts/catalogue?evidence=Waiter) run ordered service-specific conditions through WaitRule. Polling must never repeat the initiating mutation.",
    "- [Specification examples](/statecharts/catalogue?evidence=Specification) provide dedicated tested Blood reducers. [API contracts](/statecharts/catalogue?evidence=API+contract) exercise operation-specific rules on a shared reducer. Read source.section, source.boundary and reference.scope. A provider acknowledgement alone cannot establish business completion.",
    "- [Download a complete example](/catalogue/v1/sync-stack.drawing-release.bundle.json) or run `flatline catalogue show sync-stack.drawing-release --format bundle`. Follow architecture.links for each handoff. Each record points to its Blood excerpt in sources[record.sourceIndex].",
    "- [Search workflows](/statecharts/catalogue) or [get JSON results](/catalogue/v1/search?q=lost+debit&limit=5). Filter by level, industry, pattern or evidence and paginate with offset. The Design collection contains illustrative adaptations.",
    "- [Index and filter values](/catalogue/v1/manifest.json). Fetch one record by ID as [Markdown](/catalogue/v1/payments.account-transfer.md), [JSON](/catalogue/v1/payments.account-transfer.json) or [Mermaid](/catalogue/v1/payments.account-transfer.mmd).",
    "- Offline, run `flatline --json catalogue search 'lost debit'` then `flatline catalogue show payments.account-transfer`. Check the evidence and reference scope. A design adapts a mechanism and needs its own implementation tests.",
    "",
    "## Developer guides",
    "- [JSON index](/docs.json) with section URLs, source paths and command labels. Fetch the matching Markdown page for code and prerequisites.",
    "- [Full handbook](/llms-full.txt) with all guides, examples and compiler declarations.",
    ...chapters.map((p) => {
      const path = p.slug ? "/docs/" + p.slug : "/docs";
      return `- [${p.title}](${markdownPath(path)}) · [HTML](${path}) — ${p.summary}`;
    }),
    "",
    "## Public package declarations",
    ...packages.map((p) => `- [${p.title}](/markdown/docs/${p.slug})`),
    "",
    "## Portal reading guides",
    ...portal.map((p) => `- [${p.title}](${markdownPath(p.path)}) · [HTML](${p.path})`),
    "",
    "## WASM ABI v1",
    table("wasm-abi").rows.map(([name]) => name).join(", "),
    actionCodes,
    "",
    "## Simulation proxy",
    ...table("http-proxy").rows.map(([method, path]) => "- " + method + " " + path),
    "",
  ].join("\n");
}
