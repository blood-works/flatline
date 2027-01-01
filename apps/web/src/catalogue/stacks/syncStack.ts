import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

function reducer(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/sync_stack_tests.blood";
  return example(symbol, "Pure Blood orchestration with synthetic local handles. " + scope, file, file, symbol);
}

export const syncStack: Workflow[] = [
  {
    id: "sync-stack.drawing-intake", title: "Collect a drawing from a Graph delta round",
    industry: "API synchronisation", pattern: "Checkpoint with durable handoff",
    summary: "Stage an immutable source drawing for review. Keep the previous checkpoint through pagination, retries and inventory resets.",
    keywords: "engineering design document control SharePoint OneDrive Microsoft Graph driveItem deltaLink retry pre-send snapshot",
    owner: "One leased reader owns a dedicated source drive for one drawing. The adapter resolves the tracked item by ID and copies a pinned version to immutable storage before closing the round.",
    identity: "Bind tenant, source drive, tracked item, query, generation and request number. Issue a fresh increasing request number for each fetch. Map each unique provider version and verified digest to one local edition.",
    invariant: "Commit the delta link only with either a durable candidate and Offer outbox record or a verified unchanged result. A deletion or loss of visibility fences pending mandates and requires review. Never classify inaccessible bytes as unchanged.",
    recovery: "Resume the exact protected page URL after a proven pre-send failure. A reset abandons staging and blocks release until a fresh baseline validates the drawing. Quarantine conflicting version evidence. Keep old checkpoints while paused.",
    composition: {
      level: "Workflow",
      components: [
        { id: "sync.microsoft-graph-delta", role: "Own page order and token classification", contract: "Follow nextLink for every intermediate page. On deltaLink, resolve repeated entries against the source and stage the final pinned bytes before emitting Candidate or NoChange." },
        { id: "resilience.backoff", role: "Recover a read that never left the worker", contract: "Only confirmed non-dispatch can yield Delay. Persist the chosen wake and deadline. A current eligible wake yields Due with a new ticket. A spent budget or expired wake yields Exhausted." },
      ],
      storage: "Store page progress, fenced timer, staged item reference and checkpoint in the intake journal. Atomically persist Offer(cursor handle, edition) with the completed round. The register consumes the outbox by tenant, drawing and edition.",
      failure: "A late page cannot close a new attempt. A malformed reply pauses intake for investigation. Neither an incomplete inventory nor an unverified snapshot can create review work.",
    },
    reference: reducer("DrawingIntake", "Tests read tickets, timers and checkpoint commands. The adapter validates links, clocks, item versions and snapshot durability."),
    ...chart("Reading", ["Staged","Empty","Paused","Rebuild"], [
      ["Reading","Next","Page staged with a continuation and fresh ticket","Reading","Persist the next protected request."],
      ["Reading","Delay","Current read unsent and retry allowed","Waiting","Arm one durable timer."],
      ["Waiting","Due","Matching wake before deadline with a fresh ticket","Reading","Reclaim the same read."],
      ["Waiting","Expired","Matching wake after budget expiry","Paused","Alert without requesting another page."],
      ["Reading","Stale","Reply for a superseded ticket","Reading","Ignore its page and links."],
      ["Reading","Exhausted","No retry remains for the unsent request","Paused","Retain the checkpoint and alert."],
      ["Reading","Reset","Delta state invalidated","Rebuild","Fence the old inventory and request a baseline."],
      ["Reading","Candidate","Final link and verified changed edition staged","Staged","Commit the checkpoint and enqueue Offer."],
      ["Reading","NoChange","Final link and unchanged tracked version","Empty","Save only the checkpoint."],
    ], [
      ["Worker interrupted","Next Delay Due Stale Candidate","Staged","Offer one edition, ignoring the old ticket."],
      ["Late timer","Delay Expired","Paused","Issue no read after expiry."],
      ["No budget","Exhausted","Paused","Preserve the last complete round."],
      ["Token invalidated","Next Reset","Rebuild","Do not offer partially staged bytes."],
      ["Metadata only","NoChange","Empty","Advance without a new review."],
    ]),
  },
  {
    id: "sync-stack.drawing-transfer", title: "Approve and privately transfer a drawing",
    industry: "API synchronisation", pattern: "Revision grant and receipt reconciliation",
    summary: "Use one reviewer grant to copy a frozen drawing into a restricted production drive. Return verified item evidence to the release register.",
    keywords: "engineering manufacturing document control approval transfer graph upload session reconciliation private staging",
    owner: "The review journal owns one assignment and grant. The upload worker owns a single immutable destination for that edition. Only the register can make a production listing visible.",
    identity: "Bind the assignment to tenant, drawing, edition, source digest, approver and policy. Bind the upload to that grant, a distinct private drive, create-only path, session handle and attempt. Keep session URLs secret.",
    invariant: "Require a live assignment before starting a transfer. A verified receipt must bind destination item ID, immutable version and exact bytes to the granted source. A fragment offset alone cannot produce Deliver.",
    recovery: "After a lost final reply, inspect the original intent and destination under exclusive ownership. Require explicit reconcile_intent against the current attempt. Keep ambiguous objects private and route them to audit. Never create another upload to resolve uncertainty.",
    composition: {
      level: "Workflow",
      components: [
        { id: "documents.approval-revision", role: "Gate the private copy", contract: "Assign one immutable edition. Authenticate the reviewer and compare the grant with the current assignment. A replacement starts another job and invalidates this mandate." },
        { id: "sync-writes.graph-upload-session", role: "Transfer the approved bytes", contract: "Upload the approved snapshot in contiguous fragments. Forward a verified item as Receipt. A missing final result yields Lost. Resolve it with Reconciled or Unclear." },
      ],
      storage: "Commit approval and upload intent together. Journal session progress separately from the intake cursor. Persist verified item evidence and Deliver(edition, item handle) in the same transaction.",
      failure: "Refusal emits Decline. An ambiguous transfer emits Escalate and retains the original evidence. The register can advance independent editions while this object stays inaccessible.",
    },
    reference: reducer("DrawingTransfer", "Tests decision binding, duplicate approval and final receipt recovery. Authentication, range processing and evidence checks belong to the component adapters."),
    ...chart("Review", ["Verified","Refused","Held"], [
      ["Review","Stale","Decision for another edition","Review","Reject without creating an intent."],
      ["Review","Approve","Authorised grant for the assigned edition","Sending","Start the private upload once."],
      ["Review","Deny","Valid refusal for this assignment","Refused","Send Decline without copying bytes."],
      ["Sending","Replay","Same approval delivered again","Sending","Ignore the duplicate."],
      ["Sending","Receipt","Verified final drive item for this intent","Verified","Record evidence and send Deliver."],
      ["Sending","Lost","Final outcome uncertain","Inspecting","Inspect the original session and target."],
      ["Inspecting","Late","Ordinary receipt arrives during investigation","Inspecting","Require the reconciliation path."],
      ["Inspecting","Reconciled","Explicit decision confirms the item and grant","Verified","Send Deliver with the recovered receipt."],
      ["Inspecting","Unclear","Evidence insufficient to resolve the intent","Held","Keep the object private and send Escalate."],
    ], [
      ["Stale reviewer","Stale Approve Replay Receipt","Verified","One transfer for the active assignment."],
      ["Refusal","Deny","Refused","No upload command."],
      ["Late confirmation","Approve Lost Late Reconciled","Verified","Require explicit reconciliation before delivery."],
      ["Inconclusive status","Approve Lost Unclear","Held","Escalate without resending bytes."],
    ]),
  },
  {
    id: "sync-stack.drawing-release", title: "Engineering drawing release register",
    industry: "API synchronisation", pattern: "Controlled publication across two drives",
    summary: "Connect an engineering source drive to a manufacturing register. Let production readers open only the exact approved copy listed by the local release authority.",
    keywords: "systems integration manufacturing document control engineering CAD Microsoft Graph SharePoint synchronisation review publication outbox",
    owner: "Document control owns the authoritative local mandate and production pointer per tenant and drawing. A source edit becomes a register revision when accepted locally. Remote edits are observed asynchronously. The production gateway serves only authorised listed versions.",
    identity: "One release case per tenant, drawing and immutable edition. Resolve opaque handles through a tenant-scoped ledger. Deduplicate by producer and message ID with payload comparison. Reject conflicting evidence before reduction.",
    invariant: "Compare the live mandate, approval and verified destination version in the same register transaction that lists an edition. Only this transaction can issue Announce. The destination is private and excluded from the intake feed.",
    recovery: "Replay committed outbox messages through a deduplicating inbox. On revision conflict reload the mandate before deciding. A superseding edition fences pending work. Revocation of an already listed item requires a separate withdrawal transaction and immediate gateway denial.",
    composition: {
      level: "System",
      components: [
        { id: "sync-stack.drawing-intake", role: "Own source progress independently of review", contract: "Consume Offer(cursor handle, edition) after intake commit. Verify the staged snapshot and compare the current register mandate before issuing Assign. Never roll back the cursor on refusal." },
        { id: "sync-stack.drawing-transfer", role: "Own approval and private delivery", contract: "Assign(cursor handle, edition) opens review. Accept Deliver(edition, item handle), Decline or Escalate only from that job. Recheck the live mandate and evidence before switching the pointer." },
      ],
      storage: "Use separate intake and transfer journals. Serialise register updates per drawing with optimistic revision checks. Commit inbox receipt, case state, production pointer and notification outbox together. Reader access resolves the pinned version through the register.",
      failure: "A refusal closes only its edition. Quarantine uncertain transfers and retain private receipts for audit. A newer mandate wins over a late delivery. Reconcile orphaned intents even after closure and never expose their files directly.",
    },
    reference: reducer("DrawingRelease", "The integration test drives the backoff machine, both workflows and the register through a delayed retry, a lost reply and a competing revision. Persistence, grants, network calls and gateway access checks are adapter responsibilities."),
    ...chart("Awaiting", ["Listed","Closed","Quarantined"], [
      ["Awaiting","Obsolete","Offer already superseded","Closed","Fence the edition without creating review work."],
      ["Awaiting","Offer","Staged edition matches the active mandate","Pending","Assign the immutable snapshot for transfer."],
      ["Pending","Replay","Exact offer repeated while still current","Pending","Keep the original assignment."],
      ["Pending","Wrong","Transfer result for another edition","Pending","Reject without changing the production pointer."],
      ["Pending","Invalidate","Mandate revoked or superseded before listing","Closed","Fence the old edition even if its receipt arrives."],
      ["Pending","Decline","Current assignment refused","Closed","Close without listing."],
      ["Pending","Escalate","Current transfer cannot establish its outcome","Quarantined","Open a private audit case."],
      ["Pending","Deliver","Verified receipt and current live mandate","Listed","Atomically list the item version and enqueue Announce."],
    ], [
      ["Normal release","Offer Replay Wrong Deliver","Listed","One assignment and one listing for the verified edition."],
      ["Outdated handoff","Obsolete","Closed","Skip assignment for an old edition."],
      ["Superseded during upload","Offer Invalidate","Closed","Leave the stale file private."],
      ["Review refused","Offer Decline","Closed","Preserve intake progress without publishing."],
      ["Receipt uncertain","Offer Escalate","Quarantined","Keep the existing pointer and audit the unresolved write."],
    ]),
  },
];
