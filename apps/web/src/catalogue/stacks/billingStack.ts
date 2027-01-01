import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Finance operations";
const file = "apps/demo/tests/stacks/billing_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function rule(code: string, fields: string, meaning: string, boundary: string): Authority {
  return { publisher: "OpenPeppol", title: "Peppol BIS Billing 3.0 · " + code,
    url: "https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/" + code + "/",
    section: code + " · " + fields, rule: meaning, boundary };
}

export const billingMachines: Workflow[] = [
  {
    id: "billing.line-net", industry, title: "Invoice line net control total", pattern: "Ordered line accumulation",
    summary: "Verify the declared invoice line subtotal against every net line amount in a sealed document.",
    keywords: "Peppol BIS Billing BR-CO-10 BT-106 BT-131 invoice LineExtensionAmount subtotal",
    source: rule("BR-CO-10","BT-106 and BT-131","The declared sum of invoice line net amounts must equal the sum across the invoice lines.",
      "One nonempty invoice with exact nonnegative hundredths. Signed lines, credit notes and higher precision require separate handling."),
    owner: "The invoice reader seals the document and owns ordered line extraction.",
    identity: "Bind the document digest, currency, expected line count and one-based positions from the same parsed invoice.",
    invariant: "Each position contributes exactly once. A matching partial sum cannot satisfy a missing line.",
    recovery: "Checkpoint count and accumulated value together. Resume at the next position from the same immutable document. Hold oversized or mismatched totals.",
    ...chart("Reading", ["Matched","Review"], [
      ["Reading","Line","Next position and representable sum","Reading","Add the exact net amount."],
      ["Reading","Invalid","Duplicate, gap or early seal","Reading","Reject without changing the sum."],
      ["Reading","Seal","All lines consumed and declared sum agrees","Matched","Emit the net total."],
      ["Reading","Mismatch","Overflow or discrepant final declaration","Review","Refer the document."],
    ], [
      ["Duplicate scan","Line Invalid Line Seal","Matched","Count each of two lines once."],
      ["Incomplete manifest","Line Invalid","Reading","Block early closure."],
      ["Bad subtotal","Line Mismatch","Review","Do not advance."],
    ]),
    reference: ref("LineNetProof","Tests a sealed manifest, duplicate positions, arithmetic overflow and exact final sum."),
  },
  {
    id: "billing.exclusive-total", industry, title: "Document charges and allowances", pattern: "Tax-exclusive amount comparison",
    summary: "Compare the verified net line sum with the declared total excluding VAT after document-level adjustments.",
    keywords: "Peppol BIS BR-CO-13 BT-107 BT-108 BT-109 allowances charges TaxExclusiveAmount",
    source: rule("BR-CO-13","BT-109, BT-107, BT-108 and invoice line net amounts",
      "The amount excluding VAT reflects the line net total plus document charges less document allowances.",
      "Assumes independently validated adjustment totals. Omitted totals map to zero. Negative subtotals or unrepresentable intermediate sums require review."),
    owner: "Accounts payable verifies declared adjustments separately from line-level discounts.",
    identity: "Pin the verified line evidence, document allowance and charge totals, currency and declared exclusive amount.",
    invariant: "Never apply a line adjustment twice. Check the charge addition before subtraction and preserve exact units.",
    recovery: "Reload both adjustment totals for the same document. Route inconsistent or unsupported sums to review without altering the invoice.",
    ...chart("Checking", ["Matched","Review"], [
      ["Checking","Equal","Adjusted total equals declaration","Matched","Return the exclusive amount."],
      ["Checking","Different","Declared amount differs","Review","Keep the discrepancy."],
      ["Checking","Range","Unsupported intermediate amount","Review","Stop arithmetic."],
    ], [
      ["Mixed adjustments","Equal","Matched","One hundred plus five less ten gives ninety-five."],
      ["Reversed signs","Different","Review","Do not accept an inflated subtotal."],
      ["Excess allowance","Range","Review","Avoid unsigned underflow."],
    ]),
    reference: ref("ExclusiveProof","Uses nonnegative hundredths and guards both arithmetic bounds. Adjustment extraction is external."),
  },
  {
    id: "billing.inclusive-total", industry, title: "Document currency VAT total selection", pattern: "Single currency tax total",
    summary: "Require exactly one VAT total in the document currency before checking the gross invoice amount.",
    keywords: "Peppol BR-CO-15 TaxInclusiveAmount TaxTotal TaxAmount currencyID BT-110 BT-112",
    source: rule("BR-CO-15","DocumentCurrencyCode, TaxTotal and TaxInclusiveAmount",
      "The test requires one tax amount matching the document currency. The gross amount combines the exclusive total and that tax amount.",
      "This comparison consumes supplied VAT totals only. The adapter selects all matching amounts and excludes totals in other currencies. No rate or liability determination."),
    owner: "The invoice validator owns currency selection and the arithmetic comparison.",
    identity: "Bind the document currency code, all matching TaxTotal observations, verified exclusive amount and declared gross.",
    invariant: "Two matching currency totals are ambiguous even if their sum agrees. A missing VAT total cannot stand in for zero.",
    recovery: "Reparse the original currency identifiers and retain both matching and excluded totals for review. Do not convert or merge amounts.",
    ...chart("Checking", ["Matched","Review"], [
      ["Checking","Equal","Exactly one matching tax total and correct gross","Matched","Return the inclusive total."],
      ["Checking","Ambiguous","Missing or multiple matching totals","Review","Hold the currency evidence."],
      ["Checking","Different","Wrong gross or negative difference","Review","Record an arithmetic discrepancy."],
    ], [
      ["Single VAT total","Equal","Matched","Accept the exact difference."],
      ["Duplicate currency","Ambiguous","Review","Do not combine duplicates."],
      ["Gross mismatch","Different","Review","Do not emit gross evidence."],
    ]),
    reference: ref("InclusiveProof","Compares gross less exclusive against one exact VAT value without summing potentially overflowing integers."),
  },
  {
    id: "billing.payable-proof", industry, title: "Prepayment and signed rounding comparison", pattern: "Residual due amount",
    summary: "Verify the amount due against gross, prepaid amount and the direction of the rounding adjustment.",
    keywords: "Peppol BR-CO-16 PayableAmount PrepaidAmount PayableRoundingAmount BT-113 BT-114 BT-115",
    source: rule("BR-CO-16","BT-112 through BT-115","The payable amount deducts prepayment from the gross invoice amount and incorporates signed rounding.",
      "Nonnegative gross and payable amounts with prepayment no greater than gross. Absent prepayment and rounding map to zero. Overpayments require separate review."),
    owner: "The invoice review service compares declared amounts without moving funds.",
    identity: "Bind gross evidence, original prepaid amount, explicit rounding sign and magnitude, currency and declared payable amount.",
    invariant: "Rounding direction must agree with the difference between the declared amount due and the unpaid balance.",
    recovery: "Preserve the original signed adjustment and compare again only on a verified revision. Never insert a balancing value.",
    ...chart("Checking", ["Matched","Review"], [
      ["Checking","Equal","Residual and signed adjustment agree","Matched","Emit the payable amount."],
      ["Checking","Different","Wrong adjustment magnitude or sign","Review","Preserve all values."],
      ["Checking","Overpaid","Prepayment exceeds gross","Review","Refer the unsupported case."],
    ], [
      ["Round down","Equal","Matched","Keep the exact payable value."],
      ["Sign reversed","Different","Review","Do not silently negate rounding."],
      ["Overpayment","Overpaid","Review","Avoid negative arithmetic."],
    ]),
    reference: ref("PayableProof","Tests both adjustment directions, zero balance and large values with guarded differences."),
  },
  {
    id: "billing.invoice-terms", industry, title: "Positive invoice balance terms", pattern: "Conditional document requirement",
    summary: "Check for a due date or payment terms only when the verified payable balance is positive.",
    keywords: "Peppol BR-CO-25 DueDate PaymentTerms BT-9 BT-20 positive balance",
    source: rule("BR-CO-25","BT-115, BT-9 and BT-20",
      "A positive amount due requires a payment due date or payment terms.",
      "Checks presence after syntax validation. A zero balance does not trigger this rule. This example does not interpret payment conditions."),
    owner: "The accounts payable intake desk records the presence of the required document fields.",
    identity: "Check the same invoice revision and currency as the verified payable amount. Keep original due date and terms evidence.",
    invariant: "Either field suffices for a positive balance. A missing field cannot block a zero balance under this rule alone.",
    recovery: "Retain the missing-field finding for correction. Never derive a due date from local defaults.",
    ...chart("Checking", ["Satisfied","Missing"], [
      ["Checking","Present","Positive balance with date or terms","Satisfied","Return checked balance."],
      ["Checking","Zero","Nothing due","Satisfied","Record no requirement under this rule."],
      ["Checking","Absent","Positive balance and neither field","Missing","Request document review."],
    ], [
      ["Terms without date","Present","Satisfied","Accept one valid alternative."],
      ["Fully prepaid","Zero","Satisfied","Do not invent a payment date."],
      ["Both absent","Absent","Missing","Do not clear the document."],
    ]),
    reference: ref("InvoiceTerms","Tests date and terms independently on a positive balance and verifies zero is exempt."),
  },
];

export const billingStack: Workflow[] = [
  {
    id: "billing.invoice-build", industry, title: "Verify invoice total dependencies", pattern: "Chained arithmetic evidence",
    summary: "Carry one verified invoice subtotal through document adjustments and the gross VAT comparison.",
    keywords: "Peppol accounts payable invoice procurement subtotal allowances tax total evidence",
    owner: "The invoice validator owns the sequence of dependent comparisons.",
    identity: "Pin the sealed document, currency and line manifest. Include the input subtotal with every downstream result.",
    invariant: "A gross result cannot be accepted unless its base agrees with the prior verified exclusive amount.",
    recovery: "Resume from the last valid evidence pointer. Hold mismatches and rebuild the entire chain for a corrected document.",
    composition: {
      level: "Workflow",
      components: [
        { id: "billing.line-net", role: "Line reviewer", contract: "Supply the complete verified line sum." },
        { id: "billing.exclusive-total", role: "Adjustment reviewer", contract: "Return an exclusive total tied to the supplied net amount." },
        { id: "billing.inclusive-total", role: "Gross reviewer", contract: "Compare the matching document currency VAT amount with the verified exclusive total." },
      ],
      storage: "Keep separate evidence records for line, adjusted and gross totals with their input versions. Commit one gross signal.",
      failure: "Reject results computed from a different base. Route unsupported or discrepant arithmetic to document review.",
    },
    ...chart("Lines", ["Verified","Held"], [
      ["Lines","Net","Line proof complete","Adjusting","Check document adjustments."],
      ["Adjusting","Exclusive","Same verified line sum","Tax","Compare VAT and gross."],
      ["Tax","Inclusive","Same exclusive base","Verified","Report the verified gross."],
      ...["Lines","Adjusting","Tax"].map((from): Workflow["edges"][number] =>
        [from,"Problem","Comparison failed or unsupported","Held","Preserve the discrepancy."]),
    ], [
      ["All totals agree","Net Exclusive Inclusive","Verified","Emit one gross amount."],
      ["Missing lines","Problem","Held","No adjustment check."],
      ["Invalid charge","Net Problem","Held","Do not compare gross."],
      ["Duplicate tax total","Net Exclusive Problem","Held","Do not issue a gross result."],
    ]),
    reference: ref("InvoiceBuild","Tests sequence and amount dependencies. Each signal carries the original calculation base."),
  },
  {
    id: "billing.payment-review", industry, title: "Verify invoice balance documentation", pattern: "Balance-dependent terms review",
    summary: "Determine whether the checked unpaid amount carries sufficient payment terms evidence.",
    keywords: "accounts payable procurement payment terms conditions prepayment signed rounding",
    owner: "The document reviewer checks arithmetic before determining field requirements.",
    identity: "Bind gross, prepayment, rounding and original terms to the same document and comparison policy.",
    invariant: "Only the verified payable amount can determine the terms requirement. Do not substitute gross.",
    recovery: "Restore the checked balance before accepting a terms reply. Preserve the original document and refer inconsistent amounts.",
    composition: {
      level: "Workflow",
      components: [
        { id: "billing.payable-proof", role: "Balance comparator", contract: "Verify the original gross and declared balance including signed rounding." },
        { id: "billing.invoice-terms", role: "Terms reviewer", contract: "Check field presence for that exact balance and report it unchanged." },
      ],
      storage: "Persist the checked due amount and terms request together. Return the original gross reference with the result.",
      failure: "Hold unsupported overpayment, arithmetic mismatch or absent required terms without modifying source data.",
    },
    ...chart("Amount", ["Verified","Held"], [
      ["Amount","Due","Matching verified gross and balance","Terms","Check conditions for that balance."],
      ["Amount","Problem","Balance comparison failed","Held","Preserve the failure."],
      ["Terms","Satisfied","Same balance satisfies presence rule","Verified","Return checked balance."],
      ["Terms","Problem","Missing required terms","Held","Refer the missing fields."],
    ], [
      ["Supported balance","Due Satisfied","Verified","Report without initiating payment."],
      ["Overpayment","Problem","Held","Skip terms review."],
      ["Missing date and terms","Due Problem","Held","No successful comparison."],
    ]),
    reference: ref("PaymentReview","Tests original gross and payable amount correlation independently."),
  },
  {
    id: "billing.invoice-audit", industry, title: "Supplier invoice arithmetic audit", pattern: "Revision-bound intake report",
    summary: "Record five Peppol Billing comparisons for one nonnegative supplier invoice before accounts payable review.",
    keywords: "procurement ERP AP Peppol BIS Billing 3 UBL invoice arithmetic document intake",
    owner: "The procurement intake desk owns a limited comparison report. It neither certifies full Peppol compliance nor posts or pays invoices.",
    identity: "Bind supplier, invoice number, immutable revision, currency and exact hundredths. Require validated UBL structure and independently checked component amounts.",
    invariant: "File one result only after the gross and payable comparisons agree on the same current revision. A correction invalidates outstanding work.",
    recovery: "Restore child receipts using the document key. Reconcile uncertain archive writes before repeating. Treat replacements as independent revisions and preserve prior findings.",
    composition: {
      level: "System",
      components: [
        { id: "billing.invoice-build", role: "Total chain", contract: "Provide the verified gross and supporting line, allowance, charge and tax evidence." },
        { id: "billing.payment-review", role: "Balance chain", contract: "Verify the amount due against that gross and check conditional fields." },
      ],
      storage: "Journal immutable source references and intermediate values. Recheck the current revision atomically with filing a unique comparison result.",
      failure: "Unsupported signed totals, credit notes, conflicting revisions and missing prerequisites require separate review. No automatic correction or payment follows.",
    },
    ...chart("Totals", ["Filed","Held"], [
      ["Totals","Gross","Current gross proof","Balance","Start the payable comparison."],
      ["Totals","Problem","Totals failed or source replaced","Held","Retain the document."],
      ["Balance","Verified","Current revision and matching gross","Filed","Archive the five comparisons."],
      ["Balance","Problem","Terms failed or revision changed","Held","Stop filing and refer."],
    ], [
      ["Verified balance","Gross Verified","Filed","Archive once without financial posting."],
      ["Invalid total","Problem","Held","Do not start balance checks."],
      ["Replaced invoice","Gross Problem","Held","Never file superseded findings as current."],
    ]),
    reference: ref("InvoiceAudit","Integration executes both workflows and all five comparisons including negative rounding. The example assumes a validated snapshot, not raw XML."),
  },
];
