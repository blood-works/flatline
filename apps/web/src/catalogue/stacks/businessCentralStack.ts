import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "ERP";
const file = "apps/demo/tests/domains/business_central_tests.blood";
const base = "https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/";
const invoice = "resources/dynamics_salesinvoice";
function source(page:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Microsoft",title:"Dynamics 365 Business Central API v2.0 · sales invoices",
    url:base+page,section,rule,boundary};
}
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic company-scoped identifiers represent full bindings. No API calls or posting.",file,file,symbol+" ");
}
function part(name:string, role:string, contract:string) {
  return {id:"erp."+name,role,contract};
}

export const businessCentralMachines:Workflow[] = [
  {
    id:"erp.line-precondition",industry,title:"Business Central conditional invoice line update",pattern:"Line version conflict",
    summary:"Check an existing quantity amendment against the original line and If-Match value. A lost response needs a separate reconciliation decision.",
    keywords:"ERP sync salesInvoiceLines PATCH ETag optimistic concurrency 200 lost reply Microsoft Dynamics 365",
    owner:"The sales editor owns the conditional request. A reconciler investigates uncertain execution.",
    identity:"Bind tenant, environment, company, API invoice, customer, line ID, quantity, exact ETag, body and attempt to one immutable amendment revision.",
    invariant:"A mismatched ETag cannot validate the patch. Neither a timeout nor a matching quantity on an unrelated line proves execution.",
    recovery:"After a conflict, read the current line and obtain fresh approval. After a timeout, retain the intent until the original operation can be attributed and reconciled.",
    source:source("api/dynamics_salesinvoiceline_update","Request headers, request body and response",
      "An invoice line PATCH requires If-Match. A stale tag prevents the update. Success returns the updated line with HTTP 200.",
      "Only amendments already sent with a specific ETag enter this observer. The adapter excludes wildcard tags and validates company, document, item and response attribution."),
    reference:ref("BcConditional","Covers a stale claim, missing acknowledgement, wrong quantity and wrong line. An audited result requires evidence outside this reducer."),
    ...chart("Sent",["Applied","Conflict"],[
      ["Sent","UpdatedLine","Bound response has the approved line and quantity","Applied","Return the immutable amendment."],
      ["Sent","WrongRevision","Tag mismatch or response fields disagree","Conflict","Stop for a fresh comparison."],
      ["Sent","PatchTimeout","No definite outcome","Investigating","Record UnknownOutcome."],
      ["Investigating","NoAttribution","The original operation remains uncertain","Investigating","Keep dispatch disabled."],
      ["Investigating","AuditedUpdate","Explicit reconciliation verifies the original write","Applied","Require an expanded invoice read."],
      ["Investigating","AuditMismatch","Attributed result differs from the instruction","Conflict","Preserve the discrepancy."],
    ],[
      ["Line returned","UpdatedLine","Applied","Validate only this amendment."],
      ["Concurrent edit","WrongRevision","Conflict","No overwrite."],
      ["Lost PATCH","PatchTimeout NoAttribution AuditedUpdate","Applied","Recover the original result without another update."],
      ["Different line","PatchTimeout AuditMismatch","Conflict","Escalate the discrepancy."],
    ]),
  },
  {
    id:"erp.invoice-footing",industry,title:"Business Central invoice line and tax reconciliation",pattern:"Complete document comparison",
    summary:"Compare a complete two-item EUR invoice against the approved rows. Match each quantity, net, tax and gross before accepting the header total.",
    keywords:"ERP sync salesInvoiceLines documentId itemId sequence netTaxAmount netAmountIncludingTax EUR VAT",
    owner:"The ERP reader normalises the invoice and its expanded lines. The billing team approves the complete item plan.",
    identity:"Use one invoice API ID, company, customer and approval revision. Order rows by sequence and verify both parent IDs and item IDs. Draft line IDs must match exactly. Posted rows can have fresh distinct IDs.",
    invariant:"Only the approved two lines may contribute to the EUR total. Equal totals cannot conceal a changed item or duplicate sequence.",
    recovery:"Refetch an incomplete expansion as one coherent read. Hold any complete disagreement, including a change in currency or item quantity.",
    source:source("resources/dynamics_salesinvoiceline","Properties · documentId, sequence, itemId, quantity, netAmount, netTaxAmount and netAmountIncludingTax",
      "Invoice lines expose document and item identity, a sequence and net amounts including the tax component.",
      "This local profile admits two item rows, integral quantities and exact EUR cents. Reject unsupported decimals, non-item rows and inconsistent snapshots before evaluation."),
    reference:ref("BcFooting","Checks completeness, row identity, header and per-line arithmetic using guarded subtraction. The reader supplies the entire ordered row set. The result carries the complete approval and a draft or posted marker."),
    ...chart("Inspect",["Balanced","Mismatch"],[
      ["Inspect","PartialLines","Expansion incomplete","Incomplete","Wait for a complete document."],
      ["Inspect","RowsBalance","Approved customer, currency, rows and total","Balanced","Release the entire verified plan and stage."],
      ["Inspect","RowsDiffer","Complete data violates the approved plan","Mismatch","Hold the invoice."],
      ["Incomplete","PartialLines","Another incomplete expansion","Incomplete","Keep waiting without combining different reads."],
      ["Incomplete","RowsBalance","Fresh complete read matches","Balanced","Release the complete verified plan."],
      ["Incomplete","RowsDiffer","Fresh complete read conflicts","Mismatch","Investigate the difference."],
    ],[
      ["Exact two lines","RowsBalance","Balanced","Release a single comparison receipt."],
      ["Missing row","RowsDiffer","Mismatch","Reject a purported complete result."],
      ["Read interrupted twice","PartialLines PartialLines RowsBalance","Balanced","Use only the complete expansion."],
      ["Item replaced","PartialLines RowsDiffer","Mismatch","Reject a replacement at the same price."],
    ]),
  },
  {
    id:"erp.post-result",industry,title:"Sales invoice post acknowledgement",pattern:"Bodyless action recovery",
    summary:"Separate acknowledgement of the Microsoft.NAV.post action from observation of the actual posted record.",
    keywords:"ERP sync salesInvoices POST 204 no content UnknownOutcome Business Central",
    owner:"One posting worker owns the dispatched action. A reconciler resolves lost results before releasing the readback.",
    identity:"Pin the approved invoice key and posting attempt. Persist intent, approval and action identity before dispatch.",
    invariant:"HTTP 204 can start a lookup. It carries no posted record or customer payment evidence.",
    recovery:"Record an ambiguous action as UnknownOutcome. Reconcile explicitly with attributed evidence of posting or definitive failure. Never post again on a missing response.",
    source:source(invoice,"Bound actions · post","The salesInvoice post action returns status 204 without a response body.",
      "The application supplies attempt fencing, reconciliation and readback. This contract gives no replay or atomic compare-and-post guarantee."),
    reference:ref("BcPost","A stale reconciliation cannot unlock readback. Confirmation and failure are explicit external decisions."),
    ...chart("Waiting",["CheckRecord","Refused"],[
      ["Waiting","NoContent","HTTP 204 for this action","CheckRecord","Begin posted record lookup."],
      ["Waiting","PostLost","The outcome is ambiguous","Uncertain","Freeze the original action."],
      ["Uncertain","AuditPending","No definitive result","Uncertain","Preserve the pending reconciliation."],
      ["Uncertain","ConfirmedPosted","Auditor attributes posting to this action","CheckRecord","Read the record without posting again."],
      ["Uncertain","ConfirmedFailure","Auditor establishes definitive failure","Refused","Return the case for review."],
    ],[
      ["Empty success","NoContent","CheckRecord","Expect a separate record lookup."],
      ["Audit required","PostLost AuditPending ConfirmedPosted","CheckRecord","Release lookup only after reconciliation."],
      ["Failed action","PostLost ConfirmedFailure","Refused","Do not issue another action."],
    ]),
  },
  {
    id:"erp.posted-link",industry,title:"Posted record to invoice API identity",pattern:"Cross-resource identity mapping",
    summary:"Resolve the posted sales record systemId through the Automate API and verify the returned apiId against the approved invoice.",
    keywords:"Microsoft Business Central ERP sync postedSalesInvoices systemId apiId automate salesInvoice GUID",
    owner:"The integration reader obtains one attributable posted systemId and verifies the Automate response.",
    identity:"Pin tenant, environment, company, approval generation, posted record systemId and expected salesInvoice API ID. Keep both IDs.",
    invariant:"A record ID alone cannot identify the API invoice. Only the returned apiId can complete this link.",
    recovery:"Investigate a missing record without reposting. Quarantine conflicting links and reject callbacks from a different lookup.",
    source:source(invoice,"JSON representation · note on postedSalesInvoices and apiId",
      "The invoice API preserves the draft identity through posting. A posted record can have a different systemId. Its Automate resource exposes the mapping.",
      "The adapter obtains the posted record candidate from independent evidence. This example rejects ambiguous candidates and never searches by amount alone."),
    reference:ref("BcPostedLink","Tests mismatched record identity, a missing mapping and a posted record whose systemId differs from the API ID."),
    ...chart("Lookup",["Linked","Collision"],[
      ["Lookup","NoMapping","No usable mapping yet","Missing","Keep both identities pending."],
      ["Lookup","ApiIdMatches","Returned apiId matches the invoice","Linked","Save the pair."],
      ["Lookup","ApiIdDiffers","The record maps to another invoice","Collision","Hold the mapping."],
      ["Missing","NoMapping","The record remains unavailable","Missing","Keep posting disabled."],
      ["Missing","ApiIdMatches","The original lookup now matches","Linked","Retain both IDs."],
      ["Missing","ApiIdDiffers","The later answer conflicts","Collision","Preserve conflicting evidence."],
    ],[
      ["Different identifiers","ApiIdMatches","Linked","Bind by apiId."],
      ["Coincidental record ID","ApiIdDiffers","Collision","Never substitute the record ID."],
      ["Delayed mapping","NoMapping NoMapping ApiIdMatches","Linked","Recover through reads."],
      ["Misattribution","NoMapping ApiIdDiffers","Collision","No link published."],
    ]),
  },
  {
    id:"erp.receivable-state",industry,title:"Business Central receivable balance projection",pattern:"Reversible accounting status",
    summary:"Project Open and Paid with a checked remaining amount. Route a cancellation, correction or unexpected reopening to finance.",
    keywords:"ERP sync salesInvoices status remainingAmount paid canceled corrective accounts receivable",
    owner:"Business Central reports invoice status. Finance decides how to resolve an inconsistent or withdrawn projection.",
    identity:"Compare a complete salesInvoice observation against the same approved company, invoice, customer, revision and gross.",
    invariant:"Paid requires zero remaining. An Open balance must be positive and within gross. Reopening a paid projection requires review.",
    recovery:"Keep the previous projection in history and place the invoice on hold. Resolve corrections through a separately approved operation.",
    source:source(invoice,"Properties · status, totalAmountIncludingTax and remainingAmount",
      "The invoice resource reports its status, gross total and remaining amount, including states for cancellation and correction.",
      "The consistency rules, progression and review policy are local. An ERP payment status does not establish bank settlement."),
    reference:ref("BcReceivable","Tests every review branch, status regression and balance bounds. The caller serialises fresh observations."),
    ...chart("Inspect",["Review"],[
      ["Inspect","DraftVisible","Draft or In Review","Pending","Wait for a posted observation."],
      ["Pending","DraftVisible","Still awaiting a posted view","Pending","No balance published."],
      ["Inspect","BalanceOpen","Open with valid remainder","Outstanding","Publish the outstanding balance."],
      ["Pending","BalanceOpen","Posted view is open","Outstanding","Publish the new balance."],
      ["Outstanding","BalanceOpen","Updated valid remainder","Outstanding","Replace the prior balance."],
      ["Inspect","PaidInFull","Paid with zero remaining","Settled","Publish the ERP payment status."],
      ["Pending","PaidInFull","First posted read already paid","Settled","Report a zero balance."],
      ["Outstanding","PaidInFull","Balance cleared","Settled","Publish the status change."],
      ["Settled","PaidInFull","Current observation still paid","Settled","Refresh the evidence."],
      ["Inspect","Inconsistent","Unsupported status or invalid amount","Review","Stop projection."],
      ["Pending","Inconsistent","Canceled or inconsistent view","Review","Escalate to finance."],
      ["Outstanding","Inconsistent","Regression, correction or invalid amount","Review","Hold the previous balance."],
      ["Settled","Inconsistent","Reopened, corrected or canceled","Review","Flag the paid projection."],
    ],[
      ["Delayed posting","DraftVisible DraftVisible BalanceOpen BalanceOpen PaidInFull PaidInFull","Settled","Publish only consistent revisions."],
      ["Already paid","PaidInFull","Settled","Do not infer bank receipt."],
      ["Paid on refresh","DraftVisible PaidInFull Inconsistent","Review","Hold a late cancellation."],
      ["Disputed balance","BalanceOpen Inconsistent","Review","Retain the original receivable."],
      ["Invalid opening view","Inconsistent","Review","No balance published."],
      ["Canceled draft","DraftVisible Inconsistent","Review","Stop waiting."],
    ]),
  },
];

export const businessCentralStack:Workflow[] = [
  {
    id:"erp.invoice-amendment",industry,title:"Reconcile a conditional sales invoice amendment",pattern:"Patch and expanded draft read",
    summary:"Match the original line update with a fresh invoice draft, including both expanded item rows and recalculated EUR totals.",
    keywords:"Microsoft Dynamics 365 Business Central ERP sync PATCH If-Match draft salesInvoices expand salesInvoiceLines",
    owner:"The sales order adapter serialises amendments. A separate invoice reader validates the resulting draft against the sales mandate.",
    identity:"The first ordered item is the amendment target. Pin its exact draft line ID, ETag and quantity together with both approved rows and the company, customer and amount.",
    invariant:"Only a confirmed line amendment followed by a complete matching Draft can produce a candidate for posting approval.",
    recovery:"A conflict requires a new comparison. A missing patch result remains parked. Hold changes to totals, item identity or document status.",
    composition:{level:"Workflow",components:[
      part("line-precondition","Amendment outcome","A conditional line update or its audited recovery must match the approved line and quantity."),
      part("invoice-footing","Expanded draft comparison","After confirmation, fetch the current invoice with salesInvoiceLines. Require the approved two rows, customer, currency and total."),
    ],storage:"Persist the immutable patch, operation attempt, original ETag and subsequent read evidence with a revision fence. Bind the patch line to its approved item sequence.",
      failure:"Do not reconstruct an amendment from the amount alone. Reject stale generations and hold non-draft observations for investigation."},
    reference:ref("BcAmendment","Checks the patched line ID and quantity against the first approved row. Rejects a substituted plan even with the same key and total. The adapter guarantees sequencing, status attribution and read freshness."),
    ...chart("AwaitChange",["Sealed","Stopped"],[
      ["AwaitChange","AmendedLine","The intended line update is confirmed","AwaitDraft","Request the expanded draft."],
      ["AwaitChange","ChangeStopped","The patch cannot be accepted","Stopped","Stop this amendment."],
      ["AwaitDraft","MatchingDraft","Verified current draft and full plan","Sealed","Release both approved rows and their binding."],
      ["AwaitDraft","DraftStopped","The comparison requires intervention","Stopped","Withhold posting approval."],
    ],[
      ["Recovered edit","AmendedLine MatchingDraft","Sealed","Forward only the approved draft."],
      ["Stale ETag","ChangeStopped","Stopped","Require a fresh comparison."],
      ["Recalculated tax","AmendedLine DraftStopped","Stopped","Hold a changed total."],
    ]),
  },
  {
    id:"erp.posting-readback",industry,title:"Reconcile a posted invoice and monitor corrections",pattern:"Mapped post and balance readback",
    summary:"Follow a bodyless post response through record mapping, a second full item comparison and a sequence of current receivable observations.",
    keywords:"Microsoft Dynamics 365 Business Central ERP sync posted invoice apiId systemId accounts receivable reconciliation",
    owner:"A posting reconciler resolves one existing action. An ERP reader serialises subsequent invoice reads and finance receives discrepancies.",
    identity:"Carry the full approved plan through posting, mapping and each read. Never take a replacement plan from a read callback. Attach the exact posted record ID and a strictly increasing local serial for coherent reads.",
    invariant:"An acknowledgement without a mapped record and balanced invoice cannot publish a receivable. Only fresh evidence can advance the projection.",
    recovery:"Park unknown actions, withhold output on incomplete reads and stop on inconsistent balances or changed terms. A missing mapping never authorises another post.",
    composition:{level:"Workflow",components:[
      part("post-result","Action acknowledgement","Resolve the original post attempt before starting a record lookup."),
      part("posted-link","Posted identity","Verify the posted systemId to apiId mapping for the approved company and invoice."),
      part("invoice-footing","Posted comparison","Recheck the entire posted document against the same plan. Match stable sequences and item identities independently of physical line IDs."),
      part("receivable-state","Outstanding amount","Use status and remaining amount from that same read. Withdraw inconsistent or corrected projections."),
    ],storage:"Persist the approval, reconciled action, mapping, latest serial and full source document. Commit the balance notice and projection in one local transaction.",
      failure:"Route definitive action or mapping failures directly to the system hold. Ignore late reads at the adapter. A delayed or partial expansion cannot replace a complete projection."},
    reference:ref("BcReadback","The adapter provides coherent serial reads. The workflow retains the approved plan and tests changed items under an identical header and total. Only complete reads advance financial evidence."),
    ...chart("Posting",["Blocked"],[
      ["Posting","LookupReleased","Post receipt or audited success","Mapping","Resolve the posted record."],
      ["Mapping","MappedRecord","Correct invoice and posted identity","Reading","Begin serial invoice reads."],
      ["Reading","ReadIncomplete","Fresh but incomplete or pre-post read","Reading","Advance only the read serial."],
      ["Reading","VerifiedBalance","Complete consistent posted invoice","Reading","Publish one scoped observation."],
      ["Reading","ProjectionWithdrawn","Complete mismatch or invalid status","Blocked","Publish a hold and stop."],
    ],[
      ["Late data","LookupReleased MappedRecord ReadIncomplete VerifiedBalance","Reading","Publish the first complete balance."],
      ["Changed total","LookupReleased MappedRecord ProjectionWithdrawn","Blocked","Retain both documents for comparison."],
      ["Cancellation after posting","LookupReleased MappedRecord VerifiedBalance VerifiedBalance ProjectionWithdrawn","Blocked","Stop on a late correction."],
    ]),
  },
  {
    id:"erp.business-central-sync",industry,title:"Microsoft Dynamics 365 Business Central sales invoice sync",pattern:"Invoice amendment and receivable mirror",
    summary:"Synchronise a two-line EUR invoice from a conditional amendment through posting, partial payment and a late correction. Preserve both invoice identities.",
    keywords:"ERP sync accounting integration Microsoft Dynamics 365 Business Central sales invoice reconciliation EUR accounts receivable ETag posted cancellation",
    owner:"Sales controls the approved invoice. A separate posting authority owns execution. The integration service projects the ERP balance and finance resolves holds.",
    identity:"Require both approved item rows, patch binding, EUR total, customer and company on the draft and every subsequent readback notice. Pin the posted record on first readback. Require newer serials thereafter.",
    invariant:"A draft cannot populate the receivables mirror. A delayed paid observation cannot clear a later correction. This projection never initiates a payment.",
    recovery:"Reconcile lost actions before further writes. Escalate mapping conflicts, post failures, cancellations and unexpected reopening. Require an approved new generation to clear a hold.",
    composition:{level:"System",components:[
      part("invoice-amendment","Draft control","Confirm the conditional edit and a complete expanded draft. Revalidate at dispatch under exclusive ERP write control and obtain separate posting approval."),
      part("posting-readback","Posted mirror","Observe the existing post action, map the posted record and verify the full invoice. Accept serial balance updates or a finance hold."),
    ],storage:"Keep the immutable plan, attempt journal, identity mapping and serialised balance history. Atomically commit each projection and notice using an expected revision. Fence consumers against superseded notices.",
      failure:"Without exclusive control over posting, stop at review. Reject unrelated or old readbacks. Preserve prior balances on hold and investigate the original action without automatic resubmission."},
    reference:ref("BcSalesSync","Combines both workflow outputs with a partial balance, full payment, delayed notices and cancellation. Real authorisation, external write fencing, coherent reads and persistence remain adapter responsibilities."),
    ...chart("Amending",["Review"],[
      ["Amending","DraftVerified","Approved amendment and current draft","Watching","Wait for separately authorised posting and readback."],
      ["Amending","AmendmentHeld","Amendment blocked","Review","Freeze this revision."],
      ["Watching","FirstBalance","Verified posted receivable","Open","Pin record identity and publish the balance."],
      ["Watching","FirstPaid","First posted observation already paid","Paid","Pin record and zero balance."],
      ["Watching","PostingHeld","Failed action, identity conflict or hold","Review","Open an exception."],
      ["Open","NewBalance","Newer open observation on the same record","Open","Update the outstanding amount."],
      ["Open","ClearedBalance","Payment observed on the same record","Paid","Publish the paid invoice state."],
      ["Open","BalanceHeld","Correction or explicit hold","Review","Preserve balance history."],
      ["Paid","PaidRefresh","Newer paid observation","Paid","Advance the read serial."],
      ["Paid","PaidWithdrawn","Cancellation, reopening or explicit hold","Review","Flag the projection and block later notices."],
    ],[
      ["Late cancellation","DraftVerified FirstBalance NewBalance ClearedBalance PaidRefresh PaidWithdrawn","Review","Keep the hold ahead of delayed payment data."],
      ["Paid immediately","DraftVerified FirstPaid","Paid","Publish the first consistent observation."],
      ["Amendment conflict","AmendmentHeld","Review","Do not post."],
      ["Posted record conflict","DraftVerified PostingHeld","Review","No balance published."],
      ["Balance corrected","DraftVerified FirstBalance BalanceHeld","Review","Preserve the last good balance."],
    ]),
  },
];
