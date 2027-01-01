import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Accounting";
const file = "apps/demo/tests/domains/accounting_tests.blood";
const spec = "https://github.com/XeroAPI/Xero-OpenAPI/blob/154bf85f474d233d4d65d224690774e5e2504b95/xero_accounting.yaml";
function source(lines:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Xero",title:"Xero Accounting API · OpenAPI 21.0.0",url:spec+"#"+lines,section,rule,boundary};
}
function ref(symbol:string, scope:string) {
  return example(symbol, scope+" Synthetic evidence only. No API calls, bank transfers or ledger changes.", file, file, symbol+" ");
}
function part(id:string, role:string, contract:string) {
  return {id:"accounting."+id,role,contract};
}

export const accountingMachines:Workflow[] = [
  {
    id:"accounting.supplier-bill",industry,title:"Xero supplier bill allocation limit",pattern:"Open balance guard",
    summary:"Compare the proposed EUR payment with the current outstanding amount on an authorised supplier bill. A partial payment can leave a balance.",
    keywords:"Xero Accounting API ACCPAY InvoiceID AmountDue accounts payable bill invoice authorisation VOIDED",
    source:source("L22386-L22558","Invoice · Type, Status, CurrencyCode and AmountDue",
      "The invoice distinguishes payables from receivables and carries its currency, current status and remaining balance.",
      "This integration admits only authorised EUR bills and enforces the Payment.Amount ceiling against a fresh bill snapshot."),
    owner:"The Xero organisation owns the bill. A local allocator serialises proposals against that bill.",
    identity:"Bind tenant, InvoiceID, supplier identity, observed revision and a strictly positive amount in EUR cents. Reject unrepresentable decimals at ingestion.",
    invariant:"Only an authorised ACCPAY bill with the exact currency and sufficient remaining balance can emit an allocation candidate.",
    recovery:"Refresh stale evidence. Recheck the available amount before submitting. A closed bill alone cannot identify which payment settled it.",
    reference:ref("XeroBill","Checks bill class, tenant, exact cents, currency and Xero status. The adapter binds the supplier and snapshot version."),
    ...chart("Inspect",["Eligible","Unapproved","Closed","WrongBill","OverLimit"],[
      ["Inspect","WithinDue","EUR ACCPAY, AUTHORISED, positive amount at most AmountDue","Eligible","Emit tenant, bill and proposed cents."],
      ["Inspect","AwaitApproval","DRAFT or SUBMITTED supplier bill","Unapproved","Wait for a new approved snapshot."],
      ["Inspect","BillClosed","PAID, VOIDED or DELETED","Closed","Stop allocation and inspect existing entries."],
      ["Inspect","WrongProfile","Different invoice type or currency","WrongBill","Reject this EUR allocation profile."],
      ["Inspect","Excess","Authorised bill with insufficient AmountDue","OverLimit","Reconcile the residual balance."],
    ],[
      ["Partial allocation","WithinDue","Eligible","Emit the proposed amount without closing the bill."],
      ["Pending approval","AwaitApproval","Unapproved","Withhold clearance."],
      ["Voided bill","BillClosed","Closed","Do not apply a payment."],
      ["Foreign currency","WrongProfile","WrongBill","Request the correct allocation policy."],
      ["One cent over","Excess","OverLimit","Prevent over-allocation."],
    ]),
  },
  {
    id:"accounting.bank-account",industry,title:"Xero payment account selection",pattern:"Tenant-scoped account mapping",
    summary:"Verify that the mapped accounting account is an active EUR bank account before recording a supplier payment.",
    keywords:"Xero AccountID Status ACTIVE ARCHIVED currency bank account chart of accounts",
    source:source("L20416-L20468","Account · AccountID, Type, Status and CurrencyCode",
      "Account records distinguish identity, account type, activity status and currency. Payment enablement is a separate field.",
      "This local profile restricts payment recording to an active EUR BANK account. It excludes non-bank accounts even if enabled for payments."),
    owner:"The accounting administrator owns the approved mapping between the payout source and the Xero bank account.",
    identity:"Pin tenant, immutable AccountID and mapping generation. Do not resolve by display name or account code alone.",
    invariant:"An archived account, a non-bank account or a currency mismatch cannot produce the account receipt.",
    recovery:"Refresh the account mapping under review. Repeat preflight after a change, preserving the original payout identity.",
    reference:ref("XeroAccount","The adapter resolves currency and maps known account type and status values. Missing or unsupported observations must fail closed."),
    ...chart("Inspect",["Approved","Archived","Unsupported"],[
      ["Inspect","ActiveEuroBank","Matching tenant and account, ACTIVE, BANK and EUR","Approved","Return the verified bank account identity."],
      ["Inspect","AccountArchived","The mapped account is archived","Archived","Stop and inspect the mapping."],
      ["Inspect","WrongAccountClass","Active but outside the bank or currency profile","Unsupported","Require a different accounting policy."],
    ],[
      ["Verified account","ActiveEuroBank","Approved","Allow this mapping only."],
      ["Obsolete mapping","AccountArchived","Archived","No fallback to a similar name."],
      ["GBP account","WrongAccountClass","Unsupported","Withhold this same-currency posting."],
    ]),
  },
  {
    id:"accounting.payment-claim",industry,title:"Xero payment idempotency claim",pattern:"Immutable request binding",
    summary:"Reserve one supplier payment instruction. An identical submission returns the existing claim and a changed request freezes it.",
    keywords:"Xero createPayment POST Payments Idempotency-Key duplicate payment invoice request body replay",
    source:source("L11954-L11964","POST /Payments · createPayment and components.parameters.idempotencyKey",
      "The single-payment operation accepts an Idempotency-Key to protect repeated processing.",
      "The application owns the durable payload binding, conflict quarantine and retention. No assumption about a permanent provider deduplication window."),
    owner:"The payment writer serialises the local intent and its immutable provider request before dispatch.",
    identity:"Bind Xero tenant and operation key to bill, bank account, EUR cents and canonical body including payment date. Map to a stable provider key of at most 128 characters.",
    invariant:"The first reservation produces one intent. A changed request under the same key cannot replace it or issue another instruction.",
    recovery:"Preserve the original request and status after a conflict. Reconcile any uncertain effect through independent evidence before further action.",
    reference:ref("XeroClaim","Numeric tokens stand for the full operation key and immutable payload. Durable uniqueness and provider key encoding belong to the writer."),
    ...chart("Ready",["Conflict"],[
      ["Ready","ReservePayment","Positive allocation fields for the intended tenant and key","Claimed","Commit one intent and body binding."],
      ["Claimed","SameRequest","Identical bound fields and body","Claimed","Return the prior claim without a new intent."],
      ["Claimed","ChangedBody","Same tenant and key with different content","Conflict","Freeze the case and retain the original audit entry."],
    ],[
      ["Initial reservation","ReservePayment","Claimed","Produce one intent."],
      ["Duplicate posting","ReservePayment SameRequest","Claimed","Produce no second intent."],
      ["Changed amount","ReservePayment ChangedBody","Conflict","Investigate the discrepancy."],
    ]),
  },
  {
    id:"accounting.payment-observation",industry,title:"Xero payment match and deletion",pattern:"Revocable posting evidence",
    summary:"Check the identified payment against its bill, bank account and both EUR amounts. Withdraw the match when Xero reports a deletion or conflicting data.",
    keywords:"Xero PaymentID PaymentType ACCPAYPAYMENT AUTHORISED DELETED BankAmount accounting reversal reconcile",
    source:source("L23918-L24008","Payment · Invoice, Account, Amount, BankAmount, PaymentType, Status and PaymentID",
      "A payment carries invoice and account references, an invoice amount and bank amount. Its status can be AUTHORISED or DELETED.",
      "Use fresh GET /Payments/{PaymentID} evidence. Equal minor amounts are specific to this EUR-to-EUR example. A deletion is a ledger observation and cannot prove a bank refund."),
    owner:"A tenant-scoped observer reads the existing payment and retains the last matched version.",
    identity:"Require the bound tenant and PaymentID. Verify ACCPAYPAYMENT, InvoiceID and AccountID against the approved mapping. Order fresh reads by observation generation.",
    invariant:"Exactly one match can leave the observer. A conflicting later read or deletion withdraws it and prevents resurrection by stale evidence.",
    recovery:"Refresh the invoice and affected account after withdrawal. Open an exception for the original payout and keep prior links for audit.",
    reference:ref("XeroPayment","Payable denotes an authorised ACCPAYPAYMENT. The boolean records confirmation of both EUR currencies. The adapter authenticates the read and rejects stale generations."),
    ...chart("Locate",["Withdrawn","Disputed"],[
      ["Locate","MatchedPayment","Both IDs and EUR amounts agree with the authorised supplier payment","Matched","Emit the confirmed posting identity."],
      ["Matched","SamePayment","The authorised row still matches","Matched","Suppress a duplicate result."],
      ...["Locate","Matched"].flatMap((from):Workflow["edges"]=>[
        [from,"PaymentDeleted","Current row for this tenant and PaymentID is DELETED","Withdrawn","Withdraw eligibility and retain the reason."],
        [from,"TermsDiffer","Bound payment disagrees on bill, account, currency or amount","Disputed","Withdraw eligibility and alert reconciliation."],
      ]),
    ],[
      ["Repeated observation","MatchedPayment SamePayment","Matched","A single posting match."],
      ["Already deleted","PaymentDeleted","Withdrawn","No live posting."],
      ["Later deletion","MatchedPayment PaymentDeleted","Withdrawn","Revoke the prior match."],
      ["Different bank amount","TermsDiffer","Disputed","Do not silently absorb a fee."],
      ["Changed evidence","MatchedPayment TermsDiffer","Disputed","Reopen the discrepancy."],
    ]),
  },
];

export const accountingStack:Workflow[] = [
  {
    id:"accounting.invoice-preflight",industry,title:"Xero supplier invoice preflight",pattern:"Bill and bank account join",
    summary:"Join a current supplier bill allocation with its approved bank account before reserving a single EUR payment record.",
    keywords:"Xero invoice supplier bill preflight account eligibility payable allocation",
    owner:"The allocator holds the bill reservation and validates both receipts at the same mapping generation.",
    identity:"Use tenant, bill, bank account, EUR cents and a preflight revision. Discard receipts from earlier revisions.",
    invariant:"Neither a bill approval nor a bank account receipt alone can reserve a ledger posting.",
    recovery:"Close a failed assessment. Refresh both reads on a mapping or balance change and reconsider pending reservations before a new assessment.",
    composition:{level:"Workflow",components:[
      part("supplier-bill","Allocation limit","Require an exact tenant, bill and proposed EUR amount from the authorised open balance check."),
      part("bank-account","Posting destination","Require the selected account receipt for that same tenant and mapping."),
    ],storage:"Persist the source versions, bill reservation and approval result together. Invalidate the preflight if either source changes.",
    failure:"Block on either refusal. Reject a mismatched account or amount and do not replace a valid earlier receipt."},
    reference:ref("XeroPreflight","Combines actual allocation and account receipts. The writer must recheck evidence freshness under its own concurrency policy."),
    ...chart("NeedBill",["Cleared","Blocked"],[
      ["NeedBill","BillEligible","Matching supplier bill and requested cents","NeedBank","Await the configured account."],
      ["NeedBank","AccountEligible","The approved account belongs to the same tenant","Cleared","Pass one validated allocation."],
      ["NeedBill","BillRefused","Insufficient, closed or unsupported bill","Blocked","Release no clearance."],
      ["NeedBank","AccountRefused","The mapping is obsolete or unsupported","Blocked","Stop before payment creation."],
    ],[
      ["Ready to reserve","BillEligible AccountEligible","Cleared","Deliver one allocation."],
      ["Voided invoice","BillRefused","Blocked","Prevent a new posting."],
      ["Archived account","BillEligible AccountRefused","Blocked","Do not substitute an account."],
    ]),
  },
  {
    id:"accounting.payment-readback",industry,title:"Xero payment readback after an uncertain write",pattern:"Attribution before publication",
    summary:"Separate a submitted accounting intent from an observed posting. A lost reply requires explicit reconciliation before the payment can be verified.",
    keywords:"Xero API payment lost response idempotency ledger recovery readback UnknownOutcome reconcile_intent deletion",
    owner:"One recovery owner reconciles the original attempt. The accounting observer then verifies its current PaymentID.",
    identity:"Bind tenant, operation, canonical payload, attempt and exact allocation to a uniquely attributable PaymentID. Equal amounts or an optional reference alone are insufficient.",
    invariant:"The readback cannot resubmit a payment. Only a matched current posting emits one receipt. Subsequent withdrawal opens review.",
    recovery:"Retain UnknownOutcome until authoritative attribution excludes competing payments. Under exclusive ownership reconcile_intent explicitly, then read that PaymentID. Escalate ambiguity.",
    composition:{level:"Workflow",components:[
      part("payment-claim","Single intent","Consume the immutable claim once. Any actual request must use the persisted key and payload under the current fenced attempt."),
      part("payment-observation","Independent payment read","Read the identified payment and verify the authorised supplier allocation. Propagate deletion and conflicting observations."),
    ],storage:"Journal the claim, attempt, provider identity and result version. Atomically publish a posting match or withdrawal with the journal update.",
    failure:"An empty search or a late transport reply cannot resolve a lost write. Keep the original parked until explicit adjudication. Never create another payment from readback."},
    reference:ref("XeroReadback","The recovery event assumes prior authoritative reconciliation with a unique payment ID. No provider lookup by idempotency key is assumed."),
    ...chart("Ready",["Held"],[
      ["Ready","IntentClaimed","The original payment intent is durably claimed","Pending","Observe the existing attempt."],
      ["Pending","CreateAcknowledged","Validated creation result supplies PaymentID","Checking","Read this payment independently."],
      ["Pending","ReplyLost","The original submission may have executed","Uncertain","Park the intent."],
      ["Uncertain","NoUniqueProof","A search is inconclusive","Uncertain","Do not redispatch."],
      ["Uncertain","ReconciledPayment","Exclusive reconciliation established the original PaymentID","Checking","Read that exact payment."],
      ["Checking","PostingMatched","Current receipt matches identity and both EUR amounts","Verified","Emit a single accounting receipt."],
      ["Checking","PostingInvalid","Payment deleted or inconsistent","Held","Open a discrepancy."],
      ["Verified","ReceiptReplay","Identical receipt for the pinned payment","Verified","Keep the original match."],
      ["Verified","PostingWithdrawn","Later evidence invalidates the payment","Held","Withdraw the accounting match."],
    ],[
      ["Acknowledged payment","IntentClaimed CreateAcknowledged PostingMatched ReceiptReplay","Verified","Publish once after readback."],
      ["Ambiguous response","IntentClaimed ReplyLost NoUniqueProof","Uncertain","Keep the original claim."],
      ["Recovered write","IntentClaimed ReplyLost ReconciledPayment PostingMatched","Verified","Link the existing payment."],
      ["Failed verification","IntentClaimed CreateAcknowledged PostingInvalid","Held","No payment link."],
      ["Deleted after verification","IntentClaimed CreateAcknowledged PostingMatched PostingWithdrawn","Held","Send the prior match to review."],
    ]),
  },
  {
    id:"accounting.payment-register",industry,title:"Xero supplier payment register",pattern:"Payables integration",
    summary:"Record a separately evidenced EUR supplier payout against one Xero bill. Reconcile lost replies and reopen exceptions if an accounting entry disappears.",
    keywords:"Xero supplier payouts accounts payable accounting integration EUR ledger bill payment register",
    owner:"The payables service owns the payout-to-ledger link. Treasury supplies independent payout evidence. Xero owns its ledger objects.",
    identity:"Bind one immutable business case and payout to the Xero tenant, InvoiceID, AccountID, EUR cents, original request and eventual PaymentID.",
    invariant:"A case can publish one accounting link. A later deletion suspends reliance on that link. No ledger result initiates or repeats a bank payment.",
    recovery:"Keep the original payout and accounting history. Reconcile uncertain writes before linking. Investigate deletions and mismatches without automatic replacement.",
    composition:{level:"System",components:[
      part("invoice-preflight","Allocation","Match an approved EUR bill and bank account to the payout under the current tenant and version."),
      part("payment-readback","Ledger journal","Consume one reservation, resolve any uncertainty and emit a verified accounting receipt or a withdrawal for the same operation."),
    ],storage:"Commit allocation, unique payout binding and accounting intent atomically. Store each verified link and its outbox notice together. Preserve withdrawn links in audit history.",
    failure:"Stop before creation if preflight fails. Freeze a disputed link and route the provider entry and original payout to separate reconciliation owners."},
    reference:ref("XeroRegister","Drives both workflows with synthetic EUR payout evidence. This example excludes FX valuation, bank settlement, batch payments and journal adjustments."),
    ...chart("Pending",["Blocked","Review"],[
      ["Pending","AllocationCleared","Exact approved bill and account for this payout","Tracking","Reserve one ledger instruction."],
      ["Pending","AllocationRefused","Preflight failed","Blocked","Keep the payout unallocated."],
      ["Tracking","LedgerReceipt","Matching operation and amount with an attributable PaymentID","Recorded","Link the payment."],
      ["Tracking","AllocationDisputed","The independent payment read failed","Review","Investigate the allocation."],
      ["Recorded","LinkReplay","Same operation, payment and amount","Recorded","Do not publish a second link."],
      ["Recorded","LinkWithdrawn","A later observation invalidates the matched entry","Review","Retain the link in history and open a discrepancy."],
    ],[
      ["Matched once","AllocationCleared LedgerReceipt LinkReplay","Recorded","One active accounting link."],
      ["Preflight fails","AllocationRefused","Blocked","No accounting intent."],
      ["Payment mismatch","AllocationCleared AllocationDisputed","Review","Do not claim the payout was recorded."],
      ["Posting deleted","AllocationCleared LedgerReceipt LinkWithdrawn","Review","Review the original payout without replay."],
    ]),
  },
];
