import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/stacks/service_stack_tests.blood";
function reducer(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}

// Local orchestration of the cited component designs. The archive uses one
// sealed package per candidate and commits editions in a local transaction.
export const serviceStack: Workflow[] = [
  {
    id: "aerospace.archive-intake", title: "Planetary archive package intake",
    industry: "Aerospace", pattern: "Delivery and registry handoff",
    summary: "Wait for a complete file transfer, verify the packaged label and objects, then obtain an immutable product binding before requesting collection work.",
    keywords: "planetary data archive PDS4 LIDVID CFDP EOF Finished registration package intake transfer retry",
    composition: {
      level: "Workflow",
      components: [
        { id: "aerospace.file-delivery-completion", role: "Transfer sender",
          contract: "Correlate the Complete notice from Finished with the destination staging receipt. An EOF acknowledgement alone cannot authorise registration." },
        { id: "aerospace.product-registration", role: "Immutable registry",
          contract: "Stage the verified product under its full LIDVID. Return the matching registered binding or a conflict. An identical prior registration is usable after a verified read." },
        { id: "resilience.backoff", role: "Registry dispatch scheduler",
          contract: "Own retries only for confirmed pre-send failures of Bind. Report exhaustion as Blocked and a possible write as Lost. Preserve one key across claims." },
      ],
      storage: "Keep the immutable package, transfer ID and verification manifest together. Commit the Bind intent, claim fence and timer durably. Persist the registry receipt and Ready signal atomically.",
      failure: "Quarantine invalid content. Fence uncertain registration and read the original binding under exclusive reconciliation ownership. A missing lookup cannot prove non-execution.",
    },
    owner: "The archive ingress service owns package integrity. The registry owns the product binding. The delivery service retains responsibility for repeated transport acknowledgements.",
    identity: "Pin a candidate key to transfer endpoints and transaction, package manifest, complete product identifier and version, target collection and base edition. Verify all bytes independently of the transport receipt.",
    invariant: "Emit one Ready only after the transport completed, package verification passed and a matching immutable product was registered. Never replace conflicting content.",
    recovery: "Resume from the last verified receipt. After a lost reply, explicitly reconcile the original attempt against the registry before reporting success. Keep inconclusive cases parked or hand off for investigation without another Bind.",
    ...chart("Receiving", ["Bound", "Held"], [
      ["Receiving", "Eof", "Only EOF acknowledged", "Receiving", "Keep waiting for transfer completion."],
      ["Receiving", "Complete", "Complete transfer and verified label and data", "Binding", "Submit one Bind intent to the registry scheduler."],
      ["Receiving", "Invalid", "Transferred package fails verification", "Held", "Quarantine the payload and signal Hold."],
      ["Binding", "Registered", "Matching product binding receipt", "Bound", "Send Ready for the registered candidate."],
      ["Binding", "Lost", "Registration may have executed", "Checking", "Inspect the original binding without dispatch."],
      ["Checking", "Reconciled", "Explicit reconciliation proves the matching binding", "Bound", "Send Ready with the recovered receipt."],
      ...["Receiving", "Binding", "Checking"].map((state): Workflow["edges"][number] =>
        [state, "Blocked", "Failure or unresolved case handed to an operator", "Held", "Signal Hold and preserve outstanding evidence."]),
    ], [
      ["Verified transfer", "Eof Complete Registered", "Bound", "Dispatch once and send one Ready."],
      ["Changed label", "Invalid", "Held", "Do not contact the registry."],
      ["Stopped transfer", "Blocked", "Held", "Keep partial bytes out of the registry."],
      ["Dispatch limit", "Complete Blocked", "Held", "Stop after the scheduler budget is exhausted."],
      ["Lost reply", "Complete Lost Reconciled", "Bound", "Recover the existing binding without repeating it."],
      ["Inconclusive read", "Complete Lost Blocked", "Held", "Do not issue a replacement registration."],
    ]),
    reference: reducer("PackageIntake", "Complete carries package validity. The test uses a candidate token and simulated child evidence. Transfer verification, registry persistence and scheduler timing belong to the components."),
  },
  {
    id: "aerospace.inventory-check", title: "Collection membership and revision review",
    industry: "Aerospace", pattern: "Sealed inventory comparison",
    summary: "Check an incoming product’s original role before comparing the candidate inventory with the released collection. Keep the revision decision separate from publication.",
    keywords: "planetary archive PDS4 collection inventory membership primary secondary association VID edition diff",
    composition: {
      level: "Workflow",
      components: [
        { id: "aerospace.collection-membership", role: "Association history",
          contract: "Return the sealed original role and current presence for this product and collection. A restored secondary member must still be secondary." },
        { id: "aerospace.collection-revision", role: "Inventory comparison",
          contract: "Seal the complete net difference against the pinned base. Translate Incremented to a proposed new edition and Retained to an unchanged edition. Only the parent commits a version." },
      ],
      storage: "Persist the candidate manifest and base inventory, original association receipt, comparison cursor and sticky revision flag. Commit the sealed decision with one Plan signal.",
      failure: "Hold on missing history or a role reversal. Preserve partial comparison progress only for an unchanged base and candidate. Discard a stale plan rather than applying it to another edition.",
    },
    owner: "The archive curator owns the comparison. The registry provides ordered association history. The collection service remains the sole publisher.",
    identity: "Use one candidate key bound to the product and collection logical IDs, base edition and inventory digest. Require the incoming member to be present and pin the original association across omissions.",
    invariant: "A proposed role cannot rewrite history. A partial inventory cannot authorise either retention or publication. Emit one sealed plan preserving the original role.",
    recovery: "Rehydrate the earliest association and checkpointed inventory cursor. Resume against the same immutable manifests. If coverage cannot be proved, signal Hold and start a fresh review only after investigation.",
    ...chart("History", ["Blocked", "Sealed"], [
      ["History", "Role", "Original and proposed roles match for a present product", "Comparing", "Request the complete comparison with the original role."],
      ["History", "Reversal", "Proposed role conflicts with the original", "Blocked", "Send Hold without comparing inventories."],
      ["History", "Unresolved", "Missing association or presence evidence", "Blocked", "Preserve history and signal Hold."],
      ["Comparing", "Partial", "Comparison is incomplete", "Comparing", "Reject premature sealing."],
      ["Comparing", "Revise", "Complete comparison requires revision", "Sealed", "Send Plan with role and revision required."],
      ["Comparing", "Retain", "Complete comparison requires no revision", "Sealed", "Send Plan preserving the base edition."],
      ["Comparing", "Unresolved", "Cannot establish inventory coverage", "Blocked", "Signal Hold without a plan."],
    ], [
      ["Pinned member changes", "Role Partial Revise", "Sealed", "Emit one revision plan after the complete comparison."],
      ["Logical reference stable", "Role Retain", "Sealed", "Preserve the edition without losing the role."],
      ["Secondary relabelled", "Reversal", "Blocked", "Reject the proposed promotion."],
      ["No history", "Unresolved", "Blocked", "Never infer membership from a filename."],
      ["Damaged inventory", "Role Unresolved", "Blocked", "No publication plan for missing coverage."],
    ]),
    reference: reducer("EditionCheck", "Role compares original and proposed primary flags. Seal carries completeness and the revision decision. Verified history and full inventory differences come from the child machines."),
  },
  {
    id: "aerospace.archive-publication", title: "Planetary archive publication service",
    industry: "Aerospace", pattern: "Versioned collection publication",
    summary: "Coordinate package intake and inventory review for one planetary product. Publish at most one collection edition against a verified base, or retain the existing edition.",
    keywords: "planetary archive service PDS4 distributed system collection publication product version release optimistic concurrency",
    composition: {
      level: "System",
      components: [
        { id: "aerospace.archive-intake", role: "Product ingress",
          contract: "Start one intake with the candidate. Consume Ready only with a durable binding for the exact package. Hold prevents inventory review." },
        { id: "aerospace.inventory-check", role: "Edition planner",
          contract: "Assess the bound product against the candidate and pinned base. Return one Plan with original role and revision flag, or Hold on a history or inventory gap." },
      ],
      storage: "Journal the candidate and intake request together. Deduplicate child signals by candidate and source. In one local transaction lock the collection head, record the decision, install any new edition and enqueue its notice.",
      failure: "On a changed head, quarantine the stale plan and recompute with a new candidate key. Never roll back an immutable product because collection review failed. Reconcile uncertain outbound notices separately.",
    },
    owner: "The publication service serialises updates per collection. Registry and inventory workers provide evidence. Neither worker can advance the public collection head.",
    identity: "Bind candidate ID to immutable package, collection, expected head revision and proposed inventory. Verify the sending child and its durable receipt before consuming each signal. Use a unique publication key per candidate.",
    invariant: "No publication without both a product binding and sealed inventory plan for the same candidate and base. A retained edition never allocates a version. A stale or duplicate plan cannot advance the head.",
    recovery: "Read the candidate journal and committed head after interruption. Resume only outstanding child work. Reconcile ambiguous effects before proceeding. A held case needs a new reviewed candidate to change the collection.",
    ...chart("Intake", ["Published", "Retained", "Held"], [
      ["Intake", "Ready", "Matching registry receipt and unchanged base", "Review", "Send Assess once with the candidate and base."],
      ["Review", "Duplicate", "Same Ready and unchanged base", "Review", "Keep the original assessment."],
      ["Review", "Publish", "Sealed revision plan and matching locked head", "Published", "Install one new edition with the original role and queue its notice."],
      ["Review", "Retain", "Sealed unchanged plan and matching locked head", "Retained", "Record the role and keep the current version."],
      ...["Intake", "Review"].flatMap((from): Workflow["edges"] => [
        [from, "Hold", "Current child cannot prove its result", "Held", "Preserve the evidence and refer the case."],
        [from, "Stale", "Current collection head differs from the pinned base", "Held", "Fence the candidate and request fresh review."],
      ]),
    ], [
      ["New edition", "Ready Duplicate Publish", "Published", "Request review once and publish one edition."],
      ["No inventory change", "Ready Retain", "Retained", "Record the decision without a new version."],
      ["Bad package", "Hold", "Held", "Skip review and publication."],
      ["Concurrent release", "Stale", "Held", "Do not assess against a replaced base."],
      ["Role reversal", "Ready Hold", "Held", "Keep the registered product and prior collection."],
      ["Race at publication", "Ready Stale", "Held", "No stale publication despite completed review."],
    ]),
    reference: reducer("ArchiveRelease", "The integration test routes actual PackageIntake and EditionCheck decisions through ArchiveRelease, including a lost reply, conflicting history and stale head. Publish represents a local transactional mutation. Implement storage and external adapters separately."),
  },
];
