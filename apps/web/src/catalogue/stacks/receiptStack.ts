import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/erp_receipt_tests.blood";
const common = {
  industry: "ERP",
  identity: "Use the Frappe site, company, Receive Payment Entry and immutable allocation generation. Scope source IDs to that site and company.",
  owner: "The receivables team approves the invoice allocation. The ERP adapter supplies authenticated snapshots and the bank adapter supplies statement evidence.",
  keywords: "ERPNext Frappe multi currency payments EUR USD bank reconciliation ERP sync accounts receivable",
};
const publications = {
  payment: ["Payment Entry", "erpnext/payment-entry"],
  currency: ["Multi Currency Accounting", "erpnext/multi-currency-accounting"],
  bank: ["Bank Reconciliation", "erpnext/bank-reconciliation"],
  status: ["Docstatus or Document Status", "framework/doctypes/docstatus"],
};
function source(page:keyof typeof publications, section:string, rule:string, boundary:string):Authority {
  const [title, slug] = publications[page];
  return {publisher:"Frappe",title,url:"https://docs.frappe.io/"+slug,section,rule,boundary};
}
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Uses synthetic records in integer cents. The adapter must supply a consistent, authenticated observation for this allocation.",file,file,symbol+" ");
}
function part(name:string, role:string, contract:string) {
  return {id:"erpnext."+name,role,contract};
}
const accounts = part("receipt-accounts","Account binding","Match site, company, generation, customer, EUR receivable and USD bank to the same approved Receive entry.");

export const receiptMachines:Workflow[] = [
  {
    ...common,id:"erpnext.receipt-accounts",title:"Resolve both account currencies for a customer receipt",pattern:"Directed account binding",
    summary:"Bind the customer, source ledger and destination bank before comparing amounts across currencies.",
    invariant:"Only an approved EUR receivable into the selected USD bank can pass this profile.",
    recovery:"Stop on another company, customer or currency. Check the account configuration and issue a new approval before changing direction.",
    source:source("currency","Record foreign-currency purchases and payments","The selected payment accounts determine the two currencies.",
      "The profile accepts Receive entries with a EUR source and USD company bank. Only the bank and the company use the same currency."),
    reference:ref("SplitReceipt","Checks direction, both currencies, bank identity and site."),
    ...chart("Inspect",["WrongDirection","WrongCurrency","DifferentLedger","Bound"],[
      ["Inspect","Outgoing","The record is not a customer receipt","WrongDirection","Route to the appropriate payment flow."],
      ["Inspect","DifferentCurrencies","The ledger pair is outside the profile","WrongCurrency","Keep native amounts separate."],
      ["Inspect","LedgerMismatch","Party or account differs from approval","DifferentLedger","Withhold the binding."],
      ["Inspect","AccountPair","Customer and both currency accounts agree","Bound","Pass the scoped receipt key."],
    ],[
      ["Receive money","AccountPair","Bound","Keep both account IDs."],
      ["Supplier payment","Outgoing","WrongDirection","Do not reverse the sign automatically."],
      ["Swapped ledgers","DifferentCurrencies","WrongCurrency","Review the source and target."],
      ["Another bank","LedgerMismatch","DifferentLedger","Keep the approval unchanged."],
    ]),
  },
  {
    ...common,id:"erpnext.invoice-slice",title:"Apply part of a remittance to a sales invoice",pattern:"Outstanding amount guard",
    summary:"Validate a single invoice revision and calculate the precise EUR balance left after an allocation.",
    identity:common.identity+" Bind each invoice ID, revision, party ledger, open cents and approved slice.",
    invariant:"A positive slice must fit a submitted EUR invoice with the same customer and receivable.",
    recovery:"Refresh stale balances. Treat overpayment and customer advances separately before reallocating.",
    source:source("payment","Create a Payment Entry and Get Outstanding Invoices","Outstanding invoice selection depends on submission, party, company, account and open amount.",
      "The source revision is a local snapshot token. This example excludes advances and credit notes."),
    reference:ref("InvoiceSlice","Covers stale revision, non-EUR invoice, zero remainder, partial payment and over-allocation."),
    ...chart("Check",["Exhausted","Partial","Excess","Ineligible"],[
      ["Check","NoReceivable","Wrong ledger, draft, closed or missing values","Ineligible","Stop before subtraction."],
      ["Check","Overapplied","Approved amount exceeds open cents","Excess","Do not clip the payment."],
      ["Check","ApplyAll","The slice equals the outstanding amount","Exhausted","Expect zero on readback."],
      ["Check","ApplyPart","The slice leaves a balance","Partial","Retain the amount left for collection."],
    ],[
      ["First invoice","ApplyAll","Exhausted","Expect zero outstanding."],
      ["Second invoice","ApplyPart","Partial","A €30 payment on €50 leaves €20."],
      ["Excess cent","Overapplied","Excess","No negative receivable."],
      ["Draft invoice","NoReceivable","Ineligible","No allocation proof."],
    ]),
  },
  {
    ...common,id:"erpnext.realised-fx",title:"Separate realised exchange differences from bank fees",pattern:"Dual currency footing",
    summary:"Reconstruct the gross USD proceeds from net credit and charges, then compare gross proceeds with the USD carrying value of the slices.",
    keywords:common.keywords+" exchange difference realised realized foreign exchange gain loss bank charge fee deductions",
    invariant:"Net plus fee equals gross. Gross minus carrying value is the signed FX difference. Gain and loss cannot both be positive.",
    recovery:"Investigate a fee or rate mismatch separately. Reject overflow and keep original amounts for review.",
    source:source("currency","Record foreign-currency purchases and payments","Realised currency differences and bank fees use different accounting treatment. The payment difference must balance.",
      "One explicit USD deduction and independently approved carrying values in cents. This example validates supplied amounts and never selects a rate or rounds a conversion."),
    reference:ref("ReceiptFoot","Checks gain, loss, par, incorrect charge, offsetting errors and addition overflow."),
    ...chart("Inspect",["FeeDifference","FxDifference","Gain","Loss","AtPar"],[
      ["Inspect","NetMismatch","Bank cents plus charge differ from quoted gross","FeeDifference","Review fee evidence."],
      ["Inspect","WrongDifference","Gain or loss is inconsistent with gross minus basis","FxDifference","Keep the difference open."],
      ["Inspect","AboveBasis","Gross exceeds basis with exact gain","Gain","Record the verified gain."],
      ["Inspect","BelowBasis","Gross falls short with exact loss","Loss","Record the verified loss."],
      ["Inspect","EqualBasis","Gross equals basis and both differences are zero","AtPar","Keep fees separate."],
    ],[
      ["Gain after fee","AboveBasis","Gain","$112 gross against $110 basis gives $2 gain before fees."],
      ["Lower proceeds","BelowBasis","Loss","Recognise only the shortfall."],
      ["Par with fee","EqualBasis","AtPar","A bank fee alone creates no FX loss."],
      ["Missing charge","NetMismatch","FeeDifference","Do not plug the difference."],
      ["Net used as gross","WrongDifference","FxDifference","Reject a gain reduced by bank fees."],
    ]),
  },
  {
    ...common,id:"erpnext.entry-status",title:"Read a submitted Payment Entry and watch for cancellation",pattern:"Submittable document mirror",
    summary:"Observe Frappe docstatus and compare the submitted receipt with the full allocation. A draft has no posting effect.",
    invariant:"Only a matching submitted snapshot supplies book evidence. Cancellation or changed terms withdraw that evidence.",
    recovery:"Reject a stale draft after submission. Hold a cancelled entry until the original allocation is investigated.",
    source:source("status","Docstatus or Document Status","Submittable documents progress through draft (0), submitted (1) and cancelled (2).",
      "The adapter reads the current document by name. Comparing all economic fields and retaining a hold on drift are local controls."),
    reference:ref("ReceiptStatus","Checks all three docstatus values, replay, substitution of a fee and foreign-company cancellation."),
    ...chart("Reading",["Drift","Cancelled"],[
      ["Reading","ReadDraft","Current docstatus is 0","Draft","Wait without a posting."],
      ["Draft","ReadDraft","Still a draft","Draft","Wait for explicit submission."],
      ...["Reading","Draft"].map((state):Edge=>[state,"ReadSubmission","Status 1 with exact receipt terms","Posted","Pass the actual posted entry."]),
      ...["Reading","Draft","Posted"].flatMap((state):Edge[]=>[
        [state,"CancelledEntry","Status 2 on this entry","Cancelled","Withdraw the entry."],
        [state,"DifferentTerms","Status 1 with a changed allocation","Drift","Hold the conflicting entry."],
      ]),
    ],[
      ["Draft then post","ReadDraft ReadDraft ReadSubmission","Posted","Supply one submission."],
      ["Already posted","ReadSubmission","Posted","Verify the submitted terms."],
      ["First read cancelled","CancelledEntry","Cancelled","No posting."],
      ["Cancellation after draft","ReadDraft CancelledEntry","Cancelled","The reader missed the submission."],
      ["Cancellation after posting","ReadSubmission CancelledEntry","Cancelled","Withdraw earlier evidence."],
      ["Unexpected receipt","DifferentTerms","Drift","Stop the projection."],
      ["Draft changed","ReadDraft DifferentTerms","Drift","Require fresh review."],
      ["Fee changed","ReadSubmission DifferentTerms","Drift","Keep the original evidence."],
    ]),
  },
  {
    ...common,id:"erpnext.invoice-remainder",title:"Verify outstanding cents after a Payment Entry",pattern:"Invoice balance readback",
    summary:"Read each invoice again after submission and check the exact remaining balance against that invoice’s original allocation.",
    invariant:"An aggregate customer balance cannot prove how much remains on either invoice.",
    recovery:"Investigate concurrent payments and wrong-invoice allocation. Read an updated, consistent set before deciding on a correction.",
    source:source("payment","Selling cycle and The payment was submitted against the wrong invoice","Customer receipt allocations reduce outstanding amounts. An incorrect allocation may require unreconciliation.",
      "The example assumes no other allocations in this observation window and escalates any concurrent difference."),
    reference:ref("RemainingDue","Checks correct invoice, generation and exact zero or positive residual."),
    ...chart("Awaiting",["FullyApplied","StillOpen","Unexpected"],[
      ["Awaiting","AgreedZero","Expected and observed outstanding are zero","FullyApplied","Confirm this invoice only."],
      ["Awaiting","AgreedResidual","The exact positive remainder is present","StillOpen","Retain the balance due."],
      ["Awaiting","ChangedDue","Actual outstanding differs from expected","Unexpected","Investigate the allocation."],
    ],[
      ["Paid in full","AgreedZero","FullyApplied","Close only the first invoice."],
      ["Part paid","AgreedResidual","StillOpen","Keep €20 outstanding."],
      ["Incorrect closure","ChangedDue","Unexpected","Reject an unexplained zero."],
    ]),
  },
  {
    ...common,id:"erpnext.net-credit",title:"Locate a USD statement credit for a foreign receipt",pattern:"Net remittance lookup",
    summary:"Require the approved bank, reference, currency, direction and net amount before treating a statement line as a possible match.",
    invariant:"The bank credit must equal the net receipt. The gross converted value and invoice currency cannot stand in for it.",
    recovery:"Keep missing or ambiguous references for manual allocation. Never select a candidate from equal amounts alone.",
    source:source("bank","Auto Reconcile does not match anything and Importing a bank statement","Automatic matching uses bank references and the statement currency must match the bank account.",
      "One net USD credit for this receipt. Candidate uniqueness and exact amount checks are local requirements."),
    reference:ref("ReceiptDeposit","Checks missing reference, wrong bank, gross instead of net, debit and wrong currency."),
    ...chart("Open",["Candidate","CurrencyConflict","NoReference","NetDifference"],[
      ["Open","OtherDenomination","Currency differs from USD","CurrencyConflict","Check the statement source."],
      ["Open","NoBankReference","Missing or different payment reference","NoReference","Require manual attribution."],
      ["Open","NotNetCredit","Wrong direction or net cents","NetDifference","Investigate fees or other entries."],
      ["Open","ReferencedNet","Correct net deposit with reference","Candidate","Pass the source line ID."],
    ],[
      ["Correct credit","ReferencedNet","Candidate","Await voucher evidence."],
      ["EUR statement","OtherDenomination","CurrencyConflict","Do not convert locally."],
      ["Missing reference","NoBankReference","NoReference","Do not infer a match."],
      ["Gross amount","NotNetCredit","NetDifference","Require exact USD net."],
    ]),
  },
  {
    ...common,id:"erpnext.voucher-clearance",title:"Check the voucher linked to a bank line",pattern:"Revocable line clearance",
    summary:"Track the remaining unreconciled amount, linked voucher and clearance date for a single deposit.",
    invariant:"Only a dated, fully linked line passes. A later broken link removes clearance.",
    recovery:"Retain incomplete links without inventing a balancing voucher. Escalate loss of a previously verified clearance.",
    source:source("bank","Important fields and what they mean and What happens after you submit or process","Bank transactions are matched to vouchers and the reconciliation tool records any unmatched balance and clearance date.",
      "One voucher explains the entire line. This check cannot certify the closing statement balance."),
    reference:ref("VoucherClear","Checks a missing date, one cent outstanding, full linkage, wrong line and subsequent unlink."),
    ...chart("Waiting",["Removed"],[
      ...["Waiting","Residue"].flatMap((state):Edge[]=>[
        [state,"IncompleteLink","Missing linkage, residual amount or no date","Residue","Wait for a complete link."],
        [state,"DatedClearance","Dated link on the correct line with zero residual","Cleared","Emit the line and date once."],
      ]),
      ["Cleared","LinkLost","A complete link no longer exists","Removed","Withdraw the match."],
    ],[
      ["Direct clearance","DatedClearance","Cleared","Keep the clearance date."],
      ["Partial then cleared","IncompleteLink IncompleteLink DatedClearance","Cleared","Wait through a missing date."],
      ["Unreconciled","DatedClearance LinkLost","Removed","Reopen investigation."],
    ]),
  },
];


export const receiptStack:Workflow[] = [
  {
    ...common,id:"erpnext.split-allocation",title:"Allocate a EUR receipt across two sales invoices",pattern:"Two invoices and a base currency",
    summary:"Prove both invoice slices and their USD carrying values. Preserve the residual on a part-paid invoice and account for every EUR cent.",
    invariant:"Two distinct invoice IDs must explain the entire remittance for this customer. USD fees and FX differences must balance independently.",
    recovery:"Leave advances, overpayments and unexplained deductions for separate allocation. A rejected split never supplies posting authority.",
    composition:{level:"Workflow",components:[accounts,
      part("invoice-slice","Invoice selection","Assess each current invoice exactly once. Retain both before and after amounts."),
      part("realised-fx","USD footing","Sum the carrying values with checked addition. Compare the gross proceeds, fee, net and realised difference."),
    ],storage:"Keep the approved rate evidence, both invoice revisions, their exact applied slices and the deduction accounts in one versioned allocation.",
    failure:"Refuse stale or duplicate references, arithmetic overflow and inconsistent totals. Require an updated mandate to change an allocation."},
    reference:ref("SplitState","Checks two different invoices, duplicate ID, wrong customer, out-of-range total, unallocated cents and FX drift."),
    ...chart("Ready",["DuplicateInvoice","Unallocated","Unbalanced","Explained"],[
      ["Ready","SameInvoiceTwice","Both slices point at the same invoice","DuplicateInvoice","Reject the duplicate."],
      ["Ready","UnexplainedEUR","The slice total differs from the receipt","Unallocated","Defer to a separate allocation."],
      ["Ready","UnexplainedUSD","The USD fee or exchange calculation fails","Unbalanced","Withhold the receipt."],
      ["Ready","TwoInvoicesBalanced","Both currencies and references agree","Explained","Emit the full approved plan."],
    ],[
      ["One receipt","TwoInvoicesBalanced","Explained","€70 and €30 explain €100."],
      ["Repeated invoice","SameInvoiceTwice","DuplicateInvoice","No double application."],
      ["Remainder cent","UnexplainedEUR","Unallocated","Preserve the unexplained cent."],
      ["Incorrect deduction","UnexplainedUSD","Unbalanced","Keep the difference visible."],
    ]),
  },
  {
    ...common,id:"erpnext.ledger-readback",title:"Synchronise a Payment Entry and two invoice balances",pattern:"Post-submission readback",
    summary:"Check the submitted receipt and both remaining balances before reporting the local ERP projection as current.",
    invariant:"A correct aggregate cannot hide a wrong allocation. Either a cancelled payment or an unexpected residual invalidates the projection.",
    recovery:"Pause the projection, inspect the party ledger and reconcile any intervening payments. Never issue a replacement receipt on a missing read.",
    composition:{level:"Workflow",components:[accounts,
      part("entry-status","Document state","Read the same Payment Entry and compare every approved term before accepting a submission."),
      part("invoice-remainder","Receivables","Require both named balances from the same read window. Escalate unexpected or later changed balances."),
    ],storage:"Keep the submitted entry, source versions, invoice residuals and observed cancellation together. Restart an inconsistent read window.",
    failure:"Reject evidence from a different receipt generation. A lost or stale read cannot clear a hold."},
    reference:ref("ReceiptMirror","Tests early and switched readbacks, residual drift, cancellation and repeated observations."),
    ...chart("Waiting",["Hold"],[
      ["Waiting","SubmittedEntry","The receipt matches the approved split","Checking","Read both invoices."],
      ["Checking","ExactBalances","Both outstanding amounts agree","Current","Publish the local book result."],
      ...["Waiting","Checking","Current"].map((s):Edge=>[s,"EntryWithdrawn","Entry cancelled or changed","Hold","Retain the payment for review."]),
      ...["Checking","Current"].map((s):Edge=>[s,"ResidualDrift","One of the balances differs","Hold","Recheck payment allocation."]),
    ],[
      ["Complete ledger","SubmittedEntry ExactBalances","Current","Keep the second invoice open."],
      ["Cancellation seen first","EntryWithdrawn","Hold","Do not create a second payment."],
      ["During the read","SubmittedEntry EntryWithdrawn","Hold","Discard the incomplete projection."],
      ["Cancellation after sync","SubmittedEntry ExactBalances EntryWithdrawn","Hold","Suspend the earlier result."],
      ["Wrong balance","SubmittedEntry ResidualDrift","Hold","Request a ledger check."],
      ["New payment intervenes","SubmittedEntry ExactBalances ResidualDrift","Hold","Use a fresh allocation window."],
    ]),
  },
  {
    ...common,id:"erpnext.statement-match",title:"Reconcile one receipt against a USD bank statement",pattern:"Deposit attribution and clearance",
    summary:"Select a referenced deposit and confirm its voucher linkage. Treat a second competing line as an exception, even for an exact amount.",
    invariant:"One approved receipt maps to one net statement line. A competing credit cannot overwrite the first link.",
    recovery:"Inspect ambiguous or removed voucher links with the original reference. No automatic journal or bank entry is created.",
    composition:{level:"Workflow",components:[accounts,
      part("net-credit","Statement candidate","Compare the exact USD bank, net amount, reference and direction."),
      part("voucher-clearance","Clearance","Require full voucher allocation and a clearance date. Watch for a later unlink."),
    ],storage:"Record source statement identity, version, line, reference and voucher. Enforce unique active line ownership in the bank adapter.",
    failure:"Hold competing statement rows or removed links. Require an independent balance control to close the period."},
    reference:ref("ReceiptStatement","Verifies a full linkage, wrong row, replay, competing deposits and subsequent unlink."),
    ...chart("Scanning",["Investigate"],[
      ["Scanning","NetDeposit","One exact credit candidate","Candidate","Pin this statement line."],
      ["Candidate","VoucherCleared","Full dated clearance on that line","Linked","Pass the bank proof."],
      ["Candidate","CompetingCredit","Another credit fits the same reference","Investigate","Retain both rows."],
      ["Linked","CompetingCredit","Another matching deposit appears","Investigate","Revoke automatic attribution."],
      ["Linked","Unlinked","The voucher link disappeared","Investigate","Withdraw clearance."],
    ],[
      ["Voucher confirmed","NetDeposit VoucherCleared","Linked","Report only the confirmed line."],
      ["Two candidates","NetDeposit CompetingCredit","Investigate","Do not select the first by date."],
      ["Late second row","NetDeposit VoucherCleared CompetingCredit","Investigate","Reopen the bank check."],
      ["Voucher removed","NetDeposit VoucherCleared Unlinked","Investigate","Retain the original match."],
    ]),
  },
  {
    ...common,id:"erpnext.receivable-sync",title:"ERPNext multi-currency payment allocation and bank reconciliation",pattern:"Split customer receipt",
    summary:"Apply €100 across two sales invoices and check the $110.50 net deposit against ERPNext. Track the $1.50 fee, $2 exchange gain and €20 still due.",
    keywords:common.keywords+" partial invoice settlement FX gain loss charges statement clearance cancellation customer remittance sync",
    invariant:"Synchronise only a fully explained receipt with current book and bank evidence. Reconciliation of the receipt leaves any unpaid invoice balance intact.",
    recovery:"Reopen after invoice drift, cancellation or loss of bank clearance. Keep the original evidence and check the current generation and hold before using any delayed notification.",
    composition:{level:"System",components:[
      part("split-allocation","Remittance","Verify €70 and €30 against two open invoices. Check the $110 carrying value against $112 gross proceeds and $1.50 bank fee."),
      part("ledger-readback","ERP sync","Read the submitted Payment Entry and confirm €0 and €20 outstanding. Forward any withdrawal."),
      part("statement-match","Bank reconciliation","Require one fully linked $110.50 credit to the correct USD account. Propagate later disputes."),
    ],storage:"Commit the approved generation, allocation, book result, bank line, exception and local outbox notice together. Keep the full upstream evidence in versioned source journals.",
    failure:"Hold a withdrawal even if it arrives before the positive evidence. A notification is a request to reread the projection. It authorises no movement of funds or posting."},
    reference:ref("ReceiptClose","Checks both readback orders, stale generations, a changed deposit, cancellation and unlink at every stage. Scope is one two-invoice receipt, not a bank period close."),
    ...chart("AwaitingSplit",["Review"],[
      ["AwaitingSplit","SplitChecked","The remittance and USD amounts balance","Allocated","Start the two readbacks."],
      ["Allocated","LedgerRead","Submitted and outstanding amounts verified","BooksOnly","Await the bank."],
      ["Allocated","BankCleared","Verified bank proof arrived first","BankOnly","Await the ERP."],
      ["BooksOnly","BankCleared","Exact dated clearance arrived","Reconciled","Notify the local projection once."],
      ["BankOnly","LedgerRead","The expected ledger result arrived","Reconciled","Notify the local projection once."],
      ...["AwaitingSplit","Allocated","BooksOnly","BankOnly","Reconciled"].map((s):Edge=>[s,"Withdrawn","Cancellation, balance drift or bank dispute","Review","Retain the evidence and suspend publication."]),
    ],[
      ["Ledger first","SplitChecked LedgerRead BankCleared","Reconciled","Preserve the open €20 receivable."],
      ["Bank first","SplitChecked BankCleared LedgerRead","Reconciled","Report one receipt."],
      ["Early cancellation","Withdrawn","Review","Do not start the readbacks."],
      ["Split invalidated","SplitChecked Withdrawn","Review","Hold this generation."],
      ["Invoice changed","SplitChecked LedgerRead Withdrawn","Review","Recheck the invoices."],
      ["Lost clearance","SplitChecked BankCleared Withdrawn","Review","Investigate the link."],
      ["Cancellation after reconciliation","SplitChecked BankCleared LedgerRead Withdrawn","Review","A delayed reconciliation notice cannot release the hold."],
    ]),
  },
];
