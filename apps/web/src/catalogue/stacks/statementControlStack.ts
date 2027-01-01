import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/statement_control_tests.blood";
const base = {
  industry:"Banking",
  keywords:"ISO 20022 camt.053 camt053 bank statement nostro reconciliation cash management SEB booked balance debit credit OPBD CLBD",
  owner:"The servicing bank reports bookings. Treasury verifies statement continuity. Finance owns the independent asset ledger and allocation register.",
  identity:"Pin one bank and tenant channel, account, currency, reporting day, statement ID and sequence. Keep each bank reference with its end-to-end mapping.",
};
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic USD cents illustrate generic statement fields. This example makes no claim about SEB support for USD wires. An adapter validates XML, dates, complete coverage and stable ID mappings.",file,file,symbol+" ");
}
function spec(section:string,rule:string,boundary:string):Authority {
  return {publisher:"SEB",title:"ISO 20022 Message Implementation Guidelines · camt.053 · 15.2.0.0",
    url:"https://webapp.sebgroup.com/mb/mblib.nsf/a-u/321528F5409E8610C1257E4D0047549E/%24FILE/SEB_MIG_ISO20022XML_Camt_B2C.pdf",
    section,rule,boundary};
}
function decide(initial:string, rows:[string,string,string,string,string][]) {
  return chart(initial,rows.map(row=>row[2]),
    rows.map(([event,guard,end,action])=>[initial,event,guard,end,action]),
    rows.map(([event,,end,action,name])=>[name,event,end,action]));
}
function part(name:string,role:string,contract:string) { return {id:"camt."+name,role,contract}; }
const booking = part("booking","Statement direction","Require booked rows in the reporting currency and day. Preserve the reversal flag separately from the sign.");

export const statementControlMachines:Workflow[] = [
  {
    ...base,id:"camt.booking",title:"Read the sign of a booked bank entry",pattern:"Statement reversal semantics",
    summary:"Use CdtDbtInd to sign a movement. RvslInd describes a cancellation and leaves the reported direction intact.",
    invariant:"A debit reversing an earlier credit still decreases the statement balance. A credit reversing a debit still increases it.",
    recovery:"Quarantine invalid magnitudes, dates, currencies and non-booked rows. Keep reversals available for balance proof and separate correction review.",
    source:spec("§2 · 2.78–2.82 · Amt, CdtDbtInd, RvslInd, Sts and BookgDt",
      "The guide reports booked entries with BOOK status. DBIT on a reversal identifies a prior credit.",
      "This daily profile requires positive magnitudes in signed 64-bit cents and the expected booking date. It excludes batches and other currencies."),
    reference:ref("CamtBooking","Tests both directions and both reversal signs, unsupported status, magnitude, currency and date."),
    ...decide("Read",[
      ["OutsideProfile","Wrong date, amount, currency or status","Unsupported","Hold the statement.","Pending movement"],
      ["DebitEntry","Ordinary DBIT","Debit","Subtract the magnitude.","Outgoing transfer"],
      ["CreditEntry","Ordinary CRDT","Credit","Add the magnitude.","Incoming payment"],
      ["Cancellation","RvslInd is true","Reversal","Use the current sign and flag the correction.","Returned debit"],
    ]),
  },
  {
    ...base,id:"camt.sequence",title:"Carry the last booked balance into the next statement",pattern:"Statement continuity",
    summary:"Compare the electronic delivery sequence and reporting day to the last accepted window. Tie the new opening to the previous close.",
    invariant:"A skipped sequence, repeat of the immediately preceding statement ID or broken balance carry blocks advancement. Reject evidence for another account.",
    recovery:"Fetch missing statements in order. Review sequence resets and corrected reports against the archived channel before resuming.",
    source:spec("§2 · 2.1–2.5, 2.10 and Bal/Tp · Stmt/Id, ElctrncSeqNb, FrToDt, Acct, OPBD and CLBD",
      "The statement identifies the account and report. An optional electronic sequence describes delivery order. Opening and closing booked balances have distinct codes.",
      "The example assumes an agreed consecutive sequence within one channel epoch and one daily report per published day. The check compares adjacent IDs. Require a registry covering the whole epoch and agree reset rules with the bank."),
    reference:ref("CamtSequence","Checks stale and missing sequences, adjacent ID reuse, changed account, non-advancing date and broken carry."),
    ...decide("Check",[
      ["OlderOrSame","Sequence at or behind the cursor","Stale","Withhold the cursor update.","Replayed report"],
      ["OutOfOrder","Missing predecessor, repeated adjacent ID or non-advancing date","Gap","Review the sequence history.","Missing day in stream"],
      ["OpeningChanged","Opening differs from the prior close","BrokenCarry","Investigate the missing movement.","One cent missing"],
      ["Continuous","Next sequence, later day and exact carry","Consecutive","Pass this report to the total check.","Next daily statement"],
    ]),
  },
  {
    ...base,id:"camt.roll-forward",title:"Recompute the booked closing balance",pattern:"Checked balance roll-forward",
    summary:"Add each signed entry to the opening booked balance in statement order. Check the calculated close against CLBD.",
    invariant:"Every intermediate sum must fit. An available balance or credit line cannot substitute for a booked closing amount.",
    recovery:"Retain the original statement on overflow or discrepancy. Confirm all pages, currency scales and balance codes before reprocessing.",
    source:spec("§2 · Bal/Tp, 2.34–2.35 and 2.78–2.79 · balances and entry amounts",
      "The guide distinguishes opening, closing booked and available balances and identifies the direction of amounts with CRDT or DBIT.",
      "Recomputing the close is a local control. The adapter supplies signed OPBD and CLBD amounts and exactly two entries from a complete report."),
    reference:ref("CamtRoll","Tests a negative close, discrepancy, overflow and underflow in the running sum."),
    ...decide("Sum",[
      ["Unrepresentable","Either addition exceeds the supported range","Overflow","Suspend the calculation.","Intermediate overflow"],
      ["CloseDiffers","Computed balance differs from CLBD","Difference","Retain a balance exception.","One-cent break"],
      ["CloseAgrees","Every signed amount accounted for","Agrees","Return the computed balance.","Overdraft reconciles"],
    ]),
  },
  {
    ...base,id:"camt.reference",title:"Prevent duplicate statement allocations",pattern:"Bank and journal reference uniqueness",
    summary:"Check both statement entries and both local payment mappings for missing or repeated identifiers. Compare them with the allocation history.",
    invariant:"One booked reference cannot close two payments. A local posting already linked to another statement cannot be consumed again.",
    recovery:"Resolve ambiguous references against authenticated payment records. Check both bank and local keys again in the allocation transaction.",
    source:spec("§2 · 2.84 and 2.148 · Ntry/AcctSvcrRef and TxDtls/Refs/EndToEndId",
      "SEB describes an entry booking reference shared across statement and notification messages and an end-to-end identifier from the payment.",
      "These fields can be optional. The profile requires both and maps them into scoped slots. Uniqueness and prior allocation checks are local controls."),
    reference:ref("CamtReference","Checks duplicate local payments, repeated bank rows, missing references, historical allocations and account scope."),
    ...decide("Check",[
      ["MissingId","Any required identifier is absent","Missing","Stop automatic pairing.","Unreferenced booking"],
      ["RepeatedId","Reference or payment key repeats within the window","Duplicate","Quarantine both rows.","Duplicated bank entry"],
      ["PreviouslyLinked","Either posting or booking is already allocated","Consumed","Keep the original allocation.","Earlier import"],
      ["Unused","Both reference sets are present and unused","Unique","Pass the independent ledger rows.","Two distinct bookings"],
    ]),
  },
  {
    ...base,id:"camt.ledger-pair",title:"Match a bank booking to the local nostro asset leg",pattern:"Exact cross-ledger pairing",
    summary:"Select the local entry by bank reference and verify the payment reference, settled status, amount and accounting side independently of row order.",
    invariant:"A statement debit reduces the local asset through a credit. A statement credit requires a local asset debit.",
    recovery:"Investigate changed amounts or signs against the source journal. Route reversals and unsettled candidates for separate review.",
    source:spec("§2 · 2.78–2.81, 2.84 and 2.148 · entry amount, direction, status and references",
      "A statement reports the booked amount, the bank direction and references that can link it to the originating payment.",
      "Opposite asset-side accounting and settled-only matching are local policy. The mapping is pre-established independently. A debit alone cannot prove beneficiary settlement."),
    reference:ref("CamtPair","Tests reversed local ordering, unmatched references, direction and value drift, reversals and unsettled items."),
    ...decide("Inspect",[
      ["NoUniqueLink","Neither or both rows match, or payment reference differs","Unmapped","Require a verified crosswalk.","Changed end-to-end ID"],
      ["Ineligible","Reversal, unsupported booking or unavailable posting","Exception","Keep the movement open.","Unsettled payment"],
      ["Discrepancy","Amount or asset direction differs","Different","Raise a ledger discrepancy.","Credit posted as debit"],
      ["ExactLink","References and eligible opposing amounts match","Exact","Return the exact local posting.","Confirmed outgoing transfer"],
    ]),
  },
];

export const statementControlStack:Workflow[] = [
  {
    ...base,id:"camt.statement-footing",title:"Prove a complete camt.053 statement balance",pattern:"Daily statement validation",
    summary:"Start at the last accepted close, interpret every booked movement and compare the result to the next reported close.",
    invariant:"A reversal contributes to the total in its reported direction. A balanced file still needs independent ledger matching.",
    recovery:"Keep the prior cursor until every entry has been matched. Investigate skipped statements, unsupported rows and balance breaks separately.",
    composition:{level:"Workflow",components:[
      part("sequence","Continuity","Check the channel, next delivery number, date and previous close."),booking,
      part("roll-forward","Balance proof","Apply both signed entries and require the exact closing booked balance."),
    ],storage:"Preserve the prior cursor and immutable statement including the reported balances, all pages and both entries.",
    failure:"No partial import on arithmetic failure or missing coverage. A balanced result alone cannot update the cursor."},
    reference:ref("CamtFooting","Passes the complete report only after continuity and totals agree. Tests reversal sign and broken coverage."),
    ...decide("Inspect",[
      ["ChainBroken","Delivery or opening checks fail","Discontinuous","Request the missing history.","Skipped sequence"],
      ["BadRow","A movement is outside the accepted profile","InvalidBooking","Check the original report.","EUR row in USD statement"],
      ["BadClose","Arithmetic fails or calculated close differs","OutOfBalance","Hold both entries.","Reversal counted twice"],
      ["BalancedReport","Both entries explain the close","Balanced","Submit the original statement for matching.","USD 200 less 100 plus 25"],
    ]),
  },
  {
    ...base,id:"camt.ledger-match",title:"Reconcile both statement legs to settled journal entries",pattern:"Complete ledger coverage",
    summary:"Require an independent match for the outgoing payment and the incoming receipt. A pair of offsetting errors can leave the bank balance correct.",
    invariant:"Both references must be distinct, unused and matched. No ordinary settlement receipt can consume a reversal.",
    recovery:"Trace a correction to its original booking. Resolve every missing reference and value discrepancy before committing either allocation.",
    composition:{level:"Workflow",components:[booking,
      part("reference","Exclusivity","Verify independent posting identities and prior allocations in the same ledger window."),
      part("ledger-pair","Journal comparison","Look up both rows independently, even when the local order differs."),
    ],storage:"Read the complete unmatched ledger window and prior reference allocations consistently. Keep both payment IDs with the statement receipt.",
    failure:"Consumes a balanced report with one debit followed by one credit. Other shapes need separate handling. This comparison cannot advance the statement cursor."},
    reference:ref("CamtMatch","Tests duplicate references, reversal review and a changed second posting that prevents any receipt."),
    ...decide("Compare",[
      ["UnsafeMapping","Absent, duplicate or already used reference","ReferenceConflict","Review both allocations.","Duplicate bank ID"],
      ["ReversalPresent","A row reverses an earlier booking","Correction","Find the original allocation.","Reversed credit"],
      ["PairingFailed","Either leg lacks a valid match or shape","Unmatched","Withhold both links.","Wrong receipt amount"],
      ["BothMatched","Two independent settled journal matches","Matched","Return both links in one receipt.","Journal in opposite order"],
    ]),
  },
  {
    ...base,id:"camt.statement-control",title:"Daily USD nostro statement reconciliation",pattern:"Statement and journal close",
    summary:"Reconcile a $200 opening balance, a $100 outgoing transfer and a $25 receipt to a $125 close. Verify both local ledger entries before advancing.",
    invariant:"Only one receipt can close this statement window. An arithmetic match cannot hide two offsetting ledger errors.",
    recovery:"Park exceptions at the previous close. Ignore exact statement replay and reject altered evidence for a sealed window. Resolve corrections separately.",
    composition:{level:"System",components:[
      part("statement-footing","Statement proof","Check that the next complete statement connects to the previous booked balance."),
      part("ledger-match","Allocation proof","Validate both postings against that exact report. Publish only a complete pair."),
    ],storage:"Compare the cursor revision and reserve the statement ID, both bank references and both journal keys in one transaction. The adapter must enforce statement ID uniqueness across the full channel epoch. Persist the sealed report, next cursor, receipt and outbox event together.",
    failure:"One case covers one complete two-entry statement. Preserve rejected documents in an exception journal. Reconciliation cannot issue a payment or confirm a beneficiary credit."},
    reference:ref("CamtDesk","Restores a sealed window from JSON. Tests exact replay, altered evidence, offsetting discrepancies, a reversal and a previously linked booking."),
    ...chart("Ready",["Review","Reconciled"],[
      ["Ready","StatementBreak","Balance or continuity checks fail","Review","Keep the previous close."],
      ["Ready","LedgerBreak","Balance holds but both ledger matches are not established","Review","Withhold both allocations."],
      ["Ready","AllVerified","Statement and journal checks succeed","Reconciled","Seal the report and emit one receipt."],
    ],[
      ["One-cent difference","StatementBreak","Review","Stop the close."],
      ["Offsetting differences","LedgerBreak","Review","Protect both journal rows."],
      ["Nostro closed","AllVerified","Reconciled","Record the two links and the $125 close."],
    ]),
  },
];
