import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/wise_tests.blood";
const industry = "FX settlement";
function ref(symbol: string, scope: string) {
  return example(symbol, scope + " Synthetic data uses local tokens for immutable records and currency-specific minor units.", file, file, symbol + " ");
}
function source(path: string, title: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "Wise Platform", url: "https://docs.wise.com/guides/product/send-money/" + path, title, section, rule, boundary };
}
function part(name: string, role: string, contract: string) {
  return { id: "wise." + name, role, contract };
}

const stages = ["Processing", "Converted", "Sent", "Bounced", "Returning", "Cancelled"];
const events = ["ConvertedFunds", "SentPayout", "BouncedBack", "ProcessingAgain", "CancelledTransfer", "RefundedFunds"];

export const wiseMachines: Workflow[] = [
  {
    id:"wise.balance-quote", industry, title:"Wise balance price and recipient approval", pattern:"Bound payment option",
    summary:"Compare the enabled BALANCE option for the selected payout rail with a recipient-specific mandate including both currency amounts and total price.",
    keywords:"Wise multi currency quote price taxes fees discounts payIn payOut rateExpirationTime expirationTime",
    owner:"The pricing adapter selects an authenticated quote. Treasury supplies the independent approval.",
    identity:"Pin profile, quote ID, targetAccount, balance, rail, directed currencies, both minor amounts and source price to the full approved payload.",
    invariant:"The option must be enabled and PENDING. Compare price.total.value including its currency. The source amount already includes fees.",
    recovery:"Investigate ACCEPTED against the existing instruction. After expiry refresh the quote, corridor requirements and approval together.",
    source:source("quotes/authenticated-quote","Create authenticated quotes","Requirements, quote status values, disabled payment options and timing rules",
      "Match payIn and payOut. Use the option price total including taxes and discounts. Check the creation deadline separately from the rate lock.",
      "An adapter parses decimal amounts exactly, selects one eligible balance option and verifies pricing against the mandate. This model supports non-negative source prices."),
    reference:ref("WiseQuote","Exercises changed price, recipient, source, target, currency, expiry, cancellation and used quotes."),
    ...chart("Checking",["Selected","Used","Expired","Review"],[
      ["Checking","ApprovedOption","Pending enabled balance option with all terms approved and both deadlines open","Selected","Return this immutable transfer plan."],
      ["Checking","AlreadyAccepted","Quote already consumed","Used","Locate the existing transfer."],
      ["Checking","WindowClosed","Unused quote expired or either deadline reached","Expired","Stop the current instruction."],
      ["Checking","InvalidOption","Remaining quote is disabled, cancelled or differs from approval","Review","Retain both records for comparison."],
    ],[
      ["Accepted pricing","ApprovedOption","Selected","Carry the total price and both currency amounts."],
      ["Consumed quote","AlreadyAccepted","Used","Investigate the original booking."],
      ["Exact deadline","WindowClosed","Expired","No transfer creation."],
      ["Price changed","InvalidOption","Review","Withhold the instruction even for a one-unit discrepancy."],
    ]),
  },
  {
    id:"wise.creation-binding", industry, title:"Wise transfer creation and payin session recovery", pattern:"Recover one transfer identity",
    summary:"After a lost reply, recover the same transfer and its payin session using evidence tied to the original customerTransactionId.",
    keywords:"Wise multi currency idempotency timeout unknown outcome quoteUuid customerTransactionId payinSessionId",
    owner:"One creation worker owns the intent. A reconciler resolves an ambiguous result under the original attempt fence.",
    identity:"Keep the same customerTransactionId, profile, targetAccount, quoteUuid and conditional details with one stored request.",
    invariant:"Only a bound transfer and non-empty session leave the gate. A late ordinary success cannot bypass a reconciliation decision.",
    recovery:"After timeout freeze dispatch and review the original request. Require conclusive evidence before reconcile_intent. A missing record alone proves nothing.",
    source:source("transfers/standard-api-transfers","Create standard transfers","Requirements and using the response",
      "The request binds a recipient and authenticated quote to a unique customerTransactionId. Keep the transfer ID and payinSessionId for balance funding.",
      "The local review checks the immutable request against authenticated evidence. It assumes no lookup by customerTransactionId and sends no retry."),
    reference:ref("WiseCreation","Tests reviewed recovery, missing session, wrong key or quote and an unreviewed late reply."),
    ...chart("InFlight",["Recorded","Refused"],[
      ["InFlight","Created","Response binds both transfer and session to the submitted payload","Recorded","Keep both identities."],
      ["InFlight","Lost","Ambiguous result for this request","UnknownOutcome","Freeze creation."],
      ["UnknownOutcome","Inconclusive","Missing or incomplete evidence","UnknownOutcome","Retain the unresolved intent."],
      ["UnknownOutcome","ConfirmedSucceeded","Reconciler verified the transfer and its payin session","Recorded","Resume the original booking."],
      ["UnknownOutcome","ConfirmedFailed","Conclusive reviewed failure of this request","Refused","Stop this instruction."],
    ],[
      ["Direct response","Created","Recorded","Use the session only for its transfer."],
      ["Recovery","Lost Inconclusive ConfirmedSucceeded","Recorded","Recover without a duplicate creation."],
      ["Definitive failure","Lost ConfirmedFailed","Refused","Keep the original failure on file."],
    ]),
  },
  {
    id:"wise.balance-funding", industry, title:"Wise balance funding and uncertain debit", pattern:"Payin session reconciliation",
    summary:"Separate a successful debit from a previously funded session, insufficient funds and a response that leaves the debit uncertain.",
    keywords:"Wise payment funding MCA payinSessionId BALANCE 201 409 422 500 duplicate debit",
    owner:"A balance worker handles one request. A separate reconciler verifies the authorised balance debit.",
    identity:"Pin the profile, balance, transfer, payin session and approval to the activity attempt. Check the debit in source minor units.",
    invariant:"Never issue another debit on ambiguity or an already funded session. A readback must establish the entire source amount including fees.",
    recovery:"Inspect the existing session and balance record after a timeout. Keep unresolved cases open. Require separate authority after insufficient funds.",
    source:source("funding/fund-from-balance","Fund transfers from your Wise balance","Successful funding and errors",
      "A 201 records funding. A 409 identifies an already funded session. A 500 can conceal a debit. Inspect the code for a 422.",
      "This example uses the payin session funding API. Confirm API availability for the partner. Local policy requires independent readback on 409 or uncertainty."),
    reference:ref("WiseFunding","Tests an existing session and an uncertain debit against changed sessions, balances, currencies and amounts."),
    ...chart("InFlight",["Funded","Blocked"],[
      ["InFlight","DebitCreated","201 for this request","Funded","Monitor the transfer."],
      ["InFlight","AlreadyFunded","409 for the pinned session","Inspect","Verify the recorded debit without another payment."],
      ["InFlight","Uncertain","500 or lost response","Inspect","Park the funding intent."],
      ["InFlight","Insufficient","Confirmed insufficient balance code","Blocked","Refer for balance review."],
      ["Inspect","Unresolved","Debit evidence is incomplete","Inspect","Continue investigation."],
      ["Inspect","VerifiedDebit","Explicitly reconciled full source debit for the same session","Funded","Resume tracking."],
    ],[
      ["Acknowledged","DebitCreated","Funded","Advance once."],
      ["Existing funding","AlreadyFunded VerifiedDebit","Funded","Use only the verified debit."],
      ["Ambiguous funding","Uncertain Unresolved VerifiedDebit","Funded","No additional funding instruction."],
      ["Balance shortfall","Insufficient","Blocked","Keep the payment on hold."],
    ]),
  },
  {
    id:"wise.transfer-tracking", industry, title:"Wise payout bounce and return processing", pattern:"Return after network dispatch",
    summary:"Follow a funded transfer through conversion and dispatch. Recognise processing after a bounce as part of the return path.",
    keywords:"Wise transfer webhooks outgoing_payment_sent bounced_back processing cancelled funds_refunded",
    owner:"A verified state-change consumer serialises events for each transfer.",
    identity:"Match profile and transfer, compare occurred_at and check previous_state against the last accepted state.",
    invariant:"Network dispatch cannot confirm beneficiary credit. Processing after a bounce cannot trigger new funding.",
    recovery:"Ignore older observations and exact repeats. For gaps, conflicting timestamps or unexpected rollbacks, hold and reload the provider history.",
    source:source("tracking/track-transfers","Track transfers","Transfer states path and transfer payout failure",
      "A transfer can return via bounced_back, processing and cancellation after outgoing_payment_sent. The latter records dispatch only.",
      "Tracks one documented path after funding. Other paths require investigation. Capture payout-failure events separately, including when no state-change event arrives."),
    reference:ref("WiseWatch","Tests an ordered return, replay after bounce, conflicting times, a gap and a foreign profile."),
    ...chart("Processing",["Refunded","Review"],[
      ["Processing","ConvertedFunds","funds_converted after processing","Converted","Track the original transfer."],
      ["Converted","SentPayout","outgoing_payment_sent","Sent","Continue monitoring for a return."],
      ["Sent","BouncedBack","bounced_back","Bounced","Suspend any inference of delivery."],
      ["Bounced","ProcessingAgain","processing after bounced_back","Returning","Retain the original funding reference."],
      ["Returning","CancelledTransfer","cancelled after processing","Cancelled","Await evidence of a refund."],
      ["Cancelled","RefundedFunds","funds_refunded","Refunded","Report status separately from cash."],
      ...stages.map((s):Edge=>[s,"Conflict","Conflicting time, missing predecessor or unsupported change","Review","Obtain current transfer history."]),
    ],[
      ["Network dispatch","ConvertedFunds SentPayout","Sent","Keep the transfer open."],
      ["Bounce and refund",events.join(" "),"Refunded","Verify the actual credit independently."],
      ...stages.map((s,i):[string,string,string,string]=>["Conflict at "+s,events.slice(0,i).concat("Conflict").join(" "),"Review","Suspend automatic reconciliation."]),
    ]),
  },
  {
    id:"wise.refund-credit", industry, title:"Wise refund notice against multi-currency balance credit", pattern:"Two records for returned cash",
    summary:"Match the refund amount and currency to a credit on the original source balance. Keep external deposits separate.",
    keywords:"Wise balances update transfer_reference refund CREDIT Swift partial refund top up",
    owner:"The balance reader identifies a unique posted credit. The refund listener provides an independent amount.",
    identity:"Map transfer_reference to the original transfer and profile. Retain the resolved source balance and a unique ledger entry ID.",
    invariant:"Only equal positive source amounts at or below the original debit qualify. A duplicate of either observation cannot supply the other.",
    recovery:"Wait for the missing side in either order. Investigate disagreements. Keep the actual credit even when a Swift intermediary deducted fees.",
    source:source("refunds/refund-to-balance","Refund to balance","How it works, Swift partial refunds exception and Detect refunds",
      "Identify a balance credit by transfer_reference. Reconcile the amount and currency in the refund event, which can be lower than the original debit.",
      "The adapter verifies credit direction and unique posting identity. The model covers one return per transfer. Escalate split credits or later corrections separately."),
    reference:ref("WiseRefund","Checks both arrival orders, repeated input, ticket substitution and amount or currency conflicts."),
    ...chart("Waiting",["Agreed","Review"],[
      ["Waiting","Notice","Valid transfers#refund observation","Announced","Wait for the linked credit."],
      ["Waiting","BalanceCredit","Linked credit arrived first","Credited","Wait for the refund event."],
      ["Announced","BalanceCredit","Same currency and actual amount","Agreed","Emit one verified return amount."],
      ["Credited","Notice","Same currency and actual amount","Agreed","Emit one verified return amount."],
      ...["Waiting","Announced","Credited"].map((s):Edge=>[s,"Discrepancy","Invalid amount, wrong currency or inconsistent evidence","Review","Retain the records for review."]),
    ],[
      ["Event first","Notice BalanceCredit","Agreed","Check the credited amount."],
      ["Cash first","BalanceCredit Notice","Agreed","Wait for the notice."],
      ["Wrong currency","Discrepancy","Review","No automatic match."],
      ["Credit differs","Notice Discrepancy","Review","Investigate both amounts."],
      ["Notification differs","BalanceCredit Discrepancy","Review","Preserve the posting."],
    ]),
  },
];

export const wiseStack: Workflow[] = [
  {
    id:"wise.transfer-booking", industry, title:"Wise transfer creation and balance funding", pattern:"Separate creation and funding deadlines",
    summary:"Create against the approved quote, recover the transfer and payin session, then check the rate deadline before balance funding.",
    keywords:"Wise international multi currency payment expiry quote funding customerTransactionId payinSessionId",
    owner:"The booking coordinator owns the approved plan and the handoff between two independently fenced activities.",
    identity:"Keep both deadlines with the mandate. Preserve transfer and payin session identifiers across late creation responses.",
    invariant:"A valid quote permits creation only. The separate rate deadline governs funding. A late confirmation cannot authorise another debit.",
    recovery:"Park uncertain effects in their own activity journals. Retain a confirmed transfer after quote expiry. If the rate has expired hold funding and review the transfer.",
    composition:{ level:"Workflow", components:[
      part("balance-quote","Price approval","Supply one recipient-bound plan with the enabled option and both deadlines."),
      part("creation-binding","Transfer identity","Return the immutable plan, transfer ID and payin session after creation or explicit recovery."),
      part("balance-funding","Debit evidence","Return the identical session only after funding confirmation or reviewed debit evidence."),
    ], storage:"Commit the plan and creation intent together. Store the transfer and session before the funding intent. Require a unique activity key and attempt fence for each.",
    failure:"Recheck each deadline at actual dispatch. If a late response creates rate uncertainty, retain the debit and check provider terms before any accounting recognition." },
    reference:ref("WiseBooking","Exercises the quote and rate deadlines independently, including late evidence after both. The workflow only consumes verified outputs."),
    ...chart("AwaitQuote",["Stopped","Tracking"],[
      ["AwaitQuote","Chosen","Current plan before both deadlines","Creating","Record the creation intent."],
      ["AwaitQuote","StaleQuote","Either deadline reached","Stopped","Hold creation."],
      ["Creating","Bound","Bound transfer and session before rate expiry","Funding","Record a distinct funding intent."],
      ["Creating","StaleRate","Transfer identified after the rate window closed","Stopped","Retain the unfunded transfer for review."],
      ["Funding","Paid","Same session independently confirmed funded","Tracking","Monitor the original transfer."],
    ],[
      ["Recovered transfer","Chosen Bound Paid","Tracking","Keep the same session through recovery."],
      ["Delayed quote","StaleQuote","Stopped","No creation intent."],
      ["Delayed creation","Chosen StaleRate","Stopped","No funding intent."],
    ]),
  },
  {
    id:"wise.return-reconciliation", industry, title:"Wise returned transfer reconciliation", pattern:"Refund status and matched credit",
    summary:"Require a refunded transfer and agreement between the refund notice and balance credit. Accept either result first.",
    keywords:"Wise multi currency transfer refund return credit bank reconciliation status sync",
    owner:"A returns coordinator retains the status and cash decisions under the original funded transfer.",
    identity:"Bind each observation to the same funded profile and transfer. Check cash against its original balance and source currency.",
    invariant:"Dispatch, bounce and cancellation alone supply no cash. One matched credit requires a separate funds_refunded status before release.",
    recovery:"Wait for missing records. Hold inconsistent or unsupported evidence and preserve the provider history and statement.",
    composition:{ level:"Workflow", components:[
      part("balance-quote","Original approval","Load the original selected plan from the journal. Compare it with the funded ticket without requesting a new quote."),
      part("transfer-tracking","Transfer history","Emit the refunded state or request review after an inconsistent history."),
      part("refund-credit","Cash comparison","Report the verified source credit or a conflict. Route either child review to the hold path."),
    ], storage:"Commit child progress and input deduplication under one transfer revision. Emit a single reconciliation notice with the original transfer reference.",
    failure:"An unmatched credit remains unallocated. Investigate delayed statuses from provider history. Send subsequent reversals to a separately authorised correction case." },
    reference:ref("WiseReturn","Drives both child reducers through a return with the status first and last. Checks the archived approval, two tickets with identical amounts and duplicate credit handling."),
    ...chart("Watching",["Matched","Held"],[
      ["Watching","Refunded","Refund status confirmed","AwaitCredit","Await reconciled balance cash."],
      ["Watching","VerifiedCredit","Balance credit and refund amount agree","AwaitStatus","Keep the cash unallocated."],
      ["AwaitCredit","VerifiedCredit","Verified return on the same transfer","Matched","Publish actual cash."],
      ["AwaitStatus","Refunded","Refunded status for that transfer","Matched","Publish actual cash."],
      ...["Watching","AwaitCredit","AwaitStatus"].map((s):Edge=>[s,"Hold","Child conflict or invalid amount","Held","Investigate the case."]),
    ],[
      ["Refund status first","Refunded VerifiedCredit","Matched","Use the posted amount."],
      ["Reconciled credit first","VerifiedCredit Refunded","Matched","Wait for the lifecycle decision."],
      ["Unsupported history","Hold","Held","Review both sources."],
      ["Unverified funds","Refunded Hold","Held","Do not infer the return amount."],
      ["Contradictory receipt","VerifiedCredit Hold","Held","Keep the cash unallocated."],
    ]),
  },
  {
    id:"wise.multi-currency-transfer", industry, title:"Wise multi-currency payments and partial Swift refunds", pattern:"Funded transfer and return register",
    summary:"Follow a balance-funded cross-border payment from approval through a potential bounce. Record the actual source credit and flag any Swift shortfall.",
    keywords:"Wise multi currency payments multicurrency foreign exchange FX settlement international transfer Swift partial refund bank reconciliation GBP EUR USD JPY",
    owner:"Treasury approves the payment. The booking service controls creation and funding. Finance reconciles returns and owns any unresolved difference.",
    identity:"Persist one profile, balance, request, quote, recipient and directed currency pair. Attach exactly one transfer, payin session and refund case.",
    invariant:"A sent payment remains under observation. On a reconciled Swift return the original source debit equals the verified credit plus the residual, all in source minor units.",
    recovery:"Hold inconsistent evidence. Preserve a Swift shortfall for investigation without assuming its cause or initiating reimbursement. Review unexpected partial domestic returns.",
    composition:{ level:"System", components:[
      part("transfer-booking","Payment operations","Provide the funded ticket for the approved plan. Park unknown creation or debit outcomes at the activity boundary."),
      part("return-reconciliation","Returns ledger","Report a source credit only after matching status, refund notice and credit evidence for that transfer."),
    ], storage:"Persist the approved mandate, unique request mapping, two activity journals and verified event inbox. Commit the reconciliation and any exception notice together under the transfer revision.",
    failure:"Do not infer recipient credit from dispatch. Route gaps, payout failures and conflicting corrections to review. A return never initiates a new payment." },
    reference:ref("WisePayment","Tests GBP to EUR and USD to JPY with pence, cents and whole yen. A USD 150.00 debit and USD 144.50 Swift credit leave USD 5.50 for review. Corridor availability, delivery confirmation and ledger posting remain external."),
    ...chart("Approved",["Returned","Shortfall","Review"],[
      ["Approved","FundedTransfer","Funded ticket matches the approved instruction","Monitoring","Monitor status and balance changes."],
      ["Approved","Hold","Unresolved booking exception","Review","Protect the original instruction."],
      ["Monitoring","FullCredit","Reconciled source credit equals the debit","Returned","Record the original source amount once."],
      ["Monitoring","PartialSwift","Positive Swift return below the source amount","Shortfall","Record actual credit and open the residual for review."],
      ["Monitoring","Hold","Conflicting evidence or unsupported cash difference","Review","Block automatic allocation."],
    ],[
      ["Funded payment","FundedTransfer","Monitoring","Do not claim beneficiary delivery."],
      ["Creation hold","Hold","Review","No new transfer."],
      ["Full return","FundedTransfer FullCredit","Returned","No residual."],
      ["Partial Swift return","FundedTransfer PartialSwift","Shortfall","Record the verified credit and keep the difference open."],
      ["Unsupported shortfall","FundedTransfer Hold","Review","Do not infer a fee or automatically reimburse."],
    ]),
  },
];
