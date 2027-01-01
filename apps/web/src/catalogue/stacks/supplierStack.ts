import { chart, example } from "../protocols.ts";
import type { Edge, Scenario, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/supplier_tests.blood";
const ref = (symbol:string, scope:string) => example(symbol,scope,file,file,symbol+" ");
const payout = {
  industry:"FX settlement",
  identity:"Pin Airwallex account, environment, beneficiary, transfer ID, funding method, source and payout currency, amount, fee basis and approved request digest.",
  owner:"The payout observer reads the original transfer. Only the authorised treasury service may act on it.",
};
const source = (section:string, rule:string) => ({
  publisher:"Airwallex",title:"Transfer statuses",
  url:"https://www.airwallex.com/docs/global-treasury/process-payouts/create-a-transfer/transfer-statuses",
  section, rule, boundary:"Observe an existing transfer after approval. Verify the current resource after a webhook and retain trusted evidence in order. Local holds require review.",
});

export const supplierMachines: Workflow[] = [
  {
    ...payout,id:"fx.payout-terms",title:"Verify a supplier transfer after fees",pattern:"Net beneficiary amount",
    summary:"Compare the retrieved beneficiary and both EUR cash amounts to the approved supplier mandate. Hold fee differences and unexpected currency conversions.",
    keywords:"amount_beneficiary_receives amount_payer_pays transfer_currency source_currency fee_paid_by supplier payout bank beneficiary",
    source:{publisher:"Airwallex",title:"Retrieve a transfer",url:"https://www.airwallex.com/docs/api/payouts/transfers/retrieve",
      section:"Transfer response · source_currency, transfer_currency, amount_payer_pays and amount_beneficiary_receives",
      rule:"The payer and beneficiary amounts can differ with the fee arrangement. Each amount belongs to its own currency.",
      boundary:"This example requires a separately converted EUR balance, a registered beneficiary and identical payer and recipient amounts. Reconcile fees separately."},
    invariant:"A matching transfer ID and nominal amount cannot conceal a different payee or a short payment.",
    recovery:"Read the actual transfer and fee treatment. Preserve differences for review without automatically making up a shortfall.",
    reference:ref("PayoutTerms","Checks independent amounts as exact EUR cents, both currencies and the beneficiary token. Re-evaluate on a changed provider revision."),
    ...chart("Inspect",["Verified","Mismatch"],[
      ["Inspect","ExactPayout","Matching payee and two exact EUR amounts","Verified","Pass the retrieved record for status checks."],
      ["Inspect","WrongBeneficiary","The payee differs from the mandate","Mismatch","Hold the transfer for investigation."],
      ["Inspect","PayoutCurrencyDiffers","Payee agrees but either currency differs","Mismatch","Inspect the additional conversion."],
      ["Inspect","FeeDifference","Payee and currencies agree but the debit or net credit differs","Mismatch","Reconcile the fee and received amount."],
    ],[
      ["Approved payout","ExactPayout","Verified","Confirm terms only."],
      ["Unrelated recipient","WrongBeneficiary","Mismatch","Keep the mismatch visible."],
      ["Second conversion","PayoutCurrencyDiffers","Mismatch","Do not compare nominal amounts."],
      ["Deducted fee","FeeDifference","Mismatch","Block automatic matching."],
    ]),
  },
  {
    ...payout,id:"fx.payout-funding",title:"Airwallex payout funding and recall",pattern:"Funding withdrawal",
    summary:"Read funding separately from delivery. A linked account recall can withdraw earlier evidence.",
    keywords:"funding funded direct debit reversal REVERSED APPROVAL confirmation wallet cancelled",
    source:source("Funding statuses","Only FUNDED confirms funding. A linked account debit can later be reversed. Scheduling and processing leave funding unresolved."),
    invariant:"Emit funding confirmation once. An exception withdraws eligibility for this transfer and prevents automatic reinstatement.",
    recovery:"Investigate the funding record and wallet movements. A failed or reversed funding event cannot authorise another debit.",
    reference:ref("PayoutFunding","Tests wallet and linked-account evidence. The adapter pins the funding method and groups nonfinal statuses into Pending."),
    ...chart("Waiting",["Blocked"],[
      ["Waiting","Pending","Awaiting confirmation, scheduled or processing","Waiting","Continue reading the same funding object."],
      ["Waiting","Funded","Matching transfer funding is FUNDED","Funded","Report the funded transfer."],
      ["Funded","RepeatFunding","The funded record was replayed","Funded","No second confirmation."],
      ...["Waiting","Funded"].flatMap((s):Edge[]=>[
        [s,"FundingStopped","FAILED or CANCELLED on the funding object","Blocked","Notify the owner of the exception."],
        [s,"Reversed","A linked account debit was recalled","Blocked","Withdraw eligibility and reconcile the wallet."],
      ]),
    ],[
      ["Scheduled funding","Pending Funded RepeatFunding","Funded","Confirm once and check delivery separately."],
      ["Failed before funding","FundingStopped","Blocked","Hold without retry."],
      ["Recall after a missed update","Reversed","Blocked","Check the linked account."],
      ["Funding revoked","Funded Reversed","Blocked","Withdraw the earlier confirmation."],
      ["Cancellation","Funded FundingStopped","Blocked","Do not assume funds have returned."],
    ]),
  },
  {
    ...payout,id:"fx.payout-delivery",title:"Airwallex transfer after partner payment",pattern:"Late clearing rejection",
    summary:"Separate SENT from PAID and keep watching for a subsequent failure at the clearing system or recipient bank.",
    keywords:"payout.transfer.paid payout.transfer.failed partner sent paid failed late return beneficiary rejection",
    source:source("Transfer statuses · SENT, PAID, FAILED and CANCELLED","A partner may process a payment before the clearing system or receiving bank rejects it. PAID can therefore be followed by FAILED."),
    invariant:"A sent transfer cannot prove payment. A partner payment candidate remains subject to later failure.",
    recovery:"Track cancellation and the actual return net of any fees. Preserve the original transfer and investigate accounting corrections separately.",
    reference:ref("PayoutDelivery","Projects payment and exception signals for a transfer already processing. The provider’s paid signal does not establish beneficiary finality."),
    ...chart("Processing",["Exception"],[
      ["Processing","Sent","Transfer sent onward","Sent","Wait for further evidence."],
      ["Processing","Paid","Current status PAID after a missed sent notification","Paid","Report the candidate once."],
      ["Sent","Paid","Partner processed this transfer","Paid","Report a candidate and continue monitoring."],
      ["Paid","Replay","Earlier SENT or duplicate PAID","Paid","Retain the original candidate."],
      ...["Processing","Sent","Paid"].map((s):Edge=>[s,"DeliveryStopped","Authenticated FAILED or CANCELLED","Exception","Open an investigation and withdraw any candidate."]),
    ],[
      ["Notification gap","Paid Replay","Paid","One candidate only."],
      ["Early failure","DeliveryStopped","Exception","Keep the transfer reference."],
      ["Partner rejects","Sent DeliveryStopped","Exception","No payment evidence."],
      ["Return after payment","Sent Paid DeliveryStopped","Exception","Forward the correction."],
    ]),
  },
];

// Every subset is reachable. Use one state per subset so the Lab, CLI and
// website all show what remains outstanding across every arrival order.
const facts = [
  ["BankDebit","Bank","Current posted GBP funding debit"],
  ["WalletSettled","Fx","Settled conversion with both exact currency legs"],
  ["PayoutPaid","Payout","Funded EUR payout with partner payment evidence"],
  ["BillApplied","Books","Current matching Xero payment on the EUR bill"],
] as const;
const full = (1 << facts.length) - 1;
function phase(mask:number) {
  return mask===0 ? "Waiting" : mask===full ? "Matched" :
    "Have"+facts.filter((_,i)=>mask & (1 << i)).map(([,label])=>label).join("");
}
const edges:Edge[]=[];
const scenarios:Scenario[]=[];
for (let mask=0; mask<=full; mask++) {
  const prefix:string[]=[];
  for (const [i,[event,,description]] of facts.entries()) {
    const bit=1<<i;
    if (mask & bit) { prefix.push(event); continue; }
    const next=mask|bit;
    edges.push([phase(mask),event,description+" for the bound tenant, case, generation and resource",phase(next),
      next===full ? "Emit one reconciliation notice. Monitor all four sources for corrections." : "Persist evidence without publishing a match."]);
  }
  edges.push([phase(mask),"Dispute","A bound resource is withdrawn or disagrees on beneficiary or amounts","Review","Retain prior evidence. Open a single exception for this generation."]);
  scenarios.push({name:mask===full ? "Late payout failure" : "Dispute from "+phase(mask),events:[...prefix,"Dispute"],end:"Review",expect:"Block normal progression and never reverse a ledger entry automatically."});
}
function orders(path:string[],mask:number) {
  if(mask===full) {
    scenarios.push({name:path.join(" then "),events:path,end:"Matched",expect:"Only the fourth distinct fact emits a match. Continue monitoring."});
    return;
  }
  for(const [i,[event]] of facts.entries()) if(!(mask & (1<<i))) orders([...path,event],mask|(1<<i));
}
orders([],0);

export const supplierStack: Workflow[] = [
  {
    ...payout,id:"fx.payout-evidence",title:"Reconcile payout funding with partner delivery",pattern:"Revocable two-source join",
    summary:"Join independent funding and delivery states for one transfer. Withdraw the candidate if either source reports a failure.",
    keywords:"Airwallex FX payment transfer funded paid settlement reversal",
    invariant:"Only funding and partner payment for the same transfer create a candidate. Both remain revocable.",
    recovery:"Keep failures visible even after a positive report. Reconcile the original resource before any further money movement.",
    composition:{level:"Workflow",
      components:[
        {id:"fx.payout-terms",role:"Transfer mandate",contract:"Verify actual payer and beneficiary amounts, both currencies and payee before joining statuses. Any changed terms require fresh review."},
        {id:"fx.payout-funding",role:"Funding control",contract:"Require current funded evidence for this transfer. Escalate cancellation, failure or reversal."},
        {id:"fx.payout-delivery",role:"Delivery monitor",contract:"Require partner PAID. Pass later failures through to revoke the candidate."},
      ],storage:"Persist the two independent observations and the transfer notice in one revision-fenced transaction.",
      failure:"Keep original payment and fee records during a return. A paid event alone cannot settle an invoice."},
    reference:ref("PayoutMatch","Synthetic observations test both arrival orders and a late provider failure. The reviewed EUR transfer supplies the beneficiary and amount."),
    ...chart("Unverified",["Review"],[
      ["Unverified","TermsVerified","Verified EUR transfer matches the mandate","Waiting","Join observations for this transfer ID."],
      ["Waiting","Funding","Funding confirmation only","Funded","Wait for partner payment."],
      ["Waiting","PartnerPayment","Partner payment only","PartnerPaid","Check funding status."],
      ["Funded","PartnerPayment","Payment on the same funded transfer","Matched","Report one revocable candidate."],
      ["PartnerPaid","Funding","Funding on the same paid transfer","Matched","Report one revocable candidate."],
      ...["Unverified","Waiting","Funded","PartnerPaid","Matched"].map((s):Edge=>[s,"Withdrawn","Funding withdrawn or delivery disputed","Review","Keep a single transfer exception."]),
    ],[
      ["Funding first","TermsVerified Funding PartnerPayment","Matched","Return one payment candidate."],
      ["Delivery first","TermsVerified PartnerPayment Funding","Matched","Do not infer funding."],
      ["Early stop","Withdrawn","Review","Investigate the transfer."],
      ["Failure after terms","TermsVerified Withdrawn","Review","Keep the approved terms with the dispute."],
      ["Funding only","TermsVerified Funding Withdrawn","Review","No candidate."],
      ["Delivery only","TermsVerified PartnerPayment Withdrawn","Review","No candidate."],
      ["Late failure","TermsVerified Funding PartnerPayment Withdrawn","Review","Withdraw the candidate once."],
    ]),
  },
  {
    id:"finance.supplier-settlement",industry:"Accounting",title:"FX supplier payment reconciliation across bank, wallet and books",
    pattern:"Four independent financial records",
    summary:"Match a posted GBP funding debit, a settled GBP to EUR conversion, a EUR payout and a Xero supplier bill payment. Keep the match open to correction.",
    keywords:"foreign exchange FX settlement accounting integration banking API Plaid Airwallex Xero supplier bank accounts payable reconciliation sync corrections ACCPAY",
    owner:"Treasury approves a one-to-one allocation and its resource IDs. Banking, wallet, transfer and accounting observers report separately. Finance owns exceptions.",
    identity:"Pin tenant, allocation and generation to the bank item and debit, wallet and conversion, payout and beneficiary, Xero organisation, bill and payment, and both currency amounts. Disallow reuse across allocations.",
    invariant:"For one approved allocation, the debit equals the GBP sold. The EUR bought equals the payout and bill payment. A match is an audit result only. No payment or posting is initiated.",
    recovery:"Reject unrelated or stale evidence. On a removal, reversal, changed amount or deleted payment retain the original match and create a review case. Reconcile before issuing any separately approved correction.",
    composition:{level:"System",
      components:[
        {id:"banking.posted-entry",role:"Bank funding",contract:"A current Plaid debit on the nominated account supplies the exact GBP pence. A posted debit alone cannot identify a wallet allocation."},
        {id:"fx.conversion-settlement",role:"Wallet conversion",contract:"Require the approved settled Airwallex conversion and both exact amounts. The quote alone has no effect."},
        {id:"fx.payout-evidence",role:"Supplier transfer",contract:"The approved EUR transfer must be funded and partner-paid. Monitor it for a later failed or cancelled transfer."},
        {id:"accounting.payment-readback",role:"Book entry",contract:"Require the verified Xero payment on the approved EUR supplier bill and EUR account. Route later deletions to review."},
      ],
      storage:"Keep a unique resource-to-allocation mapping, evidence versions, source payloads and the allocation mandate. Atomically commit the journal, accepted evidence and outbox notice. Recheck the current generation and any holds at consumption.",
      failure:"Each source reconciles unknown writes independently. A missing receipt leaves the case open. Hold fee differences, partial settlements, pooled funds and ambiguous links for manual allocation.",
    },
    initial:"Waiting",terminals:["Review"],edges,scenarios,
    reference:ref("SupplierMatch","Tests 24 arrival orders using actual child outputs and synthetic provider observations. Requires an approved unique funding allocation. Verifies the beneficiary and both EUR payout amounts. Uses GBP pence and EUR cents with no fees. No claim of irrevocable beneficiary credit."),
  },
];
