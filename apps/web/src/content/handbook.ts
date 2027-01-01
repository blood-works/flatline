import * as source from "./excerpts.ts";
import { handbook } from "./generated.ts";
import { repo, shell, test, type DocPage, type DocSection } from "./model.ts";
import { excerpts } from "../catalogue/generated/excerpts.ts";
import { machines } from "../catalogue/pilot.ts";

export const packages: DocPage[] = handbook.api.map(({ name, entries, folder, caps }) => ({
  slug: "api/" + name.replaceAll(".", "-"),
  shortTitle: name,
  title: name,
  summary: "The package manifest in " + folder + "/ declares " + (caps === "[]" ? "no host capabilities" : "capabilities " + caps) + ". Select a symbol for its permanent link or follow the source for the implementation.",
  sections: entries.map(({ name, sig, doc, file, kind }) => ({
    id: name,
    heading: name,
    paragraphs: doc ? [doc] : [],
    code: { label: kind + " declaration", language: "blood", code: sig, source: file, declaration: true },
  })),
}));

export const packageIndex: DocSection = {
  id: "packages",
  heading: "Browse the workspace",
  paragraphs: [
    "Blood supplies the public signatures and comments. Each symbol has a permanent link and each package has a Markdown edition. The [cookbook](/docs/cookbook) connects the declarations to tested examples.",
  ],
  bullets: packages.map((p) => "[" + p.title + "](/docs/" + p.slug + ") · " + p.sections.length + " declarations"),
};

const publisher = "packages/workflow/tests/handbook_tests.blood";
const split = handbook.publisher.indexOf("priv fn publish_event");

export const tools: DocPage = {
  title: "One approval, one publication",
  slug: "agent-tools", shortTitle: "Agent tool calls",
  summary: "An agent proposes publishing a report. A reviewer approves version 1 twice. The publisher accepts it but the reply disappears. The workflow holds the request until a receipt settles whether the report was published.",
  diagram: { caption: "One report version, one authorised request", paths: [
    ["Draft", "Approve", "Waiting", "Publish once"],
    ["Waiting", "Approve again", "Waiting", "No command"],
    ["Waiting", "Verified receipt", "Published", "No command"],
  ] },
  sections: [
    {
      id: "machine", heading: "Separate approval from execution",
      guarantee: {
        given: "Two approvals of the same immutable report version.",
        required: "Emit Publish once and wait for the receipt.",
        forbidden: "A second publish command for the duplicate approval.",
        excludes: "Authentication, durable storage or actual provider delivery.",
      },
      paragraphs: [
        "A coding agent can check the approval rule and the missing receipt together in [one Blood test file](" + repo + "/blob/main/" + publisher + ").",
        "Imagine a report that must reach a regulator before noon. At 11:58 the reviewer clicks Approve twice. A second email would contain the same report but look like a separate filing. Each instance represents a single immutable report version. The step function takes a state and an event. Only approval in Draft emits a tool command. The pure test counts commands, so an accidental second Publish fails even if the final state looks right.",
      ],
      examples: [
        { label: "Part 1 of 2 · Machine and pure test", language: "blood", code: handbook.publisher.slice(0, split).trimEnd(), source: publisher },
        test("Check the approval rule", publisher, "one tool call"),
      ],
    },
    {
      id: "receipt", heading: "Lose the reply deliberately",
      paragraphs: [
        "At 11:59 the publisher accepts the report. The worker never sees the receipt. The second test adds a clock and a memory store. It claims the publish intent, marks the missing acknowledgement and tries to claim from another worker. The test must fail if that worker receives a ticket. The fixture then supplies a verified receipt and delivers the corresponding event directly.",
        "Watch the two records separately. The workflow remains Waiting while its activity is UnknownOutcome. Confirming success settles the activity. Delivering Receipt advances the workflow to Published.",
      ],
      examples: [
        { label: "Part 2 of 2 · Intent and recovery test", language: "blood", code: handbook.publisher.slice(split), source: publisher },
        test("Run the complete file", publisher),
      ],
      callout: { tone: "warn", title: "What the fixture supplies", body: "The test simulates the tool, reviewer and provider evidence. It uses volatile storage. A deployed application must authenticate approval, bind the exact report version to the key, persist it, verify the external receipt and consume the outbox signal through a trusted driver. Never accept a model’s assertion of success as proof." },
    },
    {
      id: "assignment", heading: "Give the agent a negative case",
      paragraphs: ["Review the test against the original business rule. A second worker must still be able to process unrelated reports. Check the [worker limits](/docs/operations#limits) separately."],
      code: { language: "text", label: "Test-only task", code: `In packages/workflow/tests/handbook_tests.blood add a test for Receipt before Approve.
Assert rejection, unchanged Draft and zero commands.
Run the whole file. Return the assertion, test counts and diff.
Use synthetic data only. Do not change the machine or call a provider.` },
    },
  ],
};

function machineTest(symbol: string) {
  const test = excerpts[symbol]?.match(/^test "[^"]+" \{[^]*?^\}/m)?.[0];
  if (!test?.startsWith('test "' + symbol + " ")) throw Error("Missing catalogue test " + symbol);
  return test;
}

export const cookbook: DocPage = {
  slug: "cookbook", title: "Workflow cookbook", shortTitle: "Cookbook",
  summary: "A customer presses Pay twice. Two workers reach for the same unit of stock. An editor changes a document halfway through approval. Each synthetic example gives the agent a command to protect and a failure to test.",
  sections: [
    ...machines.map((item) => ({
      id: item.id, heading: item.title,
      paragraphs: [item.summary, item.invariant, item.reference.scope],
      diagram: { caption: item.scenarios[0].name, paths: [[item.initial, ...item.scenarios[0].events, item.scenarios[0].end]] },
      examples: [
        { label: item.reference.symbol + " test", language: "blood", source: item.reference.test, code: machineTest(item.reference.symbol) },
        test("Run " + item.reference.symbol, item.reference.test, item.reference.symbol),
      ],
    })),
    {
      id: "agent", heading: "Recover an autonomous tool call",
      paragraphs: ["[Publish a report](/docs/agent-tools) and lose the acknowledgement. A duplicate approval emits no new intent. A second worker sees no claim until an explicit reconciliation. The verified result belongs to attempt 1."],
      code: test("Reproduce the lost tool reply", publisher, "lost tool reply"),
    },
    {
      id: "messages", heading: "Recover a missed notification",
      paragraphs: ["Consider an emergency message relay. A worker can reclaim an unacknowledged internal signal after expiry. The test verifies that the old lease excludes competitors, the new owner receives the same signal ID and acknowledgement prevents redelivery. It does not prove receipt by a person. Treat sending an external message as a separate activity."],
      diagram: { caption: "Internal signal delivery in the test", paths: [["Lease at 100", "Blocked at 599", "Reclaim at 600", "Acknowledge"]] },
      examples: [source.signalLease, test("Check the lease boundary", "packages/workflow/tests/memory_intents_tests.blood", "claim_pending_signals leases")],
    },
    {
      id: "dispatch", heading: "Protect a supply dispatch",
      paragraphs: ["For a relief shipment, a second carrier booking could divert scarce capacity. Apply the [handover rule](/docs/cookbook#retail.carrier-handover) and require the original scan. In the ERP simulation, a duplicate dispatch confirmation must cause only one stock movement and one completion."],
      code: test("Check duplicated confirmation", "apps/sim/tests/rail/delivery_tests.blood", "duplicate dispatch confirmation"),
    },
    {
      id: "manufacturing", heading: "Keep a second production line moving",
      paragraphs: ["A blocked supplier should not hold up a separate destination. The order simulation exercises this scheduling rule. It can bypass one blocked peer while preserving the order of requests to that peer. Apply the rule to independent production lines only where their inventory constraints allow it."],
      code: test("Check per-destination order", "apps/sim/tests/rail/delivery_tests.blood", "skips a blocked peer"),
    },
    {
      id: "maintenance", heading: "Choose a missed maintenance policy",
      paragraphs: ["After an outage, decide whether to process each missed inspection or wait for the next scheduled window. The timer test compares CatchUp with SkipToNext. Neither choice authorises an agent to restart physical equipment."],
      examples: [source.missedTicks, test("Compare missed ticks", "packages/workflow/tests/cron_coord_tests.blood", "SkipToNext vs CatchUp")],
    },
    {
      id: "settlement", heading: "Settle a transfer after a delayed webhook",
      paragraphs: ["The financial saga reconciles an uncertain transfer, handles the settlement signal and cancels the outstanding deadline. Check the original key before resolving a transfer. Keep compensation auditable even when it fails."],
      code: test("Check the settlement and timer", "packages/patterns/tests/e2e/financial_reconcile_tests.blood", "settles via webhook"),
    },
    {
      id: "parallel", heading: "Collect two agents’ results",
      paragraphs: ["Model each agent task as a child with a stable ID. A barrier reports when both children have outcomes. A report can include a dead letter. If the failed task later succeeds, consume the revised report without repeating the other child’s work. Gate publication on success counts, not completion alone."],
      diagram: { caption: "Two reports for one barrier", paths: [["Child 1 succeeds", "Child 2 dead-lettered", "Revision 1"], ["Child 2 recovered", "Two successes", "Revision 2"]] },
      examples: [source.report, test("Check both report revisions", "packages/workflow/tests/concurrency_barrier_tests.blood", "parent-child batch barrier")],
    },
    {
      id: "documents", heading: "Keep an AI review across a restart",
      paragraphs: ["Route uncertain OCR through [human review](/docs/ai-review). The SQLite fixture reopens a converged batch and checks the child audit records. Compare that with the [long-running saga](/docs/cookbook#settlement), where settlement can arrive before a deadline."],
      code: test("Reopen the review batch", "packages/patterns/tests/e2e/legal_sqlite_tests.blood", "persists converged"),
    },
  ],
};

export const storage: DocPage = {
  slug: "storage", title: "Choose and verify a store", shortTitle: "Storage",
  summary: "Keep the business machine unchanged while moving from a deterministic test to disk or shared storage. Check what survives a restart and what prevents two workers from committing the same decision.",
  sections: [
    {
      id: "choice", heading: "Choose the failure boundary",
      paragraphs: ["A Store owns snapshots, activity intents, timers, signals, barriers and the audit log. The [Store declaration](/docs/api/flatline-workflow#flatline.workflow.Store) lists the operations an adapter must provide."],
      table: { caption: "Where each test gets its evidence", columns: ["Store", "Use", "Verify separately"], rows: [
        ["Memory", "Pure tests with injected write faults", "No process durability"],
        ["SQLite", "Local file with WAL and full synchronisation", "Volume persistence, backups and free space"],
        ["PostgreSQL", "Multiple workers and independent transactions", "Pool capacity, concurrent claims, restore and failover"],
      ] },
      code: test("Inject an atomic write failure", "packages/workflow/tests/memory_guards_tests.blood", "fail_next injects"),
    },
    {
      id: "sqlite", heading: "What survives a restart?",
      paragraphs: ["The agent checks how the store behaves when two updates conflict. The test clears the database between traces, so it belongs in an isolated temporary directory."],
      examples: [
        { label: "Provide a test clock and SQLite layer", source: "packages/stores/sqlite/tests/core/conformance_tests.blood", language: "blood", code: `let store = flatline.store.sqlite.Store.open(db_path)?
defer flatline.store.sqlite.Store.close(move store)
provide {
    std.sys.Clock.Test
    flatline.store.sqlite.Store.Sqlite(store.handle())
} {
    flatline.store.conformance.verify_store_conformance({ =>
        assert (try store.clear()).is_ok()
    })
}` },
        test("Replay the file-backed contract", "packages/stores/sqlite/tests/core/conformance_tests.blood", "file-backed store passes"),
        test("Check rollback on conflict", "packages/stores/sqlite/tests/core/commit_tests.blood", "roll back atomically"),
      ],
    },
    {
      id: "postgres", heading: "Share work across processes",
      paragraphs: [
        "PostgreSQL uses row locks and SKIP LOCKED for concurrent claims. Wire crypto and TLS providers at the binary root. The library takes its dependencies through services. Inspect [the adapter](/docs/api/flatline-store-pg) and its [PostgreSQL 16 integration tests](" + repo + "/blob/main/packages/stores/pg/tests/core/init_conformance_tests.blood).",
        "The command below exercises input validation offline. Live conformance requires a disposable PostgreSQL instance. The separate CI job creates one, configures FLATLINE_PG_URL and runs the pg tag. Plaintext test providers belong only in that isolated environment.",
      ],
      code: test("Check invalid URLs without connecting", "packages/stores/pg/tests/core/validators_tests.blood", "pg open_url rejects"),
    },
    {
      id: "custom", heading: "Verify a custom adapter",
      paragraphs: ["An agent adapting a new store can check the implementation against the same [conformance harness](/docs/api/flatline-store-conformance) with a reset callback on an isolated backend. Test rollback, stale ownership, ordering and idempotent signals. Add separate restart and concurrent-claim tests on your storage engine."],
      diagram: { caption: "Contract replay", paths: [["Reset fixture", "Replay trace", "Observe store", "Compare model"]] },
      code: shell("Inspect the harness signature", "blood --frozen --json show --sig flatline.store.conformance.verify_store_conformance"),
    },
  ],
};

export const verification: DocPage = {
  slug: "verification", title: "How an agent catches its own mistakes", shortTitle: "Verification",
  summary: "A test can pass even when recovery is broken. An agent can deliberately introduce a defect in an isolated model and check that the test catches it before relying on the result.",
  sections: [
    {
      id: "model", heading: "Make a faulty model fail",
      paragraphs: ["In the [six-state document model](/docs/state-machines#verify), the agent checks what happens when a rule is broken on purpose. The checker should find a path that reaches the forbidden state. The result covers only the events the model describes."],
      examples: [
        test("Check the mutation gate", "packages/state/state_tests.blood", "invariant violation via mutation"),
        test("Check the liveness property", "packages/state/state_tests.blood", "liveness checks"),
      ],
    },
    {
      id: "seeds", heading: "Vary inputs and scheduling",
      guarantee: {
        given: "The documented VM seeds for the generated key and claim race tests.",
        required: "Distinct tested intent tuples have distinct keys. Exactly one worker wins the claim race.",
        forbidden: "A collision between the sampled identities or two successful owners of one claim.",
        excludes: "Other schedules, stores and failure timings.",
      },
      paragraphs: ["Two workers can reach the same job at almost the same time. The agent varies their timing and checks that only one wins. Saving the seed and compiler version lets another agent reproduce a failure. A sample cannot cover every possible schedule."],
      code: shell("Run 20 seeds per test in the VM", `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:20 packages/workflow/tests/upcast_codec_tests.blood -k 'injective across fuzzed tuples'
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm --seeds 0:20 packages/workflow/tests/concurrency_barrier_tests.blood -k 'racing to claim same'`),
    },
    {
      id: "scope", heading: "Which guarantees apply to this change?",
      paragraphs: ["A decision test can catch an extra booking instruction. It cannot tell a customer how long a delivery will take. The agent matches each claim to the relevant check and flags gaps that could affect a [service commitment](/docs/operations#availability)."],
      table: { caption: "What the agent checks", columns: ["Question", "Check", "Limit"], rows: [
        ["Could a second command escape?", "Decision and command list", "Only the supplied events"],
        ["Could two workers win?", "Seeded race and store conformance", "Selected schedules and backend"],
        ["Will it reopen?", "File restart and simulated power cuts", "Physical failures still need drills"],
        ["Can a user finish?", "Independent probes and backlog recovery", "Only the measured window"],
      ] },
      code: { label: "Review request", language: "text", code: "List claims, source paths, executed cases, skipped backends and remaining risks.\nShow one counterexample for each rule if it were removed." },
    },
  ],
};
