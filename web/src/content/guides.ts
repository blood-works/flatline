import type { DocPage } from "./model.ts";
import { shell, test } from "./model.ts";
import * as source from "./excerpts.ts";

export const crashTest = test("Exercise the worker crash and reconciliation", "sim-core/sim_core_tests.blood", "inject_crash_pod consumes");

export const payment: DocPage = {
  slug: "payment-recovery",
  shortTitle: "Payment recovery",
  title: "Recover an interrupted payment",
  summary: "Two orders reach checkout. One ships. The other customer sees a charge, but the worker never gets the receipt. Run both orders locally and prove why the second one must wait while the first keeps moving.",
  diagram: {
    caption: "Payment recovery · Attempt 1",
    payment: true,
    paths: [["Charge requested", "Outcome unknown", "Capture verified"]],
  },
  sections: [
    {
      id: "experiment",
      heading: "When is another attempt safe?",
      paragraphs: [
        "Open a walkthrough and choose Crash a worker. Flatline runs the compiled Blood simulator in your browser, then pauses the view at the crash. Step by tick or jump to Probe to see which evidence lets the workflow continue.",
        "Start with a [lost debit reply](/replay/payments.account-transfer?scenario=Two%20crash%20points). The ledger has already moved the money. Now [interrupt an index write](/replay/documents.review-and-index?scenario=Reviewer%20correction). The worker stopped before writing. Each run ends with one effect. Only the index write needs a second attempt.",
        "Compare [a shipment](/replay/retail.order-fulfilment?scenario=Shipping%20refused) with [one child in a batch](/replay/data.partitioned-import?scenario=Selective%20replay). The crash simulation uses its own seed and inputs. Switch to Agent brief at any tick to share the observations and the reproduction instructions.",
      ],
      code: crashTest,
      callout: { tone: "warn", title: "The simulator owns every receipt.", body: "Its in-memory world can establish that an effect never happened. A missing result from a real provider may be delayed. Keep the intent parked until you can rule out a late commit." },
    },
    {
      id: "demo",
      heading: "Run the native demo",
      paragraphs: [
        "From the [Flatline checkout](https://github.com/blood-works/flatline), use a fresh shell with [Blood 0.0.28 and Clang 16+](/docs/quickstart#prerequisites). Clearing the store settings selects an empty in-memory SQLite database. No money changes hands.",
      ],
      code: shell("Start the demo on loopback", `unset FLATLINE_PG_URL FLATLINE_SQLITE_PATH
blood pkg fetch
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo`),
      callout: { tone: "info", title: "Open the [control room](http://127.0.0.1:8080/).", body: "Leave the process running. The [demo executor](https://github.com/blood-works/flatline/blob/main/examples/demo/server.blood) simulates a crash on the first charge for demo-crash-1. It returns an uncertain outcome directly. The [lease expiry test](/docs/agents#reproduce) exercises a missing worker separately." },
    },
    {
      id: "unknown",
      heading: "Inspect the interruption",
      paragraphs: [
        "The customer’s report is a clue. Only the provider can confirm the charge. Select `order:demo-crash-1` and find `charge_payment` under Activity Intents. Match its idempotency key to `unknown_charge_key` in the decoded order state. Expect one attempt and zero retries. You can also read the same records from a second shell.",
      ],
      table: {
        caption: "After the runner processes both orders",
        columns: ["Workflow", "Order phase", "Payment activity"],
        rows: [["order:demo-ok-1", "Completed", "Succeeded"], ["order:demo-crash-1", "Charging", "UnknownOutcome"]],
      },
      examples: [
        shell("Read the parked intent and its workflow", `base=http://127.0.0.1:8080/admin/v1
curl -fsS "$base/intents/unknown-outcomes"
curl -fsS "$base/workflows/order%3Ademo-crash-1"`),
        source.unknown,
      ],
      callout: { tone: "info", title: "Why the order stays in Charging", body: "`accept_quiet` saves the key without emitting another payment command. [Trace this rule with your agent](/docs/agents#inspect) or inspect the [worker safety rules](/docs/architecture#safety-invariants)." },
    },
    {
      id: "decision",
      heading: "Verify the payment",
      paragraphs: [
        "In an integration, an authorised operator checks the provider’s record for the original key, account, amount and reference. A timeout or an incomplete lookup cannot establish that nothing happened. Keep the intent unresolved if the evidence conflicts or the first worker could still submit.",
        "For this local exercise only, assume capture was confirmed. Under Parked UnknownOutcome Intents, match the key for `order:demo-crash-1` and choose Confirm Succeeded. The demo supplies a simulated payment ID.",
      ],
      table: {
        caption: "Choose one outcome only when the evidence supports it",
        columns: ["Provider evidence", "Control room action", "Result"],
        rows: [
          ["Capture confirmed", "Confirm Succeeded", "Record the payment ID and continue to shipping."],
          ["Definitely never executed", "Confirm Not Executed", "Return to Pending. A worker can claim the activity again."],
          ["Definitive failure", "Confirm Failed", "Record the reason and start releasing the reservation."],
          ["Unclear or still processing", "Leave unresolved", "Preserve the key and escalate. Do not replay."],
        ],
      },
      callout: { tone: "warn", title: "Keep the agent’s role explicit.", body: "An agent can reproduce the local test and summarise redacted evidence. A coding task gives it no authority to reconcile a live charge." },
    },
    {
      id: "audit",
      heading: "Check the audit log",
      paragraphs: [
        "Find `ActivityReconciled` for the same key and verify that the charge succeeded on attempt 1. After shipping, the order should read `Completed` with payment ID `pay-reconciled-demo-crash-1`. Stop the demo with Ctrl+C to discard its database.",
        "The automated test uses a separate order, `ord-crash-1`. It supplies a synthetic receipt through the admin API and checks that the runner finishes shipping and clears the unresolved key.",
      ],
      examples: [
        shell("Read the ordered audit entries before shutdown", "curl -fsS http://127.0.0.1:8080/admin/v1/workflows/order%3Ademo-crash-1/audit"),
        source.paymentReceipt, source.paymentResult,
        test("Run the complete order test", "examples/demo/demo_tests.blood", "parks crashed charge"),
      ],
      callout: { tone: "warn", title: "Keep this exercise local.", body: "Blood 0.0.28 is pre-alpha and its cryptography and TLS bindings remain unaudited. Use the [recovery drills](/docs/operations) to check separate failure modes." },
    },
  ],
};

export const machines: DocPage = {
  slug: "state-machines",
  shortTitle: "State machines",
  title: "Model a document review",
  summary: "The same document lands in a queue twice. Extraction costs money each time. The test has to count commands because two bills can leave exactly the same final state as one.",
  diagram: {
    caption: "Selected paths through DocMachine from Reading",
    paths: [
      ["Extracted", "ReviewPending", "NotifyReview"],
      ["UncertainReceipt", "Uncertain", "No command"],
      ["Start again", "Rejected", "Still Reading"],
    ],
  },
  sections: [
    {
      id: "step", heading: "Write the decision before the worker",
      paragraphs: [
        "Start in `state/state_tests.blood`. The machine starts in `Queued`. A Start event puts it in Reading and emits ExtractEvidence. The step function below handles the next event. It has no database or network access.",
        "`accept` returns a new state with commands. `accept_quiet` changes state without issuing a command. Use `reject` for an invalid request and `ignore` for a harmless late event, such as extraction after cancellation.",
      ],
      examples: [source.reading, test("Run the first transition", "state/state_tests.blood", "accepts valid start")],
    },
    {
      id: "duplicates", heading: "Test the second request",
      paragraphs: [
        "Asserting the final state alone would miss a second billable command. The test checks the decision and replays the event through `run_events` to inspect the complete command list.",
      ],
      examples: [source.duplicate, test("Reproduce the duplicate", "state/state_tests.blood", "prevents duplicate start")],
    },
    {
      id: "verify", heading: "Explore the model and render its statechart",
      paragraphs: [
        "The machine’s `events` method supplies enabled moves. The test checks that exploration finishes, visits six states and actually follows edges. The duplicate request is intentionally outside those moves, so keep its direct test.",
        "The excerpt ends at the first chart assertions. The suite also mutates the model to ensure it catches a broken invariant. A sampled run or a rendered chart alone cannot establish an exhaustive result.",
      ],
      examples: [source.verify, test("Run the complete model suite", "state/state_tests.blood")],
      callout: { tone: "info", title: "Scope of the result", body: "This finite model checks the decisions you described. Use [durable workflow tests](/docs/durable-workflows) for concurrent claims, receipt loss and recovery." },
    },
  ],
};

export const durable: DocPage = {
  slug: "durable-workflows",
  shortTitle: "Durable workflows",
  title: "Persist work before dispatch",
  summary: "If a worker calls a paid service and crashes before recording the request, its replacement has no safe starting point. Follow one document from intake to receipt and close that gap before dispatch.",
  diagram: { caption: "A successful extraction", paths: [["Start event", "Commit intent", "Claim ticket", "Save receipt"]] },
  sections: [
    {
      id: "identity", heading: "Choose two kinds of identity",
      paragraphs: [
        "The examples use the fixtures and imports in `workflow/workflow_tests.blood`. In its happy path, a test clock and Store.Memory surround the calls. For a restart, use [file-backed storage](/docs/operations#restart).",
        "A submission key maps repeated requests to the same workflow. Submitting doc-hash-1 with a different proposed ID returns the original wf-1. In a real application, scope this key to the tenant and business operation and check that duplicate payloads agree.",
        "Each activity gets a separate idempotency key derived from workflow ID, revision, command index and activity name. Keep that key stable across attempts. The provider needs to honour it or supply an authoritative lookup.",
      ],
      examples: [source.create, test("Check submission deduplication", "workflow/workflow_tests.blood", "dedupes create_workflow")],
    },
    {
      id: "commit", heading: "Save a command and a deadline together",
      paragraphs: [
        "The third argument to `apply_event` is the schema version. The engine loads the current revision and checks it on commit. An accepted Start moves the workflow from revision 0 to 1, schedules one extraction and records a one-minute timer.",
        "The command encoder translates the decision into work for a named queue. On a revision conflict, reload and re-evaluate the event. Calling the provider before the commit could leave an effect with no corresponding record.",
      ],
      examples: [source.apply, test("Run the workflow from creation through the outbox", "workflow/workflow_tests.blood", "happy path applies event")],
    },
    {
      id: "ticket", heading: "Settle each dispatch ticket",
      paragraphs: [
        "A claim records InFlight and returns a linear `DispatchTicket`. Pass it to `complete_activity` on success, a failure helper for a known failure or `mark_unknown_outcome` when a request may have reached the provider. Use `try` and handle every branch before returning from fallible work.",
        "These are independent excerpts. The first worker loses the reply. The second example uses a verified four-page result for another request. The store emits a signal alongside the update so the workflow can process the result later.",
      ],
      examples: [source.lost, source.receipt],
    },
    {
      id: "fencing", heading: "Reject an old worker’s result",
      paragraphs: [
        "Here the test establishes that attempt 1 never executed. Only then may a worker claim attempt 2. The first worker’s update now fails with `StaleAttempt`. The retry counter stays at zero. Dead-letter replay can reset the retry schedule while the attempt number continues to fence old claims.",
      ],
      examples: [source.fence, test("Check both workers", "workflow/workflow_tests.blood", "ConfirmedNotExecuted preserves"), test("Check the independent replay path", "workflow/workflow_tests.blood", "DLQ replay grants")],
      callout: { tone: "warn", title: "A fence protects the store.", body: "A late worker may still reach an external service. Use the original provider key and [check the evidence](/docs#decision) before allowing a new dispatch." },
    },
  ],
};

export const routing: DocPage = {
  slug: "ai-review",
  shortTitle: "AI and human review",
  title: "Route uncertain AI results",
  summary: "An extraction model can suggest a company name. A deterministic policy decides whether to advance, try another extractor or ask a reviewer. Test that policy without contacting a model.",
  diagram: { caption: "Default decisions at the final OCR tier, with translation next", paths: [
    ["8,500–10,000", "Advance", "Translate"],
    ["5,000–8,499", "EscalateHuman", "Wait for review"],
    ["0–4,999", "DeadLetter", "Investigate"],
  ] },
  sections: [
    {
      id: "policy", heading: "Make the boundary testable",
      paragraphs: [
        "`ConfidencePolicy` uses basis points from 0 to 10,000. At 8,500 the default policy advances, or completes if there is no next stage. Below that score it tries the next tier while one remains. At tier 2, the lower threshold separates human review from dead-letter handling.",
        "These are library defaults. Calibrate them against labelled cases and the cost of a wrong decision. A high score cannot grant permission to send a payment or publish a document.",
      ],
      examples: [source.threshold, source.fallback, source.review],
    },
    {
      id: "approval", heading: "Preserve the decision across an outage",
      paragraphs: [
        "In the [enrichment example](/statecharts#enrichment), a reviewer corrects the name. The service goes down before submission. The worker restores the approved input and waits for the retry timer. This illustration uses synthetic events and an in-memory checkpoint.",
        "For your own integration, bind approval to the document version, approved fields and reviewer identity. If those inputs change, request fresh review. If submission might already have happened, look up the original operation before doing any more work.",
      ],
      diagram: { caption: "Choose by delivery evidence, independently of the model score", paths: [
        ["Known unsent", "Wait for timer", "Submit approved input"],
        ["Reply lost", "UnknownOutcome", "Verify original key"],
      ] },
      code: test("Test the routing boundaries", "patterns/pipeline_tests.blood", "evaluate_confidence_route handles"),
    },
    {
      id: "pipeline", heading: "Follow a batch through a restart",
      paragraphs: [
        "The native legal pipeline suite combines slow OCR, a heartbeat, human approval and a batch with a dead-lettered child. The file-backed test reopens SQLite and checks the tracker and child audit trails. Ask the coding agent to identify which records survive and which reviewer inputs the application still has to capture.",
      ],
      examples: [
        test("Run the native pipeline scenarios", "patterns/e2e_legal_pipeline_tests.blood"),
        test("Check convergence after a child replay", "workflow/workflow_tests.blood", "parent-child batch barrier"),
      ],
    },
  ],
};
