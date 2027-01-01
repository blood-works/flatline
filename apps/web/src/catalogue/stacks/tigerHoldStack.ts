import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/tiger_hold_tests.blood";
const base = {
  industry:"Banking",
  keywords:"TigerBeetle tiger beetle card authorisation authorization reservation capture two-phase transfers holds debit credit pending_id void expiry",
  owner:"The issuer owns the authorisation case. TigerBeetle determines the ledger outcome. A trusted reader attributes account changes to the transfer.",
  identity:"Bind one tenant, cluster, ledger, account pair, pending ID, amount and timeout. Journal each resolution ID against its exact instruction.",
};
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic slots stand for immutable IDs. Amounts use a bounded subset of minor units on one ledger.",file,file,symbol+" ");
}
function spec(page:"Account"|"Transfer"|"Two-Phase Transfers",section:string,rule:string,boundary:string):Authority {
  const path = page === "Two-Phase Transfers" ? "coding/two-phase-transfers/" : "reference/"+page.toLowerCase()+"/";
  return {publisher:"TigerBeetle",title:page,url:"https://docs.tigerbeetle.com/"+path,section,rule,boundary};
}
function part(name:string,role:string,contract:string) {
  return {id:"tigerbeetle."+name,role,contract};
}
const terms = part("hold-terms","Instruction binding","Require distinct accounts and positive terms on a single ledger. Preserve the original pending ID.");
function decide(initial:string,cases:[event:string,condition:string,end:string,action:string,scenario:string][]) {
  return chart(initial,cases.map(c=>c[2]),
    cases.map(([event,condition,end,action])=>[initial,event,condition,end,action]),
    cases.map(([event,,end,action,name])=>[name,event,end,action]));
}

export const tigerHoldMachines:Workflow[] = [
  {
    ...base,id:"tigerbeetle.hold-terms",title:"Define a timed card reservation",pattern:"Pending transfer admission",
    summary:"Bind a customer liability to a separate merchant payable before requesting a pending transfer.",
    invariant:"Every accepted instruction identifies two distinct accounts, a ledger, a positive amount and a timeout in seconds.",
    recovery:"Correct the proposal before submission. Check the account ledger assignments, transfer code and ID allocation at the adapter.",
    source:spec("Transfer","Fields by Mode, debit_account_id, credit_account_id, ledger and timeout",
      "A pending transfer identifies distinct accounts on the specified ledger. Zero timeout leaves it open without automatic expiry.",
      "This issuer requires a positive amount and a timeout. A trusted mapping supplies the cluster, code and full account identities."),
    reference:ref("TbHold","Tests equal accounts, a zero amount, no timeout and a valid five-minute hold."),
    ...decide("Draft",[
      ["BrokenPair","Missing identity or identical accounts","InvalidPair","Stop before requesting funds.","Same account twice"],
      ["MissingLimit","Zero amount or duration","InvalidLimit","Return the unbounded proposal.","No timeout"],
      ["TimedPair","Distinct accounts and positive limits","Timed","Pass the original terms to preflight.","Five-minute hold"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.hold-capacity",title:"Check spendable funds before a hold",pattern:"Credit-normal account bound",
    summary:"Subtract posted and pending debits from the customer’s posted credits. Existing holds consume capacity.",
    invariant:"Only the remaining posted funding can support another debit. A corrupt or overflowing snapshot cannot create headroom.",
    recovery:"Reload inconsistent account data. Keep the actual debit constraint enabled on the ledger to handle competing requests.",
    source:spec("Account","flags.debits_must_not_exceed_credits",
      "With this flag the ledger limits the combined outstanding debits and proposed amount to posted credits.",
      "This preflight assumes the flag is enabled. Other constraints and concurrent transactions can still prevent creation."),
    reference:ref("TbCapacity","Tests exact headroom, a one-unit excess, maximum pending debt and a broken funding balance."),
    ...decide("Assess",[
      ["BrokenFunding","Existing debits exceed funding","Inconsistent","Investigate the snapshot.","Impossible starting debt"],
      ["PriorHoldConsumesFunds","Remaining headroom is too small","Shortfall","Decline before submission.","One unit short"],
      ["CoveredDebit","Posted credits cover all debits","Fits","Preserve the preflight baseline.","Exact capacity"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.pending-balance",title:"Confirm both sides of a card hold",pattern:"Pending balance attribution",
    summary:"Check an authenticated creation record against the original terms and both accounts before confirming the reservation.",
    invariant:"Customer pending debits and merchant pending credits rise by the same held amount. All observed posted counters remain unchanged.",
    recovery:"Keep uncertain creation parked. Reconcile the original transfer and isolate other account activity before reading the deltas again.",
    source:spec("Two-Phase Transfers","Reserve Funds (Pending Transfer)",
      "The reservation increases the pending counters on each side while posted amounts remain unchanged.",
      "A reader must isolate this transfer’s contribution. Two ordinary account snapshots across unrelated concurrent writes cannot prove attribution."),
    reference:ref("TbPending","Checks missing proof, switched ledger, short merchant credit and premature posting."),
    ...decide("Inspect",[
      ["MissingCreation","No authenticated creation record","Unconfirmed","Keep the original intent open.","Reply lost"],
      ["WrongPendingDelta","An attributed counter disagrees","Drift","Withhold confirmation.","Short merchant credit"],
      ["ReservedPair","Exact terms and matching pending movements","Reserved","Retain the opening counters.","Both sides reserved"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.capture-request",title:"Choose full capture, partial capture or void",pattern:"Single-use reservation resolution",
    summary:"Bind a fresh transfer ID to the original pending ID. Choose one positive post amount or an explicit cancellation.",
    invariant:"A partial capture uses the reservation once. The remainder cannot fund a subsequent capture.",
    recovery:"Reject a switched reference or zero post. Review excess amounts separately before issuing any resolution.",
    source:spec("Two-Phase Transfers","Post-Pending Transfer and Void-Pending Transfer",
      "A post can consume all or part of a reservation. The rest returns automatically. A void restores the whole reservation.",
      "The application requires explicit positive post amounts and a separate void operation. It excludes the full-amount sentinel and legacy zero conventions."),
    reference:ref("TbResolution","Covers partial and full posts, excess, zero, cancellation and reused or switched IDs."),
    ...decide("Review",[
      ["AboveReservation","Requested amount exceeds the hold","Excess","Keep this proposal out of dispatch.","Over-capture"],
      ["PostExact","Capture equals the reservation","Full","Propose a full post.","Full amount"],
      ["PostLess","Positive capture below the reservation","Partial","Propose one post and expect the difference back.","Reduced final bill"],
      ["VoidHold","Explicit cancellation","Cancel","Propose a void with its own transfer ID.","Cancelled purchase"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.hold-outcome",title:"Resolve competing capture, void and expiry evidence",pattern:"Winning instruction attribution",
    summary:"A lost race identifies a need for investigation. Only the actual winning instruction or an authoritative expiry result fixes the amount.",
    invariant:"Neither a local timer nor an already-resolved response proves that the requested amount posted.",
    recovery:"Find and authenticate the winning transfer and compare it with its journalled instruction. Explicitly reconcile unknown attempts before proceeding.",
    source:spec("Two-Phase Transfers","Expire Pending Transfer and Errors",
      "A reservation resolves once. Further attempts may report an earlier post, void or expiry.",
      "The reader supplies the winning record or pending_transfer_expired tied to the exact attempt. The original immutable pending transfer alone cannot identify the winner."),
    reference:ref("TbOutcome","Tests a competing void, a foreign expiry result, missing reply and a local timer."),
    ...decide("Awaiting",[
      ["NoWinnerProof","Local timeout, lost response or unresolved race","Investigate","Keep publication blocked.","Capture lost the race"],
      ["PostRecorded","Authenticated post matches the instruction","Posted","Carry the actual posted amount.","Winning post"],
      ["VoidRecorded","Authenticated void matches the instruction","Voided","Expect zero posted movement.","Winning cancellation"],
      ["LedgerExpiry","Ledger reports expiry on the exact request","Expired","Wait for removal from pending counters.","Cluster expiry"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.release-balance",title:"Reconcile the released remainder of a hold",pattern:"Pending removal and posted conservation",
    summary:"Compare the final debit and credit changes with the winning amount and require both pending balances to return to baseline.",
    invariant:"Captured plus released equals reserved. A lagging pending counter blocks the final receipt even after confirmed expiry.",
    recovery:"Read attributable balances again without submitting another transfer. Investigate mismatched posted debits or credits.",
    source:spec("Transfer","timeout",
      "Expiry takes effect on the cluster deadline. The cluster can clear expired pending balances later, so observers may still see the hold.",
      "The receipt requires isolated counter changes and an independently verified resolution. The timeout field cannot establish final balances."),
    reference:ref("TbRelease","Checks all 81 outcomes from zero through 80 units, pending residue, unequal posting and excess."),
    ...decide("Compare",[
      ["PostingDiffers","Posted changes disagree with the resolution","Mismatch","Quarantine the receipt.","One-sided posting"],
      ["PendingResidue","Pending counters differ from the original baseline","Outstanding","Wait for attributable removal.","Delayed expiry cleanup"],
      ["BothSidesClear","Exact post and no remaining hold","Balanced","Emit captured and released amounts together.","Partial post reconciled"],
    ]),
  },
];

export const tigerHoldStack:Workflow[] = [
  {
    ...base,id:"tigerbeetle.place-hold",title:"Authorise a card purchase against available funds",pattern:"Reservation preflight and readback",
    summary:"Use the saved preflight and original creation evidence to distinguish an early decline from a confirmed or uncertain reservation.",
    invariant:"A preflight pass alone never authorises a purchase. A pre-submission shortfall cannot override contrary execution evidence.",
    recovery:"Preserve the opening snapshot and review inconsistent or missing evidence by original transfer ID. Do not submit a replacement.",
    composition:{level:"Workflow",components:[terms,
      part("hold-capacity","Funds check","Pin the original funding and occupied debits before dispatch."),
      part("pending-balance","Creation proof","Require both pending deltas for the same instruction before handing off."),
    ],storage:"Persist the preflight and mark the intent before dispatch. Only a journal proving no dispatch may supply NeverSent. Use Uncertain for missing replies or ambiguous history.",
    failure:"Only classify a preflight shortfall before any dispatch. Preserve uncertain or contradictory executions for explicit reconciliation."},
    reference:ref("TbPlacement","Tests the same shortfall before dispatch and after a lost reply, an exact hold and a contradictory record. The evaluator sends no requests."),
    ...decide("Evaluate",[
      ["PreflightShortfall","Insufficient funds before dispatch","Declined","Return a local decline.","Short by one"],
      ["UnprovenReservation","Missing creation or inconsistent balances","Investigate","Park the case for reconciliation.","Creation reply lost"],
      ["HoldVerified","Both pending changes and original terms agree","Held","Hand off the original reservation.","Card authorised"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.resolve-hold",title:"Reconcile a card capture or release",pattern:"Resolution evidence and conservation",
    summary:"Validate the resolution against the hold, identify the ledger outcome and verify removal of the entire pending amount.",
    invariant:"Post only the winning amount to the local receipt. Expiry and void require zero posted movement and full release.",
    recovery:"Reconcile any lost race. If cleanup lags, reread the balances for the same resolution without dispatching another command.",
    composition:{level:"Workflow",components:[terms,
      part("capture-request","Resolution limits","Check the chosen post or void against the immutable reservation."),
      part("hold-outcome","Ledger result","Check the authenticated winner or expiry for that exact instruction."),
      part("release-balance","Conservation","Require balanced posted movements and removal of the entire hold."),
    ],storage:"Keep the original authorised reservation, journalled resolution, ledger response and attributable balance evidence together.",
    failure:"A local deadline, an ambiguous response or a one-sided movement leaves publication blocked. Persist the first authoritative result."},
    reference:ref("TbSettlement","Tests partial capture, over-capture, uncertain execution and delayed removal after expiry."),
    ...decide("Review",[
      ["ExcessProposal","Amount exceeds authorised funds","OverLimit","Block the request.","Excess capture"],
      ["MissingWinner","Authoritative outcome missing","Unresolved","Keep the case open.","Lost response"],
      ["PendingCleanup","Counter evidence incomplete or inconsistent","CheckBalances","Reconcile the same resolution.","Expiry before cleanup"],
      ["PostingBalanced","Exact post and released remainder","Captured","Publish both amounts.","Partial settlement"],
      ["RemovalBalanced","Confirmed void or expiry and full removal","Released","Record the complete release.","Expiry reconciled"],
    ]),
  },
  {
    ...base,id:"tigerbeetle.card-authorisation",title:"TigerBeetle card authorisation and capture service",pattern:"Issuer hold lifecycle",
    summary:"Carry a verified reservation from customer funding to merchant capture. Handle reduced bills, cancellation, competing instructions and expiry cleanup.",
    invariant:"Only a verified hold can produce a final receipt. A partial capture releases the rest automatically and seals the case against a second resolution.",
    recovery:"Keep unresolved intents parked. Authenticate the winning instruction, reconcile the original attempt and recheck both accounts before closing.",
    composition:{level:"System",components:[
      part("place-hold","Authorisation","Require verified reservation evidence and retain the opening account counters."),
      part("resolve-hold","Capture or release","Use the retained reservation to validate the winner and reconcile the final account changes."),
    ],storage:"Journal attempts before dispatch. Persist the first verified outcome with the reservation while balances catch up. Fence updates by case revision and commit one receipt and outbox event atomically.",
    failure:"Reject switched proof. Review an uncertain creation separately. Keep the hold open until the winning outcome and both balances are verified."},
    reference:ref("TbCardDesk","Restores an expiry decision from JSON, rejects switched outcomes and checks delayed capture using synthetic evidence. Card network messaging, ledger transport and durable storage remain adapter responsibilities."),
    ...chart("Opening",["Declined","Investigate","Captured","Released"],[
      ["Opening","NoCapacity","Preflight falls short and the journal proves no dispatch","Declined","Stop before dispatch."],
      ["Opening","CreationUnclear","Unverified creation","Investigate","Park the original case."],
      ["Opening","ReservationConfirmed","Both pending changes verified","Held","Retain the opening balances."],
      ["Held","NotReconciled","No authoritative outcome yet","Held","Withhold the receipt without resubmission."],
      ["Held","OutcomeKnown","Verified outcome with incomplete or conflicting balances","AwaitBalances","Pin the instruction and authoritative outcome."],
      ["AwaitBalances","CleanupPending","Same outcome but counters still disagree","AwaitBalances","Retain the original proof without publishing."],
      ["AwaitBalances","PostingMatched","Original capture now balances","Captured","Publish the verified capture."],
      ["AwaitBalances","ReleaseMatched","Original void or expiry now balances","Released","Publish the verified release."],
      ["Held","CaptureVerified","Posted amount and remainder reconcile","Captured","Seal the receipt."],
      ["Held","ReleaseVerified","Confirmed cancellation or expiry and full release","Released","Close with zero captured."],
    ],[
      ["Preflight decline","NoCapacity","Declined","No reservation submitted."],
      ["Lost creation","CreationUnclear","Investigate","Do not issue another hold."],
      ["Partial capture","ReservationConfirmed CaptureVerified","Captured","Capture 60 of 80 and release 20."],
      ["Explicit void","ReservationConfirmed ReleaseVerified","Released","Restore all 80 units."],
      ["Competing void","ReservationConfirmed NotReconciled ReleaseVerified","Released","Require the actual winning cancellation."],
      ["Delayed capture","ReservationConfirmed OutcomeKnown PostingMatched","Captured","Reconcile the original post after a delayed read."],
      ["Delayed expiry","ReservationConfirmed NotReconciled OutcomeKnown CleanupPending ReleaseMatched","Released","Wait past the local timer and ledger expiry until both pending changes clear."],
    ]),
  },
];
