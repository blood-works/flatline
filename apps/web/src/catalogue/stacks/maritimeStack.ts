import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const industry = "Maritime";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/maritime_stack_tests.blood";
  return example(symbol, "Pure decisions on synthetic carrier records. " + scope, file, file, symbol);
}
function dcsa(section:string, rule:string, boundary:string): Authority {
  return {publisher:"DCSA", title:"Booking 2.0 · Use cases",
    url:"https://dcsa.org/standards/booking/documentation-booking-2/booking-2-use-cases", section, rule, boundary};
}

export const maritimeMachines: Workflow[] = [
  {
    id:"maritime.booking-request", industry, title:"Track a container booking request",
    pattern:"Revision-bound carrier decision", keywords:"DCSA ocean freight shipper carrier booking update pending confirmation rejected",
    summary:"Follow a booking request through repeated requests for updated details. Prevent confirmation against an obsolete submission.",
    owner:"The carrier owns booking status. The shipper supplies revisions. A local reader follows one acknowledged booking request.",
    identity:"Bind carrier, shipper and carrier booking request reference. Map complete submitted versions to increasing local revisions after establishing chronology.",
    invariant:"A pending update must be resolved before confirmation. Request acceptance at transport level is insufficient. Keep cancellation by the shipper distinct from rejection by the carrier.",
    recovery:"Deduplicate carrier notification IDs and fetch current booking details after any ordering gap. Reconcile a lost update receipt before admitting a newer revision.",
    source:dcsa("UC1–UC5 and UC11 · Submit, update, decide or cancel a booking request",
      "The carrier may ask for further details. Confirmation can follow receipt or an updated request. An unconfirmed request may be cancelled.",
      "Starts at RECEIVED and ends at the first decision. Reconfirmation and amendments use other records. Revision numbers are local."),
    reference:reducer("OceanRequest","Checks update order and carrier eligibility. The adapter verifies complete versions, notification identity and authority."),
    ...chart("Received",["Confirmed","Rejected","Cancelled"],[
      ...(["Received","Pending","Updated"] as const).flatMap((from):Edge[]=>[
        [from,"Ask","Carrier requests further details","Pending","Route the update request."],
        [from,"Update","Carrier records a newer submission","Updated","Advance the request version."],
        [from,"Reject","Carrier rejects this request","Rejected","Record rejection."],
        [from,"Cancel","Carrier records shipper cancellation","Cancelled","Record withdrawal."],
      ]),
      ["Received","Confirm","Carrier confirms the initial revision","Confirmed","Bind original terms."],
      ["Updated","Confirm","Carrier confirms the current revision","Confirmed","Bind revised terms."],
      ["Pending","Premature","Confirmation before updated details","Pending","Reject the inconsistent notification."],
    ],[
      ["Straight confirmation","Confirm","Confirmed","Bind the original submission."],
      ["Initial refusal","Reject","Rejected","No active booking."],
      ["Early withdrawal","Cancel","Cancelled","No cancellation review needed."],
      ["Repeated query","Ask Ask Premature Update Confirm","Confirmed","Wait for updated terms."],
      ["Open query rejected","Ask Reject","Rejected","Stop chasing the update."],
      ["Revision withdrawn","Update Ask Cancel","Cancelled","Close the pending request."],
      ["Revised refusal","Update Update Reject","Rejected","Retain both submissions."],
      ["Updated withdrawal","Update Cancel","Cancelled","Stop before confirmation."],
    ]),
  },
  {
    id:"maritime.booking-amendment", industry, title:"Stage an amendment to a confirmed booking",
    pattern:"Original and proposed copies", keywords:"DCSA booking amendment container request declined cancelled confirmed terms",
    summary:"Keep the confirmed booking unchanged while the carrier evaluates one replacement. Switch only on a matching confirmation.",
    owner:"The carrier owns the original and its proposed copy. The reader retains both until the carrier resolves the amendment.",
    identity:"Bind parties, booking reference, base revision, proposed revision and amendment reference. Record the carrier decision against that exact copy.",
    invariant:"One proposed copy may be pending. Declining or cancelling it preserves the original. Amendment cancellation does not cancel the booking.",
    recovery:"Compare the original and amended carrier representations before resolving a missed notification. Hold another proposed copy until the first is processed or cancelled.",
    source:dcsa("UC7–UC9 · Request, process and cancel an amendment to a confirmed booking",
      "Receipt creates a separate proposal. Approval replaces the original while refusal and cancellation preserve it.",
      "One amendment against CONFIRMED before transport document issuance. External checks cover actor eligibility and concurrent changes."),
    reference:reducer("OceanAmendment","Checks copy isolation and exact decision correlation. Carrier authority and revision assignment remain external."),
    ...chart("Open",["Final"],[
      ["Open","Received","New amendment copy recorded","Reviewing","Stage without replacing the base."],
      ["Reviewing","Conflict","Second proposal or decision for another copy","Reviewing","Reject the competing event."],
      ["Reviewing","Approved","Carrier confirms this copy","Final","Replace the base."],
      ["Reviewing","Declined","Carrier declines this copy","Final","Retain original terms."],
      ["Reviewing","Cancelled","Carrier records withdrawal of the amendment","Final","Retain the original booking."],
    ],[
      ["Replacement","Received Conflict Approved","Final","Use only the pending copy."],
      ["Refusal","Received Declined","Final","No term changes."],
      ["Proposal withdrawn","Received Cancelled","Final","Booking remains confirmed."],
    ]),
  },
  {
    id:"maritime.confirmed-cancellation", industry, title:"Resolve cancellation of a confirmed booking",
    pattern:"Linked cancellation outcome", keywords:"DCSA booking cancellation request confirmed declined amendment cascade carrier",
    summary:"Track cancellation status independently of the live booking. Reflect the final carrier decision across related amendment records.",
    owner:"The carrier decides the cancellation. The subscriber records booking, amendment and cancellation statuses together.",
    identity:"Bind the carrier booking reference to the cancellation request and capture whether an amendment record exists. Re-read related records if membership changes.",
    invariant:"Receipt leaves both records intact. Confirmation cancels the booking and any related amendment. Decline preserves the existing booking and amendment state.",
    recovery:"On lost confirmation inspect all statuses under one carrier revision. Do not infer a successful cancellation from a pending request or from a missing notification.",
    source:dcsa("UC13 and UC14 · Cancel confirmed Booking and process Booking cancellation",
      "The carrier records cancellation receipt separately and decides whether to cancel the original booking and any associated amendment.",
      "Projects an existing cancellation under a fixed set of related records. Commands update a local mirror only."),
    reference:reducer("OceanCancellation","Tests request identity and linked amendment effects. Persist both local status changes in one transaction."),
    ...chart("Live",["Cancelled","Preserved"],[
      ["Live","Received","Cancellation request recorded","Waiting","Leave current terms intact."],
      ["Waiting","Replay","Same request acknowledged again","Waiting","Ignore the receipt."],
      ["Waiting","Stale","Different cancellation request","Waiting","Reject the decision."],
      ["Waiting","Confirmed","Matching carrier confirmation","Cancelled","Close booking and cancel any amendment."],
      ["Waiting","Declined","Matching carrier decline","Preserved","Retain the existing records."],
    ],[
      ["Linked amendment","Received Replay Confirmed","Cancelled","Apply both changes together."],
      ["Declined","Received Stale Declined","Preserved","Keep existing amendment state."],
      ["No amendment","Received Confirmed","Cancelled","Close only the booking."],
    ]),
  },
  {
    id:"maritime.delivery-completion", industry, title:"Verify transport document evidence for completion",
    pattern:"Document-specific completion gate", keywords:"DCSA bill of lading sea waybill consignee surrender delivery booking completed",
    summary:"Distinguish a surrendered bill of lading from a presented sea waybill before recording carrier completion.",
    owner:"The document register supplies evidence. The carrier alone confirms booking completion. This reader records that decision.",
    identity:"Pin confirmed booking, document type, document reference and version. Resolve the named consignee for a sea waybill and the purpose of surrender for a bill.",
    invariant:"An issued bill alone is insufficient. An issued sea waybill needs presentation by the named consignee under this profile. Evidence alone never completes the booking.",
    recovery:"Hold an early completion notification until evidence is verified against the same version. Reassess if the transport document changes. Do not infer physical release.",
    source:dcsa("UC12 · Confirm Booking completed, preconditions and flow",
      "Completion follows surrender for delivery or presentation of the issued sea waybill by the named consignee.",
      "One confirmed booking and one document. No right of title, release authority or physical custody decision is made."),
    reference:reducer("OceanCompletion","Tests documentary routes and separate carrier confirmation. Adapters verify document type, surrender purpose and presentation."),
    ...chart("Confirmed",["Completed"],[
      ["Confirmed","Incomplete","Issued bill or unpresented sea waybill","Confirmed","Wait for stronger evidence."],
      ["Confirmed","Surrender","Bill surrendered for delivery","Eligible","Retain the surrender record."],
      ["Confirmed","Presentation","Named consignee presented the issued waybill","Eligible","Retain the presentation record."],
      ["Eligible","Carrier","Carrier confirms completion for this document","Completed","Close the local record."],
    ],[
      ["Bill of lading","Incomplete Surrender Carrier","Completed","Wait beyond issuance."],
      ["Waybill","Presentation Carrier","Completed","Record completion after presentation."],
      ["Await carrier","Surrender","Eligible","No completion solely from surrender."],
    ]),
  },
];

export const maritimeStack: Workflow[] = [
  {
    id:"maritime.effective-terms", industry, title:"Select the effective ocean booking revision",
    pattern:"Confirmation and amendment barrier", keywords:"DCSA shipping confirmed booking commercial terms carrier revision",
    summary:"Resolve a request and one optional amendment into a single confirmed version for downstream tracking.",
    owner:"The booking mirror owns the selection checkpoint. Carrier records determine whether the base or proposed terms are effective.",
    identity:"Track the request-to-booking reference mapping, stable booking identity and immutable local versions. Require a carrier refresh before freezing without an amendment.",
    invariant:"An unresolved amendment cannot pass the selection barrier. Preservation names the rejected or cancelled proposal but selects the original revision.",
    recovery:"Reload the full booking on missing or contradictory amendment status. Fence further changes behind a new projection generation.",
    reference:reducer("OceanTerms","Tests selection of original versus amended terms. The adapter supplies a consistent cut and the pending amendment identity."),
    composition:{
      level:"Workflow", components:[
        {id:"maritime.booking-request",role:"Identify the base",contract:"Bind supplies the first confirmed revision. Rejection or withdrawal yields Stopped without a confirmed booking."},
        {id:"maritime.booking-amendment",role:"Resolve the proposed copy",contract:"Stage yields Propose. Replace selects the copy. Preserve carries the proposal reference in its envelope and retains the original."},
      ],
      storage:"Keep the base and proposal immutable. Persist the selected revision and TrackRevision outbox entry atomically.",
      failure:"An unconfirmed request cannot start completion checks. A concurrent change forces a fresh carrier read before selection.",
    },
    ...chart("Intake",["Closed","Selected"],[
      ["Intake","Confirmed","Initial terms confirmed","Bound","Save the base."],
      ["Intake","Stopped","Request cancelled or rejected","Closed","Archive the request."],
      ["Bound","Freeze","No pending proposal at this cut","Selected","Track the base."],
      ["Bound","Propose","New copy recorded","Proposed","Hold both revisions."],
      ["Proposed","Stale","Decision for another copy","Proposed","Reject the event."],
      ["Proposed","Replace","Pending copy approved","Selected","Track the replacement."],
      ["Proposed","Preserve","Proposal declined or withdrawn","Selected","Track the original."],
    ],[
      ["Original","Confirmed Freeze","Selected","Use the base."],
      ["Changed","Confirmed Propose Stale Replace","Selected","Use only the approved revision."],
      ["Withdrawn proposal","Confirmed Propose Preserve","Selected","Keep the original."],
      ["No agreement","Stopped","Closed","No booking watch."],
    ]),
  },
  {
    id:"maritime.closure-watch", industry, title:"Serialise cancellation and documentary completion",
    pattern:"Competing closure evidence", keywords:"DCSA booking carrier cancellation delivery evidence settlement exception",
    summary:"Defer documentary completion while a cancellation is unresolved. Resume only after the carrier preserves the booking.",
    owner:"One local watcher serialises final reports for the selected booking revision. The carrier remains authoritative.",
    identity:"Bind booking revision, document evidence and current cancellation request. Verify the request at the child before accepting its outcome.",
    invariant:"Emit exactly one local closure. A cancellation receipt suspends completion under local policy. A decline reopens the evidence check.",
    recovery:"Resolve contradictory final notifications by retrieving current carrier and document records. After a decline revalidate deferred completion evidence before replay.",
    reference:reducer("OceanClose","Tests conflicting outcomes, revision equality and suspension. The adapter orders carrier records and validates deferred evidence."),
    composition:{
      level:"Workflow", components:[
        {id:"maritime.confirmed-cancellation",role:"Resolve the cancellation",contract:"Receipt yields Requested. Cancelled closes the watch. A decline retains the current booking."},
        {id:"maritime.delivery-completion",role:"Check completion",contract:"Only documented eligibility plus a matching carrier confirmation can produce DocumentComplete."},
      ],
      storage:"Journal the pending cancellation and deferred document evidence independently. Persist one terminal disposition and notification per revision.",
      failure:"Investigate unresolved races without dispatching instructions to release freight or amend a booking.",
    },
    ...chart("Active",["Completed","Cancelled"],[
      ["Active","Requested","Cancellation receipt recorded","Disputed","Suspend completion."],
      ["Active","Complete","Document and carrier agree","Completed","Record completion."],
      ["Disputed","Early","Completion while cancellation unresolved","Disputed","Defer the report."],
      ["Disputed","Declined","Cancellation declined","Active","Recheck pending evidence."],
      ["Disputed","Cancelled","Cancellation confirmed","Cancelled","Record cancellation."],
    ],[
      ["Direct completion","Complete","Completed","Archive once."],
      ["Cancellation prevails","Requested Cancelled","Cancelled","No completion."],
      ["Deferred evidence","Requested Early Declined Complete","Completed","Revalidate before closure."],
    ]),
  },
  {
    id:"maritime.booking-register", industry, title:"Ocean freight booking register",
    pattern:"Revision-fenced carrier projection", keywords:"DCSA container shipping import export booking lifecycle bill of lading sea waybill",
    summary:"Follow a container booking from request to documentary closure or cancellation. Restart the watch when effective terms change.",
    owner:"The forwarding office owns a read-only register. Carrier notifications are prompts to reconcile the booking and its related records.",
    identity:"Key by tenant, carrier and request reference, then pin the confirmed booking reference, selected revision and local watch generation. Compare immutable notification payloads on replay.",
    invariant:"Only the current confirmed revision can produce a terminal booking entry. Preserve a stopped request separately from cancellation of a confirmed booking.",
    recovery:"Reload authoritative details when concurrent amendments, carrier withdrawal or notification gaps invalidate this bounded path. Rebuild a new watch without overwriting the previous evidence.",
    reference:reducer("OceanRegister","Integration drives selection, disputed closure and final archival. No carrier requests, title transfers or cargo release are executed."),
    composition:{
      level:"System", components:[
        {id:"maritime.effective-terms",role:"Pin the effective revision",contract:"TrackRevision becomes Selected. EndRequest becomes Stopped. Later changes invalidate the active generation."},
        {id:"maritime.closure-watch",role:"Follow the selected booking",contract:"Watch starts at the selected revision. RecordCompletion and RecordCancellation carry that revision into the register."},
      ],
      storage:"Use separate journals for selection and closure. Compare the current revision before atomically committing the terminal index and archived evidence pointers.",
      failure:"Buffer out-of-order evidence. On revision change stop the old watch and review the replacement before accepting a new closure.",
    },
    ...chart("Opening",["Archived","Review"],[
      ["Opening","Stopped","Request ended before confirmation","Archived","File request history."],
      ["Opening","Selected","Confirmed revision selected","Tracking","Watch closure."],
      ["Tracking","Stale","Closure names another revision","Tracking","Reject the outcome."],
      ["Tracking","Completed","Current booking completed","Archived","File completion."],
      ["Tracking","Cancelled","Current booking cancelled","Archived","File cancellation."],
      ["Tracking","Changed","New terms invalidate this watch","Review","Reload the carrier view."],
    ],[
      ["Request withdrawn","Stopped","Archived","No confirmed booking."],
      ["Delivery","Selected Stale Completed","Archived","Use only the current closure."],
      ["Cancellation","Selected Cancelled","Archived","No completion record."],
      ["Revision race","Selected Changed","Review","No obsolete terminal entry."],
    ]),
  },
];
