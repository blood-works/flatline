import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/fedwire_return_tests.blood";
const base = {
  industry:"Banking",
  keywords:"Fedwire Funds Service ISO 20022 return request recall payment reversal interbank USD camt.056 camt.029 admi.007 pacs.004 pacs.002 UETR",
  owner:"The original sender owns the return case. The receiving participant decides whether to send a separate payment back.",
  identity:"Bind the original participants, IMAD, UETR, amount, date and credit receipt. Keep separate identities for the request, return payment and new advice.",
};
function ref(symbol:string,scope:string) {
  return example(symbol,scope+" Synthetic IDs index authenticated records. This direct bilateral example handles one full USD return. No messages are sent.",file,file,symbol+" ");
}
function spec(section:string,rule:string,boundary:string):Authority {
  return {publisher:"Federal Reserve Financial Services",title:"Fedwire Funds Service ISO 20022 Format FAQ",
    url:"https://www.frbservices.org/resources/financial-services/wires/fedwire-services-frequently-asked-questions/fedwire-service-iso-20022-faq/format-faq/",
    section,rule,boundary};
}
function part(name:string,role:string,contract:string) {
  return {id:"fedwire."+name,role,contract};
}
function decide(initial:string,rows:[string,string,string,string,string][]) {
  return chart(initial,rows.map(c=>c[2]),rows.map(([e,g,t,a])=>[initial,e,g,t,a]),rows.map(([e,,t,a,n])=>[n,e,t,a]));
}
export const fedwireReturnMachines:Workflow[] = [
  {
    ...base,id:"fedwire.original-credit",title:"Locate the settled wire before requesting a return",pattern:"Original payment evidence",
    summary:"Compare the supplied payment identity to the original interbank receipt held by the bank.",
    invariant:"A pending order, a missing receipt or a different credit cannot open this return case.",
    recovery:"Recover the original settlement and credit references. Investigate incomplete settlement separately.",
    source:spec("Payment Return Messages Questions 5 and 7",
      "The return process relates to a previously settled value transfer.",
      "The bank requires a trusted journal containing the same bilateral credit proof as the original order. It keeps that receipt immutable."),
    reference:ref("FrOriginal","Tests missing, changed and unbound original credit evidence."),
    ...decide("Check",[
      ["NoOriginal","No prior settlement receipt","Missing","Investigate the original wire.","Unresolved payment"],
      ["WrongReceipt","Missing fields or changed payment","Foreign","Quarantine the mismatched record.","Changed advice"],
      ["PriorCredit","Exact verified receipt","Confirmed","Preserve the original payment.","Prior USD 100.00"],
    ]),
  },
  {
    ...base,id:"fedwire.return-authority",title:"Reserve a single full-return case",pattern:"Return case ownership",
    summary:"Check the bank’s approval and exclude parallel requests or a second claim after a completed return.",
    invariant:"Only a separately approved, unclaimed original payment can receive a fresh request identity.",
    recovery:"Recover an existing case by original wire identity. Escalate a conflicting approval without issuing another request.",
    source:spec("Payment Return Messages Questions 4 and 7",
      "The service does not set a return request age limit. A return request refers to a settled payment.",
      "Approval, eligibility periods and exclusive ownership are local controls. Reserve unique case and request keys atomically."),
    reference:ref("FrAuthority","Tests stale approval, occupied case, absent authority and an eligible payment."),
    ...decide("Review",[
      ["MandateMismatch","Missing authority, wrong original or reused identity","Unauthorized","Obtain a valid mandate.","Altered amount"],
      ["ClaimExists","Open or paid claim already indexed","AlreadyClaimed","Load the existing case.","Second request"],
      ["ClaimAvailable","Exact approval and no prior claim","Approved","Reserve the request ID.","Fresh authority"],
    ]),
  },
  {
    ...base,id:"fedwire.return-request",title:"Select camt.056 for a nonvalue return request",pattern:"Request versus payment",
    summary:"Keep a request to recover funds separate from an investigation and from an actual return of value.",
    invariant:"Only camt.056 produces a request. The request moves no funds.",
    recovery:"Correct the chosen message family before dispatch. Do not represent the request as a credit.",
    source:spec("Payment Return Messages Questions 5 and 7",
      "A return request uses camt.056. An information request uses camt.110. The separate payment return uses pacs.004.",
      "The requesting participant cannot create evidence of the other participant’s settlement by issuing a value message itself."),
    reference:ref("FrRequest","Checks all three message choices and rejects reuse of the original IMAD slot."),
    ...decide("Select",[
      ["InformationRequest","Selected camt.110","Investigation","Exclude the information request.","Inquiry proposed"],
      ["PaymentInstead","Selected pacs.004","ValueMessage","Keep payment authority separate.","Wrong payment direction"],
      ["NonvalueRequest","Selected camt.056 and fresh identity","Nonvalue","Emit a request only.","Return requested"],
    ]),
  },
  {
    ...base,id:"fedwire.return-response",title:"Distinguish two meanings of camt.029",pattern:"Response origin classification",
    summary:"Separate a service business error from a participant refusal. A positive acknowledgement confirms the nonvalue exchange only.",
    invariant:"Message type alone cannot distinguish a rejected request from a refusal by the other participant.",
    recovery:"Authenticate the source and original request reference. Keep a lost response unresolved and investigate the original submission.",
    source:spec("Payment Return Messages Question 6 and Investigation Message Question 1",
      "The service may report request errors in camt.029. A participant may use the same message to refuse a request. A positive acknowledgement uses admi.007.",
      "The reader validates the envelope, source, response codes and original case. The example accepts only these classified results."),
    reference:ref("FrResponse","Checks silence, switched correlation, incorrect origin, acknowledgement, service error and refusal."),
    ...decide("Read",[
      ["MissingResponse","No response available","Silent","Park for review.","Lost reply"],
      ["SourceConflict","Unverified origin, foreign request or invalid combination","Conflict","Escalate the mismatch.","Participant sent service acknowledgement"],
      ["ServiceAck","Authenticated service admi.007","Acknowledged","Wait for separate payment evidence.","Nonvalue accepted"],
      ["ServiceError","Service camt.029 for the request","Undelivered","Record the delivery failure.","Business error"],
      ["CounterpartyRefusal","Participant camt.029 refusal","Declined","Retain the refusal.","Return declined"],
    ]),
  },
  {
    ...base,id:"fedwire.return-value",title:"Confirm settlement of the separate pacs.004",pattern:"Returned value evidence",
    summary:"Classify the returning bank’s payment status and the original sender’s new Advice of Credit.",
    invariant:"A request acknowledgement, pending payment or ACSC with missing receiver evidence cannot produce this receipt.",
    recovery:"Obtain the correlated payment and receiving credit. Preserve an unresolved or rejected return separately from the original payment.",
    source:spec("Format question 12 and Payment Return Messages Question 5",
      "The payment return is a value message. A pending status can resolve to settlement completion or rejection.",
      "A trusted bilateral reader provides the returning bank’s status and a separate credit reference. Both are required here by bank policy."),
    reference:ref("FrValue","Checks missing payment, pending, rejected, inconsistent status and corroborated return settlement."),
    ...decide("Read",[
      ["NoPayment","No pacs.004 observed","Absent","Keep awaiting value.","Acknowledgement only"],
      ["InconsistentCredit","Untrusted, incomplete or contradictory records","Invalid","Hold for investigation.","ACSC without credit"],
      ["ReturnPending","PDNG without credit","Processing","Track the return attempt.","Payment in progress"],
      ["ReturnRejected","RJCT without credit","Failed","Investigate the value failure.","Payment rejected"],
      ["ReturnCredited","Authenticated ACSC and receiver evidence","Credited","Check the original reference and direction.","Credit received"],
    ]),
  },
  {
    ...base,id:"fedwire.return-match",title:"Match a full return to the original wire",pattern:"Reverse account direction",
    summary:"Require the original references, new return identity, reverse participant roles and exact original amount.",
    invariant:"A different payment, a partial return or another credit in the original direction cannot resolve the case.",
    recovery:"Hold a partial, indirect or disputed return for separate reconciliation. Never erase the original receipt.",
    source:spec("Payment Return Messages Questions 1, 3 and 5",
      "Payment return data identifies the original transaction. The return chain describes parties in their roles for the new return.",
      "This direct, full-return policy uses an authenticated join to the original journal. Partial returns, other value types and intermediaries require separate logic."),
    reference:ref("FrMatch","Tests original UETR drift, a reused request reference, wrong direction, missing authority and one cent short."),
    ...decide("Check",[
      ["IdentityConflict","Changed origin, reused reference or earlier day","WrongOrigin","Reject the association.","Different UETR"],
      ["DirectionConflict","Participants do not reverse","WrongRoute","Review the route.","Third party credit"],
      ["PartialOrExcess","Amount differs from the original","WrongAmount","Refer the unmatched amount.","Short return"],
      ["WholeReturn","Verified reverse credit matches the entire payment","Returned","Keep both immutable records.","Full USD return"],
    ]),
  },
];

const original = part("original-credit","Original receipt","Pin the settled transfer and retain the credit evidence as an immutable case key.");
export const fedwireReturnStack:Workflow[] = [
  {
    ...base,id:"fedwire.request-return",title:"Open a Fedwire return request",pattern:"Controlled nonvalue submission",
    summary:"Check a previously settled payment and an exclusive mandate before preparing the camt.056.",
    invariant:"Only the authorised case receives a nonvalue intent. No opening path books a refund.",
    recovery:"Keep the prior payment intact. Resolve missing proof or an occupied case before authorising further action.",
    composition:{level:"Workflow",components:[original,
      part("return-authority","Exclusive mandate","Reserve the approved case once for the original payment."),
      part("return-request","Message family","Propose only a nonvalue return request."),
    ],storage:"Commit the original receipt, approval, unique case identity and fenced request intent in the same transaction.",
    failure:"The adapter validates authority and delivers the request. A missing response cannot authorise a repeat."},
    reference:ref("FrOpening","Composes the prior settlement, exclusive mandate and request route."),
    ...decide("Prepare",[
      ["UnprovedOriginal","Prior receipt missing or mismatched","Unproved","Hold the request.","No credit record"],
      ["ClaimBlocked","Existing claim or invalid authority","Blocked","Recover the original case.","Concurrent claim"],
      ["IncorrectFamily","A different message was selected","Misdirected","Stop submission.","Payment proposed"],
      ["RequestPrepared","Verified receipt, mandate and message","Requested","Journal the camt.056.","Nonvalue intent"],
    ]),
  },
  {
    ...base,id:"fedwire.resolve-return",title:"Reconcile the response and the returned payment",pattern:"Nonvalue and value evidence",
    summary:"Check the retained request response alongside the current pacs.004 observation. A participant refusal and a service rejection are separate outcomes.",
    invariant:"Only an acknowledged request with an exact, independently verified return yields interbank credit evidence.",
    recovery:"Investigate ambiguous, conflicting or rejected payment evidence without automatically sending another request.",
    composition:{level:"Workflow",components:[original,
      part("return-response","Response","Verify the response source and case identity."),
      part("return-value","Payment status","Look for an independently settled pacs.004."),
      part("return-match","Allocation","Check the entire reverse credit against the original transfer."),
    ],storage:"Retain the journalled original, request response, separate return identity and receiving credit in one correlated case.",
    failure:"An unsolicited or partial credit requires separate review. Never use a missing response or payment as evidence of refusal."},
    reference:ref("FrResolution","Checks no response, acknowledgement alone, service error, refusal, mixed evidence and a full return."),
    ...decide("Inspect",[
      ["DisputedReturn","Missing, contradictory or invalid evidence","Review","Escalate without credit.","Credit after refusal"],
      ["NoSettledReturn","Request acknowledged but no completed payment","Waiting","Track the original claim.","Pending value"],
      ["RequestUndelivered","Service error and no payment","DeliveryError","Investigate the request.","Business rejection"],
      ["RequestDeclined","Participant refuses and no payment","Refusal","Retain the refusal.","Counterparty refusal"],
      ["FullPaymentMatched","Acknowledged request and exact returned credit","Returned","Record the interbank return.","Verified pacs.004"],
    ]),
  },
  {
    ...base,id:"fedwire.return-case",title:"Fedwire return request and payment recovery",pattern:"Post-settlement return case",
    summary:"Request a USD 100.00 return, investigate ambiguous evidence and record a distinct interbank credit once when funds come back.",
    invariant:"No state issues a customer refund. The original transfer remains settled. A new credit must match the tracked payment identity.",
    recovery:"Use explicit review for uncertain outcomes. Escalate late value after closure as a separate exception. Never repeat the request automatically.",
    composition:{level:"System",components:[
      part("request-return","Request owner","Create one nonvalue intent for the original approved payment."),
      part("resolve-return","Reconciliation","Verify complete evidence and preserve the candidate payment across observations."),
    ],storage:"Persist case and transfer identities, raw observation history and review decisions. Commit the interbank credit notice and closure atomically.",
    failure:"Adapters authenticate both participants, fence dispatch, reconcile unknown intents and retain late exceptions. Customer account allocation needs a separate decision."},
    reference:ref("FrCase","Covers conflicting and duplicate replies, changed payment identity, pending status, late credit evidence and explicit recovery."),
    ...chart("Draft",["Blocked","DeliveryError","Refused","Returned"],[
      ["Draft","BlockedRequest","Opening failed or request identity changed","Blocked","Do not send."],
      ["Draft","RequestCommitted","Approved request intent","Submitted","Record one request."],
      ...["Submitted","Waiting","Review"].flatMap((s):Edge[]=>{
        const via = s==="Review" ? "Authorised review of " : "Observation of ";
        return [
          [s,"AwaitPayment",via+"acknowledgement with missing or pending payment","Waiting","Keep the same case."],
          [s,"EvidenceConflict",via+"missing, inconsistent or switched evidence","Review","Retain disputed evidence."],
          [s,"RefusalConfirmed",via+"participant refusal without a payment candidate","Refused","Keep the refusal."],
          [s,"PaymentConfirmed",via+"complete matching return","Returned","Record one interbank credit."],
        ];
      }),
      ...["Submitted","Review"].map((s):Edge=>[s,"DeliveryFailed","Verified service error without prior acknowledgement or payment","DeliveryError","Keep the service error."]),
    ],[
      ["No prior settlement","BlockedRequest","Blocked","No request."],
      ["Delivery rejected","RequestCommitted DeliveryFailed","DeliveryError","Preserve service error."],
      ["Immediate refusal","RequestCommitted RefusalConfirmed","Refused","No value booked."],
      ["Complete response","RequestCommitted PaymentConfirmed","Returned","Record the separate payment."],
      ["Pending then credited","RequestCommitted AwaitPayment AwaitPayment PaymentConfirmed","Returned","Retain the same payment identity."],
      ["Later refusal","RequestCommitted AwaitPayment RefusalConfirmed","Refused","No refund."],
      ["Contradiction","RequestCommitted AwaitPayment EvidenceConflict EvidenceConflict","Review","Preserve earlier evidence."],
      ["Recovered service error","RequestCommitted EvidenceConflict DeliveryFailed","DeliveryError","Require explicit review."],
      ["Recovered refusal","RequestCommitted EvidenceConflict RefusalConfirmed","Refused","Keep the original order intact."],
      ["Recovered acknowledgement","RequestCommitted EvidenceConflict AwaitPayment","Waiting","Wait for value."],
      ["Recovered credit","RequestCommitted EvidenceConflict PaymentConfirmed","Returned","Record the verified credit once."],
    ]),
  },
];
