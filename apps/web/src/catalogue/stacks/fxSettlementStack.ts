import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/fx_settlement_tests.blood";
const common = {
  industry:"FX settlement",
  identity:"Pin the Airwallex account, conversion ID, approval generation, booking time, maturity instant, sell and buy currencies, exact principal amounts and included fee.",
  owner:"Treasury owns the approved booking. A read-only adapter supplies authenticated conversion, wallet and report observations.",
  keywords:"Airwallex treasury post funding post-funded future dated FX settlement conversion multi currency wallet reconciliation",
};
const papers = {
  timing:["Funding and settlement models","transactional-fx/funding-and-settlement-models"],
  states:["Conversion statuses","transactional-fx/get-started/create-a-conversion/conversion-statuses"],
  rows:["Financial transactions","api/business_accounts/financial_transactions/list"],
  activity:["Balance activity report","banking-as-a-service/reporting/financial-reports/balance-activity-report"],
};
function source(doc:keyof typeof papers, section:string, rule:string, boundary:string):Authority {
  const [title,path]=papers[doc];
  return {publisher:"Airwallex",title,url:"https://www.airwallex.com/docs/"+path,section,rule,boundary};
}
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic GBP, EUR and USD observations use integer minor units. No booking, top-up or payout is issued.",file,file,symbol+" ");
}
function part(slug:string,role:string,contract:string) {
  return {id:"fx."+slug,role,contract};
}
const mandate=part("future-mandate","Approved terms","Require one originally future-dated, post-funded conversion. Reject unrelated identities and hold changes to the approved terms.");

export const fxSettlementMachines:Workflow[] = [
  {
    ...common,id:"fx.future-mandate",title:"Bind a future-dated post-funded conversion",pattern:"Settlement mode selection",
    summary:"Compare the booked deal with the mandate before using the delayed debit timetable.",
    invariant:"Pre-funded and same-day bookings cannot use this two-leg observation schedule. An amendment requires a new approved generation.",
    recovery:"Route another funding mode to its own controls. Retain the previous terms and review any changed date, currency, fee or amount.",
    source:source("timing","Pre-funding workflow, post-funding workflow and settlement timing",
      "Funding mode and value date determine when Airwallex takes the sell funds and makes the buy funds available.",
      "A local mandate covers one already booked conversion. Resolve the account configuration and currency precision before admission."),
    reference:ref("FutureMandate","Checks mode, date, countercurrency, booking ID and amount overflow."),
    ...chart("Verify",["Bound","OtherMode","Amended"],[
      ["Verify","FuturePostFunded","Account and booking both meet the approved profile","Bound","Pass immutable booking terms."],
      ["Verify","OtherTimetable","Pre-funded account or same-day booking","OtherMode","Use the appropriate settlement schedule."],
      ["Verify","ChangedBooking","Matching identity with different economic terms or maturity","Amended","Require an amendment decision."],
    ],[
      ["Future booking","FuturePostFunded","Bound","Pin both wallet legs."],
      ["Immediate deduction","OtherTimetable","OtherMode","Avoid counting an already deducted sell amount."],
      ["Date moved","ChangedBooking","Amended","Preserve the original timetable."],
    ]),
  },
  {
    ...common,id:"fx.settlement-window",title:"Check the account-local FX settlement opening",pattern:"Conversion date boundary",
    summary:"Check a conversion observation against the 09:00 opening for its Airwallex entity. Crossing the boundary permits a status check only.",
    invariant:"The opening is a timing condition. Only actual provider observations can confirm an outcome.",
    recovery:"Recheck the account entity, local date and time-zone conversion if an overdue or settled observation precedes the expected opening.",
    source:source("timing","Settlement timing, future-dated row and account time zones",
      "For post-funded future conversions Airwallex schedules the sell deduction at 09:00 on conversion day. Onboarding location determines the time zone.",
      "A time-zone aware adapter resolves the instant before the decision. Unexpected early outcomes need review, including possible amendments."),
    reference:ref("MaturityCheck","Tests one instant before, at and after opening, an invalid clock and premature outcomes."),
    ...chart("Scheduled",["Due","Ahead"],[
      ["Scheduled","BeforeOpening","Observation precedes maturity without a funding outcome","Scheduled","Keep monitoring."],
      ["Scheduled","OpeningReached","The clock has reached the account-local opening","Due","Compare the current conversion status."],
      ["Scheduled","EarlyOutcome","Settlement or overdue status appears too early","Ahead","Investigate the schedule."],
    ],[
      ["Exact opening","OpeningReached","Due","Permit inspection only."],
      ["Earlier check","BeforeOpening OpeningReached","Due","Do not count elapsed time as a payment."],
      ["Unexpected early settlement","EarlyOutcome","Ahead","Hold the observation."],
    ]),
  },
  {
    ...common,id:"fx.funding-capacity",title:"Assess the sell wallet after previous commitments",pattern:"Sell-side liquidity warning",
    summary:"Compare the available sell balance with the principal and approved included debit fee after allowing for earlier local commitments.",
    invariant:"A shortfall is measured in the sell currency. A covered balance confers no settlement authority.",
    recovery:"Investigate an over-reserved balance separately. Refresh available funds and unfunded commitments before recommending an amount.",
    source:source("timing","Settlement timing, overdue post-funded conversions",
      "Settlement can be delayed by insufficient sell funds. Airwallex considers conversion dates, sufficient balances and creation order when settling overdue conversions.",
      "Prior commitments are an explicit local reserve that still affects the available amount. Exclude amounts already reflected in available funds. This control does not predict provider queue order."),
    reference:ref("ForwardCapacity","Tests exact coverage, a one-penny shortfall, oversubscribed reserves, wrong account and wrong currency."),
    ...chart("Read",["Short","Covered","ReservedElsewhere"],[
      ["Read","AvailableAfterReserve","Free balance covers the expected net debit","Covered","Await provider evidence."],
      ["Read","BelowDebit","A positive shortfall remains","Short","Report the exact gap without transferring funds."],
      ["Read","ReserveExceedsWallet","Earlier reservations exceed available funds","ReservedElsewhere","Resolve conflicting commitments."],
    ],[
      ["Exact cover","AvailableAfterReserve","Covered","No payment instruction."],
      ["One penny short","BelowDebit","Short","Report one penny."],
      ["Overcommitted","ReserveExceedsWallet","ReservedElsewhere","Do not subtract beyond zero."],
    ]),
  },
  {
    ...common,id:"fx.conversion-posting",title:"Classify a financial transaction on an FX conversion",pattern:"Wallet posting validation",
    summary:"Inspect a posted seller debit or buyer credit against the approved account, maturity, direction, currency, amount and fee.",
    invariant:"Only the matching settled row contributes to a leg. A pending entry has no settlement effect. A linked reversal or cancellation stops the match.",
    recovery:"Resolve changed rows and unexpected fees against the original transaction. Never manufacture a balancing entry or count an included charge twice.",
    source:source("rows","List all Financial Transactions · id, source_id, source_type, transaction_type, status, amount, fee and net",
      "The API distinguishes conversion sell, buy and reversal transactions and identifies the source and status of each financial transaction.",
      "The adapter selects CONVERSION sources and joins API IDs to balance activity evidence. This profile permits one included debit fee and no buy fee. Map separately billed fees outside the pair."),
    reference:ref("ForwardPosting","Checks exact net amounts, opposite sign, changed currency, wrong source, maturity, pending status, cancellation and reversal."),
    ...chart("Check",["Pending","Debit","Credit","Withdrawn","Difference"],[
      ["Check","PendingEntry","A normal leg is still pending","Pending","Wait for a settled read."],
      ["Check","SellEntry","Settled sell debit matches principal plus included fee","Debit","Pin the financial transaction ID."],
      ["Check","BuyEntry","Settled buy credit matches the approved purchase","Credit","Pin the credit ID."],
      ["Check","ReversedEntry","Linked cancellation or conversion reversal","Withdrawn","Notify the exception register."],
      ["Check","ChangedEntry","Settled leg fails its financial comparison","Difference","Retain the mismatch."],
    ],[
      ["Pending only","PendingEntry","Pending","No posting proof."],
      ["Included fee","SellEntry","Debit","£800 plus £1.25 gives a debit of £801.25."],
      ["Buy balance","BuyEntry","Credit","Verify €930 independently."],
      ["Correction","ReversedEntry","Withdrawn","Reopen an existing match."],
      ["Fee counted twice","ChangedEntry","Difference","Refuse an inflated debit."],
    ]),
  },
  {
    ...common,id:"fx.posting-pair",title:"Pair the two balance changes for one conversion",pattern:"Distinct transaction identities",
    summary:"Accumulate one debit and one credit from the same conversion in either order. Refuse a reused ID or a competing row in either slot.",
    invariant:"A valid pair has two distinct transaction IDs. An exact duplicate cannot fill a different slot or produce another pair.",
    recovery:"Keep both original row IDs during review. Reject a proof from a different mandate even if its nominal values match.",
    source:source("activity","Report data, Financial Transaction Type and multi-currency reports from version 1.1.0",
      "A multi-currency balance activity report records a sell-currency debit and a buy-currency credit for a conversion.",
      "Use the financial transaction API for distinct row IDs. The source transaction ID is shared. This profile handles one unsplit debit and credit per conversion."),
    reference:ref("ForwardPair","Tests both arrival orders, duplicate rows, a single ID reused across directions, a changed mandate and late conflicts."),
    ...chart("Empty",["Held"],[
      ["Empty","SellLeg","The sell posting arrives first","DebitOnly","Keep the debit ID."],
      ["Empty","BuyLeg","The buy posting arrives first","CreditOnly","Keep the credit ID."],
      ["DebitOnly","BuyLeg","Credit with a distinct ID","Both","Pass the ordered pair."],
      ["CreditOnly","SellLeg","Debit with a distinct ID","Both","Pass the ordered pair."],
      ...["Empty","DebitOnly","CreditOnly","Both"].map((s):Edge=>[s,"PairBreak","Reversal, conflicting ID or failed leg","Held","Retain the evidence for review."]),
    ],[
      ["Debit first","SellLeg BuyLeg","Both","Keep debit and credit in fixed order."],
      ["Credit first","BuyLeg SellLeg","Both","Do not assume chronological delivery."],
      ["Early reversal","PairBreak","Held","Reject later candidates."],
      ["Duplicate debit identity","SellLeg PairBreak","Held","Do not reuse a debit as a credit."],
      ["Competing credit","BuyLeg PairBreak","Held","Retain the first credit."],
      ["Correction after pairing","SellLeg BuyLeg PairBreak","Held","Keep the earlier references."],
    ]),
  },
];

export const fxSettlementStack:Workflow[] = [
  {
    ...common,id:"fx.funding-watch",title:"Monitor an overdue Airwallex conversion without rebooking",pattern:"Post-funding observation",
    summary:"Report insufficient cover while tracking the original conversion. Adding funds never substitutes for an authoritative SETTLED read.",
    invariant:"Keep one watch per immutable booking. Emit settlement evidence once. A later conflicting observation invalidates the result.",
    recovery:"Airwallex owns settlement retries. After a gap, refresh the existing conversion and balances under one reader. A local deadline or missing reply cannot justify a new booking.",
    source:source("states","SCHEDULED, OVERDUE, SETTLED and CANCELLED",
      "OVERDUE indicates insufficient funds after the cut-off. SETTLED confirms wallet settlement.",
      "A local read serial orders coherent snapshots. Stale serials are rejected, conflicting observations enter review and no provider action is attempted."),
    reference:ref("ForwardWatch","Covers an overdue shortfall, restored coverage without settlement, repeated reads, ambiguous timing, cancellation and amended terms."),
    composition:{level:"Workflow",components:[
      mandate,
      part("settlement-window","Opening check","Compare the observation time against the opening resolved for the original value date."),
      part("funding-capacity","Advisory","Report the uncovered amount for an open conversion. Keep the provider status separate from the available balance."),
    ],storage:"Store the original mandate, current read serial, observation time, reported status and advisory. Commit each result and its notice in a single fenced revision.",
    failure:"Reject stale or foreign observations. Hold a conflicting serial, changed mandate, unexpected status regression or cancellation. No automatic booking or funding action."},
    ...chart("Watching",["Held"],[
      ["Watching","GapObserved","The open position lacks full cover","Watching","Notify treasury of the amount."],
      ["Watching","BalanceCovered","The wallet covers an open position","Watching","Continue observing the conversion."],
      ["Watching","ConfirmedSettlement","An exact SETTLED read at or after the opening","Reported","Report the provider outcome once."],
      ["Watching","FundingConflict","Cancelled, contradictory or changed booking","Held","Preserve the original terms."],
      ["Reported","RepeatSettlement","A newer observation confirms the same settlement","Reported","Update the serial quietly."],
      ["Reported","FundingConflict","A later read contradicts the accepted position","Held","Suspend the existing result."],
    ],[
      ["Restored cover","GapObserved BalanceCovered","Watching","Wait for provider settlement."],
      ["Settlement reported","GapObserved BalanceCovered ConfirmedSettlement RepeatSettlement","Reported","No second notice."],
      ["Cancelled before opening","FundingConflict","Held","Investigate the original conversion."],
      ["Amendment after confirmation","ConfirmedSettlement FundingConflict","Held","Keep previous terms for review."],
    ]),
  },
  {
    ...common,id:"fx.wallet-postings",title:"Audit the two wallet legs against a complete conversion report",pattern:"Per-conversion report closure",
    summary:"Check the distinct debit and credit against a complete view of one conversion. A partial report can never certify a pair.",
    invariant:"A report can publish one pair only after both settled IDs and the independent count agree. A later cancellation or reversal requires review.",
    recovery:"Replay the report under its original snapshot. Ignore duplicate observations. Investigate an extra row, incomplete report or newly reversed leg.",
    reference:ref("ForwardJournal","Checks pending rows, both delivery orders, incomplete and excess counts, changed report terms, repeat closure and a later reversal."),
    composition:{level:"Workflow",components:[
      mandate,
      part("conversion-posting","Leg check","Classify each authenticated financial transaction for this source conversion and its balance activity."),
      part("posting-pair","Two-sided control","Keep two distinct IDs. Require complete report coverage before publishing the pair."),
    ],storage:"Keep the scoped report ID, source pages, financial transaction IDs and complete conversion-specific row count. Commit publication and any subsequent hold with the evidence.",
    failure:"The adapter must prove a consistent, complete read across both currencies before closing the report. A single-currency file cannot supply that proof."},
    ...chart("Reading",["Held"],[
      ["Reading","FirstSettledRow","One accepted posting","Partial","Await the opposite leg."],
      ["Partial","OtherSettledRow","Two independently checked IDs","Paired","Wait for report coverage."],
      ["Paired","CompleteReport","The complete snapshot has exactly two rows for this conversion","Published","Publish both row IDs once."],
      ...["Reading","Partial","Paired","Published"].map((s):Edge=>[s,"ReportException","Invalid report, conflicting leg or reversal","Held","Keep original rows and request review."]),
    ],[
      ["Full coverage","FirstSettledRow OtherSettledRow CompleteReport","Published","Return one pair."],
      ["Empty report","ReportException","Held","No evidence for either leg."],
      ["One currency only","FirstSettledRow ReportException","Held","Withhold partial proof."],
      ["Three rows","FirstSettledRow OtherSettledRow ReportException","Held","Investigate excess coverage."],
      ["Reversed posting","FirstSettledRow OtherSettledRow CompleteReport ReportException","Held","Withdraw the previous result."],
    ]),
  },
  {
    ...common,id:"fx.postfunded-settlement",title:"Airwallex post-funded FX settlement and wallet reconciliation",pattern:"Conversion status and two posted legs",
    summary:"Monitor £800 sold for €930 after a funding shortfall. Match the conversion status with a £801.25 debit including a £1.25 fee and an independent €930 credit.",
    invariant:"One exact provider settlement and one complete pair must agree on the approved conversion. No amount of available funds can close the case.",
    recovery:"Keep prior evidence when a conversion is amended or a posting is reversed. Recheck the current generation before consuming a match and require explicit review before any financial correction.",
    reference:ref("ForwardClose","Combines actual workflow outputs in either order, checks stale generations and competing rows, and preserves the original match on reversal. This is a local audit record only."),
    composition:{level:"System",components:[
      part("funding-watch","Provider outcome","Monitor the original post-funded booking. Only a current, matched settlement establishes the provider outcome."),
      part("wallet-postings","Wallet evidence","Provide both row identifiers from a complete two-currency report. Forward any subsequent withdrawal."),
    ],storage:"Keep the original mandate, latest provider observation and wallet row pair. Atomically publish a revisioned audit notice. Check current holds and generation on consumption.",
    failure:"Preserve the previous pair and open one review when either source withdraws evidence. Block delayed notices and never create another conversion from a discrepancy."},
    ...chart("Awaiting",["Review"],[
      ["Awaiting","ProviderSettled","Provider confirms the exact approved conversion","ProviderOnly","Await the financial transactions."],
      ["Awaiting","WalletPair","The two wallet legs are confirmed first","WalletOnly","Await status confirmation."],
      ["ProviderOnly","WalletPair","Both postings agree with the provider record","Matched","Emit one local audit match."],
      ["WalletOnly","ProviderSettled","The provider confirms the booking for these postings","Matched","Emit one local audit match."],
      ...["Awaiting","ProviderOnly","WalletOnly","Matched"].map((s):Edge=>[s,"WithdrawEvidence","Contradiction, reversal or hold for this booking","Review","Retain the prior evidence and investigate once."]),
    ],[
      ["Conversion first","ProviderSettled WalletPair","Matched","Keep both row identifiers."],
      ["Wallet first","WalletPair ProviderSettled","Matched","Wait through an out-of-order read."],
      ["Cancellation first","WithdrawEvidence","Review","Block later evidence."],
      ["Mismatched debit","ProviderSettled WithdrawEvidence","Review","Keep the provider result."],
      ["Amended booking","WalletPair WithdrawEvidence","Review","Keep both wallet rows."],
      ["Late conversion reversal","ProviderSettled WalletPair WithdrawEvidence","Review","Preserve the original match during review."],
    ]),
  },
];
