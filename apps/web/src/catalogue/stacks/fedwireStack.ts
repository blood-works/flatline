import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/fedwire_tests.blood";
const base = {
  industry:"Banking",
  keywords:"Fedwire Funds Service Federal Reserve USD ISO 20022 interbank wire settlement customer pacs.008 CTRC pacs.002 ACSC RJCT PDNG IMAD UETR advice of credit",
  owner:"The sending participant owns the original order. The receiving participant supplies credit evidence through a separate authorised arrangement.",
  identity:"Pin the sender, receiver, service business date, original IMAD, UETR and USD cents to the approved message and fenced attempt.",
};
const docs = {
  faq:["Fedwire Funds Service ISO 20022 Format FAQ","resources/financial-services/wires/fedwire-services-frequently-asked-questions/fedwire-service-iso-20022-faq/format-faq/"],
  hours:["Fedwire Funds Service operating hours","resources/financial-services/wires/fedwire-funds-service-national-settlement-service-operating-hours/"],
  oc:["Operating Circular 6 · January 5, 2026","wp-content/uploads/010526-operating-circular-6.pdf"],
};
function spec(page:keyof typeof docs,section:string,rule:string,boundary:string):Authority {
  const [title,path] = docs[page];
  return {publisher:"Federal Reserve Financial Services",title,url:"https://www.frbservices.org/"+path,section,rule,boundary};
}
function ref(symbol:string,scope:string) {
  return example(symbol,scope+" Synthetic local keys represent validated originals. Transport, authentication, ISO parsing and regulatory checks belong to the adapter.",file,file,symbol+" ");
}
function part(name:string,role:string,contract:string) {
  return {id:"fedwire."+name,role,contract};
}
function decide(initial:string,rows:[string,string,string,string,string][]) {
  return chart(initial,rows.map(c=>c[2]),rows.map(([e,g,t,a])=>[initial,e,g,t,a]),
    rows.map(([e,,t,a,n])=>[n,e,t,a]));
}

export const fedwireMachines:Workflow[] = [
  {
    ...base,id:"fedwire.core-transfer",title:"Identify a Fedwire customer credit transfer",pattern:"Value message routing",
    summary:"Separate core customer orders from drawdowns, special accounts and financial institution transfers.",
    invariant:"Only a fully bound USD pacs.008 with local instrument CTRC can enter this route.",
    recovery:"Route other instruments separately. Reject missing payment data before allocating the intent.",
    source:spec("hours","Online messages · Customer Transfers and Special Accounts",
      "The customer transfer schedule distinguishes pacs.008 CTRC from CTRD and CTRS.",
      "This example accepts positive USD amounts between distinct participants. The adapter validates the complete ISO message and parties."),
    reference:ref("FwWire","Tests the core profile, other instruments, currency, amount and participant binding."),
    ...decide("Inspect",[
      ["OtherProfile","Instrument differs or currency is not USD","WrongService","Exclude this order.","Drawdown payment"],
      ["MissingBinding","Invalid participants, day, identifiers or amount","BadBinding","Correct the instruction.","Zero amount"],
      ["CoreOrder","All required core fields verified","Core","Preserve the approved order.","USD 100.00"],
    ]),
  },
  {
    ...base,id:"fedwire.customer-window",title:"Check the effective customer transfer cutoff",pattern:"Business date admission",
    summary:"Compare the approved business date with the active session and effective customer cutoff, including service extensions.",
    invariant:"A matching calendar date alone never establishes that the service is accepting this class of message.",
    recovery:"Refresh service notices and the authoritative calendar. A local admission cannot guarantee timely receipt.",
    source:spec("hours","Customer Transfers, cutoff extensions and footnote 2",
      "Online cutoff times include the listed minute. The Reserve Banks may extend a cutoff or the business day.",
      "The calendar adapter supplies a verified interval through the first excluded second. The test uses a synthetic clock."),
    reference:ref("FwWindow","Exercises opening, last valid second, first excluded second, an extension and an unavailable session."),
    ...decide("Compare",[
      ["DayMismatch","Different service day","WrongDay","Obtain current authority.","Stale session"],
      ["OutsideSession","Suspended or outside the effective window","Closed","Defer the proposal.","First excluded second"],
      ["WindowOpen","Available and within the matching interval","Eligible","Proceed to identifier checks.","Approved extension"],
    ]),
  },
  {
    ...base,id:"fedwire.wire-identifiers",title:"Reserve fresh IMAD and UETR references",pattern:"Two independent identity checks",
    summary:"Compare the exact outgoing wire with sender IMAD history and a separate local UETR index.",
    invariant:"A fresh IMAD cannot silently replace an existing payment sharing its UETR.",
    recovery:"Load the prior case for any collision. Never change references to bypass an unresolved attempt.",
    source:spec("faq","Format questions 11 and 13",
      "The service checks UETR format and rejects duplicate sender IMADs. It does not enforce UETR uniqueness.",
      "The bank enforces fresh local UETRs for new core orders. Both index reads and reservations must share a serialised transaction."),
    reference:ref("FwIdentifiers","Checks each collision separately and rejects an index result for another amount."),
    ...decide("Inspect",[
      ["SwitchedOrder","Index binding or IDs invalid","Stale","Discard the lookup.","Changed amount"],
      ["ImadTaken","Sender IMAD already used","ReusedImad","Recover the prior intent.","Existing IMAD"],
      ["UetrTaken","Local payment reference already used","ReusedUetr","Find the original transaction.","Repeated UETR"],
      ["BothFresh","Both indexes clear for the order","Fresh","Reserve both with the intent.","New order"],
    ]),
  },
  {
    ...base,id:"fedwire.payment-status",title:"Interpret a Fedwire sender payment status",pattern:"Correlated pacs.002 evidence",
    summary:"Separate pending processing from successful settlement and an original rejection. A duplicate rejection leaves the first attempt unresolved.",
    invariant:"Only a trusted ACSC correlated to the original instruction emits completed sender evidence.",
    recovery:"For a missing acknowledgement or rejection, notify the appropriate Reserve Bank staff promptly under OC 6 §8.6.1. Reconcile before taking further action.",
    source:spec("faq","Format questions 8, 12 and 13",
      "PDNG can precede ACSC or RJCT. Repeating an IMAD already processed can produce a duplicate rejection.",
      "The reader joins the status to the original attempt. It classifies a rejection of a duplicate submission separately from an original RJCT."),
    reference:ref("FwDisposition","Tests wrong sender, switched IMAD, missing authentication, PDNG, ACSC, RJCT, duplicate rejection and silence."),
    ...decide("Inspect",[
      ["InconclusiveReport","Missing, untrusted, mismatched or duplicate result","Uncertain","Keep the original intent parked.","Duplicate rejection"],
      ["Processing","Verified PDNG","Pending","Await a definitive result.","In process"],
      ["OriginalAccepted","Verified ACSC","Completed","Retain settlement evidence.","Completed wire"],
      ["OriginalRejected","Original attempt definitively rejected","Declined","Check for conflicting evidence.","Original RJCT"],
    ]),
  },
  {
    ...base,id:"fedwire.credit-advice",title:"Authenticate receiving participant credit evidence",pattern:"Bilateral advice matching",
    summary:"Check the receiver’s Advice of Credit against the original wire using an authenticated, independently correlated record.",
    invariant:"Amount equality cannot repair an incorrect participant, date, reference or missing authentication.",
    recovery:"Investigate disputed evidence. Follow OC 6 §8.6.2 notification duties for possible errors, lack of authority or account discrepancies.",
    source:spec("oc","§§2.5, 8.2.6 and 8.6.2",
      "Advice of Credit informs the receiver of credit to its Master Account. The sender and receiver receive different evidence.",
      "A bilateral reader supplies a verified join. The sender cannot assume direct access to the receiver’s advice or infer beneficiary posting."),
    reference:ref("FwCredit","Tests absent evidence, a foreign receiver, date, UETR, cents, missing authentication and empty advice reference."),
    ...decide("Inspect",[
      ["NoAdvice","Receiver evidence unavailable","Absent","Keep the proof incomplete.","Awaiting receiver"],
      ["CreditMismatch","Untrusted or conflicting record","Conflict","Investigate the discrepancy.","One cent short"],
      ["CreditBound","Exact authenticated advice","Matched","Retain the evidence reference.","Receiver corroborates"],
    ]),
  },
  {
    ...base,id:"fedwire.interbank-proof",title:"Corroborate interbank settlement without inferring beneficiary credit",pattern:"Cross-participant evidence",
    summary:"Compare classified sender status with receiving participant evidence before issuing an internal settlement receipt.",
    invariant:"A rejection and a matching credit together trigger investigation. A receipt concerns participant accounts only.",
    recovery:"Keep contrary evidence together and consult the Reserve Banks’ records for authoritative timing.",
    source:spec("oc","§§8.2.6–8.2.7",
      "Accepted orders settle through participant Master Accounts. Reserve Bank records determine the timing of acceptance and payment.",
      "The two-sided evidence requirement is a local publication control. It does not determine the legal instant of finality."),
    reference:ref("FwProof","Checks positive and negative combinations, pending status and substitution after classification."),
    ...decide("Compare",[
      ["WaitForCredit","ACSC alone","Missing","Retain successful sender status.","Receiver lag"],
      ["ContraryEvidence","Ambiguous, inconsistent or substituted evidence","Disputed","Hold for investigation.","Credit despite rejection"],
      ["TwoSidedProof","ACSC with exactly matched credit","Proven","Issue an internal receipt.","Interbank proof"],
      ["CleanDecline","Original rejection and no advice","Negative","Preserve the refusal.","No credit"],
      ["StillProcessing","PDNG and no advice","Tracking","Watch the original attempt.","Pending report"],
    ]),
  },
];

const core = part("core-transfer","Original wire","Bind the approved USD core message and both participant identities.");
export const fedwireStack:Workflow[] = [
  {
    ...base,id:"fedwire.prepare-wire",title:"Prepare a Fedwire pacs.008 intent",pattern:"Customer transfer admission",
    summary:"Apply the service profile, customer window and identifier reservations before emitting one proposed order.",
    invariant:"No deferred or previously allocated transaction can yield a new submission intent.",
    recovery:"Refresh the underlying approval and service calendar. Reconcile collisions against prior orders before proceeding.",
    composition:{level:"Workflow",components:[core,
      part("customer-window","Business date","Use the current CTRC cutoff with applicable extensions."),
      part("wire-identifiers","Reservation","Reserve IMAD and UETR for this immutable order."),
    ],storage:"Commit both unique keys, the approved payload, calendar evidence and fenced intent in one local transaction.",
    failure:"If any check fails, issue no command. The external dispatcher rechecks authority and time before sending."},
    reference:ref("FwPreparation","Tests exclusion, cutoff deferral, a used UETR and a valid proposal."),
    ...decide("Draft",[
      ["ProfileExcluded","Wrong or incomplete customer message","Excluded","Return to origination.","Foreign currency"],
      ["SessionUnavailable","No matching open interval","Deferred","Hold for an approved business day.","Cutoff elapsed"],
      ["KeysUnavailable","Identifiers used or unverified","Reserved","Investigate prior allocation.","Prior UETR"],
      ["PreparedWire","All checks passed","Ready","Persist one proposal.","Eligible order"],
    ]),
  },
  {
    ...base,id:"fedwire.confirm-wire",title:"Confirm a Fedwire interbank payment",pattern:"Correlated sender and receiver reads",
    summary:"Evaluate a complete evidence snapshot against the stored order and emit a reusable receipt only for corroborated settlement.",
    invariant:"Neither a successful sender status alone nor an isolated receiver record can publish this bilateral receipt.",
    recovery:"Supply the full retained record for each decision. Escalate contradictory evidence and explicitly reconcile unknown outcomes.",
    composition:{level:"Workflow",components:[core,
      part("payment-status","Sender record","Classify the authenticated status for the original payment."),
      part("credit-advice","Receiver evidence","Require a verified receiver-side credit link."),
      part("interbank-proof","Joint decision","Resolve agreement or conflicting participant evidence."),
    ],storage:"Retain both raw records, the immutable correlation, the original attempt and any review decision alongside the receipt.",
    failure:"This evaluator consumes one complete observation. The caller must retain earlier positive evidence and fence terminal decisions."},
    reference:ref("FwConfirmation","Checks both positive records, ACSC alone, rejection with credit, PDNG, duplicates and untrusted evidence."),
    ...decide("Check",[
      ["EvidenceUncertain","Missing original status or conflicting records","Investigate","Escalate without another wire.","Duplicate IMAD"],
      ["PendingOnly","Only PDNG","Pending","Await the next status.","In process"],
      ["DeclineOnly","Original rejection without advice","Refused","Retain refusal evidence.","Rejected order"],
      ["CompletedOnly","ACSC without receiver evidence","AwaitAdvice","Preserve sender completion.","Credit read delayed"],
      ["ConfirmedPair","Both records match the order","Settled","Return an interbank receipt.","Payment corroborated"],
    ]),
  },
  {
    ...base,id:"fedwire.customer-settlement",title:"Fedwire interbank settlement for a customer payment",pattern:"USD wire lifecycle",
    summary:"Prepare a USD 100.00 customer order, retain the sender status and reconcile missing or conflicting replies against receiver evidence.",
    invariant:"One order yields at most one intent and one receipt. An earlier authenticated completion or credit prevents a later rejection from closing the case.",
    recovery:"Notify Reserve Bank staff promptly on a missing response. Require an authorised reconciliation in Review. Never dispatch from an ambiguous state.",
    composition:{level:"System",components:[
      part("prepare-wire","Originating participant","Persist a uniquely bound pacs.008 intent before sending."),
      part("confirm-wire","Interbank reconciliation","Check full sender and receiver evidence, retaining earlier positive observations."),
    ],storage:"Persist the approval, single intent and attempt, sender completion, credit reference, raw history and receipt outbox with revision fencing.",
    failure:"Submitted denotes an outstanding intent. The dispatcher owns transport and explicit reconcile_intent decisions. Beneficiary credit and any later return are separate."},
    reference:ref("FwSettlement","Tests rejection, a lost response, blocked redispatch, conflicting status, changed credit reference and successful explicit review."),
    ...chart("Draft",["Blocked","Refused","Settled"],[
      ["Draft","CannotPrepare","Preflight failed","Blocked","Issue no intent."],
      ["Draft","IntentCommitted","Order accepted for dispatch","Submitted","Keep a single immutable intent."],
      ["Submitted","Processing","PDNG alone","Submitted","Track the original payment."],
      ["Submitted","OriginalRefusal","Original RJCT without credit","Refused","Record the refusal."],
      ["Submitted","ProofComplete","Both participants agree","Settled","Emit one receipt."],
      ["Submitted","SenderCompleted","Only ACSC","AwaitAdvice","Retain successful status."],
      ["Submitted","Ambiguous","Missing or contrary evidence","Review","Park the intent."],
      ["AwaitAdvice","StillWaiting","Same completion without credit","AwaitAdvice","Keep the sender record."],
      ["AwaitAdvice","ReceiverConfirmed","Both records now match","Settled","Publish the receipt."],
      ["AwaitAdvice","Contradiction","Prior completion disputed","Review","Preserve earlier success."],
      ["Review","Unresolved","Authorised review remains inconclusive","Review","Retain the complete record."],
      ["Review","VerifiedRefusal","Reviewed original refusal with no prior positive evidence","Refused","Record the refusal."],
      ["Review","VerifiedStatus","Reviewed ACSC with no prior credit","AwaitAdvice","Await receiver evidence."],
      ["Review","VerifiedPair","Authorised review confirms both records","Settled","Close the original case."],
    ],[
      ["Identifier conflict","CannotPrepare","Blocked","No dispatch."],
      ["Pending then rejected","IntentCommitted Processing OriginalRefusal","Refused","Preserve the original rejection."],
      ["Direct proof","IntentCommitted ProofComplete","Settled","Publish once."],
      ["Receiver delay","IntentCommitted SenderCompleted StillWaiting ReceiverConfirmed","Settled","Retain completion across delayed evidence."],
      ["Contradictory rejection","IntentCommitted SenderCompleted Contradiction Unresolved","Review","Do not reverse observed completion."],
      ["Recovered refusal","IntentCommitted Ambiguous VerifiedRefusal","Refused","Require explicit review."],
      ["Recovered sender status","IntentCommitted Ambiguous VerifiedStatus","AwaitAdvice","Keep the receiver check outstanding."],
      ["Recovered pair","IntentCommitted Ambiguous VerifiedPair","Settled","No replacement payment."],
    ]),
  },
];
