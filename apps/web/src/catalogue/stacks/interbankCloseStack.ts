import { example } from "../protocols.ts";
import type { Edge, Scenario, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/interbank_close_tests.blood";
const facts = [
  ["Wire", "Sender completion and authenticated receiver advice match the approved wire"],
  ["Journal", "The $100 principal and $2 income postings match the isolated book counters"],
  ["Statement", "Both booked rows match the bank account, cursor and journal references"],
] as const;
const states = ["Waiting","WireOnly","JournalOnly","WireJournal","StatementOnly","WireStatement","JournalStatement","Reconciled"];
const edges:Edge[] = [];
const scenarios:Scenario[] = [];

// Arrival order never determines the value of an independent receipt.
// A dispute in any subset also invalidates a previously issued close notice.
for (const [seen,from] of states.entries()) {
  const path:string[] = [];
  for (const [i,[event,guard]] of facts.entries()) {
    const bit = 1 << i;
    if (seen & bit) { path.push(event); continue; }
    const next = seen | bit;
    edges.push([from,event,guard,states[next],next === 7 ? "Publish one local close notice." : "Preserve the receipt and wait for the other sources."]);
  }
  edges.push([from,"Dispute","A bound source contradicts the approved transaction or the saved evidence","Review","Hold publication and identify the conflicting source."]);
  scenarios.push({name:seen===7 ? "Late statement reversal" : "Dispute at "+from,events:[...path,"Dispute"],end:"Review",
    expect:seen===7 ? "Preserve the old notice but reject its delivery after the hold." : "Stop without initiating a wire, credit or return."});
}
for (const [a] of facts) for (const [b] of facts) {
  if (a===b) continue;
  const [c] = facts.find(([event])=>event!==a && event!==b)!;
  scenarios.push({name:a+" then "+b,events:[a,b,c],end:"Reconciled",expect:"Release one close notice after all three proofs, in any order."});
}
edges.push(["Waiting","Incomplete","Pending sender status, missing advice or incomplete book evidence","Waiting","Keep the original case open without sending funds."]);
scenarios.push({name:"No receiver advice",events:["Incomplete"],end:"Waiting",expect:"A payment report alone cannot close the case."});

export const interbankCloseStack:Workflow[] = [{
  id:"banking.interbank-close",industry:"Banking",title:"Fedwire and TigerBeetle interbank reconciliation",
  pattern:"Three-way settlement and journal close",
  summary:"Match a $100 wire to a $102 customer debit, a $2 fee and the correspondent’s statement. A separate $25 credit explains the $125 closing balance.",
  keywords:"Fedwire TigerBeetle tiger beetle interbank settlement reconciliation double entry accounting general ledger nostro correspondent wire camt.053 pacs.008 pacs.002 ISO 20022 bank statement proof reversal",
  owner:"A correspondent sends the wire. Its customer bank controls the deposit and nostro ledger. An independent reconciler joins the three evidence streams.",
  identity:"Freeze the approved relationship between tenant, generation, wire, receiver advice, original payment, transfer pair, nostro account, statement, debit reference and EndToEndId.",
  invariant:"A close requires all three proofs. Equal amounts cannot join unrelated transactions. A later contradiction suspends publication even after the notice has been queued.",
  recovery:"Keep incomplete evidence pending. Restore each accepted receipt after restart. Hold a contradictory close for manual investigation. A return, a fee adjustment and a corrected statement each need their own authority.",
  composition:{level:"System",components:[
    {id:"fedwire.confirm-wire",role:"Settlement evidence",contract:"Use the original admitted instruction. Corroborate the sender status with the receiving participant’s advice under a separate evidence agreement."},
    {id:"tigerbeetle.journal-posting",role:"Approved allocation",contract:"Reconstruct the authorised journal from the settled principal and fee. Use the plan for comparison only."},
    {id:"tigerbeetle.journal-reconciliation",role:"Bank book",contract:"Verify both immutable transfers and the posted counters before the separate incoming credit. The fee stays outside the nostro movement."},
    {id:"camt.statement-footing",role:"Statement continuity",contract:"Carry $200 forward, debit $100, then credit $25. Require the $125 booked close on the mapped statement account."},
    {id:"camt.ledger-match",role:"Independent allocation",contract:"Match the outgoing debit and independent receipt to the frozen pre-allocation journal. Preserve both bank references and the complete report."},
  ],storage:"Commit the binding, receipts, holds and notice intent under one workflow revision. Replay immutable pre-allocation evidence. Fence publication by current revision and deduplicate by intent key. Enforce global assignment of references separately.",
  failure:"These are read-only controls. A pending status or absent row grants no retry. A dispute blocks a delayed close notice. Interbank settlement alone cannot establish beneficiary posting."},
  reference:example("InterbankClose","Composes five workflows with synthetic evidence in all six receipt orders. Local slots stand for authenticated identifiers. The profile assumes an already admitted USD wire and a complete, two-entry same-day report. The SQLite test checks stale notices across restart. Production delivery needs an atomic revision fence.",file,file,"InterbankClose "),
  initial:"Waiting",terminals:["Review"],edges,scenarios,
}];
