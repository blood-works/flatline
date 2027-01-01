import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_correction_tests.blood";
const base = {
  industry:"Banking",
  keywords:"TigerBeetle tiger beetle correcting transfers general ledger double entry accounting fee refund rebate adjustment reversal reconciliation",
  owner:"The bank controller approves the revised fee. The journal service owns one correction at a time per original charge.",
  identity:"Bind tenant, cluster, payment, original fee ID, stamp, deposit, income account, currency, approval revision, prior adjustments and new ID.",
};
function ref(symbol:string, scope:string) {
  return example(symbol, scope+" Synthetic US cents and bounded local keys represent complete provider values. Cluster slot 8 can identify test cluster 0. Verify full IDs and unused fields before projection.",file,file,symbol+" ");
}
function spec(path:string, title:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"TigerBeetle",title,url:"https://docs.tigerbeetle.com/"+path+"/",section,rule,boundary};
}
function correction(rule:string,boundary:string) {
  return spec("coding/recipes/correcting-transfers","Correcting Transfers","Always Add More Transfers",rule,boundary);
}
function part(name:string,role:string,contract:string) {
  return {id:"tigerbeetle."+name,role,contract};
}
function decide(initial:string,rows:[string,string,string,string,string][]) {
  return chart(initial,rows.map(r=>r[2]),
    rows.map(([event,guard,to,action])=>[initial,event,guard,to,action]),
    rows.map(([event,,to,action,name])=>[name,event,to,action]));
}
const basis = part("fee-basis","Original charge","Require the exact booked fee and retain the account mapping, amount and timestamp.");
const history = part("fee-history","Adjustment history","Include every correction for this fee in timestamp order. Reject repeated IDs and credits exceeding the charge.");

export const tigerCorrectionMachines:Workflow[] = [
  {
    ...base,id:"tigerbeetle.fee-basis",title:"Identify the original bank fee",pattern:"Immutable charge selection",
    summary:"A wire and its fee share a payment reference. Select the fee by its own transfer ID, code, accounts and original timestamp.",
    invariant:"Only the original charge from the customer deposit to fee income can enter this correction.",
    recovery:"Obtain the original journal on a missing result. Investigate a different transfer without changing it.",
    source:spec("reference/transfer","Transfer","Updates, deletion and guarantees",
      "A stored transfer is immutable and an ID can identify at most one transfer. Corrections require additional entries.",
      "The controller binds the exact transfer ID, timestamp and charge code 2. A shared payment ID cannot identify the fee by itself."),
    reference:ref("RebateBasis","Exercises a missing charge, a principal code and the approved charge."),
    ...decide("Inspect",[
      ["NoOriginal","Original transfer absent","Missing","Wait for authoritative history.","No fee found"],
      ["DifferentCharge","Fee identity or account direction differs","Foreign","Stop the correction.","Principal code"],
      ["ExactCharge","All fields match the approved charge","Posted","Preserve the original entry.","Verified fee"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.fee-history",title:"Compute the fee still available to credit",pattern:"Cumulative correction limit",
    summary:"Deduct valid prior credits from the original charge. Verify strict timestamp order, distinct IDs, reverse direction and the link to this fee.",
    invariant:"A repeated or misdirected adjustment cannot lower the remaining charge. The result never goes below zero.",
    recovery:"Reload the complete serialised history when order or references fail. Escalate an excess credit.",
    source:correction("A correction adds to the history. A common business reference and correction codes can associate related entries.",
      "A complete ordered read, a dedicated original ID in user_data_64 and a cumulative refund limit are local controls."),
    reference:ref("RebateHistory","Tests full reversal, duplicate IDs, timestamp inversion, foreign references and an oversized credit."),
    ...decide("Scan",[
      ["BrokenChain","A correction is repeated, out of order or unrelated","Broken","Investigate the history.","Repeated adjustment"],
      ["ExcessRefund","Next credit exceeds the remainder","Overdrawn","Avoid subtracting the excess.","Too much returned"],
      ["HistoryComplete","Every credit has a verified link and fits","Remaining","Pass the residual charge.","Fully rebated"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.fee-delta",title:"Calculate a fee reduction after previous credits",pattern:"Target fee adjustment",
    summary:"Use the authorised final fee as a target. A second reduction from $1.25 to $1.00 requires only another $0.25 credit.",
    invariant:"Emit only a strictly positive credit equal to the remaining charge less the new target.",
    recovery:"Treat an already satisfied target as complete. Route a proposed increase to separate debit approval.",
    source:correction("Additional transfers can adjust the effect of an earlier entry without replacing the original.",
      "A target fee and a refund-only policy belong to this bank. The example cannot authorise new charges."),
    reference:ref("RebateDelta","Checks equal, higher and lower targets and the largest supported local amount."),
    ...decide("Assess",[
      ["Increase","Target higher than remaining charge","Surcharge","Require separate debit approval.","New charge requested"],
      ["AtTarget","No change in fee","Unchanged","Do not issue a transfer.","Already credited"],
      ["Reduce","Target below remaining charge","Credit","Issue just the difference.","Second reduction"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.correction-row",title:"Verify the correcting transfer by its new ID",pattern:"Exact credit readback",
    summary:"Compare the new row to the saved credit, including the original transfer reference. Require a later server timestamp.",
    invariant:"A posting to another deposit or against another fee cannot establish this credit.",
    recovery:"Park an absent row. Quarantine a changed amount, account, code, reference or timestamp.",
    source:spec("reference/requests/lookup_transfers","lookup_transfers","Event and result",
      "A requested ID yields the stored transfer when present. An absent ID has no corresponding row.",
      "Only a complete matching row later than the original is usable. The adapter supplies the selected ID within the approved cluster."),
    reference:ref("RebateLookup","Checks an empty lookup, a different original, identical timestamps and substituted debit account."),
    ...decide("Inspect",[
      ["MissingCredit","No adjustment row","Absent","Keep the claim unresolved.","Lost reply"],
      ["WrongCredit","A different immutable field or stale timestamp","Conflict","Keep the original evidence.","Wrong fee reference"],
      ["FoundCredit","Exact later posting","Exact","Pass the stored correction.","Credit proved"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.correction-counters",title:"Prove a fee credit leaves principal untouched",pattern:"Isolated counter deltas",
    summary:"Match the increase in income debits with the customer deposit credit. Compare both cash counters to exclude any principal movement.",
    invariant:"Only the approved two counters can advance, each by the exact rebate. Neither cash counter may change.",
    recovery:"Hold publication while counters lag. Isolate unrelated postings before retrying a read and escalate any unexplained movement.",
    source:spec("coding/financial-accounting","Financial Accounting","Account types and debit and credit conventions",
      "Debiting income reduces it. Crediting a customer deposit increases the bank’s liability.",
      "These deltas require isolated posted activity or independently attributed history. Whole-account snapshots in a busy ledger are insufficient."),
    reference:ref("RebateCounters","Rejects a cash change, regression or missing income debit alongside valid and stale reads."),
    ...decide("Verify",[
      ["NoMovement","Before and after are identical","Stale","Wait for evidence.","Delayed balances"],
      ["UnexpectedTurnover","Delta or unaffected counter disagrees","Diverged","Stop publication.","Cash moved"],
      ["CreditBalanced","Exact offsetting fee and deposit movements","Balanced","Confirm the isolated delta.","Principal unchanged"],
    ]),
  },
];

export const tigerCorrectionStack:Workflow[] = [
  {
    ...base,id:"tigerbeetle.correction-draft",title:"Prepare a fee correction from journal history",pattern:"Serialised refund approval",
    summary:"Verify the original fee, replay prior corrections, then issue a credit only for the difference from the authorised final charge.",
    invariant:"A changed revision, changed history or reused adjustment ID cannot produce a second instruction.",
    recovery:"Read the winning journal revision after a race. Reapprove any change to the target or original fee.",
    composition:{level:"Workflow",components:[
      basis,history,part("fee-delta","Approved reduction","Compare the remaining charge with the authorised target. Emit only a positive refund."),
    ],storage:"Atomically reserve the adjustment ID against the original charge revision and immutable history. Store the target and both original account counters with the intent.",
    failure:"Serialise concurrent corrections externally. Recheck the revision at commit. A stale draft has no authority to post."},
    reference:ref("RebateDraft","Exercises changed histories, a stale revision, a reused ID, a satisfied target and a second reduction."),
    ...decide("Open",[
      ["Unsafe","No verified original, history conflict or surcharge","Review","Refer to the controller.","New debit requested"],
      ["NoDelta","Verified residual equals target","Satisfied","Leave the journal untouched.","Prior credit sufficient"],
      ["ApprovedDelta","A positive reduction is due on this revision","Ready","Prepare one reversing transfer.","Partial rebate"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.correction-audit",title:"Reconcile the revised fee against the ledger",pattern:"Correction trace and balance proof",
    summary:"Keep the original and every previous credit. Check the appended transfer, net fee and changes in the deposit, income and cash accounts.",
    invariant:"Only the expected history plus exactly one new credit and balanced counter deltas can pass.",
    recovery:"Wait on missing evidence without resubmission. Escalate a modified prefix, over-credit, unrelated row or unexpected movement.",
    composition:{level:"Workflow",components:[
      basis,history,part("correction-row","Append check","Require a later credit linked to the original charge with the saved ID and exact fields."),
      part("correction-counters","Double entry","Prove the deposit credit and income debit without any cash movement."),
    ],storage:"Store the authorised instruction and full original history with an isolated opening snapshot. Keep the latest verified receipt while balance evidence catches up.",
    failure:"A stale read is inconclusive. Preserve conflicting observations and require review before any further correction."},
    reference:ref("RebateAudit","Checks changed prior rows, the wrong cluster, conflicting final fee, delayed counters and repeated credits."),
    ...chart("Read",["Verified","Review"],[
      ["Read","Lag","Receipt or counter evidence incomplete","Waiting","Keep the approval parked."],
      ["Read","Conflict","History, fee or counter conflict","Review","Investigate the discrepancy."],
      ["Read","Proven","Exact history and balanced deltas","Verified","Retain the receipt."],
      ["Waiting","Lag","Evidence still incomplete","Waiting","Keep the same adjustment ID."],
      ["Waiting","Conflict","New read contradicts the approval","Review","Preserve both snapshots."],
      ["Waiting","Proven","Complete evidence on later read","Verified","Release the receipt."],
    ],[
      ["Immediate match","Proven","Verified","One new credit."],
      ["Excess adjustment","Conflict","Review","Stop on a changed history."],
      ["Waiting for counters","Lag Lag","Waiting","Do not dispatch."],
      ["Changed original","Lag Conflict","Review","Hold the credit."],
      ["Complete later","Lag Proven","Verified","Use the original ID."],
    ]),
  },
  {
    ...base,id:"tigerbeetle.fee-correction",title:"TigerBeetle bank fee correction",pattern:"Append-only fee adjustment",
    summary:"Reduce a settled wire fee from $2.00 to $1.25. Credit the customer $0.75, preserve the original fee and leave the $100 principal untouched.",
    invariant:"Only one credit may leave the approved revision. No branch can change a settled wire or replace an existing entry.",
    recovery:"Keep a lost receipt parked. Restore the exact instruction and any earlier proof. Require explicit reconciliation before publishing the correction.",
    composition:{level:"System",components:[
      part("correction-draft","Controller","Create one proposal against the approved version or stop without writing."),
      part("correction-audit","Ledger reader","Prove the corrected net fee and unaffected principal using the original transfer and its complete adjustment history."),
    ],storage:"Hold the per-fee revision through reservation. Commit the intent before dispatch. Keep the old charge, original account counters, correction ID and verified row through restart.",
    failure:"An uncertain credit remains parked. A disputed principal or wire return belongs to a separate investigation. Never retry by choosing a fresh transfer ID."},
    reference:ref("RebateDesk","Restores an uncertain adjustment from JSON and rejects an altered timestamp or evidence from another tenant. Production adapters must enforce uniqueness and invoke reconcile_intent."),
    ...chart("Open",["NoChange","Review","Closed"],[
      ["Open","AlreadyAdjusted","The current fee equals the target","NoChange","Emit nothing."],
      ["Open","Unsafe","The fee cannot be reduced under this approval","Review","Escalate to the controller."],
      ["Open","CreditDue","Positive amount on a current approval","Submitted","Journal the credit once."],
      ["Submitted","Proved","Receipt and both counter deltas agree","Closed","Retain the receipt."],
      ["Submitted","Disputed","Contradictory ledger evidence","Review","Stop publication."],
      ["Submitted","Unclear","Credit evidence incomplete","Parked","Keep the original intent."],
      ["Parked","Incomplete","Authorised read is still inconclusive","Parked","Do not dispatch."],
      ["Parked","Conflict","Saved receipt, history or counters disagree","Review","Investigate the change."],
      ["Parked","Reconciled","Explicit reconciliation matches the credit","Closed","Publish the corrected fee."],
    ],[
      ["No credit needed","AlreadyAdjusted","NoChange","No new transfer."],
      ["Fee increase","Unsafe","Review","The refund route cannot collect money."],
      ["Immediate adjustment","CreditDue Proved","Closed","Return 75 cents."],
      ["Principal changed","CreditDue Disputed","Review","Keep cash movements separate."],
      ["Read still empty","CreditDue Unclear Incomplete","Parked","Do not retry."],
      ["Different receipt","CreditDue Unclear Conflict","Review","Preserve earlier proof."],
      ["Recovered adjustment","CreditDue Unclear Reconciled","Closed","Recognise the original credit once."],
    ]),
  },
];
