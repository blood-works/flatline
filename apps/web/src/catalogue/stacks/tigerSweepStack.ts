import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_sweep_tests.blood";
const base = {
  industry:"Banking",
  keywords:"TigerBeetle tiger beetle banking treasury liquidity sweep deposit loan repayment balance constraints balancing_debit balancing_credit",
  owner:"The bank owns approval and the transfer journal. TigerBeetle owns the committed balances and immutable transfer.",
  identity:"Bind one transfer ID to the ledger, debit deposit, credit loan, code, approval in user_data_64 and original cap.",
};
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic GBP pence and IDs fit u64. Reject wider inputs before conversion. No live connection.",file,file,symbol+" ");
}
function spec(path:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"TigerBeetle",title:"TigerBeetle reference · "+path.split("/").at(-1),
    url:"https://docs.tigerbeetle.com/reference/"+path+"/",section,rule,boundary};
}
function decide(initial:string, rows:[string,string,string,string,string][]) {
  return chart(initial, rows.map(row=>row[2]),
    rows.map(([event,guard,end,action])=>[initial,event,guard,end,action]),
    rows.map(([event,,end,action,name])=>[name,event,end,action]));
}

export const tigerSweepMachines:Workflow[] = [
  {
    ...base,id:"tigerbeetle.sweep-instruction",title:"Bind a capped loan repayment",pattern:"Sweep mandate",
    summary:"Identify a single ledger transfer from a deposit to a loan. Require a positive maximum in the approval.",
    invariant:"The two accounts must differ. Missing identity or authority stops the proposal.",
    recovery:"Resolve account mapping and approval before preparing any write. Retain the cap separately for reconciliation.",
    source:spec("transfer","id, debit_account_id, credit_account_id, amount, ledger and code",
      "A transfer identifies distinct debit and credit accounts. A balancing amount sets an upper limit.",
      "An explicit positive cap and approval ID are bank policy. Validate account ownership and unused metadata fields at the adapter."),
    reference:ref("SweepInstruction","Checks a self-transfer, zero cap and valid binding."),
    ...decide("Inspect",[
      ["InvalidKey","Missing identifier or identical accounts","BadRoute","Correct the mapping.","Self-transfer"],
      ["NoApproval","Missing approval or zero cap","NoAuthority","Request approval.","No ceiling supplied"],
      ["Approved","Distinct accounts and positive authorised cap","Bound","Preserve the original plan.","Approved five pounds"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.debit-headroom",title:"Measure spendable deposit funds",pattern:"Reserved debit capacity",
    summary:"Subtract posted and pending debits from posted credits. Incoming pending credits cannot fund a sweep.",
    invariant:"A prior reservation takes priority. An impossible snapshot or arithmetic overflow cannot create funds.",
    recovery:"Refresh the bound deposit and ledger. Do not count a pending receipt until it posts.",
    source:spec("account","flags.debits_must_not_exceed_credits and debits_pending",
      "For this account restriction, existing posted and reserved debits plus the proposed debit cannot exceed posted credits.",
      "This profile requires an open credit-normal deposit with that flag. A snapshot cannot reserve funds."),
    reference:ref("SweepDebit","Checks closed accounts, missing debit limits, pending funds, full reservation, switched accounts and overflow."),
    ...decide("Inspect",[
      ["InvalidDeposit","Wrong account, flags, ledger or inconsistent counters","Invalid","Stop the calculation.","Overflowing reservation"],
      ["FullyReserved","Existing debits consume posted credits","Reserved","Leave the deposit untouched.","Prior card hold"],
      ["AvailableFunds","Posted credits exceed existing debits","Available","Report spendable pence.","Three pounds free"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.credit-headroom",title:"Limit collections to uncovered loan principal",pattern:"Pending repayment protection",
    summary:"Deduct pending and posted repayments from posted loan debits. A pending draw does not increase the amount collectible.",
    invariant:"Do not collect against debt already covered by a pending repayment.",
    recovery:"Recheck the loan after a repayment posts or releases. Refer mismatched accounts for review.",
    source:spec("account","flags.credits_must_not_exceed_debits and credits_pending",
      "On this restricted account the proposed credit must fit alongside existing posted and reserved credits within posted debits.",
      "Use a separate debit-normal principal account. Interest, fees and contractual due dates require separate approval logic."),
    reference:ref("SweepCredit","Checks closed accounts, missing credit limits, pending draws, reserved repayments, wrong ledger and arithmetic boundaries."),
    ...decide("Inspect",[
      ["InvalidLoan","Wrong loan, ledger, flags or impossible totals","Invalid","Require fresh evidence.","Ledger mismatch"],
      ["FullyCovered","Credits already cover posted debt","Covered","Skip collection.","Pending payment covers debt"],
      ["PrincipalDue","Some posted loan debits remain uncovered","Outstanding","Return credit capacity.","Two pounds fifty collectible"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.balancing-result",title:"Identify the committed balancing transfer",pattern:"Transfer lookup evidence",
    summary:"Look up the original transfer and validate the complete account pair, ledger, code, approval, flags and timestamp.",
    invariant:"A missing transfer and a recorded transfer for zero are different outcomes.",
    recovery:"Keep a missing result parked for explicit reconciliation. Investigate any conflicting identity before further activity.",
    source:spec("requests/lookup_transfers","lookup_transfers",
      "Lookup returns stored transfers for the IDs found. A requested ID can be absent from the returned records.",
      "The reader checks the returned ID and sets the flags predicate only for a single-phase transfer with exactly both balancing flags. Absence never authorises resubmission."),
    reference:ref("SweepResult","Checks missing records, zero amounts, incompatible transfer modes and zero timestamps."),
    ...decide("Inspect",[
      ["Absent","No record for the requested transfer","Missing","Retain the unresolved intent.","Empty lookup"],
      ["WrongRecord","Key, mode or timestamp invalid","Conflict","Escalate the discrepancy.","Pending transfer supplied"],
      ["BoundRow","All evidence matches","Matched","Return the recorded amount.","Recorded zero"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.sweep-allocation",title:"Split a sweep cap into paid and unused amounts",pattern:"Actual amount allocation",
    summary:"Classify a balancing transfer by its recorded amount. Show how much approval went unused without authorising another debit.",
    invariant:"Paid plus unused equals the original approved cap. A duplicate response alone cannot establish that cap.",
    recovery:"Quarantine amounts above the cap. Require a fresh business decision for any later collection.",
    source:spec("transfer","flags.balancing_debit and flags.balancing_credit",
      "Both flags can apply together. TigerBeetle stores the amount actually moved. A different retry maximum can still yield exists when it covers that amount.",
      "The bank retains the original approval independently. This example excludes legacy clients before 0.16.0 and pending transfers."),
    reference:ref("SweepAllocation","Checks zero, partial, full and excessive amounts including a maximum-width cap."),
    ...decide("Compare",[
      ["OverLimit","Invalid ceiling or actual above it","Excess","Hold for review.","Cap exceeded"],
      ["ZeroMoved","Actual is zero","Zero","Close with the whole cap unused.","Funds vanished"],
      ["PartMoved","Positive actual below cap","Partial","Record both portions.","Partial collection"],
      ["AllMoved","Actual equals positive cap","Full","Record no unused authority.","Full collection"],
    ]),
  },
];

function part(name:string, role:string, contract:string) {
  return {id:"tigerbeetle."+name,role,contract};
}
const mandate = part("sweep-instruction","Approval","Bind the exact account pair and authorised maximum before calculating or reconciling.");
export const tigerSweepStack:Workflow[] = [
  {
    ...base,id:"tigerbeetle.sweep-preflight",title:"Forecast a deposit-to-loan sweep",pattern:"Dual balance preflight",
    summary:"Take the minimum of the approved cap, available deposit and uncovered principal. Keep this estimate separate from the transfer maximum.",
    invariant:"A positive estimate requires both valid account views. Either balance can change before execution.",
    recovery:"Skip empty or fully covered positions. Resolve invalid snapshots before approving a new run.",
    composition:{level:"Workflow",components:[mandate,
      part("debit-headroom","Source","Measure spendable posted funds after holds."),
      part("credit-headroom","Destination","Measure principal remaining after pending credits."),
    ],storage:"Persist both snapshots, their read times, the forecast and original approval under one transfer ID.",
    failure:"Supply explicit account status and constraint flags from verified reads. Stop on missing evidence. Require both balancing flags when executing the approved maximum."},
    reference:ref("SweepPreflight","Exercises each of the three limiting amounts and both skip reasons."),
    ...decide("Requested",[
      ["InvalidInput","Invalid plan or account view","Review","Stop the run.","Closed loan"],
      ["DepositExhausted","Valid inputs with no spendable funds","NoFunds","Skip the debit.","Funds reserved"],
      ["LoanCovered","Deposit available but no uncovered debt","NoDebt","Skip repayment.","Another repayment pending"],
      ["ForecastReady","Both sides have capacity","Proposed","Retain forecast and cap independently.","Loan limits forecast"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.sweep-readback",title:"Reconcile a balancing transfer against its original cap",pattern:"Approval and ledger comparison",
    summary:"Compare the local submission envelope to the approval before attributing a lookup result. Reject a changed cap even if the stored amount fits.",
    invariant:"Only an exact local envelope and a matching ledger record within the original cap produce an allocation.",
    recovery:"Escalate any discrepancy. If the row is missing, collect further evidence without resending the transfer.",
    composition:{level:"Workflow",components:[mandate,
      part("balancing-result","Record","Locate the single-phase transfer using its immutable ID."),
      part("sweep-allocation","Amounts","Split the original cap by the actual recorded amount."),
    ],storage:"Keep the original mandate and observed submission envelope separately from the raw ledger response and its timestamp.",
    failure:"An exists response can mask a changed maximum. Never reconstruct the approval from the stored transfer."},
    reference:ref("SweepReadback","Tests changed maxima, foreign approval, no row, oversized actual and exact allocation."),
    ...decide("Reconciling",[
      ["NoRow","Identical mandate but no record","Unresolved","Keep the effect parked.","Delayed evidence"],
      ["Drift","Changed envelope, wrong row or excessive amount","Disputed","Escalate the transfer.","Higher retry cap"],
      ["VerifiedRow","Bound row within approved limit","Verified","Return the paid and unused amounts.","Partial readback"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.liquidity-sweep",title:"TigerBeetle deposit-to-loan liquidity sweep",pattern:"Capped treasury collection",
    summary:"Apply available deposit funds to uncovered loan principal. Let the ledger constrain both accounts at execution and publish only the amount that moved.",
    invariant:"A £2.50 forecast under a £5 cap can settle for £0 or £4 as liquidity changes. Only the original recorded transfer closes the sweep.",
    recovery:"Use explicit reconciliation for an uncertain dispatch. Never reissue a parked proposal or automatically sweep an unused portion.",
    composition:{level:"System",components:[
      part("sweep-preflight","Treasury","Prepare one single-phase transfer for the approved cap with balancing_debit and balancing_credit set."),
      part("sweep-readback","Accounting","After submission or explicit reconciliation, verify the recorded amount against the original mandate."),
    ],storage:"Atomically persist the snapshot and uniquely keyed intent before dispatch. Fence attempts and commit one allocation notice per transfer alongside closure.",
    failure:"A separate adapter owns dispatch, definitive refusals and reconcile_intent. Keep UnknownOutcome parked until explicit proof. This example models local decisions only."},
    reference:ref("LiquiditySweep","Composes both workflows for larger, smaller and zero results, delayed evidence, conflicts and duplicate delivery."),
    ...chart("Assess",["Skipped","Review","Closed"],[
      ["Assess","Invalid","Plan or snapshot failed","Review","Resolve the mapping."],
      ["Assess","ZeroCapacity","Either side has no room","Skipped","Do not prepare a write."],
      ["Assess","Prepare","Both sides have capacity","AwaitProof","Preserve the approved maximum."],
      ...["AwaitProof","Parked"].flatMap((s):Edge[]=>[
        [s,"Absent","No authoritative row","Parked","Wait without dispatch."],
        [s,"Conflict","Evidence disagrees with approval","Review","Investigate the transfer."],
        [s,"Exact","Transfer and original approval verified","Closed","Publish the actual allocation once."],
      ]),
    ],[
      ["Invalid deposit","Invalid","Review","Check account flags."],
      ["Insufficient funds","ZeroCapacity","Skipped","Issue no intent."],
      ["Liquidity increased","Prepare Exact","Closed","Accept four pounds within the five pound cap."],
      ["Wrong transfer","Prepare Conflict","Review","Hold publication."],
      ["Still missing","Prepare Absent Absent","Parked","Keep the same intent."],
      ["Later discrepancy","Prepare Absent Conflict","Review","Escalate the mismatch."],
      ["Late zero","Prepare Absent Exact","Closed","Record zero and close without a second sweep."],
    ]),
  },
];
