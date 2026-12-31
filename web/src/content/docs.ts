import type { DocPage, Diagram } from "./model.ts";
import { shell, test } from "./model.ts";
import { payment, machines, durable, routing } from "./guides.ts";
import { operations } from "./operations.ts";
import * as source from "./excerpts.ts";

const actionCodes = "0 crash a worker, 1 cut power, 2 duplicate a webhook, 3 toggle a queue, 4 start a workflow";

export const DOC_PAGES: readonly DocPage[] = [
  {
    slug: "quickstart",
    title: "Run Flatline locally",
    shortTitle: "Quickstart",
    summary:
      "Start with a pure test. Then send the same order twice to a disposable demo and check that the worker only sees one workflow. The browser and cluster are optional.",
    sections: [
      {
        id: "prerequisites",
        heading: "Install the tools and run the tests",
        paragraphs: [
          "Install [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28) and Clang 16 or newer. Skip the first two commands if you are already in the repository root. Fetch the locked packages and native archives once. All subsequent Blood commands here use the local cache.",
        ],
        bullets: [
          "For WebAssembly, use a wasm32-capable Clang and wasm-ld.",
          "Node.js 22.24+ and npm 10+ for the Vessel React web portal and ABI smoke tests.",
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
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test state/state_tests.blood -k 'prevents duplicate start'`,
        },
      },
      {
        id: "deduplicate",
        heading: "Submit one order twice",
        paragraphs: [
          "With a fresh [demo running](/docs#demo), use a second terminal and curl. The first response should have `deduplicated` set to false, the second to true. Both must identify `order:agent-42`. The status can advance between requests.",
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
        callout: { tone: "info", title: "What did the test establish?", body: "One order ID maps to one workflow. To check what happens after an external call loses its reply, try [payment recovery](/docs#unknown). See the [wider verification commands](/docs/agents#lint-rules) before submitting changes." },
      },
      {
        id: "build-wasm",
        heading: "Build the browser simulation",
        paragraphs: [
          "The browser and the native simulator share the same Blood code in flatline.sim.core. The WebAssembly build runs locally in the browser, so you can step through a failure with the server offline.",
        ],
        code: {
          label: "Compile flatline_sim.wasm and run ABI smoke suite",
          language: "sh",
          code: `bash web/scripts/build-wasm.sh
node web/scripts/test-wasm-abi.mjs`,
        },
      },
      {
        id: "live-cluster",
        heading: "Start a disposable local cluster",
        paragraphs: [
          "Run these commands in separate terminals, starting from the repository root. The first starts a local producer, two workers and an HTTP server. The second starts the website. Open [/console](/console) on the site to follow the workers as they process orders.",
        ],
        code: {
          label: "Run the SQLite cluster and the Vessel site",
          language: "sh",
          code: `# Terminal 1 runs the SQLite cluster
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081

# Terminal 2 connects the site to the cluster
cd web
npm ci
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" npm run dev -- --no-open`,
        },
        callout: {
          tone: "warn",
          title: "Keep this exercise local.",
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
      "Give the agent one failure to reproduce, one rule to defend and a test that could prove it wrong. Here a replacement worker must be refused a second attempt after a crash.",
    sections: [
      {
        id: "inspect",
        heading: "Trace a decision before changing it",
        diagram: { caption: "A change you can review", paths: [["Trace callers", "Reproduce failure", "Test the change", "Review evidence"]] },
        examples: [{ label: "Read-only task for your coding agent", language: "text", code: `From the Flatline root, read AGENTS.md and both local Blood skills.
Trace reconcile_intent from its definition to the crash test.
Show which state blocks the second claim and what unlocks it.
Report paths, symbols, commands and the assertion that would fail.
Leave files unchanged. Use local fixtures only. Stop if the
toolchain differs from workspace.blood or a live service is needed.` }],
        paragraphs: [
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
          title: "What to look for.",
          body: "The function takes the original request key and a ReconciliationOutcome. It needs a store and a clock. The caller list includes the workflow test that blocks a silent retry.",
        },
      },
      {
        id: "reproduce",
        heading: "Reproduce the failure",
        examples: [source.claimed],
        paragraphs: [
          "Run the test you found in workflow/workflow_tests.blood. It uses a simulated document worker to exercise the recovery rule that also applies to payments.",
        ],
        code: {
          label: "Run the focused recovery test",
          language: "sh",
          code: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm workflow/workflow_tests.blood -k 'mid-flight crash recovers'`,
        },
        callout: {
          tone: "info",
          title: "Review the decision.",
          body: "Only this test fixture deliberately drops a ticket to simulate a crash. The first worker disappears. After its lease expires, a second worker tries to claim the same activity and receives IntentNotClaimable. The test confirms that the original action succeeded and records the result without running the action again.",
        },
      },
      {
        id: "change",
        heading: "Ask for a regression test",
        paragraphs: [
          "Now change the failure point. The worker received the result, but the store failed to save it. A proposed fix that immediately runs the extraction again could charge twice. Give the agent a narrow task with a checkable result.",
        ],
        examples: [
          { label: "A test-only change request", language: "text", code: `In workflow/workflow_tests.blood inspect the receipt write fault test.
Check for an existing assertion before editing. If missing, extend
that test to try a second claim after recovery. Require
IntentNotClaimable with status UnknownOutcome for the same key.
Account for the linear ticket even on unexpected success.
Change no production code. Run both focused tests and show the diff.
Report executed case counts and any untested storage backends.` },
          test("Reproduce the receipt failure", "workflow/workflow_tests.blood", "receipt write fault"),
          shell("Review the scope", "git diff -- workflow/workflow_tests.blood"),
        ],
        callout: { tone: "info", title: "Review the negative case.", body: "Would the new test fail if a second claim succeeded? Check that it uses the original key, that the lease really expired and that the unexpected success branch fails. A filtered run that selected zero tests gives no evidence." },
      },
      {
        id: "skills",
        heading: "Give your agent the project context",
        paragraphs: [
          "Load both Blood skills for Blood code and manifests. Use the VesselJS skill for the web portal and all three for changes across the browser and simulation.",
        ],
        bullets: [
          ".agents/skills/blood/SKILL.md — Official Blood 0.0.28 toolchain reference, references/, std.sig, and pkg.sig.",
          ".agents/skills/blood-engineering/SKILL.md — Verified Flatline playbook covering pkg/verify, pkg/schedule, linear + service/layer patterns, crypto/tls capability injection, std.sim determinism, and lint traps.",
          ".agents/skills/vesseljs/SKILL.md — Vessel React routes, rendering, production builds and integration checks.",
        ],
      },
      {
        id: "lint-rules",
        heading: "Check the wider impact",
        paragraphs: [
          "After a change, ask the agent for the commands it ran, the results and any tests it skipped. The checks below exclude live PostgreSQL. The web checks assume you have built the WebAssembly module and installed the site dependencies.",
        ],
        code: {
          label: "Agent verification checklist",
          language: "sh",
          code: `blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
(cd web && npm run check && npm run build && npm run test:wasm && npm run test:flows && npm run test:portal && npm run test:proxy)`,
        },
      },
      {
        id: "llms-txt",
        heading: "Share the documentation index",
        code: shell("Read one guide locally from the repository root", `node --input-type=module -e '
  import { markdownFor } from "./web/src/content/markdown.ts"
  console.log(markdownFor("/docs/agents"))
'`),
        paragraphs: [
          "Use the [agent index](/llms.txt) for discovery, [this page in Markdown](/markdown/docs/agents) for a focused task or [the complete handbook](/llms-full.txt) for offline reading. From a checkout with Node 22.24+, print the same guide without starting a server.",
        ],
      },
    ],
  },
  machines,
  durable,
  routing,
  operations,
  {
    slug: "architecture",
    title: "How Flatline works",
    shortTitle: "Architecture",
    summary:
      "A state machine decides what an event means. The workflow records the decision and the work it requires. Workers carry out those actions and report what happened.",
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
              "When an InFlight lease expires, recovery records UnknownOutcome. Use reconcile_intent() to record the verified result.",
              "A missing reply does not establish that a payment failed. A second charge needs evidence that the first never ran.",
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
            ["flatline.workflow", "[.Clock]", "29-op Store service, DispatchTicket, injective intent/signal/timer keys, Store.Memory"],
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
        diagram: { caption: "Two distinct console data sources", paths: [
          ["Browser sandbox", "WASM bridge", "Memory store"],
          ["Live console", "Vessel proxy", "Simulation hub"],
        ] },
        code: shell("Check the HTML delivery budget after building", `cd web
npm run --silent explain -- /docs --json
npm run --silent explain -- /docs/api-reference --json`),
        paragraphs: [
          "The homepage and /statecharts illustrate workflow recovery through animated statecharts. The developer guides render as HTML and CSS. On /console, Vessel streams the page while the server checks the live cluster. The browser loads the Three.js viewport separately after hydration.",
          "Browser requests to /api/live/* pass through web/src/server/liveProxy.server.ts, which enforces strict GET/POST route allowlists, path-traversal rejection, 64 KiB body caps, a 20 writes/min per-IP sliding-window limiter, 5-second upstream abort timeouts, and automatic queue resume timers after public pause calls.",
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
    shortTitle: "Workflows",
    summary:
      "Run transfers, orders, document reviews and batch jobs together. The simulator tracks money, stock and unfinished work as workers fail and recover.",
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
        heading: "What the simulator checks",
        diagram: { caption: "One simulated disk interruption", paths: [["SQLite write", "Simulated cut", "Reopen image", "Check invariants"]] },
        code: shell("Run five seeds on simulated storage", `blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json`),
        callout: { tone: "info", title: "Read the result before declaring success.", body: "Require `seeds_run` of 5, `all_drained` true and zero `total_double_executions` and `total_violations`. Check `disk_crashes_survived` to see whether cuts occurred. Preserve the seed and replay_command on failure. Compare the [recorded run](/evidence/storage.txt). These are simulated faults." },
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
        heading: "Workflow console scenarios",
        examples: [test("Check compensation, settlement and timers", "patterns/e2e_financial_saga_tests.blood"),
          test("Run the simulator’s invariant tests", "sim-core/sim_oracle_tests.blood")],
        paragraphs: [
          "Choose a preset in the [/console](/console) sandbox or pass its numeric ID to sim_create. The examples use the same settings as flatline.sim.core.Config.for_scenario(scenario, seed).",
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
    shortTitle: "API Reference",
    summary:
      "Choose the interface for your task. Use Blood to change a workflow, WebAssembly to simulate failures locally or the HTTP proxy to inspect a connected simulation hub.",
    sections: [
      {
        id: "native",
        heading: "Look up a native operation",
        paragraphs: [
          "The Blood library runs inside your application. Read the exact signatures, required services and failure types from the locked workspace. The [durable workflow examples](/docs/durable-workflows) show calls in context.",
        ],
        table: { caption: "Common operations in workflow/engine.blood", columns: ["Task", "Function", "Check"],
          rows: [
            ["Create", "init_workflow_deduped", "Created or Deduplicated with the existing ID"],
            ["Read", "load_state", "Revision and decoded state for the requested schema"],
            ["Transition", "apply_event", "Decision, revision and scheduled_keys"],
            ["Claim", "claim_next_activity", "Optional linear ticket for a due activity"],
            ["Renew", "heartbeat_activity", "Current owner, attempt and new expiry"],
            ["Settle", "complete_activity, fail_activity, dead_letter_activity, mark_unknown_outcome", "Consume the ticket on every path"],
            ["Recover", "recover_expired_intents", "Expired InFlight work becomes UnknownOutcome"],
            ["Reconcile", "reconcile_intent", "Verified external evidence for this key"],
            ["Replay", "replay_dead_letter", "DeadLetter only, with a reviewed cause"],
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
          "After [building the WASM module](/docs/quickstart#build-wasm), run this from the checkout root with Node 22.24+. The bridge reads the local binary. Expect a Sandbox frame with a cursor and no background missions.",
        ],
        diagram: { caption: "Session and buffer ownership", paths: [["Create handle", "Step and copy", "Destroy session", "Dispose bridge"]] },
        code: shell("Run one tick without a server", `node --input-type=module <<'JS'
import { readFile } from "node:fs/promises"
import { loadWasmBridge } from "./web/src/engine/wasmBridge.ts"
const bridge = await loadWasmBridge({
  loadBytes: () => readFile("web/public/flatline_sim.wasm")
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
          caption: "Exported functions in sim-wasm/lib.blood",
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

export const guides = [payment, ...DOC_PAGES];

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

function paths(diagram?: Diagram) {
  return diagram ? { caption: diagram.caption, paths: diagram.paths.map((row) => row.join(" → ")) } : null;
}

export function loadDoc(slug: string) {
  const index = guides.findIndex((page) => page.slug === slug);
  if (index < 0) throw new Response(null, { status: 404 });

  const navItems = guides.map(({ slug, shortTitle }, position) => ({
    href: slug ? `/docs/${slug}` : "/docs", shortTitle, active: position === index,
  }));
  const guide = guides[index];
  const page = {
    title: guide.title,
    summary: guide.summary,
    diagram: paths(guide.diagram),
    sections: guide.sections.map(({ id, heading, paragraphs, bullets, code, examples, diagram, table, callout }) => ({
      id, heading, table: table ?? null,
      paragraphs: paragraphs.map(inline),
      bullets: bullets?.map(inline) ?? null,
      diagram: paths(diagram),
      snippets: [...(code ? [code] : []), ...(examples ?? [])],
      callout: callout ? { tone: callout.tone, title: inline(callout.title), body: inline(callout.body) } : null,
    })),
  };
  return { page, navItems, prev: navItems[index - 1] ?? null, next: navItems[index + 1] ?? null };
}

export function buildLlmsTxt(): string {
  const lines: string[] = [
    "# Flatline",
    "",
    "> Native Blood 0.0.28 state machine and crash-resilient durable workflow library (v0.1.0), paired with a freestanding WebAssembly simulation sandbox and live multi-service cluster hub.",
    "",
    "## Core Safety Invariants",
    "- Never silently retry UnknownOutcome: expired InFlight activities require explicit reconcile_intent().",
    "- Linear DispatchTicket accountability: sealed to flatline.workflow; consumed via complete_activity, fail_activity*, or mark_unknown_outcome.",
    "- Fencing & optimistic concurrency: matching expected_revision on commits and expected_attempt on intent updates.",
    "- Pre-alpha caution: Blood 0.0.28 crypto/TLS bindings remain unaudited; keep TLS termination behind established proxies.",
    "",
    "## Documentation",
    "- [Complete handbook](/llms-full.txt) with worked examples, commands and source references.",
    "- Prepend /markdown to a guide path to read it as Markdown, for example [the agent guide](/markdown/docs/agents).",
    "- [Why Flatline](/why) explains how coding agents can inspect Blood programs and how Flatline preserves business decisions across failures.",
    "- [Recover an interrupted payment](/docs) with the local order demo.",
    "- [Statecharts](/statecharts) with seven animated workflow examples.",
    "- [Workflow console](/console) for the WebAssembly sandbox and live cluster.",
    ...DOC_PAGES.map((p) => `- [${p.title}](/docs/${p.slug}): ${p.summary}`),
    "",
    "## Agent Skills (Repository Local)",
    "- .agents/skills/blood/SKILL.md: Official Blood 0.0.28 toolchain skill (references/, std.sig, pkg.sig)",
    "- .agents/skills/blood-engineering/SKILL.md: Verified Blood 0.0.28 engineering playbook for pkg/verify, pkg/schedule, linear types, service/layer, and std.sim",
    "- .agents/skills/vesseljs/SKILL.md: Vessel React portal, server loaders, browser simulation and production builds",
    "",
    "## WASM ABI (flatline_sim.wasm, ABI v1, 0 imports)",
    "- Exports: memory, blood_alloc, blood_free, sim_abi_version, sim_create, sim_create_custom, sim_destroy, sim_step, sim_action, sim_inspect, sim_statecharts, sim_last_error, sim_free_buf",
    `- Action kinds by numeric ID: ${actionCodes}`,
    "- Console scenarios by sim_create ID: 0=Normal load, 1=Lost replies, 2=Mixed faults, 3=Power failure, 4=Sandbox",
    "",
    "## Live Cluster HTTP Proxy (/api/live/*)",
    "- GET /api/live/health",
    "- GET /api/live/metrics",
    "- GET /api/live/live/stats",
    "- GET /api/live/live/frame?since_seq=N",
    "- POST /api/live/live/events",
    "- POST /api/live/live/chaos",
    "- GET /api/live/admin/v1/workflows",
    "- GET /api/live/admin/v1/workflows/{workflow_id}",
    "- GET /api/live/admin/v1/workflows/{workflow_id}/audit",
    "- GET /api/live/admin/v1/workflows/{workflow_id}/statechart",
    "- GET /api/live/admin/v1/statecharts",
    "- GET /api/live/admin/v1/statecharts/{workflow_type}",
    "- GET /api/live/admin/v1/barriers/{barrier_id}",
    "- GET /api/live/admin/v1/intents/dead-letters",
    "- GET /api/live/admin/v1/intents/unknown-outcomes",
    "- POST /api/live/admin/v1/intents/reconcile",
    "- POST /api/live/admin/v1/intents/replay",
    "- POST /api/live/admin/v1/intents/replay-bulk",
    "- GET /api/live/admin/v1/queues/{queue}",
    "- POST /api/live/admin/v1/queues/{queue}/pause (auto-resumes after 15s)",
    "- POST /api/live/admin/v1/queues/{queue}/resume",
    "",
  ];
  return lines.join("\n");
}
