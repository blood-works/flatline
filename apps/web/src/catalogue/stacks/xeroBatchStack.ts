import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/xero_batch_tests.blood";
const base = {
  industry:"Accounting",
  keywords:"Xero batch payments PAYBATCH bills multi currency accounts payable invoice reconciliation ERP sync",
  owner:"Accounts payable owns the run approval. The Xero reader supplies authenticated organisation and account snapshots.",
  identity:"Pin tenant, approval, generation, Xero organisation, bank, invoice IDs, suppliers, currencies and approved minor amounts.",
};
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic GBP, EUR and USD amounts use two decimal places. Provider IDs resolve to immutable local records.",file,file,symbol+" ");
}
function spec(section:string,rule:string,boundary:string):Authority {
  return {publisher:"Xero",title:"Accounting API · Batch Payments",section,rule,boundary,
    url:"https://developer.xero.com/documentation/api/accounting/batchpayments/"};
}
function part(name:string,role:string,contract:string) {
  return {id:"xero."+name,role,contract};
}
const members = part("bill-membership","Run identity","Retain both distinct bill IDs, their currencies, supplier mapping and approved account amounts.");

// A single observation determines the terminal state on each of these checks.
function decide(initial:string, cases:[event:string,condition:string,end:string,action:string,example:string][]) {
  return chart(initial,cases.map(c=>c[2]),
    cases.map(([event,condition,end,action])=>[initial,event,condition,end,action]),
    cases.map(([event,,end,action,name])=>[name,event,end,action]));
}

export const xeroBatchMachines:Workflow[] = [
  {
    ...base,id:"xero.bill-membership",title:"Check the contents of a supplier batch",pattern:"Payables membership",
    summary:"Keep two supplier bills together only if each allocation has its own invoice and valid monetary fields.",
    invariant:"A sales invoice, credit note or advance cannot join a supplier bill run. Each invoice appears once in this profile.",
    recovery:"Route excluded documents to a separate process. Correct a repeated invoice at the source and approve the revised membership.",
    source:spec("Limitations of batch payments","Xero separates bills from sales invoices and excludes credit notes, prepayments and overpayments from batches.",
      "The example deliberately accepts two distinct ACCPAY bills. Xero supports other batch sizes and sales-only runs."),
    reference:ref("BookRun","Checks repeated references, mixed document classes, missing ownership and exact amounts."),
    ...decide("Verify",[
      ["RepeatBill","Both rows target the same bill","Duplicate","Stop before reserving the same payable twice.","Duplicate allocation"],
      ["ExcludedDocument","A row is not a supplier bill","Incompatible","Keep incompatible documents out of the batch.","Credit note in run"],
      ["TwoBills","Distinct valid payable allocations","Payables","Pass the complete approved pair.","Two suppliers"],
    ]),
  },
  {
    ...base,id:"xero.batch-currencies",title:"Separate Xero batch creation from multi-currency imports",pattern:"API currency boundary",
    summary:"Compare the bank account and every invoice with the organisation base currency before allowing a creation proposal.",
    invariant:"An existing foreign batch may be observed. Only an entirely base-currency batch can enter the API creation path.",
    recovery:"Preserve the original currencies. Read an existing foreign batch by its actual ID or refer it for manual handling.",
    source:spec("Limitations and Multicurrency batch payments","The Accounting API can create a batch only in the organisation base currency. Other Xero channels can produce foreign batches.",
      "Currency eligibility does not grant write access. Recheck organisation settings and account capability separately."),
    reference:ref("BookCurrency","Covers one foreign invoice, a foreign account and a wholly domestic run."),
    ...decide("Inspect",[
      ["ForeignBank","Account differs from organisation base","ForeignAccount","Suppress the API creation proposal.","USD bank on GBP organisation"],
      ["ForeignBill","At least one invoice is foreign","ForeignInvoice","Read an existing batch only.","GBP bank and USD bill"],
      ["AllDomestic","Both invoices and the account use base currency","BaseOnly","Continue to the open balance checks.","GBP throughout"],
    ]),
  },
  {
    ...base,id:"xero.bill-capacity",title:"Check available balance on each proposed batch bill",pattern:"Batch allocation capacity",
    summary:"Compare each proposed payment with the outstanding value on the corresponding authorised invoice.",
    invariant:"Every domestic proposal fits a current approved bill in its invoice currency.",
    recovery:"Reload both bill snapshots after a concurrent payment. Require a new proposal if either slice is no longer available.",
    source:{publisher:"Xero",title:"Accounting API · Types and Codes",url:"https://developer.xero.com/documentation/api/accounting/types",
      section:"Invoice types and invoice status codes",rule:"ACCPAY identifies a supplier bill. AUTHORISED covers approved unpaid and part-paid invoices.",
      boundary:"Checking AmountDue in a serialised approval window is a local precondition. This test cannot reserve a balance in Xero."},
    reference:ref("BillCapacity","Tests one-cent over-allocation, wrong supplier and foreign organisation."),
    ...decide("Open",[
      ["BillNotApproved","The observed bill is not authorised","NotAuthorised","Do not reserve the invoice.","Draft bill"],
      ["AmountDueLower","Remaining balance is below the slice","Insufficient","Recompute the run before approval.","Another payment intervened"],
      ["SliceFits","Approved bill covers the requested amount","Admissible","Retain this exact invoice slice.","Full balance available"],
    ]),
  },
  {
    ...base,id:"xero.batch-footing",title:"Check Xero payment rows against the account total",pattern:"Independent dual-amount matching",
    summary:"Check every PaymentID, invoice Amount and BankAmount. Sum only values denominated in the bank account currency.",
    invariant:"The rows form an exact set. Equal totals cannot hide different invoice allocations or exchanged payment IDs.",
    recovery:"Quarantine missing or duplicated rows, unexpected exchange allocations, overflow and total drift. Retain each original amount.",
    source:spec("GET BatchPayments · TotalAmount and Elements for Payments","Amount uses invoice currency. BankAmount uses account currency and its sum must equal TotalAmount.",
      "Each row is pre-linked to a verified payment and supplier. No implied exchange rate is rounded or reused as an instruction."),
    reference:ref("BatchFooting","Tests reversed row order, incomplete membership, offsetting pennies, wrong currencies, mixed totals and overflow."),
    ...decide("Compare",[
      ["PaymentSetBroken","Missing or repeated payment identifiers","BadPayments","Hold the complete run.","Repeated PaymentID"],
      ["AllocationDrift","A row differs from its invoice or bank allocation","NotAllocated","Keep the row-level discrepancy open.","Offsetting pennies"],
      ["BankSumBreak","The bank amount sum differs from the expected total","BadTotal","Investigate the account currency.","Unlike currencies added"],
      ["ExactPaymentSet","Both identities and all amounts agree","Exact","Return the immutable batch link.","Reversed provider order"],
    ]),
  },
  {
    ...base,id:"xero.batch-status",title:"Observe Xero batch reconciliation and deletion",pattern:"Read-only reconciliation marker",
    summary:"Distinguish an authorised batch from an observed reconciled batch. Reopen the case after deletion or loss of reconciliation.",
    invariant:"An authorised status alone gives no bank match. A withdrawal keeps this generation on hold.",
    recovery:"Recheck the original batch and the bank match inside Xero. Never issue a second payment to correct an absent flag.",
    source:spec("GET BatchPayments · Status and IsReconciled","Batch status can be AUTHORISED or DELETED. IsReconciled reports the batch reconciliation state and is read-only.",
      "The adapter validates the status vocabulary. A true marker cannot identify a particular external bank statement line."),
    reference:ref("BookMarker","Covers a direct reconciled read, a later match, deletion and removal of the flag."),
    ...chart("Unseen",["Withdrawn"],[
      ["Unseen","RecordedBatch","Authorised without reconciliation","Authorised","Wait for the Xero match."],
      ...["Unseen","Authorised"].map((s):Edge=>[s,"ReadReconciled","IsReconciled is true","Reconciled","Observe the match."]),
      ...["Unseen","Authorised","Reconciled"].map((s):Edge=>[s,"BatchDeleted","Provider reports deletion","Withdrawn","Hold the case."]),
      ["Reconciled","MatchRemoved","IsReconciled reverted to false","Withdrawn","Withdraw the local conclusion."],
    ],[
      ["Already matched","ReadReconciled","Reconciled","Retain read evidence."],
      ["Match removed","RecordedBatch ReadReconciled MatchRemoved","Withdrawn","Keep an exception."],
      ["Deleted on first read","BatchDeleted","Withdrawn","Do not recreate."],
      ["Deleted before matching","RecordedBatch BatchDeleted","Withdrawn","Stop waiting."],
      ["Deleted after matching","ReadReconciled BatchDeleted","Withdrawn","Keep the matching history."],
    ]),
  },
];

export const xeroBatchStack:Workflow[] = [
  {
    ...base,id:"xero.batch-policy",title:"Route a supplier batch for import or approval",pattern:"Conditional creation policy",
    summary:"Separate existing foreign payments from base-currency proposals. Check open balances only for a new proposal.",
    invariant:"A foreign batch never produces a creation proposal. Both domestic bills must qualify in the same run.",
    recovery:"Investigate missing evidence without trying to recreate a foreign run. Refresh both snapshots before domestic approval.",
    composition:{level:"Workflow",components:[members,
      part("batch-currencies","API capability","Choose an observation-only route if the account or any invoice is foreign."),
      part("bill-capacity","Outstanding bills","For a domestic proposal, recheck the supplier, authorisation and amount due on both bills."),
    ],storage:"Persist the organisation and account currency settings, invoice snapshot versions, amounts and chosen route together.",
    failure:"Return a policy outcome, never an API command. Approval, exclusive ownership and write reconciliation are separate."},
    reference:ref("BookRoute","Tests mixed documents, a stale domestic balance, switched snapshots and both supported routes."),
    ...decide("Proposed",[
      ["BadMembership","Incompatible or repeated documents","Excluded","Stop the proposed batch.","Credit note"],
      ["ForeignRun","One or more currencies are foreign","ImportOnly","Watch for a verified batch through an allowed channel.","EUR and USD bills"],
      ["DomesticShortfall","One base-currency bill cannot be allocated","StaleBills","Recheck the outstanding balances.","Concurrent payment"],
      ["DomesticAndOpen","Two approved base-currency slices fit","ReadyForApproval","Request separate business approval.","Domestic run"],
    ]),
  },
  {
    ...base,id:"xero.batch-readback",title:"Read back a foreign or domestic PAYBATCH",pattern:"Fenced batch observation",
    summary:"Compare a complete batch against the expected account, two payments and reconciliation marker. Reject cross-organisation records.",
    invariant:"Only a correctly attributed, current response advances the batch. A conflict within one read generation cannot establish reconciliation.",
    recovery:"Retain any deletion, row discrepancy or reconciliation loss. Ignore superseded reads and reload by BatchPaymentID.",
    composition:{level:"Workflow",components:[members,
      part("batch-footing","Bank amount proof","Match both payments to their exact approved rows and bank-currency total."),
      part("batch-status","Current evidence","Read authorised, reconciled or withdrawn after checking the complete PAYBATCH."),
    ],storage:"Keep the original binding, raw response and strictly increasing local observation serial per batch. The serial is not a provider timestamp.",
    failure:"Escalate conflicting observations, row drift and removal. Resolve the original record before approving a correction."},
    reference:ref("BatchRead","Tests foreign-organisation rejection, duplicate and stale results, changed bank, type drift and loss of reconciliation."),
    ...chart("Unseen",["Withdrawn"],[
      ["Unseen","AuthorisedRead","Exact rows without the flag","Authorised","Keep the batch open."],
      ...["Unseen","Authorised"].map((s):Edge=>[s,"VerifiedFlag","Verified batch and read-only flag","Reconciled","Report the observed status."]),
      ...["Unseen","Authorised","Reconciled"].map((s):Edge=>[s,"ConflictingRead","Changed terms, deletion or withdrawn reconciliation","Withdrawn","Retain exception evidence."]),
    ],[
      ["Already reconciled","VerifiedFlag","Reconciled","Read the existing batch."],
      ["Reconciled later","AuthorisedRead VerifiedFlag","Reconciled","Advance only after a fresh read."],
      ["Wrong account","ConflictingRead","Withdrawn","Do not accept a foreign account."],
      ["Missing payment","AuthorisedRead ConflictingRead","Withdrawn","Keep the original rows."],
      ["Deleted batch","VerifiedFlag ConflictingRead","Withdrawn","Withdraw the result."],
    ]),
  },
  {
    ...base,id:"xero.batch-register",title:"Xero multi-currency batch payment register",pattern:"Domestic approval and foreign import",
    summary:"Route GBP-only proposals for approval. Import an existing EUR and USD batch into the register and follow its GBP total, reconciliation and deletion.",
    invariant:"API creation eligibility and evidence that a payment exists are separate decisions. A later withdrawal prevents publication.",
    recovery:"Keep the original identifiers and amounts for review. Never reconstruct a batch from a bank total or resubmit after an uncertain write.",
    composition:{level:"System",components:[
      part("batch-policy","Select route","Choose an observation-only route for a foreign run. Domestic proposals require a separate approval."),
      part("batch-readback","Check the original record","Use the verified assignment of BatchPaymentID and PaymentIDs after creation or import. Recheck totals and changes."),
    ],storage:"Keep the approved run, route and independently established Xero links. Atomically update the local status, serial and consumer notice.",
    failure:"If there is no authoritative batch mapping, keep the run unlinked. The register cannot write to Xero or reconcile a statement line."},
    reference:ref("BookRegister","Composes domestic and foreign paths with pre-linked synthetic payment IDs. Checks late deletion and a changed payment identity."),
    ...chart("Routing",["Review"],[
      ["Routing","ImportedRun","Non-base currency identified","External","Require an existing record."],
      ["Routing","ApprovedRoute","Domestic proposal passed the checks","Eligible","Wait for independent approval and readback."],
      ...["External","Eligible"].flatMap((s):Edge[]=>[
        [s,"BookedBatch","Complete authorised batch","Recorded","Keep the current local record."],
        [s,"AlreadyMatched","First read has the reconciliation flag","Confirmed","Retain the confirmed observation."],
      ]),
      ["Recorded","NowMatched","Reconciliation was observed later","Confirmed","Update the register."],
      ...["External","Eligible","Recorded","Confirmed"].map((s):Edge=>[s,"BatchWithdrawn","Batch no longer valid","Review","Block further projection."]),
    ],[
      ["Domestic match","ApprovedRoute BookedBatch NowMatched","Confirmed","Read the independently approved batch."],
      ["Foreign import","ImportedRun BookedBatch NowMatched","Confirmed","Never create a foreign batch."],
      ["Matched at import","ImportedRun AlreadyMatched","Confirmed","Retain original PaymentIDs."],
      ["Matched on first read","ApprovedRoute AlreadyMatched","Confirmed","Keep domestic evidence."],
      ["Foreign record drift","ImportedRun BatchWithdrawn","Review","Investigate the foreign run."],
      ["Domestic record drift","ApprovedRoute BatchWithdrawn","Review","Investigate the domestic run."],
      ["Withdrawn while open","ImportedRun BookedBatch BatchWithdrawn","Review","Retain payment history."],
      ["Deleted after confirmation","ImportedRun AlreadyMatched BatchWithdrawn","Review","Reopen the case."],
    ]),
  },
];
