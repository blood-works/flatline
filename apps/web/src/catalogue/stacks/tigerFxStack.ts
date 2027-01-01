import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_fx_tests.blood";
const base = {
  industry: "Banking",
  keywords: "TigerBeetle Tiger Beetle FX foreign exchange multi currency double entry linked transfers liquidity spread settlement USD INR",
  owner: "Treasury approves both amounts and the spread. The ledger adapter authenticates each account mapping, submission and lookup.",
  identity: "Pin the cluster, deal ID, four account records, approved quote, three transfer IDs and batch layout including the independent neighbour.",
};
function ref(symbol: string, scope: string) {
  return example(symbol, scope + " Synthetic observations use local u64 keys and bounded minor units. Preserve full provider IDs and amounts at the adapter boundary.", file, file, symbol + " ");
}
function spec(path: string, title: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "TigerBeetle", url: "https://docs.tigerbeetle.com/" + path + "/", title, section, rule, boundary };
}
function part(name: string, role: string, contract: string) {
  return { id: "tigerbeetle.fx-" + name, role, contract };
}
function decide(initial: string, cases: [event: string, guard: string, end: string, action: string, name: string][]) {
  return chart(initial, cases.map(c => c[2]),
    cases.map(([event, guard, end, action]) => [initial, event, guard, end, action]),
    cases.map(([event,, end, action, name]) => [name, event, end, action]));
}

export const tigerFxMachines: Workflow[] = [
  {
    ...base, id: "tigerbeetle.fx-accounts", title: "Pair liquidity accounts across currency ledgers", pattern: "FX account routing",
    summary: "Debit the payer into the bank’s USD account. Debit the same bank’s INR account to credit the payee.",
    invariant: "Each leg stays on one ledger. The liquidity accounts share a provider and the four account IDs are distinct.",
    recovery: "Reject incomplete bindings. Recheck account ownership and currency assignments before approving another route.",
    source: spec("coding/recipes/currency-exchange", "Currency Exchange", "Data Modeling",
      "Exchange uses two same-ledger account pairs on different ledgers with one liquidity provider.",
      "The owner keys come from a trusted directory. A matching ledger alone does not establish ownership."),
    reference: ref("TbFxAccounts", "Checks mismatched ledgers, a single ledger, conflicting owners and account reuse."),
    ...decide("Inspect", [
      ["WrongCurrencyPair", "Cross-ledger leg or same currency throughout", "WrongLedger", "Reject this exchange route.", "USD account on the INR leg"],
      ["LiquidityMismatch", "Different providers or reused account", "WrongProvider", "Review account ownership.", "Different banks"],
      ["MirroredLiquidity", "Four distinct accounts with a common provider", "Paired", "Retain both currency pairs.", "USD and INR liquidity"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-amounts", title: "Prove the FX debit including a separate spread", pattern: "Integer quote comparison",
    summary: "Check 10,000 US cents principal and 35 cents spread against the approved debit of 10,035 cents. Require exactly 824,214 paise in return.",
    invariant: "Neither a one-unit proceeds change nor a transfer between principal and fee can pass with the same gross debit.",
    recovery: "Reject the revised amounts. Request a fresh treasury decision instead of silently repricing the exchange.",
    source: spec("coding/recipes/currency-exchange", "Currency Exchange", "Example and Spread",
      "Amounts are integers in their respective units. A separate linked transfer can record a spread in the source currency.",
      "This example requires a positive spread. Pricing, quote expiry and rounding occur upstream. The 35 cent fee is illustrative."),
    reference: ref("TbFxAmounts", "Checks quote equality, a shifted spread, lower proceeds and an outsize principal using guarded subtraction."),
    ...decide("Price", [
      ["UnfundedSpread", "Invalid currencies, zero component or debit breakdown mismatch", "InvalidQuote", "Stop before constructing transfers.", "Principal exceeds total"],
      ["RepricedLeg", "Proposal differs from the approved terms", "ChangedTerms", "Require new approval.", "One paise short"],
      ["ExactBreakdown", "Both amounts, ledgers, fee and debit agree", "Exact", "Keep three separately identifiable amounts.", "Approved quote"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-link", title: "Close an FX chain before the next payment", pattern: "Linked event boundaries",
    summary: "Link the principal to the payout and the payout to the spread. End the chain at the fee so the fourth transfer can settle independently.",
    invariant: "Four distinct transfer IDs occupy fixed positions with linked flags true, true, false, false.",
    recovery: "Reject a malformed layout before dispatch. Retain the original layout for reconciliation because a lookup cannot reconstruct the chain.",
    source: spec("coding/linked-events", "Linked Events", "Linked Transfers Example",
      "A linked flag joins an event to its successor. The first clear flag terminates the chain. Independent events may share the request.",
      "The application fixes the order and size of this four-event batch and checks IDs before submission."),
    reference: ref("TbFxLink", "Checks chain termination, separation, ID collisions and missing identifiers."),
    ...decide("Layout", [
      ["RepeatedTransfer", "Two slots share an ID", "DuplicateId", "Stop before submitting reused identities.", "Neighbour repeats source ID"],
      ["EarlyTerminator", "Source or destination has a clear flag", "Split", "Prevent independently committed FX legs.", "Detached spread"],
      ["LinkedNeighbour", "Fee or final event still links forward", "Overrun", "Keep other payments outside this exchange.", "Fee links into payment"],
      ["ClosedSpread", "Only principal and payout link forward", "Closed", "Save the ordered batch manifest.", "Three plus one"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-results", title: "Find the failed leg in a linked FX batch", pattern: "Dense transfer results",
    summary: "Read the first three create_transfers statuses as one chain. Attribute exceeds_credits to the precise leg and leave the fourth result to its owner.",
    invariant: "The fourth result must be consistent with a standalone payment. Within that layout, require three created statuses or one recognised failure with two linked_event_failed siblings.",
    recovery: "Preserve the whole response. Escalate sparse, mixed, existing or unsupported outcomes to reconciliation without resubmission.",
    source: spec("reference/requests/create_transfers", "create_transfers", "Result · status · created, linked_event_failed, linked_event_chain_open and exceeds_credits",
      "Current clients return a result for each event. A failing member prevents creation of its linked peers.",
      "Use client 0.17.0 or later and fresh transfer IDs. Preserve both linked error codes when decoding. Either code in the fourth slot contradicts the saved layout."),
    reference: ref("TbFxResults", "Checks all three failure positions, independent success and failure, sparse replies, duplicates and impossible mixtures."),
    ...decide("Decode", [
      ["ThreeCreated", "Standalone neighbour and all three FX legs created", "AllCreated", "Record the complete chain.", "Neighbour failed"],
      ["PrincipalLimit", "Standalone neighbour, source exceeds credits and peers rolled back", "SourceFailed", "Attribute refusal to the principal.", "Payer short"],
      ["LiquidityLimit", "Standalone neighbour, destination exceeds credits and peers rolled back", "DestinationFailed", "Report a liquidity shortfall.", "Provider short"],
      ["FeeLimit", "Standalone neighbour, spread exceeds credits and peers rolled back", "SpreadFailed", "Record rollback of both preceding legs.", "Fee exceeds remaining balance"],
      ["UnprovedChain", "Wrong count, linked error on the neighbour or unrecognised chain evidence", "Uncertain", "Keep the exchange unresolved.", "Impossible fourth result"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-readback", title: "Match an FX exchange by immutable transfer IDs", pattern: "Transfer lookup reconciliation",
    summary: "Compare three returned postings with the saved deal, ledger, account direction, amount, code and transfer identity in any order.",
    invariant: "A matching total cannot replace a missing spread. Repeated IDs, unexpected rows and changed fields cannot complete the exchange.",
    recovery: "Keep absent rows unresolved. Escalate conflicts with the original request and raw read. Do not create a replacement transfer.",
    source: spec("reference/requests/lookup_transfers", "lookup_transfers", "Event and Result",
      "Lookup by transfer ID returns the stored transfer when present and omits absent transfers.",
      "Local policy requires all three exact postings. Encode the deal key in user_data_128 and validate normal posting flags and remaining metadata in the adapter."),
    reference: ref("TbFxReadback", "Checks reordered results, missing and repeated rows, a different deal and a one-unit amount discrepancy."),
    ...decide("Compare", [
      ["MissingPosting", "Only a strict subset of expected postings found", "Incomplete", "Keep the original effect parked.", "Fee missing"],
      ["MismatchedPosting", "Duplicate, unexpected or altered row", "Conflict", "Preserve the discrepancy for investigation.", "Payout reduced"],
      ["AllPostingsMatch", "Exactly one copy of each expected row", "Matched", "Return the complete lookup evidence.", "Reordered results"],
    ]),
  },
];

const receiptEdges: Edge[] = [
  ["Awaiting", "ChainCreated", "All three FX events created", "Recorded", "Record the exchange once."],
  ["Awaiting", "ChainRolledBack", "Identified limit error and linked failures", "Refused", "Preserve the cause and leave the independent result alone."],
  ["Awaiting", "UnclearReply", "Lost or inconclusive result", "UnknownOutcome", "Park the instruction without dispatch."],
  ["UnknownOutcome", "Inconclusive", "Lost response, partial or conflicting read", "UnknownOutcome", "Retain the original IDs and escalate."],
  ["UnknownOutcome", "ConfirmedSucceeded", "Explicit reconciliation with three matching postings", "Recorded", "Resolve the original instruction."],
];

export const tigerFxStack: Workflow[] = [
  {
    ...base, id: "tigerbeetle.fx-instructions", title: "Prepare a three-transfer currency exchange", pattern: "Treasury instruction validation",
    summary: "Validate the approved account route, price and chain layout together before emitting one immutable batch plan.",
    invariant: "Even a locally valid account pair must match the currencies on the approval. No failed check can produce an instruction.",
    recovery: "Correct the failing input before a new approval. An emitted plan stays bound to its original transfer IDs.",
    composition: { level: "Workflow", components: [
      part("accounts", "Liquidity routing", "Bind the payer and payee to separate ledgers through the same bank."),
      part("amounts", "Quote evidence", "Require the approved gross debit, explicit fee and exact target proceeds."),
      part("link", "Batch boundary", "Fix unique IDs and close the exchange before the next transfer."),
    ], storage: "Commit the order, approval version, cluster, exact amounts and ordered slots with a single fenced intent.",
    failure: "This pure example emits a plan only. The adapter owns approval freshness, account snapshots, dispatch and lease recovery." },
    reference: ref("TbFxInstructions", "Tests all three child decisions, a valid route for the wrong quote currency and duplicate preparation."),
    ...decide("Proposed", [
      ["UnroutableQuote", "Account pair or currency binding fails", "RoutingError", "Reject this account route.", "EUR against USD approval"],
      ["UnapprovedTerms", "Quote check fails", "PriceError", "Require fresh approval.", "Spread changed"],
      ["UnsafeBatch", "Invalid slots or chain flags", "LayoutError", "Withhold the batch.", "Neighbour included"],
      ["ApprovedChain", "All checks passed", "Prepared", "Emit the pinned order once.", "Ready for dispatch"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-receipt", title: "Reconcile an uncertain linked FX posting", pattern: "Batch result and transfer evidence",
    summary: "Identify a successful chain or its failing leg. After a lost reply, require explicit lookup of all three transfer IDs.",
    invariant: "A late creation reply cannot resolve an uncertain exchange. Missing lookup rows never authorise redispatch.",
    recovery: "Read all three original IDs in the same cluster. Persist the evidence and use reconcile_intent only after an authorised decision.",
    composition: { level: "Workflow", components: [
      part("results", "Submission evidence", "Decode the dense reply in batch order and preserve the failing position."),
      part("readback", "Independent confirmation", "Require the exact postings for all three transfer IDs from the pinned order."),
    ], storage: "Journal the correlated response, failing leg, exact transfer projections and operator decision with the fenced attempt.",
    failure: "A duplicate status can describe prior execution. Retain the unknown outcome until the complete evidence is verified." },
    reference: ref("TbFxReceipt", "Tests a fee refusal, isolated neighbour failure, incomplete lookup, late reply and successful reconciliation."),
    ...chart("Awaiting", ["Refused", "Recorded"], receiptEdges, [
      ["Direct result", "ChainCreated", "Recorded", "Accept all three FX postings."],
      ["Fee rejected", "ChainRolledBack", "Refused", "Preserve the spread failure."],
      ["Lost response", "UnclearReply Inconclusive", "UnknownOutcome", "Keep the chain parked."],
      ["Verified transfer set", "UnclearReply ConfirmedSucceeded", "Recorded", "Close with lookup evidence."],
    ]),
  },
  {
    ...base, id: "tigerbeetle.fx-settlement", title: "TigerBeetle multi-currency FX settlement", pattern: "Atomic currency exchange with spread",
    summary: "Convert USD 100.00 into INR 8,242.14 with a separate USD 0.35 spread. Settle the three postings together while another payment shares the request.",
    invariant: "Only one plan can leave the draft. Its original account mapping, price and transfer IDs must survive a lost reply and every subsequent read.",
    recovery: "Park an uncertain result with the exact manifest. Reject a different order or another preparation. Resolve only after a complete matching lookup.",
    composition: { level: "System", components: [
      part("instructions", "Prepare the exchange", "Emit a single approved plan with a closed chain and a separate neighbouring transfer."),
      part("receipt", "Resolve the original order", "Bind the authenticated result or explicit readback to the original plan before advancing."),
    ], storage: "Persist the immutable order and intent before dispatch. Fence the response by attempt and commit the decision with its audit record and outbox.",
    failure: "The ledger chain covers the three postings only. Route the fourth result independently. External bank settlement and ERP publication each need their own confirmation." },
    reference: ref("TbFxSettlement", "Integrates both workflows using a synthetic four-event batch. Checks changed orders, rollback, lost replies and explicit recovery. No live ledger writes."),
    ...chart("Draft", ["Blocked", "Refused", "Recorded"], [
      ["Draft", "PlanRejected", "Preparation failed", "Blocked", "Issue no posting plan."],
      ["Draft", "PlanPinned", "Validated order and batch layout", "Awaiting", "Emit one correlated instruction."],
      ...receiptEdges,
    ], [
      ["Changed payout", "PlanRejected", "Blocked", "Stop before submission."],
      ["Independent failure", "PlanPinned ChainCreated", "Recorded", "Keep the FX receipt."],
      ["Liquidity refusal", "PlanPinned ChainRolledBack", "Refused", "Retain the destination failure and preserve the unrelated success."],
      ["Impossible fourth result", "PlanPinned UnclearReply", "UnknownOutcome", "Withhold settlement until the manifest is reconciled."],
      ["Missing spread", "PlanPinned UnclearReply Inconclusive", "UnknownOutcome", "Do not send another batch."],
      ["Recovered exchange", "PlanPinned UnclearReply ConfirmedSucceeded", "Recorded", "Record the recovered exchange once."],
    ]),
  },
];
