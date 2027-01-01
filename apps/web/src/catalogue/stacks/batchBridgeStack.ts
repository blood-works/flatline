import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Scenario, Workflow } from "../types.ts";

const common = {
  industry:"Banking",
  keywords:"TrueLayer bank reconciliation Xero Airwallex multi currency batch payments debit processing fees",
  owner:"Treasury approves the allocation. Independent bank and Xero readers supply observations. A finance reviewer owns disputed matches.",
  identity:"Bind tenant, approval and generation to a linked account, bank account, assigned posted line, Xero organisation, bank ledger and fee transaction.",
};
function bank(section:string,rule:string,boundary:string):Authority {
  return {publisher:"TrueLayer",title:"Data API · Get your user's account and card data",
    url:"https://docs.truelayer.com/docs/account-and-card-data",section,rule,boundary};
}
function ref(symbol:string, scope:string) {
  const file = symbol === "BatchBridge" ? "apps/demo/tests/domains/batch_bridge_tests.blood" : "apps/demo/tests/domains/batch_debit_tests.blood";
  return example(symbol,scope+" Uses synthetic records. The adapter verifies attribution, currency scales and source freshness before producing typed observations.",file,file,symbol+" ");
}

export const batchBridgeMachines:Workflow[] = [
  {
    ...common,id:"banking.funding-identity",title:"Bind a batch debit to a stable bank transaction",pattern:"Posted identity selection",
    summary:"Wait for a posted payment-account transaction with the previously assigned stable identifier. Avoid using a request-specific ID across reads.",
    invariant:"A pending row or a posted row without stable identity cannot prove the withdrawal.",
    recovery:"Require manual attribution if no stable ID is available. Reject a row from a different account or line assignment.",
    source:bank("/accounts/{account_id}/transactions · transaction_id, normalised_provider_transaction_id and timestamp",
      "A request transaction ID can change between reads. The optional normalised provider transaction ID is stable.",
      "Use an independently verified assignment to the run. The API cannot identify the Xero batch for the application."),
    reference:ref("FundingMap","Checks posted and pending reads, a missing normalised ID, changed account and wrong line."),
    ...chart("Checking",["Manual","Assigned"],[
      ...["Checking","Pending"].flatMap((s):Edge[]=>[
        [s,"PendingDebit","No posted transaction yet","Pending","Wait for the posted account feed."],
        [s,"NoStableID","Posted line lacks a stable provider identifier","Manual","Request human attribution."],
        [s,"AssignedDebit","Posted ID matches the assigned bank line","Assigned","Retain the bank and run binding."],
      ]),
    ],[
      ["Posted directly","AssignedDebit","Assigned","Pass the verified identity."],
      ["Pending then posted","PendingDebit PendingDebit AssignedDebit","Assigned","Wait through pending reads."],
      ["Missing ID","NoStableID","Manual","No match by amount."],
      ["Missing on posting","PendingDebit NoStableID","Manual","Do not reuse a request ID."],
    ]),
  },
  {
    ...common,id:"banking.funding-value",title:"Compare the signed funding withdrawal in pounds",pattern:"Account debit polarity",
    summary:"Verify a current-account debit in the funding currency including the provider fees. Reject a credit for the same amount.",
    invariant:"Only a negative GBP debit of the approved magnitude can explain this funding run.",
    recovery:"Review an inconsistent sign, different currency, unsupported precision or changed magnitude. Never change the comparison to an unsigned absolute amount.",
    source:bank("Payment account transactions · amount, currency and transaction_type",
      "A payment account debit removes funds. Account and card transactions have different sign conventions.",
      "This profile accepts current-account debits only. The adapter parses exact pence and excludes card and pending data."),
    reference:ref("DebitValue","Checks debit sign, type, the minimum signed integer, currency and fee-inclusive magnitude."),
    ...chart("Inspect",["WrongUnit","WrongDirection","Changed","Booked"],[
      ["Inspect","NonSterling","Currency is not GBP","WrongUnit","Reject the account currency."],
      ["Inspect","NotOutflow","Debit type and negative sign do not agree","WrongDirection","Check the direction."],
      ["Inspect","DifferentWithdrawal","The debit differs from the approved total","Changed","Investigate the difference."],
      ["Inspect","FullWithdrawal","The debit matches the fee-inclusive amount","Booked","Pass the posted debit."],
    ],[
      ["GBP debit","FullWithdrawal","Booked","Compare −£183 with £183 due."],
      ["Same number in euros","NonSterling","WrongUnit","No automatic conversion."],
      ["Incoming return","NotOutflow","WrongDirection","Keep returns separate."],
      ["Principal only","DifferentWithdrawal","Changed","£180 cannot explain a £183 withdrawal."],
    ]),
  },
  {
    ...common,id:"xero.batch-fee",title:"Read a separately booked Xero payout fee",pattern:"Fee expense attribution",
    summary:"Check the approved SPEND record for bank charges independently of invoice allocations and read its reconciliation flag.",
    invariant:"A fee on another bank, a deleted expense or a different amount cannot complete the payment run.",
    recovery:"Inspect the actual expense and supporting fee evidence. Never create a second expense or force the reconciliation flag.",
    source:{publisher:"Xero",title:"Accounting API · Bank Transactions",url:"https://developer.xero.com/documentation/api/accounting/banktransactions",
      section:"GET BankTransactions · Type, Status, BankAccount, Total, CurrencyCode and IsReconciled",
      rule:"BankTransactions includes spend-money records and their reconciliation marker. Payments on invoices are a separate resource.",
      boundary:"A separately coded GBP SPEND transaction for the total fees is a local accounting assumption. The fee account and tax treatment require approval."},
    reference:ref("FeePosting","Tests the organisation, expense ID, withdrawal, an unsupported transaction and reconciliation loss."),
    ...chart("Inspect",["Unsupported","Withdrawn"],[
      ["Inspect","WrongExpense","Type, amount, bank or status disagrees","Unsupported","Refer the expense."],
      ["Inspect","OpenExpense","Valid unreconciled fee","AwaitingMatch","Wait for a Xero match."],
      ...["Inspect","AwaitingMatch"].map((s):Edge=>[s,"ConfirmedExpense","Exact expense is reconciled","Confirmed","Return the current marker."]),
      ...["AwaitingMatch","Confirmed"].map((s):Edge=>[s,"FeeWithdrawn","Fee changed, disappeared or lost its match","Withdrawn","Withdraw the fee proof."]),
    ],[
      ["Fee already matched","ConfirmedExpense","Confirmed","Keep the matched SPEND record."],
      ["Fee matched later","OpenExpense ConfirmedExpense","Confirmed","Wait for the readback."],
      ["Wrong transaction","WrongExpense","Unsupported","Do not use a receipt as a fee."],
      ["Deleted before match","OpenExpense FeeWithdrawn","Withdrawn","Stop the run."],
      ["Fee unreconciled","ConfirmedExpense FeeWithdrawn","Withdrawn","Withdraw the prior evidence."],
    ]),
  },
];

const observations = ["PartnerPaid","BookBatch","DebitAndFee"];
const conditions = ["Funded, both transfers bound and partner-paid","Verified PAYBATCH and exact invoice allocations","Posted withdrawal with the approved fee record"];
const phases = ["Waiting","Payouts","Books","PayoutsBooks","Bank","PayoutsBank","BooksBank","Candidate"];
const edges:Edge[] = [];
const scenarios:Scenario[] = [];
for (let mask=0;mask<8;mask++) {
  for (const [i,event] of observations.entries()) {
    if (mask & (1<<i)) continue;
    const next = mask | (1<<i);
    edges.push([phases[mask],event,conditions[i],phases[next],next===7
      ? "Propose one match for review in Xero." : "Wait for the remaining records."]);
  }
  const seen = observations.filter((_,i)=>mask & (1<<i));
  edges.push([phases[mask],"Exception","Payout, batch or bank evidence withdrawn","Review","Freeze this run and preserve the original evidence."]);
  scenarios.push({name:"Dispute while "+phases[mask],events:[...seen,"Exception"],end:"Review",expect:"Keep one exception without any replacement payment."});
}
edges.push(["Candidate","BothReconciled","The current batch and fee markers are both true at the expected revisions","Confirmed","Record Xero’s observed matches for the assigned run."],
  ["Confirmed","Exception","Late transfer failure, deleted batch or disputed debit","Review","Invalidate the old confirmation for consumers."]);
for (const first of observations) for (const second of observations) {
  if (first===second) continue;
  const third = observations.find(e=>e!==first && e!==second)!;
  scenarios.push({name:first+" then "+second,events:[first,second,third,"BothReconciled"],end:"Confirmed",
    expect:"Emit one candidate and one confirmation. Never submit a bank reconciliation command."});
}
scenarios.push({name:"Awaiting Xero",events:[...observations],end:"Candidate",expect:"Equal amounts alone do not confirm a match."},
  {name:"Late payout return",events:["DebitAndFee","BookBatch","PartnerPaid","BothReconciled","Exception"],end:"Review",
    expect:"The earlier confirmation no longer authorises publication, including after restart."});

export const batchBridgeStack:Workflow[] = [
  {
    ...common,id:"banking.batch-debit",title:"Verify the bank funding line and separate expense",pattern:"Independent bank and expense revisions",
    summary:"Compare one assigned GBP direct debit with the exact funding amount. Follow the separate Xero fee and keep bank and expense revisions independent.",
    invariant:"A newer fee observation cannot hide a later bank dispute with a lower sequence number in its own stream.",
    recovery:"Hold the first contradictory or withdrawn record. Stage early expense evidence until the assigned debit is verified. Reload both sources before any manual resolution.",
    composition:{level:"Workflow",components:[
      {id:"banking.funding-identity",role:"Transaction identity",contract:"Require the approved line on the selected account and the stable provider ID."},
      {id:"banking.funding-value",role:"Gross funding",contract:"Check the negative GBP debit including fees once, with checked arithmetic."},
      {id:"xero.batch-fee",role:"Fee readback",contract:"Read the separate approved spend record. Return its current match state and flag any withdrawal."},
    ],storage:"Keep independent source versions and increment a separate local journal revision when either advances. Uniquely assign each statement line and expense.",
    failure:"Quarantine a missing ID, changed amount, removed expense or bank dispute. Do not clear with a net debit or issue an adjusting entry."},
    reference:ref("DebitJournal","Exercises a bank dispute at version 2 after fee version 3, and a deleted fee after bank version 50."),
    ...chart("Locating",["Investigate"],[
      ["Locating","PostedWithdrawal","Assigned account debit includes all fees","Posted","Wait for the expense."],
      ["Posted","OpenFeeRead","Exact fee without a match","OpenFee","Publish a provisional observation."],
      ...["Posted","OpenFee"].map((s):Edge=>[s,"AgreedFee","The matching expense is reconciled","Agreed","Pass the current fee flag."]),
      ...["Locating","Posted","OpenFee","Agreed"].map((s):Edge=>[s,"DebitDispute","Bank dispute or invalid evidence","Investigate","Notify the parent of the hold."]),
    ],[
      ["Fee follows bank","PostedWithdrawal OpenFeeRead AgreedFee","Agreed","Keep both source versions."],
      ["Already matched fee","PostedWithdrawal AgreedFee","Agreed","Record the full debit once."],
      ["Early dispute","DebitDispute","Investigate","Suppress subsequent matching."],
      ["Wrong amount","PostedWithdrawal DebitDispute","Investigate","Keep the original debit."],
      ["Fee deleted","PostedWithdrawal OpenFeeRead DebitDispute","Investigate","Require review."],
      ["Late bank reversal","PostedWithdrawal AgreedFee DebitDispute","Investigate","Withdraw the earlier observation."],
    ]),
  },
  {
    ...common,id:"finance.batch-reconciliation",title:"Airwallex and Xero multi-currency bank reconciliation",pattern:"Payouts, bank debit and books",
    summary:"Trace a £183 withdrawal to €95 and US$125 payouts. Check the £180 Xero batch and separate £3 fee, then wait for reconciliation inside Xero.",
    identity:common.identity+" Pin each transfer, beneficiary, invoice and PaymentID to an independently approved cross-provider mapping.",
    invariant:"The two GBP bank allocations plus fees equal the debit. Each destination amount matches its bill. Only current Xero batch and fee markers allow confirmation.",
    recovery:"Hold the run after a failed payout, deleted batch, fee change or disputed debit. Keep the historical match and verify the current hold before consuming a delayed notice.",
    source:{publisher:"Xero",title:"Accounting API · Bank Statements",url:"https://developer.xero.com/documentation/api/accounting/bankstatements",
      section:"Reconcile via the API",rule:"Reconcile statement lines inside Xero. The Accounting API does not expose unreconciled bank statement lines for this purpose.",
      boundary:"The local service reads separate bank evidence. Xero flags alone cannot identify the bank line. One aggregated debit and its attribution to the batch and fee are independently verified inputs."},
    composition:{level:"System",components:[
      {id:"airwallex.batch-reconciliation",role:"Transfer evidence",contract:"After submission, require funding and two booked and partner-paid transfers. Pass through later failures or reversals."},
      {id:"xero.batch-readback",role:"Payment register",contract:"Read an existing foreign PAYBATCH. Match each bill, both PaymentIDs, £80 and £100 bank allocations and the read-only reconciliation marker."},
      {id:"banking.batch-debit",role:"Bank and fee",contract:"Verify the assigned £183 debit through TrueLayer and the £3 Xero fee expense. Preserve the independent source versions."},
    ],storage:"Commit the immutable allocation, source revisions, local candidate, current flags, dispute and outbox notice together. Keep raw statements and source snapshots separately. Enforce single active use of each assigned resource.",
    failure:"A candidate is a local notice. Bank reconciliation stays inside Xero. A confirmation requires both current readbacks and cannot override a hold. Never infer irreversible beneficiary credit."},
    reference:ref("BatchBridge","Exercises all six receipt orders, both read-only flags and three kinds of withdrawal. One assigned GBP statement line, payer fees and a reviewed two-bill allocation are explicit assumptions."),
    initial:"Waiting",terminals:["Review"],edges,scenarios,
  },
];
