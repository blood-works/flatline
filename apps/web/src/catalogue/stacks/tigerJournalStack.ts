import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_journal_entry_tests.blood";
const base = {
  industry: "Banking",
  keywords: "TigerBeetle Tiger Beetle general ledger double entry bookkeeping accounting journal nostro cash liability fee income interbank settlement reconciliation",
  owner: "The bank’s controller approves the posting rules and earned fee. Operations independently confirms external settlement before journal preparation.",
  identity: "Keep the bank, cluster, settlement reference, payment, USD ledger, three account mappings, opening counters and both immutable transfer IDs together.",
};
function ref(symbol: string, scope: string) {
  return example(symbol, scope + " Synthetic US cents and local ID slots model an isolated three-account book. Keep full provider identifiers and amounts in the adapter.", file, file, symbol + " ");
}
function spec(path: string, title: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "TigerBeetle", url: "https://docs.tigerbeetle.com/" + path + "/", title, section, rule, boundary };
}
function part(name: string, role: string, contract: string) {
  return { id: "tigerbeetle.journal-" + name, role, contract };
}
function decide(initial: string, cases: [event: string, condition: string, end: string, action: string, name: string][]) {
  return chart(initial, cases.map(c => c[2]),
    cases.map(([event, condition, end, action]) => [initial, event, condition, end, action]),
    cases.map(([event,, end, action, name]) => [name, event, end, action]));
}

export const tigerJournalMachines: Workflow[] = [
  {
    ...base, id: "tigerbeetle.journal-mandate", title: "Choose the bank’s side of the journal", pattern: "Account classification",
    summary: "Debit the customer deposit liability. Credit the bank’s cash held with its correspondent and credit the earned fee to income.",
    invariant: "The liability, asset and income accounts must have distinct IDs on one ledger. The customer and the bank view the same deposit differently.",
    recovery: "Reject missing payment or ledger keys. Resolve classification errors against the approved chart of accounts before posting.",
    source: spec("coding/financial-accounting", "Financial Accounting", "Types of Accounts and Keeping Accounts in Balance",
      "A bank owes customer deposits. Debits reduce liabilities, while credits reduce assets and increase income.",
      "The bank supplies authoritative role mappings. This example assumes a positive nostro asset and an earned fee with no tax component."),
    reference: ref("TbJournalMandate", "Checks reversed roles, reused accounts, missing identity and a foreign ledger."),
    ...decide("Inspect", [
      ["InvalidBookRoute", "Account missing, repeated or in another ledger", "BadRoute", "Withhold the cross-account journal.", "EUR account on a USD settlement"],
      ["WrongNormalSide", "A mapped account has the wrong economic role", "Reversed", "Review the bank perspective.", "Liability used as cash"],
      ["BankRolesBound", "Distinct deposit, nostro and income accounts", "Authorised", "Preserve these three role assignments.", "Approved account map"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-split", title: "Balance the customer charge against two credits", pattern: "Compound journal footing",
    summary: "Check that the USD 102.00 debit covers exactly USD 100.00 of principal and USD 2.00 of fees within the funded opening balance.",
    invariant: "Both credit components must be positive. Subtract principal from gross only after proving the subtraction is safe.",
    recovery: "Investigate mismatched terms or funding before recording the customer charge. Escalate an already settled payment to the controller.",
    source: spec("concepts/debit-credit", "Debit/Credit: The Schema for OLTP", "The Language of Business for Centuries",
      "Each debit requires an equal credit. A compound entry must preserve that equality across its constituent transfers.",
      "This funded example requires two positive credits and excludes overdrafts. Real-time limits and holds need separate ledger controls."),
    reference: ref("TbJournalSplit", "Checks missing fee, inadequate opening funds, a balanced split and the u64 overflow boundary."),
    ...decide("Verify", [
      ["UnbalancedCharge", "Nonpositive component or principal and fee do not explain gross", "Unbalanced", "Refuse the proposed amounts.", "Fee omitted from debit"],
      ["ChargeExceedsOpening", "The debit exceeds opening customer funds", "Overdrawn", "Escalate the uncovered charge.", "One cent short"],
      ["TwoCreditsFoot", "Exact funded principal and income split", "Balanced", "Preserve all three approved amounts.", "USD 102 charge"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-link", title: "Bind the bank fee to the principal posting", pattern: "Single debit with multiple credits",
    summary: "Represent one compound journal as two transfers. Link the principal to the fee and close the chain on the second row.",
    invariant: "Require two fresh, distinct transfer identities in one ordered request. Neither credit may be submitted independently.",
    recovery: "Stop an invalid plan before dispatch. After a lost response, preserve the original IDs and reconcile both rows.",
    source: spec("coding/recipes/multi-debit-credit-transfers", "Multi-Debit, Multi-Credit Transfers", "One-to-Many Transfers · Single Debit, Multiple Credits",
      "A common debit account can fund several credits through linked transfers. The final transfer ends the chain.",
      "This application fixes the order to principal then fee. A durable registry must establish ID freshness before dispatch."),
    reference: ref("TbJournalLink", "Checks an ID collision, early termination, an open final link and a complete pair."),
    ...decide("Inspect", [
      ["JournalIdCollision", "Either ID is missing or both match", "Collision", "Reject ambiguous posting identities.", "Fee repeats the cash ID"],
      ["UnlinkedPrincipal", "First transfer does not link forward", "Detached", "Prevent separate fee execution.", "Independent principal"],
      ["FeeStillLinked", "Final transfer links beyond the request", "OpenChain", "Stop the open chain.", "Missing terminator"],
      ["ClosedJournalPair", "Distinct IDs and only the first flag set", "Atomic", "Retain the exact two-transfer manifest.", "Principal then fee"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-proof", title: "Verify the two journal postings by ID", pattern: "Immutable journal evidence",
    summary: "Read the two original transfers. Match each payment key, ledger, debit, credit, amount, code and link flag regardless of return order.",
    invariant: "Two copies of the principal cannot prove the fee. A matching balance alone cannot identify a payment.",
    recovery: "Keep missing rows unresolved. Isolate duplicate or conflicting identities and preserve the original transfer evidence.",
    source: spec("reference/requests/lookup_transfers", "lookup_transfers", "Event and Result",
      "Lookup returns the stored transfer for an existing ID and omits an absent ID.",
      "The adapter verifies ordinary posted transfers and unused metadata. This profile stores the payment reference in user_data_128 and uses distinct business codes."),
    reference: ref("TbJournalProof", "Checks reversed order, missing fees, duplicate IDs, changed linkage and the wrong transfer code."),
    ...decide("Match", [
      ["FewerJournalRows", "Only a valid subset of transfers is visible", "Missing", "Leave the original intent open.", "Principal without fee"],
      ["JournalRowMismatch", "Duplicated, changed or unexpected posting", "Conflict", "Preserve the discrepancy.", "Cash code applied to fee"],
      ["BothEntriesIdentified", "One exact transfer per original ID", "Proven", "Pass the posting evidence to reconciliation.", "Reordered rows"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-controls", title: "Detect extra turnover behind a balanced net position", pattern: "Posted and pending control totals",
    summary: "Compare all six posted counters and require zero pending movement. An extra debit and credit can cancel in net income while changing turnover.",
    invariant: "The isolated book starts with equal cash debits and deposit credits. Only the expected customer debit and two credits may change.",
    recovery: "A shared account needs attributed transaction history. Do not infer a payment from overlapping account observations.",
    source: spec("reference/account", "Account", "debits_posted, credits_posted, debits_pending and credits_pending",
      "TigerBeetle separates posted debits and credits from reservations that remain pending.",
      "The trusted reader supplies one complete isolated snapshot. This fixture excludes concurrent unrelated activity and starts with zero income and no holds."),
    reference: ref("TbJournalControls", "Catches a net-neutral extra posting, an outstanding hold, incomplete reads and unisolated activity."),
    ...decide("Review", [
      ["MissingControlCut", "The snapshot lacks a required account", "Incomplete", "Request the complete account set.", "Partial read"],
      ["UnattributedTurnover", "Overlapping activity or pending amounts", "Contaminated", "Require attributed evidence.", "Concurrent reservation"],
      ["PostedCounterDrift", "At least one posted counter differs", "Drift", "Escalate the unexplained movement.", "Offsetting fee entries"],
      ["SixCountersTie", "All posted and pending counters agree", "Tied", "Retain the independently checked account evidence.", "Clean control book"],
    ]),
  },
];

const terms = [
  part("mandate", "Account ownership", "Validate three distinct bank-side roles on the approved currency ledger."),
  part("split", "Amount control", "Check exact principal, earned fee and gross customer debit against the opening position."),
  part("link", "Atomicity", "Bind distinct transfer IDs to one closed chain, with the fee last."),
];
const proofEdges: Edge[] = [
  ["Awaiting", "JournalProven", "Both rows and all account controls agree", "Recorded", "Publish the original payment reference once."],
  ["Awaiting", "JournalConflict", "Transfer, account identity or posted counters conflict", "Disputed", "Hold publication for investigation."],
  ["Awaiting", "InsufficientEvidence", "Missing transfer or inconclusive control read", "UnknownOutcome", "Preserve the original order and suppress dispatch."],
  ["UnknownOutcome", "Inconclusive", "Evidence remains incomplete or contradictory", "UnknownOutcome", "Escalate without creating new transfers."],
  ["UnknownOutcome", "ConfirmedSucceeded", "Explicit reconciliation proves both transfers and account controls", "Recorded", "Close the original posting."],
];

export const tigerJournalStack: Workflow[] = [
  {
    ...base, id: "tigerbeetle.journal-posting", title: "Prepare a compound bank journal", pattern: "Approved double-entry instruction",
    summary: "Check account roles, approved split and chain layout before emitting one posting order. A balanced change to the fee still needs new approval.",
    invariant: "Posting terms match the approved settlement amounts individually. A valid total cannot hide changed principal or fee terms.",
    recovery: "Resolve a rejected posting with the controller. An upstream settled payment remains a reconciliation obligation even when the journal is blocked.",
    composition: { level: "Workflow", components: terms,
      storage: "Commit the final settlement reference, approved terms, opening account positions and ordered transfer identities with the intent.",
      failure: "The reducer prepares an instruction only. A trusted executor owns the fenced dispatch after independent settlement confirmation." },
    reference: ref("TbJournalPosting", "Tests changed terms with unchanged total, wrong account roles, detached fee and duplicate preparation."),
    ...decide("Proposed", [
      ["BookPolicyFailed", "Account classification or identity fails", "WrongBook", "Return the book for correction.", "Wrong income account"],
      ["ChargePolicyFailed", "Terms differ, fail to balance or exceed opening funds", "WrongAmount", "Block the changed entry.", "Fee substitution"],
      ["PostingPairUnsafe", "Transfer identities or links fail", "UnsafeChain", "Withhold both instructions.", "Detached fee"],
      ["JournalApproved", "All three policies pass", "Prepared", "Emit the original order once.", "Ready to post"],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-reconciliation", title: "Reconcile the compound journal to account controls", pattern: "Posting and balance reconciliation",
    summary: "Compare the original posting mandate against transfer readback and an independent account snapshot. Keep an uncertain write parked until both agree.",
    invariant: "Posting evidence and account evidence must cover the same immutable order. Neither source can replace the other.",
    recovery: "Keep contradictory evidence attached to the unresolved intent. Require an authorised reconcile_intent decision for a lost response.",
    composition: { level: "Workflow", components: [...terms,
      part("proof", "Posting evidence", "Reconstruct the expected credit destinations and codes from the original saved order."),
      part("controls", "Counter evidence", "Tie deposit, correspondent cash and fee income movements to an isolated opening position."),
    ], storage: "Retain both original transfer records, raw account counters, observation boundaries and the signed reconciliation decision.",
    failure: "Conflicting evidence prevents publication. Missing evidence never permits a new dispatch, even if the current account totals appear correct." },
    reference: ref("TbJournalReconciliation", "Tests missing and conflicting reads, a different account, invalid orders, counter drift and explicit successful reconciliation."),
    ...chart("Awaiting", ["Disputed", "Recorded"], proofEdges, [
      ["Direct proof", "JournalProven", "Recorded", "Release one verified payment reference."],
      ["Conflicting account", "JournalConflict", "Disputed", "Prevent publication."],
      ["Missing fee", "InsufficientEvidence Inconclusive", "UnknownOutcome", "Keep the original intent parked."],
      ["Recovered pair", "InsufficientEvidence ConfirmedSucceeded", "Recorded", "Accept the complete authorised evidence."],
    ]),
  },
  {
    ...base, id: "tigerbeetle.journal-system", title: "TigerBeetle double-entry journal for a settled bank payment", pattern: "Commercial bank ledger and reconciliation",
    summary: "Book a USD 100.00 payment and USD 2.00 fee. From a USD 200.00 opening balance, the bank retains USD 100.00 in cash, owes USD 98.00 to the depositor and recognises USD 2.00 of income.",
    invariant: "One order produces at most one dispatch and one publication. Require the debit to deposits, both linked credits and matching account controls.",
    recovery: "Reconcile the original transfer IDs after a lost reply. Keep incomplete evidence parked and escalate disputes before any separately approved correction.",
    composition: { level: "System", components: [
      part("posting", "Prepare the journal", "Bind the externally settled amount and earned fee to the approved accounts and IDs."),
      part("reconciliation", "Release the record", "Publish only after exact payment evidence agrees with the account movement."),
    ], storage: "Persist the original approved order and dispatch ticket before posting. Commit the reconciled state, audit evidence and publication outbox atomically.",
    failure: "This system records a completed external settlement. It cannot settle an interbank payment or establish external finality from local balances." },
    reference: ref("TbBankJournal", "Composes both workflows and checks lost replies, altered payments, missing postings and duplicate publication."),
    ...chart("Draft", ["Blocked", "Disputed", "Recorded"], [
      ["Draft", "JournalWithheld", "Any preparation check fails", "Blocked", "Investigate without sending either leg."],
      ["Draft", "OrderEmitted", "One valid order returned", "Awaiting", "Persist the single compound instruction."],
      ["Awaiting", "DispatchLost", "No definitive creation response", "UnknownOutcome", "Retain both identities for explicit reconciliation."],
      ...proofEdges,
    ], [
      ["Fee changed", "JournalWithheld", "Blocked", "Keep the instruction local."],
      ["Complete journal", "OrderEmitted JournalProven", "Recorded", "Release the reconciled reference."],
      ["Wrong payment", "OrderEmitted JournalConflict", "Disputed", "Investigate conflicting identities."],
      ["No postings", "OrderEmitted InsufficientEvidence", "UnknownOutcome", "Reject balance-only proof."],
      ["Lost reply", "OrderEmitted DispatchLost Inconclusive", "UnknownOutcome", "No further dispatch."],
      ["Late proof", "OrderEmitted DispatchLost ConfirmedSucceeded", "Recorded", "Publish once with explicit evidence."],
    ]),
  },
];
