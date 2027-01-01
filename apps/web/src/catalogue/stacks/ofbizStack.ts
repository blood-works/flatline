import { example } from "../protocols.ts";
import { ofbizRelease, tables } from "../generated/ofbizTables.ts";
import type { Edge, Scenario, Workflow } from "../types.ts";

// An authoritative change is an observation. No reducer authorises a payment,
// edits an ERP record, releases equipment or initiates a communication.
const file = "apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood";
function ref(name:string, scope:string) {
  return example("Ob" + name, scope, file, file, "Ob" + name + " ");
}

// Give every edge a shortest witness from the selected initial condition.
// Revisiting a node closes a witness, so cycles do not inflate the catalogue.
function graph(initial:string, edges:Edge[]) {
  const paths = new Map<string,string[]>([[initial,[]]]);
  const scenarios:Scenario[] = [];
  for (const [state,path] of paths) {
    for (const [from,event,,end,action] of edges) {
      if (from !== state) continue;
      const events = [...path,event];
      if (!paths.has(end)) paths.set(end,events);
      scenarios.push({name:state + " → " + event, events, end, expect:action});
    }
  }
  if (scenarios.length !== edges.length) throw new Error("Unreachable decision in " + initial);
  const terminals = [...paths.keys()].filter(k=>!edges.some(row=>row[0]===k));
  if (!terminals.length) throw new Error("No closed case for " + initial);
  return {initial,terminals,edges,scenarios};
}

function lifecycle(group:string, initial:string, symbol:string, slug:string, industry:string, title:string,
  key:string, decision:string, recovery:string):Workflow {
  const table = tables[group];
  const reachable = new Set([initial]);
  for (const state of reachable) for (const [from,to] of table.edges) if (from===state) reachable.add(to);
  const changes = table.edges.filter(([from])=>reachable.has(from));
  const edges:Edge[] = changes.map(([from,to])=>[from,to,"Next change for this exact record in " + group,to,
    "Journal " + to + " once and emit the new version for local readers."]);
  edges.push([initial,"Gap","A source version is missing",initial,"Reject the gap without emitting a new observation."]);
  edges.push([initial,"WrongCase","Another record or status family",initial,"Reject evidence from the wrong case."]);
  return {
    id:"ofbiz." + slug, industry, title, pattern:"OFBiz " + group + " status history",
    summary:decision, keywords:"ERP Apache OFBiz " + group + " " + key + " " + [...reachable].join(" "),
    owner:"The ERP owner of " + key + " supplies ordered changes. The replica owns the local cursor and audit trail.",
    identity:"Pin tenant, " + key + " and the import generation to one positive case key. Number only status changes, starting at one after the initial snapshot.",
    invariant:decision + " Accept only a listed move from the current state. Treat the same version with a different target as conflicting evidence.",
    recovery:recovery + " Rebuild any gap from the authoritative history. A corrected origin needs a new generation.",
    source:{publisher:"Apache Software Foundation",title:"Apache OFBiz 24.09.09 · " + table.file.split("/").pop(),
      url:"https://github.com/apache/ofbiz-framework/blob/" + ofbizRelease + "/" + table.file,
      section:group + " · StatusItem and StatusValidChange",
      rule:"The published model lists " + changes.length + " distinct within-type transitions reachable from " + initial + ". Each event names the proposed statusIdTo.",
      boundary:"This is a projection of the release seed data. Initial state selection, ordering and case fences are local. Check custom tables, service permissions and cross-type changes separately."},
    reference:ref(symbol,"Tests every pair of reachable statuses and runs each displayed trace. The adapter verifies the source record and assigns a continuous per-record change sequence."),
    ...graph(initial,edges),
  };
}

export const ofbizMachines:Workflow[] = [
  lifecycle("TIMESHEET_STATUS","TIMESHEET_IN_PROCESS","TimeEntry","time-approval","Professional services","Timesheet completion and approval",
    "one timesheet and reporting period","Separate completion by the timekeeper from the later approval of the recorded work.",
    "Hold the period open when only completion is recorded. A correction needs a new authoritative snapshot."),
  lifecycle("GLREC_STATUS","GLREC_CREATED","BookReview","book-review","Accounting","General ledger reconciliation record",
    "one reconciliation record and ledger account","Observe reconciliation exactly once. No subsequent transition in this table supports reopening the same record.",
    "Match the statement, account and period before relying on this status. Carry later corrections as separate evidence."),
  lifecycle("CALENDAR_STATUS","CAL_IN_PLANNING","Visit","visit-request","Field service","Visit invitation and delegation",
    "one service visit invitation","A sent invitation can be declined, delegated or cancelled. Delegation requires a new contact check and cannot confirm attendance.",
    "Ask the scheduling owner for the successor invitation. The separate task and event changes are in the full status index."),
  lifecycle("FINACCT_STATUS","FNACT_ACTIVE","Balance","balance-control","Accounting","Stored-value account restrictions",
    "the financial account and currency","Separate a negative account awaiting replenishment from an explicit freeze. Restoring a balance alone cannot lift a manual restriction.",
    "Confirm the account status with the issuer before offering the balance again."),
  lifecycle("FINACT_TRNS_STATUS","FINACT_TRNS_CREATED","Movement","account-movement","Accounting","Account movement approval and cancellation",
    "one financial account transaction","An approved movement can still be cancelled. Preserve its original identity when releasing a pending reservation.",
    "Reconcile the movement and reversals with the account ledger before adjusting available value."),
  lifecycle("INVOICE_STATUS","INVOICE_IN_PROCESS","Invoice","invoice-journal","Accounting","Invoice posting and reopening",
    "one invoice and legal entity","Distinguish approval, dispatch and posting readiness. A paid invoice may return to posting review.",
    "Freeze reconciliation when an invoice reopens and verify adjustment entries against the original posting."),
  lifecycle("PMNT_STATUS","PMNT_NOT_PAID","Payment","payment-journal","Accounting","Payment direction and confirmation history",
    "one incoming or outgoing payment","Keep sent and received funds distinct. Confirmation can be reversed into review in either direction.",
    "Retain the bank evidence for the original direction and reconcile a void or rollback separately."),
  lifecycle("BUDGET_STATUS","BG_CREATED","Budget","budget-revision","ERP","Project budget resubmission",
    "the project budget revision","An approved budget may reopen. A proposal using an older approval loses its spending mandate.",
    "Suspend reliance on the old approval and read the revised limits from the budget owner."),
  lifecycle("FIXEDAST_MNT_STATUS","FAM_CREATED","Maintenance","asset-service","Manufacturing","Fixed asset maintenance record",
    "a work ticket for a named asset","A service ticket may start directly or after scheduling. A cancelled plan cannot establish that maintenance occurred.",
    "Confirm actual completion with the asset register. Equipment safety clearance is a separate process."),
  lifecycle("PRODUCTION_RUN","PRUN_CREATED","Run","production-record","Manufacturing","Production paperwork and run closure",
    "one production run and facility","Separate document printing, execution, completion and accounting closure. A printed ticket cannot count as output.",
    "Read the run journal after a missing close and keep work in progress separate from closed production."),
  lifecycle("ALLOC_PLAN_STATUS","ALLOC_PLAN_CREATED","Allocation","allocation-plan","Wholesale","Inventory allocation plan revision",
    "a stock allocation plan","An approved plan can return to drafting before completion. A completed distribution requires a matching plan version.",
    "Resolve any revision against current line quantities and preserve the prior approval separately."),
  lifecycle("ORDER_STATUS","ORDER_CREATED","Order","order-header","ERP","Order processing and hold history",
    "a sales order header","Track holds independently of approval. Reopening a completed order invalidates an earlier completion observation.",
    "Retrieve the approved revision and its hold history before releasing a downstream summary."),
  lifecycle("ORDER_ITEM_STATUS","ITEM_CREATED","Line","order-line","ERP","Order line completion correction",
    "one order item sequence","A line can return from completion to approval. Header completion alone cannot prove the selected line is final.",
    "Recheck the line quantity and amendment history with the header revision."),
  lifecycle("PAYMENT_PREF_STATUS","PAYMENT_NOT_AUTH","Tender","card-preference","E-commerce","Card preference from authorisation to refund",
    "an order payment preference for one tender","Track only the card branch from an unauthorised preference. An authorisation, settlement and refund describe different evidence.",
    "Match the tender to the processor reference. Never create a second refund to repair missing evidence."),
  lifecycle("ORDER_RETURN_STTS","RETURN_REQUESTED","Return","return-case","E-commerce","Customer return and manual refund referral",
    "a customer return authorisation","Receipt permits review. A manual refund referral does not imply that the customer has been reimbursed.",
    "Retain the return inspection and request an independent refund receipt."),
  lifecycle("ORDER_DEL_SCH","ODS_SUBMITTED","Schedule","delivery-booking","Logistics","Delivery arrangement and cancellation",
    "a delivery schedule and order revision","An agreed arrangement can still be withdrawn. Appointment acceptance is separate from carrier pickup.",
    "Reconcile the current booking with dispatch records before notifying the consignee."),
  lifecycle("SHIPMENT_STATUS","SHIPMENT_INPUT","Shipment","dispatch-record","Logistics","Outbound shipment custody stages",
    "one outbound shipment","Some shipments bypass picking or scheduling. Require a packed state before accepting shipment and a shipped state before delivery.",
    "Investigate any gap with packing evidence and the carrier handover reference."),
  lifecycle("SHPRTSG_CS_STATUS","SHRSCS_NOT_STARTED","Carrier","carrier-response","Logistics","Carrier route segment acceptance",
    "a shipment route segment and carrier","The carrier can void a previously accepted segment. Confirmed routing alone cannot establish carriage.",
    "Revalidate the segment against the active shipment and flag an obsolete waybill."),
  lifecycle("PICKLIST_STATUS","PICKLIST_INPUT","Picklist","picklist","Warehousing","Warehouse pick list progress",
    "a facility pick list","Assignment and printing are optional paths. A paper list alone cannot establish that goods were picked.",
    "Compare tote receipts with the current pick list before marking any discrepancy resolved."),
  lifecycle("INV_SERIALIZED_STTS","INV_ON_ORDER","Serial","serial-custody","Warehousing","Serialised inventory custody and return",
    "an inventory item serial and owner","Preserve whether stock was promised during transfer. Returned equipment still needs a disposition before reuse.",
    "Compare the serial, reservation history and inspection disposition with current custody."),
  lifecycle("INVENTORY_XFER_STTS","IXF_REQUESTED","Relocation","stock-relocation","Warehousing","Facility inventory transfer",
    "an inventory transfer between two locations","A direct completion is possible. Once a transfer is en route, a cancellation is outside this status table.",
    "Reconcile a missing receipt at the destination without issuing another transfer."),
  lifecycle("CUSTREQ_STTS","CRQ_DRAFT","Request","customer-request","Customer service","Customer request review and reopening",
    "a customer request and assigned team","A completed request may return to review. A pending customer decision can resume at several stages.",
    "Preserve the conversation and look up the latest owner before closing a reopened case."),
  lifecycle("QUOTE_STATUS","QUO_CREATED","Estimate","sales-quote","Wholesale","Sales quote conversion",
    "a quoted offer and its price revision","A quote may be declined even after approval. Only conversion provides an ordered status.",
    "Match any order reference to this revision and recheck the approved customer terms."),
  lifecycle("COM_EVENT_STATUS","COM_UNKNOWN_PARTY","Correspondence","contact-history","Customer service","Unmatched correspondence resolution",
    "a communication event awaiting party identification","Resolve the party before relying on a communication. Closure can lead to referral, resolution or a bounce.",
    "Match the original correspondence to a verified party before importing the resolution."),
  lifecycle("PARTY_INV_STATUS","PARTYINV_SENT","Invitation","party-invitation","Customer service","Party invitation decision",
    "a party invitation and destination","A sent invitation can be declined immediately or remain pending. Acceptance alone does not grant account access.",
    "Confirm the invitation identifier and recipient with the party directory before recording the response."),
  lifecycle("MKTG_CAMP_STATUS","MKTG_CAMP_PLANNED","Campaign","campaign-run","Marketing","Campaign execution timeline",
    "a campaign and audience edition","Approved campaigns can be cancelled before or during execution. Completion says nothing about individual contact consent.",
    "Recheck the active edition and reconcile the actual distribution log separately."),
  lifecycle("CONTACTLST_PARTY","CLPT_PENDING","Membership","audience-membership","Marketing","Contact list enrolment and withdrawal",
    "one party and contact list membership","Treat pending withdrawal and completed withdrawal as separate suppression evidence. Membership cannot establish legal permission to send.",
    "Preserve suppression during reconciliation and check the consent authority independently."),
  lifecycle("CONTENT_STATUS","CTNT_IN_PROGRESS","Copy","editorial-copy","Publishing","Editorial draft and withdrawal history",
    "a content item and locale","Drafts can publish without using every revision stage. Availability and publication are distinct paths to deactivation.",
    "Check the exact edition in the publication register after an early release or withdrawal."),
  lifecycle("WE_PROJECT_STATUS","WEPR_PLANNING","Project","project-planning","Professional services","Project planning and suspension",
    "the work effort project","A project can resume from hold or be cancelled. This reachable subgraph supplies no completion transition.",
    "Review the current mandate and find explicit completion evidence outside this projection."),
];

// The following cross-record policies are local. A case key identifies a
// frozen reconciliation cut and two record bindings. Each side supplies
// its final observation at the pinned version, never an unbounded event feed.
type Input = [slug:string, role:string, contract:string];
type Route = [from:string, observation:string, to:string, action:string];
const parts = new Map(ofbizMachines.map(row=>[row.id,row]));
export const ofbizStack:Workflow[] = [];
function join(symbol:string, slug:string, industry:string, title:string, pattern:string, subject:string,
  summary:string, left:Input, right:Input, initial:string, routes:Route[], storage:string, failure:string) {
  const components = [left,right].map(([slug,role,contract])=>({id:"ofbiz."+slug,role,contract}));
  const children = components.map(c=>parts.get(c.id)!);
  const level = children[0].composition ? "System" : "Workflow";
  const edges:Edge[] = routes.map(([from,event,to,action])=>{
    const source = children.map((row,i)=>({i,allowed:level==="System" ? row.terminals : row.edges.map(e=>e[3])}))
      .filter(c=>c.allowed.includes(event));
    if (source.length!==1) throw new Error(slug + " · ambiguous or missing observation " + event);
    const child=components[source[0].i];
    return [from,event,child.role + " at its pinned version for this case",to,action];
  });
  const row:Workflow = {
    id:"ofbiz." + slug,industry,title,pattern,summary,keywords:"Apache OFBiz ERP reconciliation " + subject,
    owner:"The " + industry.toLowerCase() + " reconciliation service owns the decision for " + subject + ". Each source remains authoritative for its own records.",
    identity:"Assign one immutable case key to the tenant, " + subject + ", both source identities and their exact versions. Allocate a fresh key whenever the cut changes.",
    invariant:summary + " Each side supplies at most one distinct observation. An early second input must stay available until its predecessor is committed.",
    recovery:failure + " Reload the saved case and replay only its bound receipts. Route unsupported statuses or contradictory reports to review. Do not execute operational commands from this projection.",
    composition:{level,components,storage:storage+" Commit the decision and its single outbox notice under the expected revision.",failure},
    reference:ref(symbol,"Local read-only policy over two immutable snapshots. The adapter pins versions, validates cross-record identifiers, units and access, and buffers early inputs. Tests run the actual child decisions for every path."),
    ...graph(initial,edges),
  };
  parts.set(row.id,row);
  ofbizStack.push(row);
}

join("InvoiceMatch","invoice-match","Accounting","Incoming payment reconciliation","Invoice and payment comparison",
  "one receivable and its fully applied payment","Distinguish a confirmed payment from a reported receipt before accepting a paid invoice into a reconciliation file.",
  ["invoice-journal","Receivables","Verify invoice identity, customer, amount and currency against the application."],
  ["payment-journal","Treasury","Require independent proof of inbound direction. A confirmed payment status alone omits direction."],
  "ReviewInvoice",[
    ["ReviewInvoice","INVOICE_PAID","CheckFunds","Inspect the inbound payment application."],
    ["ReviewInvoice","INVOICE_WRITEOFF","WrittenOff","Refer the write-off without reporting collection."],
    ["ReviewInvoice","INVOICE_READY","PostingOpen","Keep the balance in the open file."],
    ["CheckFunds","PMNT_CONFIRMED","Matched","Record a payment match for this invoice."],
    ["CheckFunds","PMNT_RECEIVED","Provisional","Request confirmation from treasury."],
    ["CheckFunds","PMNT_VOID","Disputed","Hold the paid invoice for investigation."],
  ],"Link both document revisions to the immutable allocation.","Escalate an unmatched paid invoice and freeze the collection report until the ledger is checked.");

join("AccountReview","account-review","Accounting","Stored-value exception classification","Restriction and movement comparison",
  "one transaction on the named financial account","Determine whether an approved movement still needs investigation under an account restriction.",
  ["balance-control","Account owner","Report the restriction after matching account identity and owner."],
  ["account-movement","Account journal","Link the movement to the same account and preserve the cancellation trail."],
  "InspectRestriction",[
    ["InspectRestriction","FNACT_MANFROZEN","BlockedAccount","Look for an outstanding approved movement."],
    ["InspectRestriction","FNACT_NEGPENDREPL","FundingGap","Ask the issuer about replenishment."],
    ["InspectRestriction","FNACT_CANCELLED","ClosedAccount","Send the closed account to archival review."],
    ["BlockedAccount","FINACT_TRNS_APPROVED","OpenExposure","Refer the approval for an independent ledger check."],
    ["BlockedAccount","FINACT_TRNS_CANCELED","RemovedExposure","Record the cancelled movement without lifting the freeze."],
  ],"Keep the restriction reason and movement versions beside the review outcome.","If the issuer cannot corroborate cancellation, leave the account restricted.");

join("ReceivablesFile","receivables-file","Accounting","Restricted account receivables desk","Exception closeout",
  "one restricted customer account and related invoice","Close a cancellation discrepancy only when the invoice is reconciled and the restricted account has no remaining approval for this movement.",
  ["invoice-match","Invoice team","Supply a reconciled inbound payment or a separate collection exception."],
  ["account-review","Account team","Provide the movement disposition without issuing a release or transfer."],
  "CheckingInvoice",[
    ["CheckingInvoice","Matched","CheckingExposure","Check the disputed movement separately."],
    ["CheckingInvoice","Disputed","TreasuryReview","Investigate a void against the paid invoice."],
    ["CheckingInvoice","WrittenOff","CreditReview","Refer to the credit controller."],
    ["CheckingExposure","OpenExposure","LedgerReview","Escalate the outstanding approval."],
    ["CheckingExposure","RemovedExposure","Filed","Archive the evidence while keeping the account freeze."],
    ["CheckingExposure","FundingGap","IssuerReview","Refer the funding deficit to the issuer."],
  ],"Record the reconciliation cut and both case reports before closing the exception.","Reopen under a new cut if the payment is reversed. Never release a restriction from a filing event.");

join("OrderAudit","order-audit","ERP","Completed order line audit","Header and line consistency",
  "one single-line sales order","Match a completed header to its completed item. Flag a line still approved or cancelled at the selected cut.",
  ["order-header","Order desk","Select a one-line order with a stable amendment history."],
  ["order-line","Line controller","Pin the sole line and match the ordered quantity in the agreed unit."],
  "ReadHeader",[
    ["ReadHeader","ORDER_HOLD","Suspended","Refer the active hold."],
    ["ReadHeader","ORDER_COMPLETED","ReadLine","Check the only item."],
    ["ReadHeader","ORDER_CANCELLED","Aborted","Keep the order outside the completion file."],
    ["ReadLine","ITEM_COMPLETED","LineMatched","Record the consistent order."],
    ["ReadLine","ITEM_APPROVED","CompletionUnconfirmed","Request evidence of item completion."],
    ["ReadLine","ITEM_CANCELLED","LineConflict","Investigate the contradictory closure."],
  ],"Store the selected header, item sequence and quantity basis together.","Keep unconfirmed and cancelled lines out of completed sales totals.");

join("DeliveryAudit","delivery-audit","Logistics","Delivery against the agreed appointment","Booking exception audit",
  "one scheduled consignment and agreed time window","Record delivery against the current booking or distinguish a handover with a cancelled appointment.",
  ["delivery-booking","Slot desk","Verify the agreed delivery window and booking revision for this consignment."],
  ["dispatch-record","Despatch service","Provide the matching consignment and separately verified handover time."],
  "ReadBooking",[
    ["ReadBooking","ODS_ARRANGED","Booked","Check the scheduled consignment."],
    ["ReadBooking","ODS_CANCELLED","Withdrawn","Determine whether dispatch overtook cancellation."],
    ["Booked","SHIPMENT_DELIVERED","Observed","File delivery evidence against the slot."],
    ["Booked","SHIPMENT_SHIPPED","Travelling","Keep the appointment open."],
    ["Booked","SHIPMENT_CANCELLED","Missed","Report the cancelled shipment."],
    ["Withdrawn","SHIPMENT_SHIPPED","DiversionReview","Notify the carrier desk of the crossover."],
    ["Withdrawn","SHIPMENT_CANCELLED","WithdrawnCleanly","Record both cancellations."],
  ],"Journal both source timestamps and the booking zone without inferring event order.","Keep a shipment on a withdrawn slot visible to dispatch until custody is resolved.");

join("SalesClose","sales-close","ERP","Sales completion register","Order and delivery closeout",
  "one direct sale, item and scheduled consignment","Close a sale only with a matching line and scheduled delivery. Flag shipment exceptions independently of invoice status.",
  ["order-audit","Sales ledger","Report the header and item consistency outcome."],
  ["delivery-audit","Distribution desk","Match the booking and consignment to this sale."],
  "CheckOrder",[
    ["CheckOrder","LineMatched","CheckDelivery","Look up the scheduled shipment result."],
    ["CheckOrder","CompletionUnconfirmed","LineReview","Exclude the order until the line completion is confirmed."],
    ["CheckOrder","Suspended","InvestigateHold","Route the case to the order owner."],
    ["CheckDelivery","Observed","Closed","Publish the completed sale to the local register."],
    ["CheckDelivery","Travelling","AwaitArrival","Preserve the sale as in transit."],
    ["CheckDelivery","DiversionReview","CustodyReview","Withhold closure pending carrier review."],
  ],"Bind the closeout row to the sale revision and delivery proof.","Retain the prior published register while amendment or custody evidence remains unresolved.");

join("RepairHistory","repair-history","Manufacturing","Run and maintenance history","Work ticket closeout",
  "a production run and associated service ticket","Record closure of both work records without drawing any conclusion about equipment safety or product quality.",
  ["production-record","Production ledger","Report the exact run on the serviced asset."],
  ["asset-service","Service desk","Match the service work order to the same asset and accounting period."],
  "InspectRun",[
    ["InspectRun","PRUN_COMPLETED","CostingOpen","Wait for administrative closure."],
    ["InspectRun","PRUN_CANCELLED","RunAborted","Archive the stopped plan."],
    ["InspectRun","PRUN_CLOSED","InspectService","Review the associated service ticket."],
    ["InspectService","FAM_COMPLETED","ServiceRecorded","Store the two completed records."],
    ["InspectService","FAM_IN_PROCESS","ServiceOpen","Refer unfinished work."],
    ["InspectService","FAM_CANCELLED","MissingService","Flag the cancelled ticket."],
  ],"Keep asset, job, ticket and cost period in the same reconciliation snapshot.","Retain any unresolved service cost separately from completed run costs.");

join("AllocationReview","allocation-review","Manufacturing","Budget allocation variance review","Cross-ledger approval",
  "one funding envelope and materials allocation","Distinguish an approved materials plan from a completed distribution charged against the current budget.",
  ["budget-revision","Budget officer","Verify budget revision and cost centre at the cut."],
  ["allocation-plan","Materials planner","Match the allocation and work order to this budget. Check quantities separately."],
  "CheckBudget",[
    ["CheckBudget","BG_APPROVED","Funded","Read the current allocation."],
    ["CheckBudget","BG_REJECTED","NoMandate","Withhold the reviewed classification."],
    ["CheckBudget","BG_REVIEWED","NoSignature","Request approval evidence."],
    ["Funded","ALLOC_PLAN_COMPLETED","Allocated","Record distribution against the funding envelope."],
    ["Funded","ALLOC_PLAN_APPROVED","PlannedOnly","Distinguish reserved materials from distributed materials."],
    ["Funded","ALLOC_PLAN_CANCELLED","Unused","Register a cancelled distribution."],
  ],"Store both plan versions with the cost centre.","Notify the controller of a withdrawn budget after allocation. Do not reverse inventory automatically.");

join("ProductionCosts","production-costs","Manufacturing","Plant cost evidence register","Maintenance and materials attribution",
  "one plant run and accounting period","Publish the run cost evidence only when both service and materials are reconciled.",
  ["repair-history","Plant ledger","Provide run and maintenance closure for this asset."],
  ["allocation-review","Cost controller","Provide the approved distribution for this run and period."],
  "CheckPlant",[
    ["CheckPlant","ServiceRecorded","CheckMaterials","Request materials attribution."],
    ["CheckPlant","CostingOpen","WorkInProgress","Leave this period open."],
    ["CheckPlant","MissingService","MissingTicket","Investigate the missing work order."],
    ["CheckMaterials","Allocated","ReadyForCosting","Issue one evidence file for accountant review."],
    ["CheckMaterials","PlannedOnly","Unissued","Withhold the final materials record."],
    ["CheckMaterials","NoMandate","Unfunded","Escalate the approval exception."],
  ],"Append the run and allocation cuts to the period register with a unique file key.","Retain open work and require a replacement case for any correction. No journal posting follows automatically.");


join("RefundReview","refund-review","E-commerce","Return and tender reconciliation","Manual refund attribution",
  "one returned unit and its original card payment","Trace a manual refund referral to the same settled preference without treating the return itself as proof of a credit.",
  ["return-case","Returns desk","Match the returned item and original sale. Preserve the manual referral."],
  ["card-preference","Payments service","Check the original tender and amount against the processor receipt."],
  "InspectReturn",[
    ["InspectReturn","RETURN_MAN_REFUND","CheckCredit","Look for evidence of a completed refund."],
    ["InspectReturn","RETURN_CANCELLED","NoReturn","Keep the cancellation for audit."],
    ["InspectReturn","RETURN_RECEIVED","InspectionOpen","Await the inspection decision."],
    ["CheckCredit","PAYMENT_REFUNDED","CreditRecorded","Record the matched credit without initiating another."],
    ["CheckCredit","PAYMENT_SETTLED","CreditOutstanding","Refer the outstanding credit."],
    ["CheckCredit","PAYMENT_CANCELLED","TenderException","Check why this preference was cancelled."],
  ],"Write the refund evidence under the return line and original payment key.","A missing credit stays unresolved until the processor and journal agree.");

join("UnitDisposition","unit-disposition","Warehousing","Returned serial disposition","Destination receipt comparison",
  "one returned serial and its inspection transfer","Keep returned and defective stock out of available inventory until the inspection transfer is accounted for.",
  ["serial-custody","Inventory owner","Check serial ownership and the return reference. Require the inspection history for any new disposition."],
  ["stock-relocation","Receiving dock","Match the return transfer, destination and serial. Completion does not certify fitness."],
  "InspectSerial",[
    ["InspectSerial","INV_DEFECTIVE","Quarantined","Keep the defect record and block availability."],
    ["InspectSerial","INV_RETURNED","LocateReturn","Trace the unit to the inspection location."],
    ["InspectSerial","INV_ON_HOLD","UnderReview","Retain the inventory hold."],
    ["LocateReturn","IXF_COMPLETE","AtInspection","Journal receipt at inspection without releasing stock."],
    ["LocateReturn","IXF_EN_ROUTE","Unlocated","Retain in-transit custody."],
    ["LocateReturn","IXF_CANCELLED","TransferException","Ask the warehouse to locate the unit."],
  ],"Bind the inspection transfer proof to the physical unit.","Escalate location uncertainty before any inventory adjustment.");

join("ReverseDesk","reverse-desk","E-commerce","Returned goods and credit register","Reverse logistics closeout",
  "one serialised return, card credit and warehouse transfer","Track a refund and the physical return separately. Preserve a quarantine even after a matched credit.",
  ["refund-review","Credit reviewer","Supply the original credit observation or unresolved referral."],
  ["unit-disposition","Inspection desk","Supply the independent physical disposition for the matching serial."],
  "ReadCredit",[
    ["ReadCredit","CreditRecorded","ReadCustody","Check the physical evidence separately."],
    ["ReadCredit","CreditOutstanding","AwaitCredit","Escalate the unresolved financial leg."],
    ["ReadCredit","TenderException","ReviewTender","Check the original payment identity."],
    ["ReadCustody","AtInspection","FiledForInspection","Archive the matched receipt and credit."],
    ["ReadCustody","Quarantined","FiledAsDefective","Keep the defect flag after closing the credit."],
    ["ReadCustody","Unlocated","LocateUnit","Open a custody exception."],
  ],"Keep separate financial and inventory flags on the same return case.","Never infer restocking from a credit or infer financial settlement from receipt of the unit.");

join("PackingReview","packing-review","Warehousing","Packing list exception review","Warehouse handover evidence",
  "one outbound pick list and package","Confirm that the selected goods were picked before relying on a packed consignment.",
  ["picklist","Warehouse","Confirm the sealed set of item identifiers and picked quantities."],
  ["dispatch-record","Packing station","Match the package identity, content digest and pick list."],
  "ReadPick",[
    ["ReadPick","PICKLIST_PICKED","ReadPackage","Check the corresponding package."],
    ["ReadPick","PICKLIST_PRINTED","PaperOnly","Keep the pick task open."],
    ["ReadPick","PICKLIST_CANCELLED","PickWithdrawn","Investigate any material already moved."],
    ["ReadPackage","SHIPMENT_PACKED","PackageReady","Record both the pick and pack observations."],
    ["ReadPackage","SHIPMENT_PICKED","NotPacked","Wait for packing evidence."],
    ["ReadPackage","SHIPMENT_CANCELLED","OrphanPick","Refer the picked goods for disposition."],
  ],"Journal the immutable pick lines and packing receipt with the case.","Do not automatically unpack or return stock if dispatch is cancelled.");

join("RouteReview","route-review","Logistics","Consignment routing discrepancies","Carrier and booking comparison",
  "one route segment and destination booking","Check for a carrier void or late slot withdrawal independently of packing.",
  ["carrier-response","Routing desk","Resolve the waybill and current carrier decision for this leg."],
  ["delivery-booking","Scheduling desk","Check the booked destination, timezone and delivery window."],
  "CheckRoute",[
    ["CheckRoute","SHRSCS_CONFIRMED","AcceptancePending","Do not infer final carrier acceptance."],
    ["CheckRoute","SHRSCS_VOIDED","RouteVoided","Retain the voided waybill."],
    ["CheckRoute","SHRSCS_ACCEPTED","CheckSlot","Look up the appointment."],
    ["CheckSlot","ODS_ARRANGED","RouteAligned","Record the matching appointment."],
    ["CheckSlot","ODS_CANCELLED","SlotLost","Escalate the lost slot before handover."],
    ["CheckSlot","ODS_APPROVED","ArrangementPending","Require the actual arrangement."],
  ],"Store carrier and appointment identifiers with their source versions.","Request fresh carrier evidence if the appointment changes.");

join("OutboundAudit","outbound-audit","Logistics","Outbound staging discrepancy desk","Packing and transport readiness",
  "one staged consignment at a warehouse dock","Produce an advisory staging report for packed goods with a current route and appointment. The report cannot release a vehicle.",
  ["packing-review","Packing team","Require the matching pick and pack decision for the consignment."],
  ["route-review","Transport team","Require the same destination and a valid carrier appointment."],
  "ReadPacking",[
    ["ReadPacking","PackageReady","ReadRoute","Check transport readiness."],
    ["ReadPacking","OrphanPick","RecoveryDesk","Review picked goods without a shipment."],
    ["ReadPacking","PaperOnly","AwaitPick","Suppress any staging report."],
    ["ReadRoute","RouteAligned","ReportReady","Publish the advisory staging file."],
    ["ReadRoute","RouteVoided","ReplaceLeg","Refer the void to transport planning."],
    ["ReadRoute","SlotLost","RebookReview","Preserve the package and request scheduling review."],
  ],"Archive the package and route references with the dock report.","Keep physical custody unchanged on a missing receipt and require a new cut for a replacement leg.");

join("CampaignEdition","campaign-edition","Publishing","Campaign content withdrawal review","Publication provenance",
  "a campaign and the content edition it references","Determine whether a running campaign points at a published edition or a withdrawn draft.",
  ["campaign-run","Campaign owner","Supply the current campaign version and its linked edition."],
  ["editorial-copy","Publisher","Check the exact locale and content revision for the campaign."],
  "ReadCampaign",[
    ["ReadCampaign","MKTG_CAMP_INPROGRESS","InspectEdition","Read the linked content status."],
    ["ReadCampaign","MKTG_CAMP_CANCELLED","CampaignWithdrawn","Stop reviewing this edition."],
    ["ReadCampaign","MKTG_CAMP_COMPLETED","CampaignArchived","Preserve historical publication evidence."],
    ["InspectEdition","CTNT_PUBLISHED","EditionCurrent","Identify the published version."],
    ["InspectEdition","CTNT_DEACTIVATED","RetiredEdition","Flag a withdrawn reference."],
    ["InspectEdition","CTNT_FINAL_DRAFT","UnreleasedCopy","Refer the unreleased draft."],
  ],"Record the campaign-to-content version mapping and the review cutoff.","Preserve withdrawn content for audit without making it visible to readers.");

join("AudienceReview","audience-review","Marketing","Audience withdrawal and invitation audit","Suppression precedence",
  "one audience member and the invitation associated with enrolment","Preserve a withdrawal request immediately. Inspect the invitation trail only for an accepted membership.",
  ["audience-membership","List owner","Report membership and pending or completed withdrawal."],
  ["party-invitation","Party directory","Verify the original invitation against the same person and destination."],
  "CheckList",[
    ["CheckList","CLPT_UNSUBS_PENDING","SuppressPending","Keep pending withdrawal suppressed."],
    ["CheckList","CLPT_UNSUBSCRIBED","SuppressFinal","Keep confirmed withdrawal suppressed."],
    ["CheckList","CLPT_INVALID","BadAddress","Report the invalid destination."],
    ["CheckList","CLPT_ACCEPTED","CheckInvitation","Inspect the invitation record."],
    ["CheckInvitation","PARTYINV_ACCEPTED","InvitationLinked","File the invitation trail without asserting consent."],
    ["CheckInvitation","PARTYINV_DECLINED","Contradiction","Request a review of the disputed enrolment."],
    ["CheckInvitation","PARTYINV_CANCELLED","InvitationCancelled","Retain the cancelled invitation."],
  ],"Persist suppression evidence separately from enrolment and invitation history.","Maintain suppression on uncertainty. An accepted invitation does not confer permission to send.");

join("AudienceArchive","audience-archive","Marketing","Campaign audience compliance file","Withdrawal-first evidence review",
  "one address, campaign and content edition","Keep withdrawal evidence independent of a campaign’s publication lifecycle. This audit issues no outbound messages.",
  ["audience-review","Membership desk","Report a suppression condition or attributed invitation."],
  ["campaign-edition","Publishing team","Supply the referenced edition and campaign state."],
  "InspectAudience",[
    ["InspectAudience","SuppressPending","SuppressionOpen","Route the pending request for completion."],
    ["InspectAudience","SuppressFinal","SuppressionFiled","Retain the completed withdrawal."],
    ["InspectAudience","Contradiction","IdentityReview","Flag disputed enrolment."],
    ["InspectAudience","InvitationLinked","InspectCampaign","Check the linked edition for audit."],
    ["InspectCampaign","EditionCurrent","AuditFiled","File the campaign and invitation evidence."],
    ["InspectCampaign","RetiredEdition","WithdrawnContent","Refer the obsolete content link."],
    ["InspectCampaign","CampaignArchived","HistoricalOnly","Retain the history as closed."],
  ],"Keep the withdrawal record independent of the versioned audit file.","A publishing failure cannot reverse suppression. Check the consent authority independently.");

join("RequestConversion","request-conversion","Professional services","Customer request to quoted order","Sales conversion review",
  "one reviewed service request and its quote revision","Separate quote approval from an actual order on a completed service request.",
  ["customer-request","Intake team","Match the request, customer and current service scope."],
  ["sales-quote","Sales team","Bind the quote and order reference to this request revision."],
  "ReadRequest",[
    ["ReadRequest","CRQ_COMPLETED","CheckQuote","Inspect conversion evidence."],
    ["ReadRequest","CRQ_PENDING","WaitingCustomer","Record an unresolved customer decision."],
    ["ReadRequest","CRQ_REJECTED","RequestDenied","Close the declined enquiry."],
    ["CheckQuote","QUO_ORDERED","Converted","File the attributed order."],
    ["CheckQuote","QUO_APPROVED","WaitingOrder","Leave the offer open."],
    ["CheckQuote","QUO_REJECTED","QuoteLost","Record the rejected offer."],
  ],"Store the customer scope and quotation edition alongside the order reference.","Do not convert a quote from an expired or reopened request.");

join("ClientHandover","client-handover","Professional services","Project correspondence follow-up","Referral and suspension review",
  "one project and its client handover correspondence","Determine whether an active engagement has a resolved, referred or bounced handover message.",
  ["project-planning","Project office","Match the resourcing mandate and project owner."],
  ["contact-history","Correspondence desk","Match the originally unidentified contact to the verified client and project."],
  "ReadProject",[
    ["ReadProject","WEPR_ON_HOLD","ProjectPaused","Keep the client handover paused."],
    ["ReadProject","WEPR_CANCELLED","EngagementStopped","Close follow-up for the cancelled project."],
    ["ReadProject","WEPR_IN_PROGRESS","ReadContact","Check handover correspondence."],
    ["ReadContact","COM_RESOLVED","ContactResolved","Record the resolved contact."],
    ["ReadContact","COM_REFERRED","NeedsSpecialist","Track the referral."],
    ["ReadContact","COM_BOUNCED","Undeliverable","Flag the invalid delivery path."],
  ],"Keep the verified contact binding and correspondence outcome on the project file.","Escalate unresolved messages without assigning the case to an unverified party.");

join("EngagementDesk","engagement-desk","Professional services","Client engagement handover register","Converted work intake",
  "one client order and project handover","Associate a converted service request with the matching active project and a resolved client contact.",
  ["request-conversion","Sales operations","Verify the customer order link for this project."],
  ["client-handover","Project operations","Supply the client handover status for the same mandate."],
  "InspectSale",[
    ["InspectSale","Converted","InspectProject","Check the engagement record."],
    ["InspectSale","QuoteLost","LostOpportunity","Record the declined proposal."],
    ["InspectSale","WaitingOrder","PipelineOnly","Keep the offer outside confirmed work."],
    ["InspectProject","ContactResolved","HandoverFiled","Publish the completed handover record."],
    ["InspectProject","Undeliverable","ContactReview","Investigate the communication failure."],
    ["InspectProject","ProjectPaused","OnHold","Retain the project hold."],
    ["InspectProject","NeedsSpecialist","Referred","Record the outstanding specialist referral."],
  ],"Store the proposal, project mandate and communication references under one engagement key.","Keep unconfirmed engagements out of the handover file until a new authoritative decision arrives.");


join("HourReview","hour-review","Professional services","Time and project mandate review","Timesheet attribution",
  "one costed timesheet for a single project","Distinguish a completed timesheet from approved hours on an active project.",
  ["time-approval","Timekeeping","Verify the timekeeper, recorded units and cost period belong to the assignment."],
  ["project-planning","Project office","Confirm the billed assignment and project revision at the same cut."],
  "CheckTime",[
    ["CheckTime","TIMESHEET_COMPLETED","AwaitApproval","Wait for the approver before attributing costs."],
    ["CheckTime","TIMESHEET_APPROVED","CheckMandate","Check the assignment against the project."],
    ["CheckMandate","WEPR_IN_PROGRESS","Attributable","Report approved hours against the active project."],
    ["CheckMandate","WEPR_ON_HOLD","DisputedPeriod","Refer the period to the project office."],
    ["CheckMandate","WEPR_CANCELLED","CancelledProject","Retain the hours for reassignment review."],
  ],"Keep the project link with the approved timesheet and period cut.","Preserve the time record if a mandate has lapsed. Obtain a new assignment before reallocating it.");

join("CostPeriod","cost-period","Accounting","Budget and ledger period review","Cost centre reconciliation",
  "one cost centre and reconciliation period","Require both budget authority and the corresponding ledger reconciliation before reporting the period.",
  ["budget-revision","Budget office","Supply the active budget for the matched cost centre and fiscal period."],
  ["book-review","Ledger owner","Provide independent statement totals and the reconciliation for that account and period."],
  "CheckBudget",[
    ["CheckBudget","BG_REVIEWED","PendingDecision","Keep the spending authority unconfirmed."],
    ["CheckBudget","BG_CREATED","DraftBudget","Withhold any earlier approval."],
    ["CheckBudget","BG_REJECTED","Refused","Preserve the rejected edition."],
    ["CheckBudget","BG_APPROVED","CheckLedger","Look up the current reconciliation record."],
    ["CheckLedger","GLREC_RECONCILED","PeriodMatched","File the reconciled period and budget revision."],
  ],"Store the fiscal period, account and signed comparison result together.","Do not infer a ledger match from approval. Ask the ledger owner to resolve missing evidence.");

join("ProjectHours","project-hours","Professional services","Project labour cost register","Labour cost evidence",
  "one project cost statement","Archive approved hours only when the project is active and the budget and reconciled ledger match its cost period.",
  ["hour-review","Project accounting","Verify the assignment, period and independently calculated cost for the approved hours."],
  ["cost-period","Financial control","Match the project amount and currency to the cost centre allocation and ledger evidence."],
  "CheckHours",[
    ["CheckHours","AwaitApproval","TimeException","Keep these hours outside the approved register."],
    ["CheckHours","DisputedPeriod","MandateReview","Request the suspension dates."],
    ["CheckHours","CancelledProject","ReallocationReview","Retain the historical time claim."],
    ["CheckHours","Attributable","CheckPeriod","Read the period review for this assignment."],
    ["CheckPeriod","PeriodMatched","Filed","Record the approved cost evidence without posting to payroll."],
    ["CheckPeriod","DraftBudget","RevisionReview","Reopen the cost authority check."],
    ["CheckPeriod","Refused","BudgetException","Record the rejected budget."],
    ["CheckPeriod","PendingDecision","UnfundedReview","Keep the statement pending."],
  ],"Bind the hours, rate decision and ledger period to the same register row.","Supersede the whole report if a correction changes the amount, rate or account.");

join("VisitContact","visit-contact","Field service","Delegated visit contact review","Handover evidence",
  "a visit invitation and its follow-up case","Follow up a delegated appointment separately from a direct decline or cancellation.",
  ["visit-request","Scheduling","Verify the visit ID, invitation revision and original recipient."],
  ["contact-history","Service coordinator","Bind the successor contact case to the same delegation and intended assignee."],
  "CheckInvite",[
    ["CheckInvite","CAL_DECLINED","NoDelegate","Ask the scheduling team for another slot."],
    ["CheckInvite","CAL_CANCELLED","VisitWithdrawn","Stop this handover review."],
    ["CheckInvite","CAL_DELEGATED","CheckSuccessor","Inspect the successor contact history."],
    ["CheckSuccessor","COM_RESOLVED","ContactSettled","Record the resolved contact without asserting attendance."],
    ["CheckSuccessor","COM_BOUNCED","Unreachable","Return the contact discrepancy."],
    ["CheckSuccessor","COM_REFERRED","FurtherReferral","Request the next assignee link."],
  ],"Record the delegation and successor contact IDs as a pair.","If the contact is unreachable or referred, obtain a fresh confirmed link. Never send a duplicate invitation from the audit.");

join("WorkVisit","work-visit","Field service","Service request and maintenance ticket","Maintenance paperwork comparison",
  "one reported visit on a named asset","Detect a service request marked complete while its maintenance ticket remains open or cancelled.",
  ["customer-request","Service desk","Check that the request covers this asset and visit."],
  ["asset-service","Asset desk","Provide the matching maintenance ticket and asset identity."],
  "CheckRequest",[
    ["CheckRequest","CRQ_PENDING","CustomerPending","Retain the unresolved request."],
    ["CheckRequest","CRQ_CANCELLED","RequestStopped","Refer the cancellation to the coordinator."],
    ["CheckRequest","CRQ_COMPLETED","CheckTicket","Compare the actual maintenance record."],
    ["CheckTicket","FAM_COMPLETED","RecordsAgree","Preserve both completion records."],
    ["CheckTicket","FAM_IN_PROCESS","StillWorking","Ask the asset desk to check the open ticket."],
    ["CheckTicket","FAM_CANCELLED","TicketMismatch","Investigate the cancelled ticket."],
  ],"Keep both references and the asset serial with the visit decision.","Rebuild from both histories on a correction. Neither record provides safety clearance.");

join("VisitFile","visit-file","Field service","Delegated field service register","Visit exception filing",
  "one delegated maintenance visit","File the administrative handover only after checking the delegation trail and the independently completed work records.",
  ["visit-contact","Coordinator","Verify the delegated contact and its resolution for this visit."],
  ["work-visit","Field service office","Check the same visit and asset against the request and maintenance ticket."],
  "CheckHandover",[
    ["CheckHandover","VisitWithdrawn","Cancelled","Retain the cancelled invitation."],
    ["CheckHandover","NoDelegate","RescheduleReview","Flag the declined invitation."],
    ["CheckHandover","FurtherReferral","AssignmentReview","Trace the successor assignment."],
    ["CheckHandover","Unreachable","ContactReview","Escalate the missing contact."],
    ["CheckHandover","ContactSettled","CheckEvidence","Check the work and service records."],
    ["CheckEvidence","RecordsAgree","Filed","Archive the administrative record."],
    ["CheckEvidence","TicketMismatch","Disputed","Withhold the completion report."],
    ["CheckEvidence","StillWorking","WorkOpen","Exclude this visit from closed cases."],
    ["CheckEvidence","CustomerPending","CustomerReview","Keep the service request visible."],
    ["CheckEvidence","RequestStopped","CancellationReview","Review the cancellation against any field work."],
  ],"Bind contact, request and asset evidence to an immutable visit cut.","A filed handover provides no attendance, safety or payroll authorisation. Preserve conflicting histories for independent review.");

join("QuoteOrder","quote-order","Wholesale","Quoted order fulfilment audit","Quote conversion evidence",
  "one fixed-price quotation converted in full to a single order","Detect a converted quotation whose linked order is on hold, cancelled or still being processed.",
  ["sales-quote","Sales desk","Verify the approved price revision and exact conversion link. Exclude partial conversions."],
  ["order-header","Order management","Match the order, tenant, customer and currency to the quoted commitment."],
  "CheckConversion",[
    ["CheckConversion","QUO_APPROVED","NoConversion","Keep the approved offer outside the fulfilled order register."],
    ["CheckConversion","QUO_REJECTED","LostQuote","Retain the declined terms."],
    ["CheckConversion","QUO_ORDERED","InspectOrder","Read the converted order at the agreed cut."],
    ["InspectOrder","ORDER_HOLD","OrderHeld","Ask the order owner to resolve the hold."],
    ["InspectOrder","ORDER_PROCESSING","InProgress","Wait for the order completion record."],
    ["InspectOrder","ORDER_CANCELLED","CancelledAfterConversion","Preserve the conversion and cancellation separately."],
    ["InspectOrder","ORDER_COMPLETED","OrderRecorded","Retain the completed order and quoted price evidence."],
  ],"Bind the accepted price basis to the quotation and order versions.","On repricing, invalidate the comparison and verify the replacement quotation before rebuilding.");

join("QuotedSale","quoted-sale","Wholesale","Quoted sale collection register","Quote to cash comparison",
  "one fully invoiced quoted order","Compare a completed quoted order with an independently reconciled invoice. Separate write-offs and disputed receipts from collected value.",
  ["quote-order","Commercial desk","Certify the single converted order and accepted quote basis for the same customer."],
  ["invoice-match","Receivables","Match the entire invoice to that order, including discounts, tax, currency and independently verified inbound allocation."],
  "ReadOrder",[
    ["ReadOrder","NoConversion","OfferOnly","Exclude the offer from converted sales."],
    ["ReadOrder","LostQuote","Lost","Retain the declined quotation."],
    ["ReadOrder","OrderHeld","HoldReview","Check the commercial hold."],
    ["ReadOrder","InProgress","Incomplete","Exclude the open order from the closed register."],
    ["ReadOrder","CancelledAfterConversion","CancellationReview","Check for orphaned invoice applications."],
    ["ReadOrder","OrderRecorded","ReadApplication","Compare the reconciled payment and invoice."],
    ["ReadApplication","Matched","CollectionFiled","File the attributed collection evidence."],
    ["ReadApplication","WrittenOff","LossFiled","Report the write-off without marking a collection."],
    ["ReadApplication","PostingOpen","ReceivableOpen","Keep the invoice in the outstanding report."],
    ["ReadApplication","Provisional","AwaitTreasury","Require explicit treasury confirmation."],
    ["ReadApplication","Disputed","PaymentReview","Hold the register row for investigation."],
  ],"Save the quotation, order, invoice and application identities with one immutable valuation cut.","A reversal requires a fresh register edition. Never initiate another collection from a discrepancy.");
