import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_recovery_tests.blood";
const base = {
  industry:"Banking",
  keywords:"TigerBeetle tiger beetle book transfer double entry ledger bank payment idempotency duplicate debit crash lost reply reconciliation create_transfers lookup_transfers",
  owner:"The payment service owns the approved instruction and its journal. TigerBeetle owns the immutable transfer. The reader authenticates the cluster and correlates each result.",
  identity:"Pin tenant, payment, generation, cluster, ledger, both accounts, full 128-bit transfer ID and amount, metadata, code and attempt.",
};
function ref(symbol:string,scope:string) {
  return example(symbol,scope+" One ordinary single-phase posting in integer ledger units. The Blood tests supply synthetic ledger evidence.",file,file,symbol+" ");
}
function spec(path:string,title:string,section:string,rule:string,boundary:string):Authority {
  return {publisher:"TigerBeetle",url:"https://docs.tigerbeetle.com/"+path+"/",title,section,rule,boundary};
}
function part(name:string,role:string,contract:string) {
  return {id:"tigerbeetle."+name,role,contract};
}
function decide(initial:string,cases:[string,string,string,string,string][]) {
  return chart(initial,[...new Set(cases.map(c=>c[2]))],
    cases.map(([event,guard,to,action])=>[initial,event,guard,to,action]),
    cases.map(([event,,to,action,name])=>[name,event,to,action]));
}
const binding = part("transfer-binding","Payment identity","Keep every transfer field and the original approval together. Never narrow the high half of a provider ID.");
const create = "reference/requests/create_transfers";

export const tigerRecoveryMachines:Workflow[] = [
  {
    ...base,id:"tigerbeetle.transfer-binding",title:"Bind an approved book transfer",pattern:"Single-phase payment terms",
    summary:"Encode tenant, payment and generation in transfer metadata. Reject reserved IDs, same-account postings and unintended two-phase fields.",
    invariant:"Only a positive, unflagged transfer with the original ownership fields reaches the account reader.",
    recovery:"Stop before submission. Correct invalid terms at the source and obtain a fresh approval.",
    source:spec("reference/transfer","Transfer","Fields by mode and field constraints",
      "A single-phase transfer debits and credits distinct accounts. A normal transfer has no pending ID or timeout. Zero and the maximum unsigned 128-bit value are reserved IDs.",
      "The application assigns metadata and requires positive amounts and zero flags. Wide integers use two u64 fields in the local journal."),
    reference:ref("TigerBinding","Tests invalid IDs, cross-tenant substitution, pending fields and a nonzero high half."),
    ...decide("Proposed",[
      ["Reserved","Transfer or account ID is reserved","InvalidId","Reject the identifier.","All bits set"],
      ["Unsupported","Terms violate the single-phase profile","InvalidTerms","Withhold the instruction.","Wrong tenant"],
      ["Valid","All immutable fields satisfy the profile","Bound","Retain the exact instruction.","High half set"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.account-route",title:"Verify both ledger endpoints",pattern:"Directed ledger membership",
    summary:"Compare the authenticated debit and credit accounts with the proposed transfer. Even two accounts on the same ledger may belong to the wrong one.",
    invariant:"Cluster, ordered account IDs and both ledger numbers must match the instruction.",
    recovery:"Reload the account mapping. Use a linked exchange for currency conversion across ledgers.",
    source:spec(create,"create_transfers","accounts_must_have_the_same_ledger and transfer_must_have_the_same_ledger_as_accounts",
      "Both accounts must share a ledger, and the transfer must specify that ledger.",
      "Cluster routing, account authorisation and currency mapping belong to the application. Account lookup does not reserve funds."),
    reference:ref("TigerRoute","Exercises wrong cluster, substituted account and one or both ledgers changed."),
    ...decide("Check",[
      ["Foreign","Reader returns another cluster or account","ForeignAccount","Reject the mapping.","Wrong cluster"],
      ["LedgerDrift","Either account has a different ledger","WrongLedger","Withhold the route.","Both on another ledger"],
      ["Match","All three ledger numbers agree","Eligible","Pass the ordered pair.","Same currency"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.transfer-reservation",title:"Prevent a second transfer ID for one payment",pattern:"Two uniqueness constraints",
    summary:"Check the client ID and business payment together. Reusing a payment under a fresh ID could otherwise create two debits.",
    invariant:"An exact replay returns the existing case. A different ID or instruction for either occupied key produces no new command.",
    recovery:"Read the winning reservation after a conflicting insert. Escalate mismatched data, including a valid transfer for a different payment.",
    source:spec("coding/reliable-transaction-submission","Reliable Transaction Submission","Generating and persisting IDs",
      "Persist a client-generated transfer ID before sending it and retain the same ID across interruptions.",
      "The payment key is an extra application constraint. The caller must serialise the union of both key lookups with the insert and enforce both unique indexes."),
    reference:ref("TigerReservation","Checks an occupied ID, a fresh ID for an occupied payment, two conflicting matches and a replay."),
    ...decide("Unreserved",[
      ["Collision","An occupied key maps to different terms","Conflict","Escalate both identities.","ID replacement"],
      ["Identical","One exact prior reservation","Replay","Read the existing journal.","Same instruction"],
      ["Free","Both keys are absent in the transaction","Reserve","Insert both bindings atomically.","First submission"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.create-result",title:"Classify a transfer creation result",pattern:"Immutable result classification",
    summary:"Separate created and exists from a payload collision, a failed ID and a missing reply. Retain the original timestamp for later proof.",
    invariant:"A failure timestamp never identifies a posted transfer. Only created or exists provides the object time for comparison.",
    recovery:"Keep collisions under review and lost replies parked. A refusal cannot authorise automatic submission under a new ID.",
    source:spec(create,"create_transfers","Result, timestamp, exists, exists_with_different_* and id_already_failed",
      "In the per-event response, created and exists identify the stored object time. id_already_failed indicates no creation after an earlier qualifying failure.",
      "One event using the 0.17+ dense response. The adapter rejects unsupported statuses and malformed batches. Lost is a local observation."),
    reference:ref("TigerReply","Covers created, exists, field conflicts, id_already_failed, exceeds_credits and a lost reply."),
    ...decide("Sent",[
      ["Created","Successful result with object time","ReadBack","Compare the stored transfer.","First create"],
      ["Exists","Matching existing transfer with object time","ReadBack","Compare the stored transfer.","Existing ID"],
      ["Changed","An exists_with_different field is reported","Conflict","Quarantine the reused ID.","Different amount"],
      ["FailedId","Server reports id_already_failed","Refused","Stop this instruction.","Prior failed ID"],
      ["Insufficient","Server reports exceeds_credits","Refused","Preserve the decline.","Balance limit"],
      ["Lost","No reliable creation response","Uncertain","Keep the original intent parked.","Connection lost"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.transfer-lookup",title:"Match a transfer after a lost reply",pattern:"Complete ledger readback",
    summary:"Look up one original ID. Compare the entire persisted transfer and its timestamp, including metadata, flags and the high half of the amount.",
    invariant:"An empty result cannot release a payment. Only one matching immutable row from the bound cluster can establish the posting.",
    recovery:"Repeat the read under the original identity if inconclusive. Preserve conflicting rows for investigation.",
    source:spec("reference/requests/lookup_transfers","lookup_transfers","Event and result",
      "A lookup by transfer ID returns the stored transfer when found. Missing IDs contribute no row.",
      "This example requests one ID. Absence cannot exclude a delayed submission. A response timestamp, when known, must match the returned row."),
    reference:ref("TigerLookup","Tests empty and duplicate rows, mismatched timestamps and sixteen single-field mutations."),
    ...decide("Requested",[
      ["Missing","No row was returned","Absent","Retain uncertainty.","Empty lookup"],
      ["Different","Data, cardinality or timestamp differs","Mismatch","Preserve the discrepancy.","Changed metadata"],
      ["Equal","One exact row with a valid time","Exact","Retain the original receipt.","Confirmed posting"],
    ]),
  },
];

export const tigerRecoveryStack:Workflow[] = [
  {
    ...base,id:"tigerbeetle.transfer-intake",title:"Reserve a bank payment before dispatch",pattern:"Payment intake journal",
    summary:"Validate an approved single-ledger instruction against both account records. Journal one new payment or return its previous reservation.",
    invariant:"Only an exact approved request with both keys free can emit a dispatch proposal.",
    recovery:"After interruption, recover the original journal by business key. Keep a conflicting ID out of the worker queue.",
    composition:{level:"Workflow",components:[
      binding,
      part("account-route","Account reader","Match both endpoints and their ledger against the same approved transfer."),
      part("transfer-reservation","Unique registration","Read both keys together. Only a new pair may produce an intent."),
    ],storage:"Serialise registration by tenant and payment and by cluster and transfer ID. Store the approval, account mapping and intent before dispatch.",
    failure:"A concurrent winner requires reloading. A collision needs investigation. Neither path may issue a second transfer."},
    reference:ref("TigerIntake","Composes payment binding, routing and reservation over an authenticated snapshot of both keys."),
    ...decide("Draft",[
      ["BlockedInput","An endpoint, term or occupied key conflicts","Blocked","Stop before dispatch.","Different ledger"],
      ["Repeated","Existing reservation has identical terms","Existing","Read the original case.","Retry after restart"],
      ["Ready","Both account records and keys pass","Journal","Commit one local intent.","First approval"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.posting-proof",title:"Prove an immutable ledger posting",pattern:"Attempt-bound payment evidence",
    summary:"Correlate a single creation response with the original instruction. Resolve a lost reply only from a matching lookup on that cluster.",
    invariant:"Only an exact receipt for the current attempt can be published. A known success with a missing or inconsistent row forces review.",
    recovery:"Keep an absent row after a lost reply inconclusive. Reject a changed response on the recovery path. Resolve only with explicit evidence.",
    composition:{level:"Workflow",components:[
      binding,
      part("create-result","Response reader","Preserve the object timestamp or classify the original attempt as uncertain, refused or conflicting."),
      part("transfer-lookup","Independent read","Compare the stored object field by field. Retain the actual receipt."),
    ],storage:"Preserve the authenticated response, if present, and read results with the frozen intent, source cluster and claim attempt.",
    failure:"A missing object after a lost response cannot settle the payment. Declines require a correlated original result. Any contradictory evidence blocks release."},
    reference:ref("TigerProof","Tests conflicting timestamps, wrong cluster, stale attempt, contradictory evidence and eventual exact proof."),
    ...chart("Awaiting",["Review","Declined","Verified"],[
      ["Awaiting","Refusal","Correlated failed ID or credit constraint with no row","Declined","Keep the refusal."],
      ["Awaiting","Different","Conflict, timestamp disagreement or inconsistent row","Review","Hold for investigation."],
      ["Awaiting","Matching","Exact receipt for confirmed object time","Verified","Release the original receipt."],
      ["Awaiting","Missing","Lost response and no row","Inconclusive","Keep the same key."],
      ["Inconclusive","Absent","Repeated lookup is empty","Inconclusive","Wait without writing."],
      ["Inconclusive","Conflict","Object differs from the saved instruction","Review","Quarantine the row."],
      ["Inconclusive","Proved","Independent lookup verifies every field","Verified","Pass proof for reconciliation."],
    ],[
      ["Failed ID","Refusal","Declined","Retire this attempt."],
      ["Changed timestamp","Different","Review","Preserve the conflict."],
      ["Existing transfer","Matching","Verified","Keep the original time."],
      ["Empty lookups","Missing Absent","Inconclusive","Never generate a new ID."],
      ["Different amount","Missing Conflict","Review","Do not issue a receipt."],
      ["Recovered transfer","Missing Proved","Verified","Record the exact posting."],
    ]),
  },
  {
    ...base,id:"tigerbeetle.transfer-recovery",title:"TigerBeetle bank transfer recovery",pattern:"Crash recovery for a book transfer",
    summary:"A worker loses the response to an £87.50 transfer. Keep the debit parked through restart, verify the ledger row and recover the original receipt.",
    invariant:"Only intake can produce a transfer command. Replays, missing lookups and recovery can never issue a second debit.",
    recovery:"Recover the expired claim into UnknownOutcome. Match the saved payload and attempt, explicitly reconcile the intent, then project the durable receipt even after a second crash.",
    composition:{level:"System",components:[
      part("transfer-intake","Payment service","Persist exactly one approved transfer proposal before handing it to a worker."),
      part("posting-proof","Reconciliation service","Return the complete recorded transfer or a refusal, conflict or unresolved result. No branch may send money."),
    ],storage:"Use a durable workflow per business payment. Store the transfer ID reservation transactionally with intake. Journal a single fenced attempt and reconcile under exclusive ownership. Project the saved receipt after restart.",
    failure:"A missing lookup leaves the claim parked. Resolve discrepancies outside this flow. Ledger posting alone does not prove a bank payout or beneficiary credit."},
    reference:ref("TigerBook","Integrates both workflows and checks stale, duplicate and conflicting events. The separate SQLite test covers one business key. A production adapter must enforce cross-workflow uniqueness."),
    ...chart("Draft",["Existing","Blocked","Declined","Review","Recorded"],[
      ["Draft","Duplicate","Exact reservation already exists","Existing","Read the original case."],
      ["Draft","Invalid","Binding, ledger or reservation conflict","Blocked","Withhold dispatch."],
      ["Draft","Reserve","Both keys available and terms approved","Issued","Journal one intent."],
      ["Issued","Refusal","Definitive correlated refusal","Declined","Close this attempt."],
      ["Issued","Contradiction","Result and readback disagree","Review","Preserve the dispute."],
      ["Issued","Receipt","Created or existing transfer verified","Recorded","Save the receipt."],
      ["Issued","Lost","Worker loses the response","Parked","Retain the unknown outcome."],
      ["Parked","Inconclusive","Exact ID still absent","Parked","Do not dispatch."],
      ["Parked","Mismatch","Ledger row violates the original binding","Review","Stop for investigation."],
      ["Parked","Reconcile","Explicit proof matches the original attempt","Recorded","Project the durable receipt."],
    ],[
      ["Existing payment","Duplicate","Existing","Do not create a fresh ID."],
      ["Payment key collision","Invalid","Blocked","Protect the original reservation."],
      ["Insufficient credit","Reserve Refusal","Declined","Return the decline."],
      ["Changed time","Reserve Contradiction","Review","Do not replace the receipt."],
      ["Direct confirmation","Reserve Receipt","Recorded","One receipt and one command."],
      ["Still missing","Reserve Lost Inconclusive","Parked","Keep the expired claim unclaimable."],
      ["Wrong recipient","Reserve Lost Mismatch","Review","Withhold confirmation."],
      ["Lost reply after dispatch","Reserve Lost Inconclusive Reconcile","Recorded","Recover the original transfer without a second debit."],
    ]),
  },
];
