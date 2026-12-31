export type DocSlug =
  | "quickstart"
  | "architecture"
  | "workflows"
  | "agents"
  | "api-reference";

export interface DocCodeExample {
  label: string;
  language: string;
  code: string;
}

export interface DocTable {
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}

export interface DocSection {
  id: string;
  heading: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
  code?: DocCodeExample;
  table?: DocTable;
  callout?: {
    tone: "info" | "warn" | "ok";
    title: string;
    body: string;
  };
}

export interface DocPage {
  slug: DocSlug;
  title: string;
  shortTitle: string;
  summary: string;
  sections: readonly DocSection[];
}

const actionCodes = "0 crash a worker, 1 cut power, 2 duplicate a webhook, 3 toggle a queue, 4 start a workflow";

export const DOC_PAGES: readonly DocPage[] = [
  {
    slug: "quickstart",
    title: "Run Flatline locally",
    shortTitle: "Quickstart",
    summary:
      "Run Flatline’s tests, build the browser simulation and start a local cluster with two workers.",
    sections: [
      {
        id: "prerequisites",
        heading: "Install the tools and run the tests",
        paragraphs: [
          "Flatline targets Blood 0.0.28 with locked dependencies in workspace.blood and package.lock. Fetch packages once before running offline checks with --frozen.",
        ],
        bullets: [
          "Blood 0.0.28 toolchain and Clang 16+ (plus llvm wasm32 clang + wasm-ld for browser WASM builds).",
          "Node.js 22.24+ and npm 10+ for the Vessel React web portal and ABI smoke tests.",
          "Optional PostgreSQL 16 for multi-worker concurrency and @tag(\"pg\") verification.",
        ],
        code: {
          label: "Fetch, check, lint, and test offline",
          language: "sh",
          code: `blood pkg fetch
blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg`,
        },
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
        heading: "Start a local cluster",
        paragraphs: [
          "Run these commands in separate terminals, starting from the repository root. The first starts a local producer, two workers and an HTTP server. The second starts the website. Open /console on the site to follow the workers as they process orders.",
        ],
        code: {
          label: "Run the SQLite cluster and the Vessel site",
          language: "sh",
          code: `# Terminal 1 runs the SQLite cluster
blood --frozen run flatline.sim.main -- serve --sqlite ./flatline-live.db --port 8081

# Terminal 2 connects the site to the cluster
cd web
npm ci
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" npm run dev`,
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
    slug: "architecture",
    title: "How Flatline works",
    shortTitle: "Architecture",
    summary:
      "A state machine decides what an event means. The workflow records the decision and the work it requires. Workers carry out those actions and report what happened.",
    sections: [
      {
        id: "safety-invariants",
        heading: "How workers recover interrupted work",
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
        paragraphs: [
          "Choose a preset in the /console sandbox or pass its numeric ID to sim_create. The examples use the same settings as flatline.sim.core.Config.for_scenario(scenario, seed).",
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
    slug: "agents",
    title: "Engineering with a coding agent",
    shortTitle: "Coding agents",
    summary:
      "Before you delegate a change to payment recovery, ask your agent to show you where Flatline decides whether a retry is safe. You can reproduce its findings from the repository root.",
    sections: [
      {
        id: "inspect",
        heading: "Trace a decision before changing it",
        paragraphs: [
          "Try this request with your agent. “Find the code that resolves an unknown outcome. Show me what it requires, who calls it and a test that blocks a second attempt after a crash. Leave the code unchanged.”",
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
        paragraphs: [
          "Run the test you found in workflow/workflow_tests.blood. It uses a simulated document worker to exercise the recovery rule that also applies to payments.",
        ],
        code: {
          label: "Run the focused recovery test",
          language: "sh",
          code: `blood --frozen test --engine vm workflow/workflow_tests.blood -k 'mid-flight crash recovers'`,
        },
        callout: {
          tone: "info",
          title: "Review the decision.",
          body: "The first worker disappears. After its lease expires, a second worker tries to claim the same activity and receives IntentNotClaimable. The test confirms that the original action succeeded and records the result without running the action again.",
        },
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
cd web && npm run check && npm run build
npm run test:wasm && npm run test:flows && npm run test:portal && npm run test:proxy`,
        },
      },
      {
        id: "llms-txt",
        heading: "Share the documentation index",
        paragraphs: [
          "Give your agent /llms.txt when it needs to find a guide, a WebAssembly function or an HTTP endpoint. The index also lists the rules for handling uncertain outcomes and stale workers.",
        ],
      },
    ],
  },
  {
    slug: "api-reference",
    title: "WASM ABI & HTTP API Reference",
    shortTitle: "API Reference",
    summary:
      "Exact freestanding WebAssembly exports, action codes, live cluster HTTP endpoints, and server proxy security rules.",
    sections: [
      {
        id: "wasm-abi",
        heading: "Freestanding WASM ABI (flatline_sim.wasm)",
        paragraphs: [
          "Compiled with zero host imports. All variable-length UTF-8 outputs return a packed u64 ((ptr << 32) | len) that callers must copy and free via sim_free_buf(ptr, len). Always recreate Uint8Array views after any call in case memory.grow() ran.",
        ],
        table: {
          caption: "Exported functions in sim-wasm/lib.blood",
          columns: ["Export", "Signature", "Behavior"],
          rows: [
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
        heading: "Live Cluster Proxy Routes (/api/live/*)",
        paragraphs: [
          "All browser traffic reaches flatline-sim hub/serve through /api/live/* (implemented in web/src/server/liveProxy.server.ts). Unlisted routes and disallowed HTTP verbs return 403; traversal sequences return 400; POST bodies over 64 KiB return 413; writes over 20/min per IP return 429; unreachable hubs return 503 with { backend_available: false, reason: \"hub_unreachable\" }.",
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
            ["GET", "/api/live/admin/v1/statecharts", "GET /admin/v1/statecharts"],
            ["POST", "/api/live/admin/v1/intents/reconcile", "POST /admin/v1/intents/reconcile"],
            ["POST", "/api/live/admin/v1/intents/replay", "POST /admin/v1/intents/replay"],
            ["POST", "/api/live/admin/v1/queues/:queue/pause", "POST /admin/v1/queues/:queue/pause (auto-resumes after 15s)"],
            ["POST", "/api/live/admin/v1/queues/:queue/resume", "POST /admin/v1/queues/:queue/resume"],
          ],
        },
        callout: {
          tone: "warn",
          title: "Restricted endpoints",
          body: "POST /live/callbacks is excluded from the public browser proxy allowlist so external visitors cannot forge return settlement webhooks.",
        },
      },
    ],
  },
];

export function loadDoc(slug: string) {
  const index = DOC_PAGES.findIndex((page) => page.slug === slug);
  if (index < 0) throw new Response(null, { status: 404 });

  const navItems = DOC_PAGES.map(({ slug, shortTitle }, position) => ({
    slug, shortTitle, active: position === index,
  }));
  return {
    page: DOC_PAGES[index],
    navItems,
    prev: navItems[index - 1] ?? null,
    next: navItems[index + 1] ?? null,
  };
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
