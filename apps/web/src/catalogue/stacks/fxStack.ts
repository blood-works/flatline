import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "FX settlement";
const file = "apps/demo/tests/domains/fx_wallet_tests.blood";
const docs = "https://www.airwallex.com/docs/";
const pages = {
  quotes: ["Quotes API", "api/transactional_fx/quotes/api"],
  conversion: ["Conversion API", "api/transactional_fx/conversion"],
  terms: ["Quotes", "transactional-fx/get-started/choose-your-fx-solution/quotes"],
  statuses: ["Conversion statuses", "transactional-fx/get-started/create-a-conversion/conversion-statuses"],
};

function source(page: keyof typeof pages, section: string, rule: string, boundary: string): Authority {
  const [title, path] = pages[page];
  return { publisher: "Airwallex", title, url: docs + path, section, rule, boundary };
}

function ref(symbol: string, scope: string) {
  return example(symbol, scope + " Tests use synthetic provider evidence and stable numeric tokens for identifiers.", file, file, symbol + " ");
}

function part(slug: string, role: string, contract: string) {
  return { id: "fx." + slug, role, contract };
}

export const fxMachines: Workflow[] = [
  {
    id: "fx.quote-window", industry, title: "Airwallex quote validity at dispatch", pattern: "Bounded rate reservation",
    summary: "Check when an approved FX quote becomes usable and close the window at expiry. The booking worker must recheck the same deadline.",
    keywords: "foreign exchange currency quote price lock validity valid_from_at valid_to_at rate TTL",
    source: source("quotes", "Retrieve a Quote · quote_id, valid_from_at and valid_to_at",
      "The quote identifies a rate and its validity window. Retrieve the resource by its unique quote identifier.",
      "The local policy uses a half-open interval after normalising timestamps. Subtract clock uncertainty and transport margin from the dispatch deadline in a live adapter."),
    owner: "The quote reader authenticates the account and returns the bounds for the approved quote.",
    identity: "Pin the quote ID, account, rate, directed currency pair, selected value date and both validity timestamps to one approval revision.",
    invariant: "Eligibility is a time-limited proposal. A delayed worker cannot extend it or substitute an unquoted market conversion.",
    recovery: "On expiry, request a new quote and a new approval. Resolve any previously submitted attempt before creating another.",
    ...chart("Waiting", ["Usable", "Expired"], [
      ["Waiting","TooEarly","Trusted time precedes the start","Waiting","Retain the original start time."],
      ["Waiting","WithinWindow","Same quote and start ≤ now < end","Usable","Return the quote ID and both original bounds."],
      ["Waiting","AtDeadline","Trusted time has reached or passed the end","Expired","Suppress eligibility."],
    ], [
      ["First valid instant","WithinWindow","Usable","A matching quote becomes eligible once."],
      ["Future quote","TooEarly WithinWindow","Usable","No proposal leaves before the start."],
      ["Delayed observation","TooEarly AtDeadline","Expired","A missed window has no usable receipt."],
    ]),
    reference: ref("FxWindow","Exercises the exact start and expiry instants, a malformed window and a foreign quote."),
  },
  {
    id: "fx.submission-result", industry, title: "Recover an uncertain Airwallex conversion", pattern: "Request and conversion identity",
    summary: "Bind a conversion to its original request and quote. A missing creation reply parks the instruction for explicit investigation.",
    keywords: "fx conversion booking lost reply request_id conversion_id quote_id expired_quote idempotency UnknownOutcome",
    source: source("conversion", "Create a Conversion · request_id, quote_id, conversion_id and expired_quote",
      "The service expects a unique request ID and rejects reused IDs. A created conversion has its own identifier. The creation endpoint can reject an expired quote.",
      "A duplicate rejection cannot establish the original outcome. Verified is a local reconciliation decision on authenticated records. This example does not promise lookup by request ID."),
    owner: "The booking worker owns the existing dispatch. A separate reconciler has exclusive access to the unresolved intent.",
    identity: "Bind an immutable sell-side instruction, account, attempt, quote ID and unique request ID to the durable intent before dispatch.",
    invariant: "A recovered binding requires the original request and quote and a nonzero conversion ID. No branch sends a replacement trade.",
    recovery: "Mark a lost in-flight result UnknownOutcome. Obtain the original conversion evidence and reconcile under exclusive ownership. An inconclusive search leaves the intent parked.",
    ...chart("Sent", ["Located","Refused"], [
      ["Sent","Created","Direct reply binds the original request and quote to a conversion","Located","Record the conversion ID without inferring settlement."],
      ["Sent","ExpiredQuote","Definitive expired_quote rejection for this attempt","Refused","Retire the expired proposal."],
      ["Sent","Lost","No reliable creation result","Investigating","Request human or automated reconciliation under one owner."],
      ["Investigating","Inconclusive","No definitive outcome for the request","Investigating","Preserve the uncertainty without another submission."],
      ["Investigating","Verified","Reviewer confirms the original conversion against both request and quote","Located","Attach the recovered ID."],
    ], [
      ["Normal creation","Created","Located","Begin tracking the booked conversion."],
      ["Provider expiry","ExpiredQuote","Refused","Stop this attempt."],
      ["Interrupted response","Lost Inconclusive Verified","Located","Resume the same conversion without a second booking."],
      ["Search exhausted","Lost Inconclusive","Investigating","A missing record cannot authorise a trade."],
    ]),
    reference: ref("FxSubmission","Starts after the one dispatch and checks direct replies, late replies and reviewed evidence."),
  },
  {
    id: "fx.conversion-progress", industry, title: "Airwallex wallet settlement and overdue funding", pattern: "Authoritative conversion status",
    summary: "Follow scheduled, overdue, settled and cancelled conversions. A funding alert leaves the original conversion open.",
    keywords: "foreign exchange FX settlement post-funded settlement_cutoff_at webhook updated_at SCHEDULED OVERDUE SETTLED CANCELLED",
    source: source("statuses", "Conversion statuses · Status and next steps",
      "SCHEDULED records a booking. OVERDUE can follow insufficient funds after the post-funded cut-off. SETTLED confirms a Wallet settlement. CANCELLED ends the conversion.",
      "Use authenticated current conversion snapshots after webhook delivery. Deduplication, skipped intermediate states and review of contradictory timestamps are local policies."),
    owner: "The wallet observer owns status projections. Treasury owns resolution of an overdue funding alert.",
    identity: "Match the authenticated account and conversion_id. Order by the resource updated_at timestamp. Reject missing timestamps and unrelated conversions.",
    invariant: "Only SETTLED emits a request to compare the two actual currency legs. No alert or booking status establishes receipt by an external beneficiary.",
    recovery: "Re-read the same conversion after missing a notification. Investigate regressions or inconsistent snapshots and keep any amendment in its own reviewed case.",
    ...chart("Tracking", ["Settled","Cancelled","Review"], [
      ["Tracking","Scheduled","Booked with a future or pending settlement","Scheduled","Wait for settlement evidence."],
      ["Scheduled","Scheduled","Same status at a newer or unchanged time","Scheduled","Keep the latest timestamp."],
      ...["Tracking","Scheduled","Overdue"].flatMap((from): Workflow["edges"] => [
        [from,"Overdue","Current post-funded status is OVERDUE","Overdue",from === "Overdue" ? "Suppress a duplicate alert." : "Alert treasury once and keep tracking."],
        [from,"Settled","New current status is SETTLED","Settled","Send the conversion ID and revision to the terms check."],
        [from,"Cancelled","New current status is CANCELLED","Cancelled","Withhold the settlement receipt."],
      ]),
      ...["Scheduled","Overdue"].flatMap((from): Workflow["edges"] => [
        [from,"Older","Resource time precedes the stored timestamp",from,"Ignore stale information."],
        [from,"Conflict","Different statuses at one timestamp or a regression from overdue to scheduled","Review","Freeze publication for review."],
      ]),
    ], [
      ["Immediate settlement","Settled","Settled","Verify actual wallet legs."],
      ["Cancelled before observation","Cancelled","Cancelled","No release."],
      ["Post-funded recovery","Overdue Older Overdue Settled","Settled","Alert once, then check final terms."],
      ["Overdue cancellation","Overdue Cancelled","Cancelled","Preserve the cancelled record."],
      ["Status regression","Overdue Conflict","Review","Escalate without release."],
      ["Normal settlement","Scheduled Older Scheduled Settled","Settled","Provide the final revision."],
      ["Scheduled cancellation","Scheduled Cancelled","Cancelled","No receipt."],
      ["Cut-off passed","Scheduled Overdue","Overdue","Leave the trade open."],
      ["Contradictory snapshots","Scheduled Conflict","Review","Investigate the conflicting observations."],
    ]),
    reference: ref("FxProgress","Covers skipped observations, stale snapshots, equal-time disagreement, cancellation and alert suppression."),
  },
  {
    id: "fx.conversion-terms", industry, title: "Match the settled FX legs to a treasury mandate", pattern: "Exact two-currency comparison",
    summary: "Check the actual debit and credit against independent approval limits expressed as exact amounts in this profile. Quote notionals alone are indicative.",
    keywords: "Airwallex FX quote GBP EUR sell_currency buy_currency sell_amount buy_amount conversion_date minor units rounding value date",
    source: source("terms", "Transaction flow · rate guarantee and indicative amounts",
      "The quote guarantees a rate for its validity period. The conversion carries the quote ID, currencies and applicable date. The client can change amounts and fixed side at booking.",
      "This stricter local mandate fixes the sell side and accepts only an exact approved result for both amounts. Verify the dealt side at the adapter. Exclude fees and amendments or reconcile them independently."),
    owner: "Treasury owns the approved mandate. The adapter maps the provider response to exact currency-specific minor units without floating-point conversion.",
    identity: "Bind the settled conversion ID and updated_at revision to request, quote, value date, sell currency, buy currency and each amount.",
    invariant: "Amounts in different currencies are never added or netted. One minor unit of variance on either side blocks the receipt.",
    recovery: "Fetch the matching revision if evidence is stale. Hold any change in economics for review against the original approved order and settlement record.",
    ...chart("Checking", ["Matched","Disputed"], [
      ["Checking","OtherSnapshot","Conversion ID or status revision differs","Checking","Reject and retrieve the correct snapshot."],
      ["Checking","ExactLegs","Identifiers, value date, directed currencies and both amounts match","Matched","Emit the matched leg record once."],
      ["Checking","Variance","Same snapshot but a request, quote or economic term differs","Disputed","Retain the mismatched record for investigation."],
    ], [
      ["Approved conversion","ExactLegs","Matched","Both actual amounts are preserved independently."],
      ["Stale read","OtherSnapshot ExactLegs","Matched","Only the matching revision can close."],
      ["Unexpected fee or rounding","Variance","Disputed","No automatic adjustment."],
    ]),
    reference: ref("FxTerms","Checks a transposed currency pair, one-unit changes, a different date and wrong identifiers. No exchange rate calculation runs here."),
  },
];

export const fxStack: Workflow[] = [
  {
    id:"fx.quote-booking", industry, title:"Book one approved Airwallex FX quote", pattern:"Rate window and single dispatch",
    summary:"Recheck validity at the handoff, authorise one conversion intent and bind the provider identity even if recovery outlives the quote.",
    keywords:"foreign exchange quote booking Airwallex request_id idempotency lost creation reconciliation",
    owner:"The treasury worker owns the approved order and dispatch proposal. A reconciler resolves uncertain creation.",
    identity:"Keep the immutable account, mandate revision, quote, request ID, exact original terms and case key together for the entire attempt.",
    invariant:"The only submission proposal leaves Preparing during the original validity window. Existing trades can be identified after that window closes.",
    recovery:"When a result is lost, suspend dispatch. Resolve the original request before any other approval or replacement.",
    composition:{
      level:"Workflow",
      components:[
        part("quote-window","Rate eligibility","Permit carries the original quote ID and start and end times. Recheck the approved pair and date before sending."),
        part("submission-result","Creation acknowledgement","Persist the attempt before dispatch. Bind carries the original request, quote and confirmed conversion ID. Investigation permits no new submission."),
      ],
      storage:"Write the approved order, request ID and single intent in one revision. Commit the provider binding and tracking notice together.",
      failure:"A stale permit or original expired_quote refusal blocks this booking. An ambiguous response enters reconciliation and never reopens the permit.",
    },
    ...chart("Preparing",["Booked","Blocked"],[
      ["Preparing","Permit","Approved quote bound to the order and currently usable","Awaiting","Record one fenced submission intent."],
      ["Preparing","PermitExpired","The permit expired before handoff","Blocked","Stop before issuing the intent."],
      ["Awaiting","Declined","The original attempt received a definitive expired_quote","Blocked","Record the rejection."],
      ["Awaiting","Inspect","The original creation result was lost","Reconciling","Inspect the attempt without dispatch."],
      ["Awaiting","Bind","The request and quote match the direct creation result","Booked","Track the conversion ID."],
      ["Reconciling","Bind","The same binding is confirmed by explicit reconciliation","Booked","Resume tracking without a new quote."],
    ],[
      ["Direct booking","Permit Bind","Booked","One booking and one tracking notice."],
      ["Delayed worker","PermitExpired","Blocked","No submission proposal."],
      ["Provider declined","Permit Declined","Blocked","No tracking notice."],
      ["Lost creation reply","Permit Inspect Bind","Booked","Recovered evidence can arrive after expiry."],
    ]),
    reference:ref("FxQuoteBooking","Runs both child decisions on the recovery path. Submit represents a local proposal for a durable activity. The fixture makes no API call."),
  },
  {
    id:"fx.conversion-settlement", industry, title:"Release an exact GBP to EUR wallet settlement receipt", pattern:"Same-revision status and amount join",
    summary:"Wait for Airwallex settlement and compare both currency legs on that exact conversion snapshot before issuing a receipt.",
    keywords:"FX foreign exchange settlement wallet Airwallex GBP EUR booked vs settled accounting reconciliation",
    owner:"The wallet observer owns conversion evidence. Treasury approves the order independently of the indicative quote amounts.",
    identity:"Bind one case, provider account, request, quote, conversion and mandate to one immutable workflow. Preserve the settled revision through amount comparison.",
    invariant:"Only the matching SETTLED revision with both exact amounts can release a receipt. An external bank posting and an accounting entry require separate evidence.",
    recovery:"Keep overdue conversions open. Hold cancelled, disputed or conflicting cases. Retrieve missing evidence before retiring the observation.",
    composition:{
      level:"Workflow",
      components:[
        part("conversion-progress","Wallet status proof","Only CheckTerms supplies the conversion ID and settled revision. A funding alert leaves the workflow open."),
        part("conversion-terms","Final currency legs","Compare the same updated_at revision against the immutable GBP sale and EUR purchase. Translate a confirmed dispute into a scoped stop."),
      ],
      storage:"Persist the mandate and current revision with the child projections. Atomically write the matched legs and one case-scoped receipt.",
      failure:"Park out-of-order evidence. Reject another conversion or revision. A disputed result requires a separate reviewed correction.",
    },
    ...chart("Monitoring",["Released","Held"],[
      ["Monitoring","FundingAlert","Unsettled post-funded conversion","Monitoring","Leave resolution to treasury."],
      ["Monitoring","Stop","Cancellation or conflicting provider evidence","Held","Block the receipt."],
      ["Monitoring","CheckTerms","Provider confirms settlement for the bound ID and revision","Comparing","Inspect both legs from that exact snapshot."],
      ["Comparing","Dispute","The comparison found a mismatch at the settled revision","Held","Retain the variance."],
      ["Comparing","Matched","Approved GBP sale and EUR purchase match at that revision","Released","Emit case, conversion, GBP minor units sold and EUR minor units bought once."],
    ],[
      ["Direct settlement","CheckTerms Matched","Released","The receipt preserves both directed amounts."],
      ["Delayed funding","FundingAlert CheckTerms Matched","Released","Overdue alone releases nothing."],
      ["Cancellation","Stop","Held","No settlement publication."],
      ["Mismatched amount","CheckTerms Dispute","Held","Prevent automatic ledger handoff."],
    ]),
    reference:ref("FxSettlement","Feeds a scheduled then settled conversion and its actual amounts through the two reducers. The fixture sells GBP 80.00 and buys EUR 95.00."),
  },
  {
    id:"fx.wallet-exchange", industry, title:"Airwallex foreign exchange booking and wallet settlement", pattern:"Quote to wallet reconciliation",
    summary:"Trace one treasury mandate from an approved GBP sale through an uncertain conversion response to a verified EUR wallet credit.",
    keywords:"FX settlement system foreign exchange Airwallex conversions treasury currency quote reconciliation banking accounting",
    owner:"One treasury case coordinates the booking worker, the conversion observer and the downstream reconciliation queue.",
    identity:"Bind the immutable order, account, sell and buy amounts, value date, quote and original request. Pin exactly one provider conversion before consuming a settlement.",
    invariant:"A booking does not release a wallet receipt. One confirmed conversion with the original economics can complete the case exactly once.",
    recovery:"Resume from the stored booking and status journals. Escalate uncertain bookings and mismatched legs. Handle later adjustments as separately linked cases.",
    composition:{
      level:"System",
      components:[
        part("quote-booking","One booking per mandate","Only Track binds an original conversion to this approved order. A lost reply stays parked until explicitly reconciled."),
        part("conversion-settlement","Settlement receipt","Direct the bound order and conversion to the observer. Consume a single matching GBP and EUR receipt or hold the case."),
      ],
      storage:"The booking service owns the submission intent. The observer owns versioned conversion snapshots. Join their durable notices in one case journal with a unique downstream outbox key.",
      failure:"Stop on refusal, cancellation or discrepancy. Resolve uncertain writes separately. Verify bank and accounting evidence before any further claim of completion.",
    },
    ...chart("Booking",["Complete","Held"],[
      ["Booking","Booked","Same immutable order with a nonzero conversion ID","Observing","Pin the conversion and await its receipt."],
      ["Booking","Hold","Booking workflow blocked the order","Held","Escalate without requesting settlement."],
      ["Observing","Receipt","Case, conversion, GBP sold and EUR bought all match","Complete","Release one wallet receipt for independent reconciliation."],
      ["Observing","Hold","Settlement workflow closed with a discrepancy","Held","Preserve evidence without publication."],
    ],[
      ["Recovered conversion","Booked Receipt","Complete","One downstream receipt references the recovered booking."],
      ["Booking refused","Hold","Held","No settlement observation requested."],
      ["Conversion disputed","Booked Hold","Held","No downstream release."],
    ]),
    reference:ref("FxWalletExchange","Runs the two workflow fixtures and passes the recovered booking into the settlement path. The receipt describes a wallet conversion only."),
  },
];
