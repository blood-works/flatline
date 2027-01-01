import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/stacks/requisition_stack_tests.blood";
function reducer(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}

export const requisitionStack: Workflow[] = [
  {
    id: "defence-logistics.line-review", industry: "Defence logistics", title: "Review a consumables requisition exception",
    pattern: "Separate cancellation and reinstatement paths",
    summary: "Route one stationery requisition to cancellation tracking or review of a separately evidenced BS reinstatement request.",
    keywords: "public sector office supplies document suffix cancellation status BQ B9 BS reinstatement eligibility paperwork",
    owner: "The requisition clerk owns this local routing policy. The source of supply owns cancellation evidence and any separate grant decision.",
    identity: "Bind organisation, document, suffix, original quantity, unit and episode. Require an authenticated case type. Only a confirmed BS transaction opens the reinstatement route.",
    invariant: "One route per episode. A BQ closes a cancellation and cannot stand in for BS. Recording a request never grants reinstatement.",
    recovery: "Rebuild from the original status journal. Keep missing references and inconsistent episode types for review. Reconcile any uncertain submission explicitly before further action.",
    composition: {
      level: "Workflow",
      components: [
        { id: "defence-logistics.cancellation-status", role: "Pending cancellation tracker",
          contract: "Map Cancelled to Stop and Unsuccessful to Continue. B9 leaves the review pending. Route no-record status to a clerk." },
        { id: "defence-logistics.reinstatement-request", role: "Independent BS eligibility check",
          contract: "For the separate BS route, use the original civil date and quantity limits. Requested means await a decision. Refer expired or disputed cases." },
      ],
      storage: "Record the route once with the active child ID. Store correlated evidence and the final parent signal atomically.",
      failure: "Reject messages from the other route. Preserve date and quantity limits across restarts. Never manufacture a new request from a cancellation confirmation.",
    },
    ...chart("Selecting", ["Closed"], [
      ["Selecting","PendingCancellation","Open full-line cancellation episode","Cancelling","Track cancellation status."],
      ["Selecting","ConfirmedBS","Separate confirmed BS record with a reinstatement request","Reinstating","Check eligibility against the original transaction."],
      ["Cancelling","Interim","B9 in progress","Cancelling","Retain the open case."],
      ["Cancelling","Cancelled","Confirmed cancellation","Closed","Signal Stop."],
      ["Cancelling","Unsuccessful","Final unsuccessful status","Closed","Signal Continue without claiming receipt."],
      ["Reinstating","Requested","Eligible request recorded","Closed","Signal AwaitDecision."],
      ...["Selecting","Cancelling","Reinstating"].map((from): Workflow["edges"][number] =>
        [from,"Exception","Conflicting, missing or expired evidence referred for review","Closed","Send Refer to the desk."]),
    ], [
      ["Cancelled stationery","PendingCancellation Interim Cancelled","Closed","Stop without a reinstatement request."],
      ["Unsuccessful cancellation","PendingCancellation Unsuccessful","Closed","Keep the original line open for receiving."],
      ["Eligible request","ConfirmedBS Requested","Closed","Wait for independent authority."],
      ["Conflicting episodes","Exception","Closed","Do not select either route."],
      ["Missing reference","PendingCancellation Exception","Closed","Refer without assuming cancellation."],
      ["Expired request","ConfirmedBS Exception","Closed","Report the exception without submission."],
    ]),
    reference: reducer("LineReview","Consumes correlated child outcomes for one case. The adapter owns evidence validation and any external request submission."),
  },
  {
    id: "defence-logistics.receiving-file", industry: "Defence logistics", title: "Close a consumables receiving file",
    pattern: "Independent receipt and notice checks",
    summary: "Join whole-shipment receipt paperwork with a separately cancelled discrepancy report when one is linked to the file.",
    keywords: "public sector receiving stationery consumables transit MRA TRA discrepancy WebSDR 143 receipt administrative reconciliation",
    owner: "The receiving records office owns this local filing rule. The reporting journal and discrepancy activity supply independent evidence.",
    identity: "Pin one eligible whole shipment in the component reporting scope, item, unit, destination and quantity. Freeze whether one linked type 6 or 7 notice 01 requires acknowledgement, with report, recipient and notice ID.",
    invariant: "Only Matched can satisfy receipt. A zero contribution from an excluded shipment cannot. A linked notice independently requires a filed reply 143.",
    recovery: "Restore both checkpoints from their journals. Keep early receipts and outstanding notices. Preserve the original follow-up date and task key. Refer scope conflicts, split quantities or new links for separate review.",
    composition: {
      level: "Workflow",
      components: [
        { id: "defence-logistics.in-transit-balance", role: "Whole-shipment matcher",
          contract: "Accept only Matched for this eligible contribution. Outstanding and ReceiptOnly remain incomplete. Refer Excluded as outside this file." },
        { id: "defence-logistics.discrepancy-acknowledgement", role: "Optional notice tracker",
          contract: "Only for a separately cancelled type 6 or 7 discrepancy with notice 01. Require Filed after 143. A follow-up or adjustment reply cannot substitute." },
      ],
      storage: "Persist the sealed file scope, child receipt references and pending checks. Enqueue Complete in the same revision that clears the last check.",
      failure: "An adjustment or missing acknowledgement cannot close the file. Keep the follow-up task in the notice tracker. Never reopen a cancelled report.",
    },
    ...chart("Opening", ["Filed","Held"], [
      ["Opening","Linked","One qualifying notice linked","Both","Start both checks."],
      ["Opening","Plain","Verified absence of linked notice","AwaitReceipt","Start receipt matching alone."],
      ["Both","Matched","Whole shipment matched","AwaitNotice","Save receipt evidence."],
      ["Both","Filed143","Notice tracker filed acknowledgement","AwaitReceipt","Save the independent acknowledgement."],
      ["AwaitReceipt","Matched","Complete eligible match","Filed","Send Complete once."],
      ["AwaitNotice","Filed143","Linked notice acknowledged and filed","Filed","Send Complete once."],
      ...["Both","AwaitReceipt","AwaitNotice"].flatMap((from): Workflow["edges"] => [
        [from,"Partial","Incomplete evidence for a required check",from,"Keep pending requirements."],
        [from,"Conflict","Contradictory evidence or excluded shipment","Held","Refer the file without closing it."],
      ]),
    ], [
      ["No notice","Plain Partial Matched","Filed","Require only a matched receipt."],
      ["Notice first","Linked Partial Filed143 Matched","Filed","Wait for the independent receipt."],
      ["Shipment first","Linked Matched Partial Filed143","Filed","A follow-up alone cannot permit closure."],
      ["Scope dispute","Linked Conflict","Held","Do not infer receipt from exclusion."],
      ["Quantity conflict","Plain Conflict","Held","Keep the file open for review."],
      ["Wrong notice","Linked Matched Conflict","Held","Retain the validated receipt."],
    ]),
    reference: reducer("ReceiptFile","Opening selects the initial reducer state from the sealed scope. The test checks both arrival orders. Adapters correlate child records and enforce scope."),
  },
  {
    id: "defence-logistics.requisition-desk", industry: "Defence logistics", title: "Public office requisition records service",
    pattern: "Requisition and receiving case coordination",
    summary: "Follow one unclassified stationery exception through line review, any required reinstatement decision and closure of its receiving paperwork.",
    keywords: "public sector administration office supplies stationery defence requisition paperwork consumables receipt case management",
    owner: "The administrative desk owns local case closure. Supply and receiving authorities own the supporting records. This illustrative service excludes procurement, transport operations, financial posting and stock changes.",
    identity: "Pin one case revision to a document, suffix, unit, full quantity and review episode. Authenticate each child and separately bind any full grant to the original reinstatement request.",
    invariant: "A failed cancellation or independently granted full reinstatement opens one receiving file. A request alone cannot. Only completed receiving paperwork can produce a received archive record.",
    recovery: "Restore the desk revision and deduplicated child receipts. Keep unanswered requests pending. Refer a refusal, partial grant or inconsistent file. Resolve uncertain external submissions explicitly without reissuing them.",
    composition: {
      level: "System",
      components: [
        { id: "defence-logistics.line-review", role: "Line status desk",
          contract: "Stop on confirmed cancellation, Continue after an unsuccessful cancellation or await a separate full grant after a recorded request. Refer unresolved cases." },
        { id: "defence-logistics.receiving-file", role: "Receiving records office",
          contract: "Open one file for the active case. Return Complete only after all required checks. Route exceptions to the desk with the original evidence." },
      ],
      storage: "Keep one journal per line revision. Commit the receiving file request and child key together. Archive a completed file under a unique case key with all referenced evidence.",
      failure: "Reject stale child signals and premature reports. Keep cancellation closure distinct from receipt. Route uncertain or partial decisions to a human without generating a new requisition.",
    },
    ...chart("Review", ["Cancelled","Filed","Held"], [
      ["Review","Stop","Matched confirmed cancellation","Cancelled","Close without claiming receipt."],
      ["Review","Continue","Cancellation unsuccessful","Receiving","Open one receiving file."],
      ["Review","AwaitDecision","Reinstatement request recorded","Decision","Wait for the separate decision."],
      ["Decision","Granted","Independent full grant for the same case","Receiving","Open one receiving file."],
      ["Receiving","Complete","Matching receiving file closed","Filed","Archive the evidence once."],
      ...["Review","Decision","Receiving"].map((from): Workflow["edges"][number] =>
        [from,"Refer","Case needs manual resolution","Held","Preserve evidence and assign a clerk."]),
    ], [
      ["Cancelled","Stop","Cancelled","No receiving file."],
      ["Original line remains","Continue Complete","Filed","Archive the matched records."],
      ["Full reinstatement","AwaitDecision Granted Complete","Filed","Wait for independent authority before opening the file."],
      ["Review exception","Refer","Held","No duplicate requisition."],
      ["Partial grant","AwaitDecision Refer","Held","Do not process a partial quantity as full."],
      ["Receiving conflict","Continue Refer","Held","Preserve the discrepancy without archiving success."],
    ]),
    reference: reducer("RequisitionDesk","Integration test sequences LineReview and ReceiptFile with simulated evidence. The adapter verifies the independent grant, persists signals and archives the record."),
  },
];
