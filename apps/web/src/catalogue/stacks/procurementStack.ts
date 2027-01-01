import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

function reducer(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/procurement_stack_tests.blood";
  return example(symbol, "Pure local policy over validated Peppol message facts. " + scope, file, file, symbol);
}

export const procurementStack: Workflow[] = [
  {
    id: "procurement.supply-lot", title: "Split a confirmed order into shipment and shortage",
    industry: "Wholesale", pattern: "Order agreement and despatch allocation",
    summary: "Track the first shipment of one unchanged order line. Keep promised units and permanent shortage separate from this lot.",
    keywords: "Peppol supplier fulfilment order response despatch advice shortage outstanding backorder",
    owner: "The supplier order journal owns accepted terms. Its logistics team issues the despatch advice. The local coordinator joins their outbound records.",
    identity: "Pin trading parties, order revision, line ID and unit of measure. Deduplicate each response and advice line by immutable message identity.",
    invariant: "Only AP authorises this unchanged allocation. Require positive despatched units. Sent, future and uncovered units must exactly partition the original quantity.",
    recovery: "Hold early advice until agreement. Request correction for inconsistent quantities. Freeze this lot after allocation and process later shipments against the remaining promise in separate cases.",
    composition: {
      level: "Workflow",
      components: [
        {id:"wholesale.order-response",role:"Establish unchanged terms",contract:"AB records intake only. Use AP for the frozen line. A complete CA goes to negotiation and RE cancels this path."},
        {id:"logistics.despatch-shortfall",role:"Partition the accepted line",contract:"Apply the first advice once. Track(sent, later, gap) includes the permanent shortage even when later is positive."},
      ],
      storage: "Commit the advice line, future balance, gap and Track outbox entry together under the order line revision.",
      failure: "A partial amendment cannot enter negotiation as a complete offer. Hold invalid messages separately without overwriting the accepted line.",
    },
    reference: reducer("SupplyLot","Tests agreement gating and whole-unit subtraction. The adapter checks complete amendment lines and document correlation."),
    ...chart("Offered",["Allocated","Stopped"],[
      ["Offered","AB","Intake acknowledged","Offered","Keep terms open."],
      ["Offered","Early","Advice before agreement","Offered","Defer the advice."],
      ["Offered","AP","Positive line accepted unchanged","Confirmed","Freeze quantity."],
      ["Offered","CA","Complete proposed amendment","Stopped","Request negotiation."],
      ["Offered","RE","Order refused","Stopped","Cancel this allocation."],
      ["Confirmed","Excess","Current or future units exceed open quantity","Confirmed","Reject without reserving units."],
      ["Confirmed","Advice","Positive shipment and bounded future quantity","Allocated","Emit the three quantities once."],
    ],[
      ["Mixed shortage","AB Early AP Advice","Allocated","Six sent and three promised against ten leaves one uncovered."],
      ["Corrected shipment","AP Excess Advice","Allocated","Only the corrected advice consumes units."],
      ["Amended","CA","Stopped","No original lot."],
      ["Rejected","RE","Stopped","No despatch allocation."],
    ]),
  },
  {
    id: "procurement.invoice-journal", title: "Validate invoice delivery and follow buyer status",
    industry: "Enterprise software", pattern: "Technical and business response journals",
    summary: "For partners requiring positive validation evidence, separate technical invoice acceptance from buyer approval and a reported payment.",
    keywords: "ERP Peppol MLR AP PD invoice response validation accounts receivable dispute",
    owner: "The seller gateway owns technical receipts. Receivables owns the business status journal. Requiring validation before processing commercial reports is a local partner rule.",
    identity: "Bind supplier, buyer, invoice ID and submitted document version. Route by message type before interpreting AP or RE. Deduplicate immutable response IDs.",
    invariant: "Technical AP does not approve an invoice. After commercial AP only PD can advance it. A paid report never posts a cash entry.",
    recovery: "Persist early commercial reports in a deferred inbox. Replay in verified order after validation. Escalate missing evidence by deadline. An AB alone cannot satisfy this partner policy.",
    composition: {
      level: "Workflow",
      components: [
        {id:"erp.message-validation",role:"Check each technical receipt",contract:"Classify each envelope independently. AB leaves validation outstanding. A distinct validated AP opens the commercial journal. Explained RE routes to correction."},
        {id:"erp.invoice-response",role:"Track buyer decisions",contract:"Consume AP, explained RE or direct PD after the local gate. Emit RecordReport(invoice) only on PD."},
      ],
      storage: "Keep the technical receipt ledger separate from buyer status. Commit each inbox decision and its correction, dispute or report outbox entry atomically.",
      failure: "Quarantine malformed receipts and prohibited reversals. Resolve conflicting status chronology before releasing deferred messages. Never resubmit on silence.",
    },
    reference: reducer("InvoiceJournal","Tests invoice identity and code sequencing. The adapter checks receipt cardinality, rejection reasons and partner eligibility."),
    ...chart("Submitted",["Disputed","Reported"],[
      ["Submitted","TechnicalAB","Receipt only","Submitted","Keep validation open."],
      ["Submitted","Early","Commercial report before validation","Submitted","Defer without applying."],
      ["Submitted","TechnicalAP","Positive validation for this document","Validated","Open buyer status processing."],
      ["Submitted","TechnicalRE","Explained validation failure","Disputed","Request document correction."],
      ["Validated","AP","Buyer approves","Approved","Record approval only."],
      ["Validated","RE","Buyer rejects with explanation","Disputed","Open a commercial dispute."],
      ["Validated","PD","Buyer reports payment directly","Reported","Forward the report."],
      ["Approved","RE","Reversal after approval","Approved","Reject the reversal."],
      ["Approved","PD","Buyer reports payment after approval","Reported","Forward the report."],
    ],[
      ["Deferred report","TechnicalAB Early TechnicalAP PD","Reported","Apply the deferred report once after validation."],
      ["Late rejection","TechnicalAP AP RE PD","Reported","Preserve approval until reported payment."],
      ["Validation failed","TechnicalRE","Disputed","Correct the document without recording commercial rejection."],
      ["Commercial refusal","TechnicalAP RE","Disputed","Open a dispute without posting funds."],
    ]),
  },
  {
    id: "procurement.trade-case", title: "Wholesale shipment and invoice reconciliation",
    industry: "Wholesale", pattern: "Supplier order to receivables handoff",
    summary: "Connect order acceptance, partial despatch and invoice responses for one supplier lot. Hand the buyer payment report to cash reconciliation.",
    keywords: "procurement supplier order to cash logistics ERP Peppol invoice shipment quantity matching",
    owner: "The supplier ERP owns the lot to invoice link. This local policy supports one issued single-line invoice per shipment. Issuing invoices, proving physical receipt and reconciling cash are separate processes.",
    identity: "Bind tenant, parties, accepted order revision, line, advice line and invoice reference. Enforce uniqueness in both directions. Compare unit, price, currency and immutable document details before admitting an invoice.",
    invariant: "Only this shipment qualifies for matching. Neither future supply nor permanent shortage can inflate invoiced units. A matching buyer report opens reconciliation without settling the account.",
    recovery: "Rebuild pending matches from the inbox and committed allocation. Hold early or mismatched invoices for investigation. Preserve shortage obligations across a dispute and deduplicate reconciliation work by invoice.",
    composition: {
      level: "System",
      components: [
        {id:"procurement.supply-lot",role:"Supply the shipment basis",contract:"Track(sent, later, gap) reserves this advice line. Cancel or Renegotiate maps to Stop. Persist later supply and shortage independently."},
        {id:"procurement.invoice-journal",role:"Follow one matched invoice",contract:"Watch(invoice) attaches to the issued document and replays stored responses. Correct or Dispute maps to Issue. Only RecordReport transfers the case to cash reconciliation."},
      ],
      storage: "Serialise lot reservation and invoice binding under the order line. Persist the case, inbox acknowledgement and outgoing work in one transaction per transition. Keep journal evidence by immutable reference.",
      failure: "Isolate a failed match to its lot. Do not issue replacement invoices or reopen allocations on timeout. Route unresolved cases to an operator with both original documents.",
    },
    reference: reducer("TradeCase","Integration sequences both workflow reducers with a partial shipment and late reversal. External adapters own persistence, value matching and message validation."),
    ...chart("Awaiting",["Review","HandedOff"],[
      ["Awaiting","Stop","Order path cancelled or amended","Review","Investigate without binding an invoice."],
      ["Awaiting","Unbalanced","Split fails quantity conservation","Awaiting","Reject the allocation."],
      ["Awaiting","Track","Positive shipment and conserved split","Matching","Reserve this lot and record outstanding units."],
      ["Matching","Mismatch","Invoice units differ from current shipment","Matching","Hold the invoice outside the journal."],
      ["Matching","Invoice","Issued invoice matches this lot exactly","Monitoring","Watch the invoice."],
      ["Monitoring","Wrong","Report names another invoice","Monitoring","Reject unrelated evidence."],
      ["Monitoring","Issue","Bound invoice needs correction or dispute","Review","Open investigation."],
      ["Monitoring","RecordReport","Bound invoice has a paid report","HandedOff","Request cash reconciliation once."],
    ],[
      ["Partial lot","Track Mismatch Invoice Wrong RecordReport","HandedOff","Match six sent units only. Never mark cash received."],
      ["Corrected split","Unbalanced Track Invoice Issue","Review","Preserve the corrected allocation for investigation."],
      ["No agreement","Stop","Review","No invoice tracking."],
    ]),
  },
];
