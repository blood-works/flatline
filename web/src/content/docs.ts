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
  eyebrow: string;
  summary: string;
  badge: string;
  sections: readonly DocSection[];
}

export const DOC_PAGES: readonly DocPage[] = [
  {
    slug: "quickstart",
    title: "Flatline Quickstart",
    shortTitle: "Quickstart",
    eyebrow: "GETTING STARTED",
    summary:
      "Build the native Flatline workspace, run the deterministic Blood simulation in WebAssembly, and launch the multi-service local cluster hub.",
    badge: "Blood 0.0.28 · v0.1.0",
    sections: [
      {
        id: "prerequisites",
        heading: "Prerequisites & Offline Gate",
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
        heading: "Build & Verify the Freestanding WASM Sandbox",
        paragraphs: [
          "The flatline.sim.wasm package compiles the pure Blood simulation core (flatline.sim.core) to wasm32-unknown-unknown with zero imports, allowing deterministic stepping directly in the browser with no backend required.",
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
        heading: "Run the Local Live Cluster Mesh",
        paragraphs: [
          "Switch the cockpit from in-browser WASM to a real durable SQLite or PostgreSQL cluster using flatline-sim serve, which runs the HTTP hub alongside worker-alpha, worker-beta, and a local producer.",
        ],
        code: {
          label: "Launch local SQLite hub + workers and Vessel frontend",
          language: "sh",
          code: `# Terminal 1: durable SQLite cluster mesh on :8081
blood --frozen run flatline.sim.main -- serve --sqlite ./flatline-live.db --port 8081

# Terminal 2: Vessel frontend proxying /api/live/* -> FLATLINE_BACKEND_URL
cd web
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" npm run dev`,
        },
        callout: {
          tone: "warn",
          title: "Pre-alpha toolchain caution",
          body: "Blood 0.0.28 is early pre-alpha and its crypto/TLS bindings remain unaudited. Eight core Flatline packages stay free of crypto, TLS, HTTP, and TUI dependencies; keep production TLS termination behind established proxies.",
        },
      },
    ],
  },
  {
    slug: "architecture",
    title: "Architecture & Safety Invariants",
    shortTitle: "Architecture",
    eyebrow: "SYSTEM DESIGN",
    summary:
      "Flatline separates pure deterministic state machines from crash-resilient storage, linear dispatch tickets, and optional HTTP/TUI/PostgreSQL layers.",
    badge: "3 Safety Invariants",
    sections: [
      {
        id: "safety-invariants",
        heading: "Core Safety Invariants",
        paragraphs: [
          "Every storage adapter (Store.Memory, Store.Sqlite, Store.Postgres) and both the WASM sandbox and live cluster mesh continuously uphold the same three durability contracts.",
        ],
        table: {
          caption: "Flatline execution guarantees enforced at compile and runtime",
          columns: ["Invariant", "Mechanism", "Failure Prevented"],
          rows: [
            [
              "Never silently retry UnknownOutcome",
              "Expired InFlight activities transition to UnknownOutcome and require explicit reconcile_intent()",
              "Double charges, duplicate shipments, and non-idempotent side-effect replay",
            ],
            [
              "Linear DispatchTicket accountability",
              "linear struct DispatchTicket sealed to flatline.workflow; consumed via complete_activity, fail_activity*, or mark_unknown_outcome",
              "Dropped worker leases or forgotten activity settlement paths",
            ],
            [
              "Fencing & optimistic concurrency",
              "expected_revision on workflow commits and expected_attempt on intent updates",
              "Stale workers overwriting newer workflow snapshots after failover",
            ],
          ],
        },
      },
      {
        id: "layers",
        heading: "Workspace Layering & Capability Discipline",
        paragraphs: [
          "Flatline is organized as focused Blood packages where host capabilities narrow toward the core. Pure domain machines carry zero capabilities and compile cleanly to WASM.",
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
            ["flatline.sim.core", "[.Clock]", "Shared deterministic simulation core driving both flatline.sim and flatline.sim.wasm"],
            ["flatline.admin", "[.Clock, .Fs, .Net, .Process, .Random, .Scheduler]", "Embeddable @derive(http.Api) HTTP/JSON admin service mounted at /admin"],
          ],
        },
      },
      {
        id: "web-boundary",
        heading: "5-Layer Vessel Portal & Security Proxy",
        paragraphs: [
          "The web portal separates styling tokens, server-only proxy code (*.server.ts), framework-agnostic simulation engine state (SimController), stateless zero-JS docs, and interactive battlefield islands.",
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
    title: "Simulated Workflow Families",
    shortTitle: "Workflows",
    eyebrow: "DOMAIN MODELS",
    summary:
      "Four realistic state machines run concurrently across both the browser WASM sandbox and the native multi-worker cluster, continuously verified against 6 global invariants.",
    badge: "4 Families · 6 Oracles",
    sections: [
      {
        id: "families",
        heading: "Concurrent Workflow State Machines",
        paragraphs: [
          "All four families share one deterministic ExternalWorld oracle initialized to 8 bank accounts (total 800,000) and 6 finite-stock SKUs (40 units each, total 240).",
        ],
        table: {
          caption: "Simulated workflow families, queues, and terminal states",
          columns: ["Workflow Type", "Queue", "Pattern", "Key Safeguard"],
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
        heading: "Continuous Verification Oracles",
        paragraphs: [
          "Every step and chaos injection checks conservation and durability invariants before emitting a FramePacket.",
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
        heading: "Interactive Tactical Scenarios",
        paragraphs: [
          "The WASM sandbox maps five ScenarioId presets directly onto flatline.sim.core.Config.for_scenario(scenario, seed):",
        ],
        bullets: [
          "GreenGrid (id 0): Steady baseline traffic with 0% crash injection and 5% duplicate webhooks.",
          "CommsBlackout (id 1): Elevated post-effect worker crashes (18%) demonstrating UnknownOutcome shielding.",
          "EwStorm (id 2): ChaosStorm profile with 25% duplicate submissions/webhooks, 20% transient failures, and queue pauses.",
          "EmpPowerCut (id 3): Periodic simulated vault power cuts (every 20 ticks) dropping volatile leases cleanly.",
          "Sandbox (id 4): Zero background traffic so operators can spawn missions and trigger targeted faults step-by-step.",
        ],
      },
    ],
  },
  {
    slug: "agents",
    title: "AI Agent & Skill Guide",
    shortTitle: "AI Agents",
    eyebrow: "AGENT INTEGRATION",
    summary:
      "Flatline ships repository-local Blood 0.0.28 skills and a plain-text /llms.txt index so coding agents follow verified idioms without guessing APIs.",
    badge: "/llms.txt Ready",
    sections: [
      {
        id: "skills",
        heading: "Load Workspace Skills Before Editing",
        paragraphs: [
          "Before modifying any .blood source file, package.blood manifest, or workspace.blood file, agents should load both shared skills under .agents/skills/:",
        ],
        bullets: [
          ".agents/skills/blood/SKILL.md — Official Blood 0.0.28 toolchain reference, references/, std.sig, and pkg.sig.",
          ".agents/skills/blood-engineering/SKILL.md — Verified Flatline playbook covering pkg/verify, pkg/schedule, linear + service/layer patterns, crypto/tls capability injection, std.sim determinism, and lint traps.",
        ],
      },
      {
        id: "lint-rules",
        heading: "Lint, Finish Gate & Security Conventions",
        paragraphs: [
          "blood-lint.json enables lexicon checks across all workspace members (0 lint findings, 0 dead symbols). Always run the full offline finish gate before claiming work complete.",
        ],
        code: {
          label: "Agent verification checklist",
          language: "sh",
          code: `blood --frozen check
blood --frozen lint
blood --frozen lint --dead
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --skip-tag pg
cd web && npm run check && npm run build && npm run --silent explain -- /docs --json && npm run test:proxy`,
        },
      },
      {
        id: "llms-txt",
        heading: "Machine-Readable Docs Index",
        paragraphs: [
          "Point autonomous documentation readers or MCP fetchers at /llms.txt for a compact plain-text catalog of Flatline routes, WASM ABI exports, live HTTP endpoints, and invariants.",
        ],
        callout: {
          tone: "info",
          title: "Direct endpoint",
          body: "GET /llms.txt serves text/plain; charset=utf-8 and is prerendered at build time.",
        },
      },
    ],
  },
  {
    slug: "api-reference",
    title: "WASM ABI & HTTP API Reference",
    shortTitle: "API Reference",
    eyebrow: "WIRE CONTRACTS",
    summary:
      "Exact freestanding WebAssembly exports, action codes, live cluster HTTP endpoints, and server proxy security rules.",
    badge: "ABI v1 · HTTP v1",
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
            ["sim_action", "(handle, action_kind, arg0, str_ptr, str_len) -> u64", "0=crash_pod, 1=power_cut, 2=dup_webhook, 3=toggle_queue, 4=spawn_mission"],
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

export function getDocPage(slug: string): DocPage | undefined {
  return DOC_PAGES.find((page) => page.slug === slug);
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
    ...DOC_PAGES.map((p) => `- [${p.title}](/docs/${p.slug}): ${p.summary}`),
    "",
    "## Agent Skills (Repository Local)",
    "- .agents/skills/blood/SKILL.md: Official Blood 0.0.28 toolchain skill (references/, std.sig, pkg.sig)",
    "- .agents/skills/blood-engineering/SKILL.md: Verified Blood 0.0.28 engineering playbook for pkg/verify, pkg/schedule, linear types, service/layer, and std.sim",
    "",
    "## WASM ABI (flatline_sim.wasm, ABI v1, 0 imports)",
    "- Exports: memory, blood_alloc, blood_free, sim_abi_version, sim_create, sim_create_custom, sim_destroy, sim_step, sim_action, sim_inspect, sim_statecharts, sim_last_error, sim_free_buf",
    "- Action kinds: 0=crash_pod, 1=power_cut, 2=dup_webhook, 3=toggle_queue, 4=spawn_mission",
    "- Scenarios: 0=GreenGrid, 1=CommsBlackout, 2=EwStorm, 3=EmpPowerCut, 4=Sandbox",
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
