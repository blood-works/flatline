import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Aviation";
const guide = "guides/holding-orders-and-paying-later";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/airline_stack_tests.blood";
  return example(symbol, "Pure read-side checks with synthetic local handles. " + scope, file, file, symbol);
}
function duffel(path:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Duffel", title:path === guide ? "Holding Orders and Paying Later" : path === "api/offers" ? "Offers API" : "Payments API",
    url:"https://duffel.com/docs/" + path, section, rule, boundary};
}

export const airlineMachines: Workflow[] = [
  {
    id:"aviation.hold-offer", industry, title:"Check whether a flight offer permits a hold",
    pattern:"Offer expiry and payment requirements", keywords:"Duffel offer requires_instant_payment expires_at airline hold price",
    summary:"Check that an offer was live when selected and that its own terms allowed deferred payment.",
    owner:"The offer reader captures the exact airline offer and selection time. The booking service separately supplies any resulting order.",
    identity:"Bind seller, offer ID, itinerary, passenger set, currency, total and immutable selection record. Resolve all times in UTC.",
    invariant:"Expire at the offer deadline. An instant-only offer cannot enter a hold flow. A holdable offer provides no evidence that an order exists.",
    recovery:"Obtain a new offer after expiry. Preserve the previous selection for audit. On an uncertain order creation inspect the original record before considering any replacement.",
    source:duffel("api/offers","Offers · expires_at and payment_requirements.requires_instant_payment",
      "An offer has a limited booking lifetime. Its payment requirements indicate whether instant payment is required.",
      "Local screening uses a strict expiry boundary. Only complete flight offers with a known payment requirement enter the check."),
    reference:reducer("FlightOffer","Checks the selection timestamp and instant-only flag. The adapter validates itinerary, offer eligibility fields and currency."),
    ...chart("Reviewing",["Eligible","Instant","Expired"],[
      ["Reviewing","Expired","Selection at or after expiry","Expired","Request a fresh offer."],
      ["Reviewing","Immediate","Live offer requires instant payment","Instant","Exclude this hold route."],
      ["Reviewing","Deferred","Live offer allows later payment","Eligible","Check for a matching hold."],
    ],[
      ["Late selection","Expired","Expired","No automatic booking."],
      ["Instant fare","Immediate","Instant","Do not treat as a hold."],
      ["Hold possible","Deferred","Eligible","Require separate order evidence."],
    ]),
  },
  {
    id:"aviation.held-fare", industry, title:"Refresh the price of a held flight",
    pattern:"Quote-specific consent", keywords:"Duffel price_changed payment_required_by price_guarantee_expires_at hold fare consent",
    summary:"Recheck a held order before its payment deadline. Request fresh consent when the latest amount or currency differs.",
    owner:"The order reader owns the latest fare snapshot. The traveller or authorised buyer supplies consent scoped to the quote.",
    identity:"Bind one held order and payment deadline. Intern identical total amount, currency and itinerary terms to one positive fare handle. Store separate retrieval times and evidence IDs.",
    invariant:"Space can remain reserved after a price guarantee expires. Check the live order even during a guarantee. A changed quote invalidates earlier consent. Stop new consent at the payment deadline.",
    recovery:"On price_changed read the order again. Preserve quote history locally. If the order no longer awaits payment inspect its documents and payment history before classifying it.",
    source:duffel(guide,"How does the price guarantee work? · What happens if I don’t pay? · How do I get the latest price?",
      "Holding space may leave price variable. Retrieve the current order price and respect the payment deadline.",
      "Separate consent is local policy. No purchase, payment, extension or price guarantee is created by this check."),
    reference:reducer("HeldFare","Tests deadline equality and reconsent after consecutive changes. Supply verified ordered quote snapshots and authorised responses."),
    ...chart("Refreshing",["Agreed","Closed"],[
      ["Refreshing","Same","Current price matches the selected terms","Agreed","Bind that price."],
      ["Refreshing","Change","Current price differs","Consent","Ask about the new quote."],
      ["Refreshing","Closed","Deadline reached or payment no longer awaited","Closed","Inspect the order."],
      ["Consent","Revised","Another price replaces the proposal","Consent","Request fresh consent."],
      ["Consent","Stale","Consent names an earlier quote","Consent","Reject the approval."],
      ["Consent","Accept","Active quote accepted before deadline","Agreed","Bind the new terms."],
      ["Consent","Stop","Declined, expired or no longer awaiting payment","Closed","Refer for inspection."],
    ],[
      ["Same price","Same","Agreed","Retain current price evidence."],
      ["Successive changes","Change Revised Stale Accept","Agreed","Only the latest quote can qualify."],
      ["Deadline reached","Change Stop","Closed","No new agreement."],
      ["Already closed","Closed","Closed","Do not assume paid."],
    ]),
  },
  {
    id:"aviation.payment-report", industry, title:"Track a payment against an airline hold",
    pattern:"Single provider payment outcome", keywords:"Duffel flight payment pending succeeded failed cancelled order",
    summary:"Observe an existing payment attempt. Route a reported success to a separate order and ticket check.",
    owner:"The payment provider reports payment status. The seller links the exact payment record to an existing airline order.",
    identity:"Bind seller account, order ID, payment ID, amount, currency and fare revision. Replay a pending observation only against the original attempt.",
    invariant:"Pending cannot establish a ticket or a failed charge. Provider success triggers document verification. Neither failure nor cancellation creates a new payment.",
    recovery:"Retrieve the same payment after a missed notification. Reconcile contradictory results and any unknown original intent explicitly before further action.",
    source:duffel("api/payments","Payment object · status and failure information",
      "The payment status distinguishes pending, succeeded, failed and cancelled. A pending result can later resolve to success or failure.",
      "One existing payment at the expected total. Excludes partial funding, disputes and bank settlement."),
    reference:reducer("AirPayment","Tests payment correlation, pending results and final routing. The adapter compares order, amount and currency."),
    ...chart("Watching",["SuccessReport","Failed","Cancelled"],[
      ["Watching","Pending","Attempt still processing","Watching","Keep watching without charging."],
      ["Watching","Wrong","Another payment ID","Watching","Reject the observation."],
      ["Watching","Succeeded","Current payment succeeded","SuccessReport","Retrieve order evidence."],
      ["Watching","Failed","Provider reports failure","Failed","Inspect failure details."],
      ["Watching","Cancelled","Provider reports cancellation","Cancelled","Inspect cancellation."],
    ],[
      ["Delayed report","Pending Wrong Succeeded","SuccessReport","Read the order once."],
      ["Failed payment","Pending Failed","Failed","No automatic retry."],
      ["Cancelled payment","Cancelled","Cancelled","No ticket assertion."],
    ]),
  },
  {
    id:"aviation.ticket-evidence", industry, title:"Verify documents on a paid hold order",
    pattern:"Payment flag and document evidence", keywords:"Duffel awaiting_payment electronic_ticket issued documents expired held flight",
    summary:"Avoid mistaking expiry for successful ticketing when the order stops awaiting payment.",
    owner:"The order service supplies current payment status and issued documents. The seller validates the expected ticket against the traveller and itinerary.",
    identity:"Bind order ID, current order revision, passenger and expected electronic ticket. Keep provider identifiers in restricted storage and expose only a receipt handle.",
    invariant:"Require both a cleared awaiting_payment flag and the expected document. A false flag without documents cannot distinguish payment from hold expiry.",
    recovery:"Poll the current order within a bounded evidence window. Escalate missing documents or contradictory status. Never reissue a ticket because a read was incomplete.",
    source:duffel(guide,"What happens if I don’t pay? · Paying for the order",
      "An unpaid hold can lapse and stop awaiting payment. Verification after payment also checks for issued documents.",
      "Single traveller and one expected electronic ticket. Ticket validity for travel, check-in and multi-ticket journeys are outside scope."),
    reference:reducer("TicketEvidence","Tests payment flag and optional document presence. The adapter verifies document type and passenger binding."),
    ...chart("Awaiting",["Verified","Inconsistent"],[
      ["Awaiting","Missing","No matching ticket present","Awaiting","Wait within the evidence window."],
      ["Awaiting","Conflict","Ticket present while awaiting payment","Inconsistent","Request investigation."],
      ["Awaiting","Issued","Expected ticket present and no payment awaited","Verified","Archive the ticket reference."],
    ],[
      ["Hold expired","Missing","Awaiting","No paid assertion."],
      ["Document delayed","Missing Issued","Verified","Archive only after both checks."],
      ["Contradiction","Conflict","Inconsistent","No automatic reissue."],
    ]),
  },
];

export const airlineStack: Workflow[] = [
  {
    id:"aviation.hold-review", industry, title:"Match a deferred offer to its held order",
    pattern:"Offer to order correlation", keywords:"Duffel airline booking pay later quote hold matching",
    summary:"Start with the selected offer, switch to the actual order identity and bind the agreed current fare.",
    owner:"The booking audit owns one offer-to-order link. The price reader checks the held order under its own payment deadline.",
    identity:"Pin the selected offer and traveller set. Require a verified order of type hold for that offer before switching to the order ID.",
    invariant:"An eligible offer alone cannot bind a fare. The hold deadline and current order price govern the second check independently of original offer expiry.",
    recovery:"Resolve unknown creation against provider records. Hold conflicting order links for manual review. Record late price changes under a fresh audit revision.",
    reference:reducer("AirHoldReview","Tests the identity change and quote handoff. The adapter verifies the offer link and creation evidence."),
    composition:{
      level:"Workflow",components:[
        {id:"aviation.hold-offer",role:"Screen the selected offer",contract:"CheckHold permits lookup. Only a matching existing hold produces Bound. Expired or instant-only selections yield Unavailable."},
        {id:"aviation.held-fare",role:"Bind current terms",contract:"RefreshFare reads the held order. BindQuote supplies Agreed for that order. Closure refers the case for inspection."},
      ],
      storage:"Persist the selected offer snapshot, matching order, deadline and agreed quote with the MatchPayment outbox entry.",
      failure:"Missing order evidence blocks the handoff. No handler creates another booking to fill the gap.",
    },
    ...chart("Offer",["Matched","Exception"],[
      ["Offer","Bound","Eligible selection and verified matching hold","Held","Read current terms."],
      ["Offer","Unavailable","Selection cannot support a hold","Exception","Refer for inspection."],
      ["Held","Wrong","Fare evidence for another order","Held","Reject the quote."],
      ["Held","Agreed","Current quote accepted for this order","Matched","Hand off the order and fare."],
      ["Held","Closed","No current agreement available","Exception","Inspect the order."],
    ],[
      ["Matched hold","Bound Wrong Agreed","Matched","Ignore unrelated quote evidence."],
      ["Ineligible","Unavailable","Exception","No fare check."],
      ["Expired hold","Bound Closed","Exception","No new payment request."],
    ]),
  },
  {
    id:"aviation.ticket-audit", industry, title:"Reconcile payment success with issued ticket evidence",
    pattern:"Payment then order verification", keywords:"Duffel ticketing airline order documents payment reconciliation",
    summary:"After a matched payment succeeds, retrieve the order independently and verify its document before reporting success.",
    owner:"A seller-side auditor correlates provider payment evidence and a fresh order response. It never dispatches a charge.",
    identity:"Pin one order, consented fare, payment attempt and passenger. Compare the precise approved total and currency before accepting the success report.",
    invariant:"Only the matched provider success opens the document check. An unmatched payment, expired hold or missing ticket cannot produce an evidence packet.",
    recovery:"Read the original payment and order after interruption. Escalate inconclusive document checks at the deadline. Keep raw payment evidence separate from ticket records.",
    reference:reducer("TicketAudit","Tests order and quote identity, premature documents and conflicting outcomes. Component adapters supply authoritative evidence."),
    composition:{
      level:"Workflow",components:[
        {id:"aviation.payment-report",role:"Identify the observed attempt",contract:"ReadOrder carries the approved fare binding as Success. Failed and cancelled attempts require investigation."},
        {id:"aviation.ticket-evidence",role:"Verify ticket issuance",contract:"Retrieve checks the same order. Archive supplies Issued with a ticket handle. Contradictions or an exhausted evidence window yield Inconclusive."},
      ],
      storage:"Save the success receipt before requesting order details. Persist the verified document and evidence outbox under the same audit key.",
      failure:"An unrelated ticket cannot resolve a missing one. Preserve the original payment ID on every exception.",
    },
    ...chart("Payment",["Filed","Review"],[
      ["Payment","Wrong","Incorrect fare or premature document","Payment","Reject the attempted match."],
      ["Payment","Success","Payment matches order and agreed quote","Documents","Retrieve the current order."],
      ["Payment","Failure","Payment failed or cancelled","Review","Inspect the attempt."],
      ["Documents","Issued","Verified ticket on this order","Filed","Send evidence."],
      ["Documents","Inconclusive","Expired evidence window or contradictory status","Review","Investigate missing evidence."],
    ],[
      ["Corrected match","Wrong Success Issued","Filed","File only the bound ticket."],
      ["Payment issue","Failure","Review","No ticket assertion."],
      ["Ticket missing","Success Inconclusive","Review","Do not charge again."],
    ]),
  },
  {
    id:"aviation.hold-register", industry, title:"Airline pay-later booking evidence register",
    pattern:"Order and fare revision audit", keywords:"Duffel held airline retail ticket flight offer payment verification pending reconciliation",
    summary:"Join a held booking’s accepted fare to a verified payment and issued electronic ticket. Route revised terms and missing evidence to the seller.",
    owner:"The agency owns the audit register. External booking and payment systems retain their own authority. This system only reads and reconciles their evidence.",
    identity:"Bind tenant, selection, order, passenger, agreed fare and audit generation. Resolve the exact ticket reference behind a private handle. Compare message IDs and immutable payloads on replay.",
    invariant:"A matching order and current consented fare must accompany the verified document. Documented is a local evidence result. It cannot create a charge, issue a ticket or guarantee travel.",
    recovery:"If the provider reports revised terms, fence the current generation and recheck price evidence. Inspect existing payments before closing a lapsed hold. Never infer failure from timeout.",
    reference:reducer("FlightRegister","Integration drives both workflows through stale pricing and successful document correlation. All provider reads and authorisations are external."),
    composition:{
      level:"System",components:[
        {id:"aviation.hold-review",role:"Resolve the booking and terms",contract:"MatchPayment supplies the order and agreed fare. Refer maps to Unavailable and stops automatic matching."},
        {id:"aviation.ticket-audit",role:"Establish ticket evidence",contract:"Audit binds an existing payment to the selected order and fare. Evidence returns the order, ticket and pinned quote in its envelope. Investigation yields Disputed."},
      ],
      storage:"Use independent offer and ticket journals. Compare the current fare revision before atomically saving the evidence index and inbox receipt.",
      failure:"Quarantine mismatched evidence. On revised terms reload the original order and its payment history before starting a replacement audit.",
    },
    ...chart("Reviewing",["Documented","Exception"],[
      ["Reviewing","Unavailable","No eligible held order","Exception","Inspect selection."],
      ["Reviewing","Matched","Order and agreed fare linked","Verifying","Audit the existing payment."],
      ["Verifying","Stale","Ticket evidence names another fare or order","Verifying","Reject the evidence."],
      ["Verifying","Evidence","Matching order, quote and ticket","Documented","Record the private document handle."],
      ["Verifying","Disputed","Current payment or ticket unresolved","Exception","Inspect the original records."],
      ["Verifying","Revised","Fare revision invalidated","Exception","Refresh the order."],
    ],[
      ["Verified booking","Matched Stale Evidence","Documented","One ticket linked to current terms."],
      ["No eligible hold","Unavailable","Exception","No payment lookup."],
      ["Unresolved evidence","Matched Disputed","Exception","No replacement charge."],
      ["Fare changed","Matched Revised","Exception","Do not use obsolete consent."],
    ]),
  },
];
