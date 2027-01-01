import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Insurance";
const file = "apps/demo/tests/stacks/benefits_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function reconciliation(fields: string, rule: string, boundary: string): Authority {
  return { publisher: "HL7", title: "FHIR R4 · PaymentReconciliation",
    url: "https://hl7.org/fhir/R4/paymentreconciliation.html",
    section: "13.9.3 Resource Content · " + fields, rule, boundary };
}

export const benefitsMachines: Workflow[] = [
  {
    id: "benefits.payer-notice", industry, title: "Payer notice clearing evidence", pattern: "Payment notice projection",
    summary: "Keep notice issuance separate from reported clearing for one provider remittance.",
    keywords: "FHIR R4 PaymentNotice insurer issued cleared paymentStatus insurance provider remittance",
    source: {
      publisher: "HL7", title: "FHIR R4 · PaymentNotice", url: "https://hl7.org/fhir/R4/paymentnotice.html",
      section: "13.8.1 Scope and Usage and 13.8.3 Resource Content · status, payment, amount and paymentStatus",
      rule: "The notice references a PaymentReconciliation and carries a payment amount. Its optional paymentStatus can describe issuance or clearing separately from resource status.",
      boundary: "Local profile maps supported issued and cleared codes on active notices. The binding is illustrative. Reported clearing does not prove receipt in a bank account.",
    },
    owner: "The payer supplies the notice. The provider records the strongest usable evidence for the referenced remittance.",
    identity: "Bind issuer, provider, resolved payment reference and currency. Authenticate resource versions, deduplicate notices and order updates before applying them.",
    invariant: "Issue alone cannot establish clearing. A changed amount under the same case requires review.",
    recovery: "Preserve the last valid notice and resolve missing status with the issuer. A superseding cancellation invalidates the parent revision and requires a separate review.",
    ...chart("Awaiting", ["Cleared","Held"], [
      ...["Awaiting","Issued"].flatMap((from): Workflow["edges"] => [
        [from,"Issue","Active notice reports issuance","Issued","Pin the positive amount."],
        [from,"Unknown","No supported payment status",from,"Keep prior evidence."],
        [from,"Clear","Matching active notice reports clearing","Cleared","Emit the reported amount once."],
        [from,"Invalid","Invalidated notice or inconsistent amount","Held","Quarantine this revision."],
      ]),
    ], [
      ["Issue then clearing","Unknown Issue Issue Unknown Clear","Cleared","Wait for a positive clearing report."],
      ["Direct report","Clear","Cleared","No intermediate issue required."],
      ["Invalid notice","Invalid","Held","No clearing evidence."],
      ["Changed amount","Issue Invalid","Held","Retain initial evidence."],
    ]),
    reference: ref("PayerNotice","Tests reference and amount continuity using synthetic positive minor units. The adapter validates resource status and coding."),
  },
  {
    id: "benefits.remit-envelope", industry, title: "Select a completed remittance revision", pattern: "Resource and outcome eligibility",
    summary: "Separate processing progress from validity before using a payer’s bulk payment total.",
    keywords: "FHIR PaymentReconciliation outcome status queued partial complete paymentAmount remittance",
    source: reconciliation("status, outcome, paymentDate and paymentAmount",
      "A reconciliation carries status, issue date and payment total. Its optional outcome can indicate queued, complete, error or partial processing.",
      "This local profile requires active status, a complete outcome and a positive total. Missing outcome is referred for review. Other valid FHIR profiles may omit it."),
    owner: "The payer controls revision status. Provider intake selects one complete reconciliation snapshot.",
    identity: "Pin payer, payment business identifier, reconciliation resource and current version. Validate payment date and currency in the adapter.",
    invariant: "A partial or queued outcome cannot supply the final allocation total. The first eligible revision seals this selection.",
    recovery: "Reload the latest authenticated version. Never carry a partial total forward. Invalidate superseded parent candidates before filing.",
    ...chart("Awaiting", ["Eligible","Held"], [
      ...["Awaiting","Waiting"].flatMap((from): Workflow["edges"] => [
        [from,"Progress","Active queued or partial revision","Waiting","Keep waiting without freezing a total."],
        [from,"Complete","Active complete revision with positive total","Eligible","Emit the final amount."],
        [from,"Invalid","Inactive, missing outcome, processing error or unsupported total","Held","Refer the resource."],
      ]),
    ], [
      ["Queued then partial","Progress Progress Complete","Eligible","Use only the completed total."],
      ["First response complete","Complete","Eligible","Return one amount."],
      ["Missing outcome","Invalid","Held","No automatic selection."],
      ["Processing failed","Progress Invalid","Held","Do not use provisional amounts."],
    ]),
    reference: ref("RemitEnvelope","Tests active status, optional outcome and amount gates. The source adapter controls version order."),
  },
  {
    id: "benefits.remit-link", industry, title: "Remittance detail commitment linkage", pattern: "Payee and response match",
    summary: "Check that one original allocation points to the intended payer response and provider before counting it.",
    keywords: "FHIR PaymentReconciliation detail identifier predecessor payee response insurer reimbursement",
    source: reconciliation("detail.identifier, detail.predecessor, detail.response and detail.payee",
      "A detail can identify a prior detail, the response committing to the payment and the intended recipient.",
      "The local profile requires these optional identity fields except predecessor. A predecessor indicates related prior detail and is routed to a correction process."),
    owner: "The provider’s document desk verifies the payer response and actual payee against a sealed commitment record.",
    identity: "Use the detail identifier within its issuer namespace. Resolve the full response and payee references against the expected commitment and organisation.",
    invariant: "Only the correct response and payee with a positive original detail identity can produce a verified link.",
    recovery: "Keep missing or ambiguous references out of arithmetic. Recover authoritative documents and start a new reviewed revision for corrections.",
    ...chart("Expecting", ["Linked","Review"], [
      ["Expecting","Match","Original detail matches response and payee","Linked","Emit the verified detail identifier."],
      ["Expecting","Mismatch","Missing or conflicting identity","Review","Hold the detail."],
      ["Expecting","Prior","Predecessor present","Review","Route the related detail to correction review."],
    ], [
      ["Original detail","Match","Linked","Supply one identity."],
      ["Wrong provider","Mismatch","Review","Exclude this detail."],
      ["Related prior allocation","Prior","Review","Avoid double counting."],
    ]),
    reference: ref("RemitLink","Tests typed reference tokens for the expected response and provider. No actual claim records are read."),
  },
  {
    id: "benefits.remit-sum", industry, title: "Two-allocation remittance balance", pattern: "Exact residual comparison",
    summary: "Check two original allocations against one positive remittance total without double counting retransmitted details.",
    keywords: "FHIR PaymentReconciliation paymentAmount detail amount sum minor units insurer bulk remittance",
    source: reconciliation("paymentAmount, detail.identifier and detail.amount",
      "The resource supplies a total payment amount and can include individual amounts allocated to payables.",
      "Exact conservation is local policy for precisely two positive, same-currency original allocations. Fees, adjustments, negative lines, omitted amounts and other cardinalities require separate handling."),
    owner: "The remittance reviewer checks a sealed pair of provider allocations before archiving the comparison.",
    identity: "Bind the total and both distinct detail IDs to one immutable snapshot. Validate the complete manifest and convert exact same-currency amounts to minor units without rounding.",
    invariant: "A duplicate cannot fill the second slot. Compare the second amount to the remaining balance after a valid first amount.",
    recovery: "Restore the first ID and amount together. Reject conflicting duplicates and mismatched totals. Never invent a balancing adjustment.",
    ...chart("Empty", ["Balanced","Review"], [
      ["Empty","First","Positive first allocation below the total","One","Save its ID and amount."],
      ["Empty","Invalid","First allocation cannot leave a positive remainder","Review","Reject the pair."],
      ["One","Duplicate","Same identifier and amount","One","Ignore retransmission."],
      ["One","Exact","Different ID matches the residual","Balanced","Report the original total once."],
      ["One","Mismatch","Conflicting duplicate or wrong remainder","Review","Preserve both records for review."],
    ], [
      ["Replay","First Duplicate Exact","Balanced","Do not add the duplicate."],
      ["No remainder","Invalid","Review","Reject the unsupported split."],
      ["Excess amount","First Mismatch","Review","Avoid an overflowing sum."],
    ]),
    reference: ref("RemitSum","Tests exact residual comparison with unsigned minor units, duplicate IDs and a maximum integer input."),
  },
];

export const benefitsStack: Workflow[] = [
  {
    id: "benefits.remit-match", industry, title: "Match clearing and remittance documents", pattern: "Independent payer evidence",
    summary: "Join a payer’s clearing notice and completed reconciliation in either arrival order.",
    keywords: "insurance FHIR provider bulk remittance reconciliation notice matching",
    owner: "Provider intake correlates the payer’s independently versioned documents.",
    identity: "Require the same issuer, provider, referenced resource and currency. Isolate the case from any replacement revision.",
    invariant: "Only two independently validated and equal positive amounts permit detail review.",
    recovery: "Resume from either document checkpoint. Keep missing evidence outstanding until referral. Never treat retransmission as the other document.",
    composition: {
      level: "Workflow",
      components: [
        { id: "benefits.payer-notice", role: "Notice tracker", contract: "Supply the cleared amount only after status and payment reference validation." },
        { id: "benefits.remit-envelope", role: "Revision selector", contract: "Supply the active complete total for the referenced resource. Report invalid revisions separately." },
      ],
      storage: "Persist distinct evidence references, currency and totals under the candidate key. Commit the detail review request with the completed match.",
      failure: "Hold on contradiction, invalid evidence or an unresolved deadline. Do not allocate from a payment notice alone.",
    },
    ...chart("Open", ["Matched","Review"], [
      ["Open","Notice","Clearing evidence first","Notice","Store notice amount."],
      ["Open","Header","Completed resource first","Header","Store reconciliation amount."],
      ["Open","Exception","Evidence rejected","Review","Refer the case."],
      ...["Notice","Header"].flatMap((from): Workflow["edges"] => [
        [from,"Duplicate","Same document and amount",from,"Keep the existing observation."],
        [from,"Match","Other document confirms the same total","Matched","Request the detail audit."],
        [from,"Exception","Inconsistent or incomplete evidence","Review","Stop the comparison."],
      ]),
    ], [
      ["Notice first","Notice Duplicate Match","Matched","Wait for reconciliation."],
      ["Reconciliation first","Header Duplicate Match","Matched","Wait for clearing."],
      ["Invalid first document","Exception","Review","No detail work."],
      ["Amount changed","Notice Exception","Review","Do not select one amount."],
      ["No notice","Header Exception","Review","Do not assume clearing."],
    ]),
    reference: ref("RemitMatch","Tests both arrival orders under a pre-correlated case and rejects contradictory totals."),
  },
  {
    id: "benefits.allocation-review", industry, title: "Provider allocation evidence review", pattern: "Identity before arithmetic",
    summary: "Verify two distinct commitments before comparing their allocations with the matched remittance total.",
    keywords: "insurance provider allocation review commitments payment detail reconciliation",
    owner: "The provider assigns each detail to an independently verified commitment and owns the pair comparison.",
    identity: "Pin the exact two-detail manifest, payee, two expected commitments, currency and total. Deduplicate by detail identity before aggregation.",
    invariant: "Two different verified links must precede arithmetic. A matching sum cannot excuse the wrong payee or missing evidence.",
    recovery: "Resume from stored links and read the same immutable amounts. Recheck version before reporting. Corrections require a new case.",
    composition: {
      level: "Workflow",
      components: [
        { id: "benefits.remit-link", role: "Commitment verifier", contract: "Run once per expected detail. Supply two distinct original links from the same sealed manifest." },
        { id: "benefits.remit-sum", role: "Allocation comparator", contract: "Read exactly those two amounts and return Balanced only for an exact residual match." },
      ],
      storage: "Journal verified references by manifest position. Commit the comparison request after the second distinct link and retain the checked total.",
      failure: "Reject early balance signals. Refer conflicting links, unsupported corrections or unbalanced totals without altering payer data.",
    },
    ...chart("Linking", ["Verified","Review"], [
      ["Linking","Linked","First verified detail","First","Save its identity."],
      ["First","Duplicate","Same link","First","Keep waiting."],
      ["First","Second","Distinct verified link","Checking","Request exact comparison."],
      ["Checking","Balanced","Matching original total","Verified","Report the checked total."],
      ...["Linking","First","Checking"].map((from): Workflow["edges"][number] =>
        [from,"Exception","Failed link or comparison","Review","Hold the evidence."]),
    ], [
      ["Linked pair","Linked Duplicate Second Balanced","Verified","One result after two verified identities."],
      ["First link absent","Exception","Review","No comparison."],
      ["Wrong second payee","Linked Exception","Review","Keep the original link."],
      ["Bad total","Linked Second Exception","Review","Do not send a verified total."],
    ]),
    reference: ref("AllocationReview","Tests deduplication, early completion and exact total correlation for two detail IDs."),
  },
  {
    id: "benefits.remittance-desk", industry, title: "Provider remittance evidence service", pattern: "Revision-fenced document reconciliation",
    summary: "Assemble an insurance payment evidence file from a clearing notice, one completed remittance and two matched allocations.",
    keywords: "insurance healthcare FHIR R4 PaymentNotice PaymentReconciliation insurer provider evidence administrative audit",
    owner: "Provider administration owns the restricted evidence archive. The payer remains the source of document history. No claim adjudication, bank settlement or ledger posting occurs.",
    identity: "Bind one case revision to the payer, provider, notice and reconciliation versions, matched currency and sealed two-detail manifest. Check current source versions under the archive lock.",
    invariant: "Archive one comparison only after the same revision passes both document and allocation checks. A replacement invalidates the candidate even if its total is unchanged.",
    recovery: "Resume from the last durable child result. Reconcile uncertain archive commits by the candidate key. Preserve superseded records and open a new audit for replacement evidence.",
    composition: {
      level: "System",
      components: [
        { id: "benefits.remit-match", role: "Document intake", contract: "Match the clearing notice and active complete header before emitting the agreed total." },
        { id: "benefits.allocation-review", role: "Allocation reviewer", contract: "Verify both commitments and amounts against that exact total and return the checked amount." },
      ],
      storage: "Keep restricted version references, child receipts and total under a unique case revision. Revalidate current source versions atomically with the archive record.",
      failure: "Conflicting versions and unsupported details remain in review. Never initiate payment, change allocations or mark funds received from document evidence.",
    },
    ...chart("Matching", ["Recorded","Held"], [
      ["Matching","Matched","Current matched documents","Checking","Request the two-detail audit."],
      ["Matching","Hold","Stale or invalid document","Held","Keep the case for investigation."],
      ["Checking","Invalid","Wrong total or revision","Checking","Reject the stale report."],
      ["Checking","Verified","Current revision and matching verified total","Recorded","Archive the evidence once."],
      ["Checking","Hold","Replacement or audit exception","Held","Do not archive a successful match."],
    ], [
      ["Complete review","Matched Invalid Verified","Recorded","File one exact comparison."],
      ["Document conflict","Hold","Held","Skip allocation review."],
      ["Replacement race","Matched Hold","Held","Do not file the superseded revision."],
    ]),
    reference: ref("RemittanceDesk","Integration drives both workflows and all four machines with synthetic payer evidence. Persistence, access control and terminology validation remain external."),
  },
];
