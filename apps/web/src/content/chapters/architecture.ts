import type { DocPage } from "../model.ts";
import { shell } from "../model.ts";
import * as source from "../excerpts.ts";

export const architecture: DocPage = {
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
};
