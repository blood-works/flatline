import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/airwallex_batch_tests.blood";
const create = "https://www.airwallex.com/docs/payouts/batch-transfers/create-a-batch-transfer";
const status = create + "/batch-transfer-statuses";
const transfer = "https://www.airwallex.com/docs/global-treasury/process-payouts/create-a-transfer/transfer-statuses";
const common = {
  industry:"FX settlement",
  owner:"Treasury approves the payment file. The platform adapter scopes each provider observation to the connected account and approved run.",
  identity:"Bind the tenant, approval generation, batch ID, Linked Account, date and immutable beneficiary instructions. Preserve item IDs before attaching transfer IDs.",
  keywords:"Airwallex multi currency batch payments GBP EUR USD linked account supplier payroll payouts",
};
function ref(symbol:string,scope:string) {
  return example(symbol,scope+" Synthetic observations use opaque IDs and pence or cents in the named currency.",file,file,symbol+" ");
}
function source(url:string,section:string,rule:string,boundary:string):Authority {
  const title = url===create ? "Create a batch transfer" : url===status ? "Batch transfer statuses" : "Transfer statuses";
  return {publisher:"Airwallex",title,url,section,rule,boundary};
}
function part(name:string,role:string,contract:string) {
  return {id:"airwallex."+name,role,contract};
}
const plan = part("funding-partition","Approved batch","Bind one GBP funding account to two distinct items and their original destination amounts and fees.");

export const airwallexBatchMachines:Workflow[] = [
  {
    ...common,id:"airwallex.funding-partition",title:"Group a payment run by Linked Account source currency",pattern:"Currency partition and payer total",
    summary:"Check a GBP funding group for two payouts in EUR and USD. Add the amounts the payer actually pays, with fees already included.",
    invariant:"Only the GBP debits can be summed. The EUR and USD beneficiary amounts retain independent denominations.",
    recovery:"Separate incompatible source currencies before approval. Rebuild an invalid file with new evidence instead of changing a submitted run.",
    source:source(create,"Steps 1 and 3 and Batch transfer fee","Linked Account items share one source currency and batch date. Payer and beneficiary amounts reflect applied fees.",
      "One UK GBP Linked Account and two distinct payer-funded items. Confirm direct debit eligibility, corridors, value dates and fee currency independently. Other currencies require separate profiles."),
    reference:ref("AwBatchPlan","Checks distinct items, source currency, destination slots, fees, nonzero amounts and checked GBP addition."),
    ...chart("Assess",["Missing","SplitSource","Duplicate","Denomination","AmountBreak","Approved"],[
      ["Assess","MissingBinding","Account, date, scope or item identity is absent","Missing","Request a complete mandate."],
      ["Assess","ItemReused","The same item occurs twice","Duplicate","Reject the second allocation."],
      ["Assess","DifferentSource","Either item uses a non-GBP source","SplitSource","Require a separate approved group."],
      ["Assess","TargetSwap","An item uses the wrong destination currency","Denomination","Recheck the intended corridor."],
      ["Assess","DebitBreak","Invalid amount, fee, overflow or incorrect total","AmountBreak","Withhold the batch."],
      ["Assess","SingleFundingGroup","Both valid items foot to the approved GBP amount","Approved","Pass the full mandate."],
    ],[
      ["Two currencies","SingleFundingGroup","Approved","£81 plus £102 requires £183, including £3 in fees."],
      ["No date","MissingBinding","Missing","Do not infer a date in this scheduled profile."],
      ["Duplicate row","ItemReused","Duplicate","No duplicate payment."],
      ["Different debit currency","DifferentSource","SplitSource","No mixed-source Linked Account batch."],
      ["Wrong corridor","TargetSwap","Denomination","Do not exchange the destination amounts."],
      ["Fee counted twice","DebitBreak","AmountBreak","Reject £186 as a funding total."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-preview",title:"Reject an incomplete Airwallex batch preview",pattern:"Strict valid item census",
    summary:"Check total and valid counts and compare the complete preview against both authorised payment instructions.",
    invariant:"A valid subset cannot silently replace the approved remittance file.",
    recovery:"Retrieve every preview page. Keep failed validation details and require fresh approval for a changed file.",
    source:source(create,"Step 3 · Total and valid item count and Step 5 · Preview","The API can accept valid items even when other items fail validation.",
      "Local policy requires exactly two valid rows, in canonical item order. The adapter rejects duplicate IDs and incomplete pagination before delivering a snapshot."),
    reference:ref("AwBatchPreview","Checks both counts, exact payees and generation fencing."),
    ...chart("Open",["MissingRows","InvalidRows","ChangedItems","Complete"],[
      ["Open","WrongCount","The reported total differs from two","MissingRows","Audit item membership."],
      ["Open","InvalidSubset","The valid count differs from the complete total","InvalidRows","Retain item errors."],
      ["Open","DifferentPreview","Counts agree but terms differ","ChangedItems","Escalate the substituted item."],
      ["Open","FullPreview","Counts and all bound fields agree","Complete","Pass the exact preview to pricing."],
    ],[
      ["All valid","FullPreview","Complete","Keep the approved beneficiary for each item."],
      ["One missing","WrongCount","MissingRows","Do not submit one of two payments."],
      ["One failed validation","InvalidSubset","InvalidRows","No automatic subset."],
      ["Wrong payee","DifferentPreview","ChangedItems","Matching totals alone cannot authorise dispatch."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-pricing",title:"Check the batch quote again after approval",pattern:"Tentative and fixed batch terms",
    summary:"Guard the submit deadline and compare the final scheduled amounts, fees, payees and transfer date with the approved rows.",
    invariant:"A valid pre-submit quote cannot excuse a changed final amount or date after approval.",
    recovery:"Before submission, expiry needs a new reviewed quote. After submission, investigate the existing batch if the final terms changed. Never issue a second run.",
    source:source(create,"Steps 1 and 4 and Batch transfer fee","Expired quotes can change during approval. Scheduling fixes the final terms and can change the transfer date.",
      "This profile requires a quote with a trusted local cutoff, despite optional quoting. Bind the source quote IDs, rates and full payload to the approved generation in the adapter."),
    reference:ref("AwRateCheck","Tests the exact expiry instant and changes to final fee or date. Equal final economic terms after approval are acceptable."),
    ...chart("Preview",["Expired","Changed","Locked"],[
      ["Preview","PastCutoff","At or after the safe quote deadline","Expired","Stop the original proposal."],
      ["Preview","QuoteDrift","Preview differs from the mandate","Changed","Do not proceed."],
      ["Preview","LiveQuote","Same terms before cutoff","Eligible","Allow one recorded submission intent."],
      ["Eligible","FixedTerms","The scheduled terms still match","Locked","Retain the confirmed terms."],
      ["Eligible","FinalDrift","The scheduled terms changed","Changed","Raise a pricing exception."],
    ],[
      ["Matching approval","LiveQuote FixedTerms","Locked","Keep the existing batch ID."],
      ["Quote expired","PastCutoff","Expired","No intent."],
      ["Fee changed","QuoteDrift","Changed","Request a pricing review."],
      ["Later date","LiveQuote FinalDrift","Changed","Hold the original run."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-funding",title:"Follow a batch direct debit through a possible reversal",pattern:"Revocable deposit for multiple payouts",
    summary:"Treat funding as an independent observation. A reversal disputes the funding for both transfers.",
    invariant:"A funded deposit proves no beneficiary payment. A reversal remains a hold even if a funded notification arrives late.",
    recovery:"Reconcile the original deposit and wallet movement before approving any separate recovery. Keep both transfer IDs.",
    source:source(status,"Funding statuses · FUNDED, CANCELLED, FAILED and REVERSED","An external bank can recall a Linked Account deposit after the wallet receives it.",
      "Local policy holds the whole funding group on cancellation, failure or reversal. No funding retry or recovery posting is performed."),
    reference:ref("AwBatchFunding","Tests a wrong funding account, pending status, cancellation, failure, duplicate confirmation and reversal."),
    ...chart("Waiting",["Suspended"],[
      ["Waiting","DebitPending","Deposit is still in progress","Waiting","Keep waiting."],
      ["Waiting","DepositFunded","Same account and batch funded","Funded","Inspect booked items."],
      ["Waiting","DepositRejected","Cancellation, failure or reversal seen first","Suspended","Block all clearance."],
      ["Funded","DepositRecalled","A later cancellation, failure or reversal disputes funding","Suspended","Suspend both payments."],
    ],[
      ["Funding confirmed","DebitPending DepositFunded","Funded","No delivery inference."],
      ["Rejected debit","DepositRejected","Suspended","No alternative debit."],
      ["Recall","DepositFunded DepositRecalled","Suspended","Retain the earlier receipt."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-bookings",title:"Account for every transfer in a partly booked batch",pattern:"Per-item booking census",
    summary:"Inspect final item statuses and transfer IDs even after the batch reports BOOKED. Keep the successful mapping when the other booking fails.",
    invariant:"A full booking needs two distinct payout IDs. A partial booking never authorises a replay of the entire run.",
    recovery:"Archive the complete item report and continue monitoring the booked transfer separately. Escalate partial booking to the provider before deciding on the failed item.",
    source:source(status,"Batch transfer statuses and Batch transfer item statuses","BOOKED means payout creation. PARTIALLY_BOOKED requires investigation of individual rows.",
      "The adapter supplies complete item mappings by original item ID. Zero is reserved for explicit booking failure. Missing pages do not establish failure."),
    reference:ref("AwBatchBooking","Checks in-progress booking, two valid IDs, duplicated IDs, partial success, failure and contradictions."),
    ...chart("Polling",["TwoBooked","Partial","Refused","Conflict"],[
      ["Polling","StillBooking","Items are being booked","Polling","Do not interpret a missing ID."],
      ["Polling","TwoTransfers","BOOKED with distinct transfer IDs","TwoBooked","Watch each transfer."],
      ["Polling","OneBooked","PARTIALLY_BOOKED with one explicit booking failure","Partial","Preserve the successful ID and raise a hold."],
      ["Polling","NoneBooked","Confirmed failure with no transfer created","Refused","Record the refusal."],
      ["Polling","WrongMap","The batch and item report disagree","Conflict","Preserve both observations."],
    ],[
      ["Booked after polling","StillBooking TwoTransfers","TwoBooked","Two separate transfers require monitoring."],
      ["One booking failed","OneBooked","Partial","Never replay the successful item."],
      ["Both refused","NoneBooked","Refused","No payout IDs."],
      ["Duplicate payout ID","WrongMap","Conflict","Do not count a payout twice."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-delivery",title:"Verify a transfer against its original batch item",pattern:"Item to transfer attribution",
    summary:"Track a booked payout against its beneficiary, currency and exact leg amounts. A partner payment can fail later.",
    invariant:"The batch, item and assigned transfer must agree. SENT is insufficient and PAID remains revocable.",
    recovery:"Reject unrelated transfer IDs, hold changed economics and report a subsequent failure with its affected transfer ID.",
    source:source(transfer,"Transfer statuses · SENT, PAID and FAILED","A payment can fail after the partner reports PAID.",
      "The adapter reads an authenticated transfer snapshot by its booked ID. The result cannot attest to irreversible recipient credit."),
    reference:ref("AwBatchItem","Checks transfer identity, payee substitution, delayed SENT and failure after payment."),
    ...chart("Awaiting",["Disputed"],[
      ["Awaiting","SentToPartner","SENT for this transfer","Sent","Wait for partner evidence."],
      ["Awaiting","FirstPaid","Current snapshot already shows PAID","Paid","Offer a revocable result."],
      ["Sent","PartnerPaid","Matching partner confirmation","Paid","Offer the same kind of result."],
      ...["Awaiting","Sent","Paid"].map((s):Edge=>[s,"ItemDispute","Failed, cancelled or changed terms on the mapped item","Disputed","Suspend this item."]),
    ],[
      ["Current snapshot","FirstPaid","Paid","Track any later failure."],
      ["Sent then paid","SentToPartner PartnerPaid","Paid","Require confirmed partner payment."],
      ["Payee changed","ItemDispute","Disputed","Hold before payment."],
      ["Sent then failed","SentToPartner ItemDispute","Disputed","No partner payment."],
      ["Return","FirstPaid ItemDispute","Disputed","Withdraw previous evidence."],
    ]),
  },
];

export const airwallexBatchStack:Workflow[] = [
  {
    ...common,id:"airwallex.batch-submission",title:"Guard one Airwallex batch submission through approval",pattern:"Strict preview and reconciled submission",
    summary:"Validate the funding group and full item preview before recording one submit intent. Recover an unknown result by inspecting the original batch.",
    invariant:"A lost reply cannot produce another submission. Scheduled evidence must still match the approved batch.",
    recovery:"Under exclusive ownership, read the original scheduled or in-approval batch. Require explicit reconciliation of an unknown outcome. Expiry before dispatch requires new authorisation.",
    composition:{level:"Workflow",components:[
      plan,part("batch-preview","Item validation","Withhold the entire batch unless every row matches and all are valid."),
      part("batch-pricing","Final amounts","Check the safe deadline before dispatch and the actual terms after approval."),
    ],storage:"Commit the approved payload, original request ID, quote cutoff and one submit intent atomically. Fence the dispatch attempt and bind all replies to the batch and generation.",
    failure:"Reconcile a lost reply without another submit. Retain uncertain requests and any changed terms for review. Rejection, blocking and recall require a separate decision."},
    reference:ref("AwBatchSubmission","Exercises approval, immediate scheduling, changed terms, an expired quote and an ambiguous response. Only the intent proposal is modelled. Dispatch and exclusive reconciliation are external."),
    ...chart("Draft",["Scheduled","Held"],[
      ["Draft","CompleteLivePreview","All items accepted at the dispatch gate","Pending","Record one submit intent."],
      ["Draft","ReviewFailed","Incomplete, changed or expired preview","Held","No submit intent."],
      ["Pending","ReplyLost","Submit outcome unknown","Uncertain","Reconcile the original request."],
      ["Uncertain","LookupPending","No conclusive evidence","Uncertain","Retain the hold without another submission."],
      ["Pending","ApprovalRequired","IN_APPROVAL on this batch","InApproval","Await the original approval."],
      ["Uncertain","ApprovalFound","Reconciler confirms IN_APPROVAL","InApproval","Keep the original identity."],
      ...["Pending","Uncertain","InApproval"].flatMap((s):Edge[]=>[
        [s,"ScheduledBatch","Verified SCHEDULED with unchanged terms","Scheduled","Begin funding and booking checks."],
        [s,"SubmissionStopped","Confirmed refusal, blocked approval or changed terms","Held","Keep the original run under review."],
      ]),
    ],[
      ["Approval required","CompleteLivePreview ApprovalRequired ScheduledBatch","Scheduled","Pass the exact scheduled terms."],
      ["Direct scheduling","CompleteLivePreview ScheduledBatch","Scheduled","One submit intent."],
      ["Expired quote","ReviewFailed","Held","No dispatch."],
      ["Approval recovered","CompleteLivePreview ReplyLost LookupPending ApprovalFound ScheduledBatch","Scheduled","No second submission."],
      ["Scheduled on readback","CompleteLivePreview ReplyLost ScheduledBatch","Scheduled","Recover the original batch."],
      ["Immediate refusal","CompleteLivePreview SubmissionStopped","Held","Keep the failure."],
      ["Recovered rejection","CompleteLivePreview ReplyLost SubmissionStopped","Held","Record the final outcome."],
      ["Price changed","CompleteLivePreview ApprovalRequired SubmissionStopped","Held","Investigate final charges."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-reconciliation",title:"Reconcile funding, booked payouts and both destination amounts",pattern:"Revocable batch clearance",
    summary:"Verify the direct debit and the complete item map. Require both partner payments and preserve a later failure against its own transfer.",
    invariant:"No branch can count one beneficiary twice. A failed item or a reversed deposit blocks clearance for the run.",
    recovery:"Stage out-of-order notifications, resolve them to current snapshots, then process the funded group, booking map and mapped transfers. Never drop an early dispute.",
    composition:{level:"Workflow",components:[
      plan,part("batch-funding","Deposit evidence","Keep the original account and treat a direct debit reversal as a dispute."),
      part("batch-bookings","Item mapping","Keep the booked ID on partial failure. Require a distinct ID for each successful item."),
      part("batch-delivery","Partner evidence","Attach each current status to the correct booked ID, payee and amount. Forward later failures."),
    ],storage:"Use a generation-fenced inbox for provider notifications. Persist the approved group, funding receipts, item links, per-item progress and review notice before acknowledging observations.",
    failure:"The observer emits no payment commands. Preserve successful items and inspect all booked transfers under the review case. Require explicit action for any replacement."},
    reference:ref("AwBatchProof","Tests both item orders, early booking rejection, partial booking, swapped IDs, repeat events, funding reversal at every stage and a USD failure after both items paid."),
    ...chart("AwaitFunding",["Review"],[
      ["AwaitFunding","FundedDeposit","Approved linked deposit funded","Funded","Read both items."],
      ["Funded","BothBooked","Distinct, complete item map","Mapped","Wait for the two transfers."],
      ["Mapped","EuroPaid","EUR partner payment confirmed","EuroOnly","Continue monitoring both."],
      ["Mapped","DollarPaid","USD partner payment confirmed","DollarOnly","Continue monitoring both."],
      ["EuroOnly","DollarPaid","Second payment matches USD terms","Matched","Offer both transfer IDs."],
      ["DollarOnly","EuroPaid","Second payment matches EUR terms","Matched","Offer both transfer IDs."],
      ["Funded","PartialBooking","Only one payout was booked","Review","Protect the booked transfer and investigate the failed row."],
      ...["AwaitFunding","Funded","Mapped","EuroOnly","DollarOnly","Matched"].map((s):Edge=>[s,"Dispute","Funding reversal, changed terms or failed transfer","Review","Hold this run and retain the evidence."]),
    ],[
      ["EUR first","FundedDeposit BothBooked EuroPaid DollarPaid","Matched","Retain €95 and $125 separately."],
      ["USD first","FundedDeposit BothBooked DollarPaid EuroPaid","Matched","Same transfer IDs in either order."],
      ["Partial booking","FundedDeposit PartialBooking","Review","Do not repay the booked row."],
      ["Funding failed","Dispute","Review","No clearance."],
      ["Debit recalled","FundedDeposit Dispute","Review","Preserve original funding."],
      ["Mapping conflict","FundedDeposit BothBooked Dispute","Review","Keep the existing links."],
      ["USD exception","FundedDeposit BothBooked EuroPaid Dispute","Review","Retain the EUR payment."],
      ["EUR exception","FundedDeposit BothBooked DollarPaid Dispute","Review","Retain the USD payment."],
      ["USD failed after payment","FundedDeposit BothBooked EuroPaid DollarPaid Dispute","Review","Withdraw the earlier result."],
    ]),
  },
  {
    ...common,id:"airwallex.batch-payments",title:"Airwallex multi-currency batch payments",pattern:"One source and two payout currencies",
    summary:"Reconcile one £183 Linked Account run with €95 and $125 payouts. Preserve partial bookings and detect a failed transfer after both payments initially matched.",
    invariant:"Only an approved scheduled run and two matching funded payouts produce a revocable match. No receipt can authorise repayment.",
    recovery:"Inspect the booked transfer IDs and the original funding transaction. A late failure takes precedence over any delayed match. Prepare corrections under a new approval only after reconciliation.",
    composition:{level:"System",components:[
      part("batch-submission","Payment authorisation","Require a strict complete preview and a matching scheduled reading. No additional submit after a missing reply."),
      part("batch-reconciliation","Beneficiary reconciliation","Require authenticated funding and two individually matched payments. Propagate the partial mapping and withdraw on any later dispute."),
    ],storage:"Persist the submission journal, linked deposit and payout proof under one approval generation. Commit the internal match or hold notice with the expected revision. Consumers must recheck the hold.",
    failure:"Either workflow can stop the run before or after a match. Keep every upstream receipt for review. The observer does not assert irrevocable delivery or post an accounting correction."},
    reference:ref("AwBatchDesk","Joins both workflow results in either order, rejects reused generations and mismatched payment identities, and keeps earlier evidence on a late USD dispute. No provider requests or ledger writes."),
    ...chart("Waiting",["Review"],[
      ["Waiting","ScheduledTerms","Final terms match the approval","ScheduledOnly","Await funding and delivery."],
      ["Waiting","PayoutPair","Reconciliation arrives before the submission notice","PaymentsOnly","Keep the proof pending."],
      ["ScheduledOnly","PayoutPair","Both transfers match the approved plan","Matched","Publish a revocable match."],
      ["PaymentsOnly","ScheduledTerms","The matching scheduled terms arrive","Matched","Publish a revocable match."],
      ...["Waiting","ScheduledOnly","PaymentsOnly","Matched"].map((s):Edge=>[s,"HoldBatch","Submission or payment review, changed terms or different booking IDs","Review","Issue one exception and block delayed matches."]),
    ],[
      ["Scheduled first","ScheduledTerms PayoutPair","Matched","Only one match."],
      ["Payment evidence first","PayoutPair ScheduledTerms","Matched","Wait for the submission notice."],
      ["Approval held","HoldBatch","Review","Keep delayed payments out."],
      ["Partial booking","ScheduledTerms HoldBatch","Review","Retain any booked ID and never replay the group."],
      ["Changed scheduled terms","PayoutPair HoldBatch","Review","Protect the observed payments."],
      ["Late payout failure","ScheduledTerms PayoutPair HoldBatch","Review","Keep the EUR result and the USD failure for review."],
    ]),
  },
];
