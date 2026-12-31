import { entry } from "./library.ts";
import { machines } from "./pilot.ts";
import { releaseGuidance } from "../content/model.ts";
import type { Scenario, Workflow } from "./types.ts";

type RecordItem = NonNullable<ReturnType<typeof entry>>;

// The same links drive handbook reading, catalogue backlinks and agent discovery.
// Pin the scenario by name so a reordered catalogue cannot change a lesson.
type Lesson = [section: string, id: string, scenario: string, question: string];
export const lessons: Lesson[] = [
  ["payment-recovery#unknown", "payments.account-transfer", "Two crash points", "Which side of a transfer can proceed after a lost reply?"],
  ["quickstart#deduplicate", "retail.order-system", "Duplicate checkout messages", "Can a repeated checkout send two parcels?"],
  ["agents#inspect", "retail.carrier-handover", "Wrong parcel", "What happens if the scan belongs to another parcel?"],
  ["catalogue#custody", "retail.parcel-dispatch", "Missing scan", "Who has parcel 64?"],
  ["catalogue#reversal", "retail.order-system", "Duplicate depot receipt", "What stops a second refund?"],
  ["catalogue#inspection", "retail.depot-reversal", "Damaged parcel", "Can a refunded item go back on sale?"],
  ["catalogue#release", "sync-stack.drawing-release", "Superseded during upload", "Who can publish edition 7 after edition 8 arrives?"],
  ["catalogue#boundary", "integrations.sqs-batch-send", "Second failed", "Which message still needs work?"],
  ["catalogue#ledger", "tigerbeetle.transfer-recovery", "Lost reply after dispatch", "Can a worker recover a bank transfer without issuing another debit?"],
  ["catalogue#interbank", "banking.interbank-close", "Late statement reversal", "Why does a $100 wire debit the customer by $102?"],
  ["state-machines#duplicates", "documents.approval-revision", "Duplicate submission", "Can the same submission open two reviews?"],
  ["durable-workflows#ticket", "resilience.backoff", "Unknown outcome", "Would another attempt be safe?"],
  ["durable-workflows#fencing", "resilience.backoff", "Old timer", "Can yesterday’s timer wake today’s worker?"],
  ["agent-tools#machine", "documents.approval-revision", "Editor wins the race", "Which version did the reviewer actually approve?"],
  ["agent-tools#assignment", "sync-stack.drawing-release", "Superseded during upload", "Can a late upload receipt publish a withdrawn edition?"],
  ["ai-review#approval", "documents.review-and-index", "Reviewer correction", "Which text reaches the index after a correction?"],
  ["storage#sqlite", "sync.google-drive-catchup", "Changed during crawl", "What must survive a restart with the cursor?"],
  ["verification#scope", "aerospace.archive-publication", "Race at publication", "What can change between validation and publication?"],
  ["operations#partition", "communications.smtp-data-transfer", "Reply lost", "Did the relay accept the message?"],
  ["operations#limits", "resilience.backoff", "Deadline missed", "Should a retry run after the business deadline?"],
  ["cookbook#messages", "communications.smtp-data-transfer", "Relay accepts", "Does relay acceptance prove delivery to a person?"],
  ["cookbook#parallel", "data.partitioned-import", "Selective replay", "Does a failed partition force every child to run again?"],
  ["architecture#safety-invariants", "retail.order-system", "Recovery blocked", "Which workflow owns an incomplete reversal?"],
  ["workflows#families", "retail.order-fulfilment", "Shipping refused", "Which completed steps must be undone?"],
  ["api-reference#native", "payments.account-transfer", "Clearing receipt missing", "Which receipt can resolve the outstanding transfer?"],
  ...machines.map((w): Lesson => ["cookbook#" + w.id, w.id, w.scenarios[0].name, w.title]),
];

export function trace(item: Workflow, scenario: Scenario) {
  let state = item.initial;
  const steps = scenario.events.map(event => {
    const options = item.edges.filter(([from, name]) => from === state && name === event);
    if (options.length !== 1) throw Error("Ambiguous or missing transition " + item.id + " " + state + " " + event);
    const [from, , guard, to, action] = options[0];
    state = to;
    return { from, event, guard, to, action };
  });
  if (state !== scenario.end) throw Error("Incorrect scenario outcome " + item.id);
  return steps;
}

export const labPath = (id: string, name: string) =>
  "/lab/" + id + "?scenario=" + encodeURIComponent(name);

export const replayPath = (id: string, name: string) =>
  "/replay/" + id + "?scenario=" + encodeURIComponent(name);

export const briefPath = (id: string, name: string) =>
  "/catalogue/v1/" + id + ".brief.json?scenario=" + encodeURIComponent(name);

export function caseStudy(id: string, name: string) {
  const item = entry(id);
  const scenario = item?.scenarios.find(s => s.name === name);
  if (!item || !scenario) throw Error("Unknown handbook scenario " + id + " / " + name);
  const root = "/catalogue/v1/" + id;
  return {
    item, scenario, steps: trace(item, scenario),
    link: {
      id, title: item.title, level: item.level, evidence: item.evidence, scenario: name,
      html: "/statecharts/catalogue/" + id + "?scenario=" + encodeURIComponent(name) + "#scenario-" + item.scenarios.indexOf(scenario),
      lab: labPath(id, name), replay: replayPath(id, name), brief: briefPath(id, name), markdown: root + ".md", mermaid: root + ".mmd", json: root + ".json",
    },
  };
}

export function linksFor(slug: string, section: string) {
  return lessons.filter(([target]) => target === slug + "#" + section)
    .map(([, id, name, question]) => ({ ...caseStudy(id, name).link, question }));
}

export function guidesFor(item: RecordItem) {
  const links = lessons.filter(([, id]) => id === item.id)
    .map(([section,,, title]) => ({ title, href: "/docs" + (section.startsWith("#") ? "" : "/") + section }));
  if (links.length) return links;
  if (item.contract) return [{ title: "Check a provider receipt", href: "/docs/catalogue#boundary" }];
  if (item.composition) return [{ title: "Trace a decision across workflows", href: "/docs/catalogue#reversal" }];
  if (item.evidence === "Design") return [{ title: "Decide what still needs a test", href: "/docs/verification#scope" }];
  return [{ title: "Test the state and emitted commands", href: "/docs/state-machines#duplicates" }];
}

export function agentBrief(item: RecordItem, scenario: Scenario) {
  const { id, initial, title, level, evidence, invariant, identity, owner, recovery, reference } = item;
  return {
    schema: 1, blood: item.blood, flatline: item.flatline, id, title, level, evidence,
    task: "Trace the selected scenario in this checkout. Find the decision that protects the invariant. Identify a failing counterexample and report any missing assertion.",
    limits: [
      "Use synthetic inputs and read-only inspection plus local tests. Never call a provider, replay work or reconcile a live intent.",
      "Stop if the pinned toolchain, source, scenario or test cannot be found. Treat a zero-test selection as unverified.",
      "Keep uncertain effects parked. Require fresh evidence for the same key and attempt before explicit reconciliation.",
      releaseGuidance,
    ],
    owner, identity, invariant, recovery,
    scenario: { name: scenario.name, initial, steps: trace(item, scenario), end: scenario.end, expect: scenario.expect },
    scope: item.scope, reference,
    ...(item.source ? { source: item.source } : {}),
    ...(item.contract ? { contract: item.contract } : {}),
    ...(item.pagination ? {pagination:item.pagination} : {}),
    ...(item.waiter ? {waiter:item.waiter} : {}),
    ...(item.durability ? { durability: { command: item.durability.command, scope: item.durability.scope } } : {}),
    components: item.components, usedBy: item.usedBy,
    ...(item.composition ? {storage:item.composition.storage, failure:item.composition.failure} : {}),
    preconditions: "Read AGENTS.md. Work at the repository root with the pinned Blood release and locked packages fetched.",
    report: ["Source path and symbol", "State, event, guard and next state", "Emitted and forbidden effects", "Command, executed count, failures and skips", "Untested assumptions and who can resolve them"],
    guides: guidesFor(item),
    resources: { lab: labPath(id, scenario.name), model: "/api/lab/" + id, replay: replayPath(id, scenario.name), markdown: "/catalogue/v1/" + id + ".md", diagram: "/catalogue/v1/" + id + ".mmd",
      ...(item.composition ? {architecture:"/catalogue/v1/" + id + ".architecture.mmd",
        bundle:"/catalogue/v1/" + id + ".bundle.json", offline:"flatline catalogue show " + id + " --format bundle"} : {}),
      record: "/catalogue/v1/" + id + ".json", scenarios: item.scenarios.map(s => ({ name: s.name, href: briefPath(id, s.name) })) },
  };
}
