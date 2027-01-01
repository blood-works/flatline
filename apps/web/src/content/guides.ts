import type { DocPage } from "./model.ts";
import { shell, test } from "./model.ts";
import * as source from "./excerpts.ts";

export const crashTest = test("Exercise the worker crash and reconciliation", "packages/sim-core/tests/sim_core_tests.blood", "inject_crash_pod consumes");

export const payment: DocPage = {
  slug: "payment-recovery",
  shortTitle: "Payment recovery",
  title: "Did the customer pay twice?",
  summary: "The bank takes the money. The checkout loses the reply. A customer refreshes the page while a replacement worker takes over. In this example the customer pays once, their order waits for confirmation and other orders keep moving.",
  diagram: {
    caption: "One payment attempt, even after the worker disappears",
    payment: true,
    paths: [["Charge requested", "Outcome unknown", "Capture verified"]],
  },
  sections: [
    {
      id: "experiment",
      heading: "What should the customer see?",
      paragraphs: [
        "“We’re checking your payment” tells the customer why the order is waiting. “Payment failed, try again” could invite a second charge. The business chooses how long customers should wait before support steps in.",
        "The agent builds that distinction into the service. A [Bun checkout](/docs/quickstart#bun) can keep showing the existing order while the Blood service records what happened. Flatline keeps the original payment request and blocks another worker from charging it again while the result is unknown.",
        "The [worker crash lesson](/academy/worker-crash#decision-code) illustrates the difference between losing a reply and losing the payment. A separate [document example](/replay/documents.review-and-index?scenario=Reviewer%20correction) shows a worker that stopped before writing. Only the latter needs another attempt.",
      ],
      code: crashTest,
      callout: { tone: "warn", title: "Why the distinction matters.", body: "The simulator knows whether the payment happened. A real bank may take time to answer. A missing receipt alone cannot authorise another charge." },
    },
    {
      id: "demo",
      heading: "One checkout waits. The shop stays open.",
      guarantee: {
        given: "A fresh seeded demo with demo-ok-1 and demo-crash-1.",
        required: "The healthy order completes. The affected order stays in Charging with its original key, attempt 1 and zero retries until explicit reconciliation.",
        forbidden: "A replacement charge while the outcome is unknown.",
        excludes: "Real bank execution, process death and production availability. The fixture returns an uncertain result directly.",
      },
      paragraphs: [
        "A worker has lost the answer for one order. Stopping the entire payments queue would delay every shopper. In the example, Flatline holds the uncertain charge and lets the next eligible order finish.",
      ],
      code: shell("Start the demo on loopback", `unset FLATLINE_PG_URL FLATLINE_SQLITE_PATH
blood pkg fetch
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo`),
      callout: { tone: "info", title: "Two ways to lose a reply.", body: "The [local service](https://github.com/blood-works/flatline/blob/main/apps/demo/server.blood) reports uncertainty directly. When a worker disappears altogether, [its lease expires](/docs/agents#reproduce) and recovery also holds the unfinished payment." },
    },
    {
      id: "unknown",
      heading: "How the agent prevents a second charge",
      paragraphs: [
        "The agent connects the bank request to one order using a stable key. In the example, `charge_payment` and `unknown_charge_key` must refer to the same request. The order remains in `Charging` because there is no confirmed answer yet.",
      ],
      table: {
        caption: "Two synthetic orders in the same service",
        columns: ["Workflow", "Order phase", "Payment activity"],
        rows: [["order:demo-ok-1", "Completed", "Succeeded"], ["order:demo-crash-1", "Charging", "UnknownOutcome"]],
      },
      examples: [
        shell("Read the parked intent and its workflow", `base=http://127.0.0.1:8080/admin/v1
curl -fsS "$base/intents/unknown-outcomes"
curl -fsS "$base/workflows/order%3Ademo-crash-1"`),
        source.unknown,
      ],
      callout: { tone: "info", title: "Why the order stays in Charging", body: "The Blood decision uses `accept_quiet` to save the key without issuing another payment command. An [agent tracing the callers](/docs/agents#inspect) can check that the [worker](/docs/architecture#safety-invariants) respects the same rule." },
    },
    {
      id: "decision",
      heading: "Who can release the order?",
      paragraphs: [
        "The business decides which provider record counts as confirmation and who may act on it. An authorised operator matches the key, account, amount and reference. If records conflict or a late submission is still possible, the charge stays unresolved.",
        "In the example, the bank confirms the original charge. Once the service records that receipt, the warehouse can ship without asking the bank to move money again.",
      ],
      table: {
        caption: "What each answer from the bank permits",
        columns: ["Bank response", "Authorised decision", "Customer outcome"],
        rows: [
          ["Capture confirmed", "Accept the receipt", "Shipping can proceed on the original payment."],
          ["Never executed and no late submission possible", "Allow another attempt", "The order can return to the payment queue."],
          ["Definitive failure", "Record the failure", "The stock reservation can be released."],
          ["Still processing", "Keep the request on hold", "Support can investigate without risking another charge."],
        ],
      },
      callout: { tone: "warn", title: "Authority stays with the business.", body: "An agent can reproduce the local test and summarise redacted evidence. A coding task gives it no authority to reconcile a live charge." },
    },
    {
      id: "audit",
      guarantee: {
        given: "The synthetic crashed order and a confirmed receipt for its original charge key.",
        required: "Reconcile the original activity, retain the payment ID, clear the unresolved key and complete shipping.",
        forbidden: "A new charge as part of recording the receipt.",
        excludes: "Provider authentication, inconsistent bank records and authority to reconcile live money.",
      },
      heading: "The parcel ships on the first payment",
      paragraphs: [
        "The customer gets their order. The original payment still shows one attempt and zero retries. Flatline records `ActivityReconciled` against the same key and the order reaches `Completed`.",
        "The coding agent checks the recovery path with a separate synthetic order, `ord-crash-1`. A receipt supplied through the admin API lets shipping finish and clears the unresolved key.",
      ],
      examples: [
        shell("Read the ordered audit entries before shutdown", "curl -fsS http://127.0.0.1:8080/admin/v1/workflows/order%3Ademo-crash-1/audit"),
        source.paymentReceipt, source.paymentResult,
        test("Run the complete order test", "apps/demo/tests/app/recovery_tests.blood", "parks crashed charge"),
      ],
      callout: { tone: "warn", title: "Scope of the example.", body: "Blood 0.0.28 is pre-alpha and its cryptography and TLS bindings remain unaudited. The [operations guide](/docs/operations) covers storage failures and service availability separately." },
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
        "In `packages/state/state_tests.blood` the machine starts in `Queued`. A Start event puts it in Reading and emits ExtractEvidence. The step function below handles the next event. It has no database or network access.",
        "`accept` returns a new state with commands. `accept_quiet` changes state without issuing a command. Use `reject` for an invalid request and `ignore` for a harmless late event, such as extraction after cancellation.",
      ],
      examples: [source.reading, test("Run the first transition", "packages/state/state_tests.blood", "accepts valid start")],
    },
    {
      id: "duplicates", heading: "Test the second request",
      guarantee: {
        given: "Two Start events for the same document.",
        required: "A single ExtractEvidence command across the event trace.",
        forbidden: "Billing the extraction twice through a second command.",
        excludes: "Delivery to a provider or duplicate billing outside the machine.",
      },
      paragraphs: [
        "Asserting the final state alone would miss a second billable command. The test checks the decision and replays the event through `run_events` to inspect the complete command list.",
      ],
      examples: [source.duplicate, test("Reproduce the duplicate", "packages/state/state_tests.blood", "prevents duplicate start")],
    },
    {
      id: "verify", heading: "Explore the model and render its statechart",
      paragraphs: [
        "The machine’s `events` method supplies enabled moves. The test checks that exploration finishes, visits six states and actually follows edges. The duplicate request is intentionally outside those moves, so keep its direct test.",
        "The excerpt ends at the first chart assertions. The suite also mutates the model to ensure it catches a broken invariant. A sampled run or a rendered chart alone cannot establish an exhaustive result.",
      ],
      examples: [source.verify, test("Run the complete model suite", "packages/state/state_tests.blood")],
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
        "The examples use the fixtures and imports under `packages/workflow/tests/`. In the happy path, a test clock and Store.Memory surround the calls. For a restart, use [file-backed storage](/docs/operations#restart).",
        "A submission key maps repeated requests to the same workflow. Submitting doc-hash-1 with a different proposed ID returns the original wf-1. In a real application, scope this key to the tenant and business operation and check that duplicate payloads agree.",
        "Each activity gets a separate idempotency key derived from workflow ID, revision, command index and activity name. Keep that key stable across attempts. The provider needs to honour it or supply an authoritative lookup.",
      ],
      examples: [source.create, test("Check submission deduplication", "packages/workflow/tests/memory_core_tests.blood", "dedupes create_workflow")],
    },
    {
      id: "commit", heading: "Save a command and a deadline together",
      paragraphs: [
        "The third argument to `apply_event` is the schema version. The engine loads the current revision and checks it on commit. An accepted Start moves the workflow from revision 0 to 1, schedules one extraction and records a one-minute timer.",
        "The command encoder translates the decision into work for a named queue. On a revision conflict, reload and re-evaluate the event. Calling the provider before the commit could leave an effect with no corresponding record.",
      ],
      examples: [source.apply, test("Run the workflow from creation through the outbox", "packages/workflow/tests/doc_machine_tests.blood", "happy path applies event")],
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
      guarantee: {
        given: "Attempt 1 is confirmed not executed and attempt 2 is claimed.",
        required: "Reject the old worker update with StaleAttempt.",
        forbidden: "Overwriting the newer attempt with an older result.",
        excludes: "A late external request outside the store.",
      },
      paragraphs: [
        "Here the test establishes that attempt 1 never executed. Only then may a worker claim attempt 2. The first worker’s update now fails with `StaleAttempt`. The retry counter stays at zero. Dead-letter replay can reset the retry schedule while the attempt number continues to fence old claims.",
      ],
      examples: [source.fence, test("Check both workers", "packages/workflow/tests/intent_recovery_tests.blood", "ConfirmedNotExecuted preserves"), test("Check the independent replay path", "packages/workflow/tests/intent_recovery_tests.blood", "DLQ replay grants")],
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
      code: test("Test the routing boundaries", "packages/patterns/tests/unit/pipeline_route_tests.blood", "evaluate_confidence_route handles"),
    },
    {
      id: "pipeline", heading: "Follow a batch through a restart",
      paragraphs: [
        "The native legal pipeline suite combines slow OCR, a heartbeat, human approval and a batch with a dead-lettered child. The file-backed test reopens SQLite and checks the tracker and child audit trails. Ask the coding agent to identify which records survive and which reviewer inputs the application still has to capture.",
      ],
      examples: [
        test("Run the native pipeline scenarios", "packages/patterns/tests/e2e/legal_pipeline_tests.blood"),
        test("Check convergence after a child replay", "packages/workflow/tests/concurrency_barrier_tests.blood", "parent-child batch barrier"),
      ],
    },
  ],
};
