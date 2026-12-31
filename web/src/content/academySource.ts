import type { caseStudy } from "../catalogue/brief.ts";
import { handbook } from "./generated.ts";

// Keep the teaching model separate from the assertions and handlers in the
// native checkout. Select bounded excerpts by their actual source statements.
const selections: Record<string,[start:string, end:string, note:string]> = {
  BackoffMachine: ["let parked = initial.step(.Uncertain", "assert parked.state_cloned().step(wake",
    "The native test sends a timer event after the reply goes missing. The worker ignores it. No second payment command leaves the machine."],
  HandoverMachine: ["let checking = handover.step(.Lost)", "assert checking.step(.Scan(42))",
    "The test uses parcel 42 and an unrelated scan for 24. It rejects both the wrong serial and a second booking before accepting the matching scan."],
  ApprovalMachine: ["let start = ApprovalMachine.Draft", "assert review.step(.Submit(7))",
    "The first submission emits the assignment for edition 7. A second submission for that edition is ignored. The final state alone would miss a second invitation."],
  TransitMachine: ["let first = start.step(.Receipt)", "assert first.step(.Confirmed(7))",
    "The first receipt creates a record. Repeating it does nothing. The later confirmation matches all seven boxes."],
  ArchiveRelease: ["let start = ArchiveRelease.Intake", "assert start.step(41, 10, .Ready)",
    "The test uses archive 41 and base edition 9. An unexpected edition 10 stops this candidate as early as intake."],
  ReferralTask: ["let held = receipt.state_cloned()", "assert held.step(8, .Accept)",
    "Team 8 owns the referral. The test checks that team 7 cannot decide and that only an acceptance by team 8 assigns work."],
  FixPrecedence: ["let full = s.step(.Trade(true, true))", "assert full.state_cloned().step(.Decision(.TooLate))",
    "The whole order has traded. The test rejects a cancellation and accepts the separate response that says the request was too late."],
  SmtpTransfer: ["let lost = waiting.step(.Lost)", "assert lost.state_cloned().step(.Reply(354))",
    "A second 354 response cannot start another transmission once the final outcome is uncertain."],
  OrderSystem: ["let dispatch = funding.step(.Paid(42, 18, 71))", "assert sending.step(.Paid(42, 18, 72))",
    "One payment produces a dispatch instruction. Repeating capture 71 does nothing. Changing it to 72 produces a conflict."],
};

export function nativeSource(item:ReturnType<typeof caseStudy>["item"]) {
  const { symbol, test, file } = item.reference;
  const source = item.excerpt;
  if (symbol === "OrderFulfillmentMachine") {
    const code = handbook.replay.OrderFulfillmentMachine.match(/\.ShipFailed \{ reason \} => \{[\s\S]*?\n {12}\}/)?.[0];
    if (!code) throw Error("Missing shipping refusal handler");
    return {file, code:code.replace(/^ {12}/gm,""), note:"Only an order in Shipping starts this recovery. The handler passes the failure to the code that unwinds completed steps in reverse order."};
  }
  if (symbol === "PaymentSagaMachine" || symbol === "BatchParentMachine") {
    if (!source) throw Error("Missing native handler for " + symbol);
    return {file, code:source.trimEnd(), note: symbol === "PaymentSagaMachine"
      ? "The handler saves the original key. The quiet transition emits no command, so a missing reply cannot trigger another debit."
      : "The parent applies the report to its tracker. A duplicate or stale revision leaves the previous totals alone."};
  }
  const [first,last,note] = selections[symbol];
  const lines = source?.split("\n") ?? [];
  const testLine = lines.findIndex(line => line.startsWith('test "' + symbol + ' '));
  const start = lines.findIndex((line,i) => i>testLine && line.trimStart().startsWith(first));
  const end = lines.findIndex((line,i) => i>=start && line.trimStart().startsWith(last));
  if (testLine<0 || start<0 || end<start || end-start>10) throw Error("Review native example for "+symbol);
  return {file:test, code:lines.slice(start,end+1).map(line=>line.slice(4)).join("\n"), note};
}
