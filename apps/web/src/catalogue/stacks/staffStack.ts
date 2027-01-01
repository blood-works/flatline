import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const industry = "Defence communications";
const xsf = "XMPP Standards Foundation";
function ref(symbol: string, scope: string, group: "machines" | "stack" = "machines") {
  const dir = group === "stack" ? "stacks" : "domains";
  const file = "apps/demo/tests/" + dir + "/staff_" + group + "_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const staffMachines: Workflow[] = [
  {
    id: "staff.discovery", industry, title: "Staff client feature discovery", pattern: "Resource-scoped capability query",
    summary: "Check one staff client’s advertised features before requesting an optional delivery receipt.",
    keywords: "XMPP disco info IQ full JID capability discovery XEP-0030 office chat",
    source: {
      publisher: xsf, title: "XEP-0030 · Service Discovery", url: "https://xmpp.org/extensions/xep-0030.html",
      section: "3.1 Basic Protocol",
      rule: "An IQ get requests information from the target. A successful response lists identities and supported features. The target can instead return an error.",
      boundary: "One full client address. The adapter checks the result structure and selects urn:xmpp:receipts as defined by XEP-0184 section 6. An error leaves capability unknown.",
    },
    owner: "The sender owns the discovery query. The addressed client supplies the feature set.",
    identity: "Pin the full recipient JID including resource, authenticated connection and IQ identifier. Validate the reply address, namespace and result structure before passing a feature flag.",
    invariant: "A reply for another resource cannot establish support. A failed query is distinct from an explicit feature list lacking receipt support.",
    recovery: "Keep a pending query tied to the connection. Invalidate old results on resource changes. Route malformed or missing responses to review without sending a notice.",
    ...chart("Ready", ["Supported","Unsupported","Unknown"], [
      ["Ready","Request","Known full address and nonempty IQ ID","Querying","Issue one discovery request."],
      ["Querying","Mismatch","Wrong address or IQ ID","Querying","Reject the reply."],
      ["Querying","Feature","Valid result advertises receipts","Supported","Record capability only."],
      ["Querying","Absent","Valid result lacks receipts","Unsupported","Record lack of support."],
      ["Querying","Error","Matching IQ error","Unknown","Leave capability unresolved."],
    ], [
      ["Right resource","Request Mismatch Feature","Supported","Ignore unrelated evidence."],
      ["No extension","Request Absent","Unsupported","Avoid requesting receipts."],
      ["Query refused","Request Error","Unknown","Do not infer support."],
    ]),
    reference: ref("StaffDiscovery","Numeric handles represent the verified full address and IQ identifier. The adapter parses the feature list."),
  },
  {
    id: "staff.stream-position", industry, title: "XMPP cumulative handling acknowledgement", pattern: "Wrapping sequence window",
    summary: "Determine whether a server’s cumulative handled count covers a particular office notice across a 32-bit counter wrap.",
    keywords: "XMPP XEP-0198 stream management handled h counter cumulative acknowledgement wrap",
    source: {
      publisher: xsf, title: "XEP-0198 · Stream Management", url: "https://xmpp.org/extensions/xep-0198.html",
      section: "4. Acks",
      rule: "The handled count starts at zero and advances per handled stanza, wrapping after 4294967295. Server handling transfers responsibility for processing the stanza.",
      boundary: "Local projection over an ordered, sealed send window shorter than one counter cycle. It excludes stream setup, resumption and client delivery confirmation.",
    },
    owner: "The client stream journal tracks every sent stanza. Its immediate server peer supplies the cumulative acknowledgement.",
    identity: "Use a single management session and counter epoch. Pin the previous acknowledged count, outstanding stanza count, target offset and progress. Count all intervening stanzas.",
    invariant: "Only a non-regressing acknowledgement within the verified send window can cover the target. Handled never means a person read the notice.",
    recovery: "Restore the complete stream journal. Reject foreign or ambiguous epochs. If a later acknowledgement spans a larger window, rebuild from the full journal before evaluating. Never infer failure from a missing count.",
    ...chart("Tracking", ["Handled"], [
      ["Tracking","Invalid","Wrong session, invalid window or out-of-range count","Tracking","Reject without advancing."],
      ["Tracking","Same","No progress since last acknowledgement","Tracking","Keep prior position."],
      ["Tracking","Partial","Valid progress below the target","Tracking","Save the new offset."],
      ["Tracking","Covered","Valid cumulative count reaches the target","Handled","Emit the covered offset once."],
    ], [
      ["Counter wraps","Partial Same Covered","Handled","Recognise coverage when the count wraps to zero."],
      ["Beyond sent range","Invalid","Tracking","Do not credit an unsent position."],
      ["Batch acknowledgement","Covered","Handled","A later valid position also covers this target."],
    ]),
    reference: ref("StreamPosition","Tests a sealed journal window, bounds, regression and wrap. The adapter associates the covered offset with the original message."),
  },
  {
    id: "staff.client-receipt", industry, title: "Optional staff client receipt", pattern: "Late recipient evidence",
    summary: "Recognise a matching XMPP client receipt even after a local reminder deadline. Silence remains inconclusive.",
    keywords: "XMPP XEP-0184 delivered receipt received stanza ID unconfirmed chat read",
    source: {
      publisher: xsf, title: "XEP-0184 · Message Delivery Receipts", url: "https://xmpp.org/extensions/xep-0184.html",
      section: "4. What This Protocol Provides, 5.2 Full JID, 5.4 Ack Messages and 7. Protocol Format",
      rule: "A receipt concerns client delivery. A supporting client can withhold receipts. The receipt refers to the original message ID and cannot request another receipt.",
      boundary: "One direct chat to a known full address. Unconfirmed is a local reporting state. Human attention, group chat and archived message views are outside scope.",
    },
    owner: "The receiving client chooses whether to acknowledge. The sender records a correlated receipt if available.",
    identity: "Pin authenticated sender and recipient resources and the original message ID. The adapter validates the received element and namespace and flags any nested receipt request.",
    invariant: "One receipt observation per original message. A deadline emits no delivery judgement. Never answer an acknowledgement with a receipt request.",
    recovery: "Keep the original correlation key through the late receipt window. Deduplicate repeated acknowledgements and archive inconclusive results without an automatic resend.",
    ...chart("Awaiting", ["Received"], [
      ...["Awaiting","Unconfirmed"].flatMap((from): Workflow["edges"] => [
        [from,"Deadline","Reminder threshold reached","Unconfirmed","Do not resend."],
        [from,"Invalid","Wrong peer, message or nested request",from,"Reject the observation."],
        [from,"Receipt","Valid acknowledgement for the original message","Received","Record client receipt once."],
      ]),
    ], [
      ["Direct receipt","Invalid Receipt","Received","Accept only the matching peer and ID."],
      ["Late response","Deadline Invalid Receipt","Received","Record the delayed receipt without a second send."],
      ["No receipt","Deadline Deadline","Unconfirmed","Keep human attention unknown."],
    ]),
    reference: ref("ClientReceipt","Tests sender and message correlation. The boolean on Received flags a forbidden nested request."),
  },
  {
    id: "staff.stanza-error", industry, title: "Staff message error classification", pattern: "Typed protocol exception",
    summary: "Separate a warning from a permanent refusal, temporary problem, invalid content or authorisation problem.",
    keywords: "XMPP RFC 6120 stanza error continue cancel modify auth wait office messaging",
    source: {
      publisher: "IETF", title: "RFC 6120 · Extensible Messaging and Presence Protocol (XMPP): Core",
      url: "https://www.rfc-editor.org/rfc/rfc6120.html#section-8.3",
      section: "8.3.1 Rules and 8.3.2 Syntax",
      rule: "The error type distinguishes auth, cancel, continue, modify and wait. An error stanza cannot elicit another error. Human-readable error text is unsuitable for programmatic decisions.",
      boundary: "Local policy records a review category for each blocking type. It never initiates another transmission. The adapter validates the structured condition.",
    },
    owner: "The messaging client classifies authenticated error stanzas for one outgoing message.",
    identity: "Correlate the original message ID, session and validated reporting entity. Use the structured error type and preserve the defined condition separately.",
    invariant: "A warning leaves receipt tracking open. A blocking error emits one review reference and no protocol reply.",
    recovery: "Preserve the original error and any contradictory receipt. A cancel stops the attempt. Other blocking types require separate assessment before any new authorised work.",
    ...chart("Open", ["Cancelled","Deferred","Correction","Credentials"], [
      ["Open","Continue","Warning only","Open","Keep observing."],
      ["Open","Cancel","Non-remediable error","Cancelled","Close without retry."],
      ["Open","Wait","Temporary problem","Deferred","Refer the delay for review."],
      ["Open","Modify","Message requires a change","Correction","Refer the content issue."],
      ["Open","Auth","Authorisation problem","Credentials","Refer the access issue."],
    ], [
      ["Warning then refusal","Continue Cancel","Cancelled","Stop on the refusal."],
      ["Temporary issue","Wait","Deferred","No automatic resend."],
      ["Invalid content","Modify","Correction","Preserve the original message."],
      ["Authorisation required","Auth","Credentials","Report the issue without changing access."],
    ]),
    reference: ref("StaffStanzaError","Consumes already parsed error types and emits only the original ID for local review."),
  },
];

export const staffStack: Workflow[] = [
  {
    id: "staff.office-dispatch", industry, title: "Receipt-capable office message dispatch", pattern: "Capability-gated transmission",
    summary: "Send one approved administrative notice to a known client and retain transport responsibility until the server acknowledges handling.",
    keywords: "XMPP office staff dispatch support discovery stream management uncertain send",
    owner: "The office messaging service owns one send attempt. The client stream journal supplies handling evidence.",
    identity: "Bind message ID, content digest, full recipient address, discovery result and journal position to one run. Keep stream generation separate from the message ID.",
    invariant: "Only one supported-resource verdict can request transmission. An uncertain send cannot re-enter discovery or dispatch.",
    recovery: "Park a lost result. Reconcile the original stream position explicitly before signalling acceptance. If the session cannot be reconstructed, keep the attempt fenced and refer it.",
    composition: {
      level: "Workflow",
      components: [
        { id: "staff.discovery", role: "Client capability observer", contract: "Require Supported for this full resource. Unsupported or unresolved capability blocks this optional receipt service." },
        { id: "staff.stream-position", role: "Transport journal", contract: "Correlate the Handled offset with this message. Earlier cumulative acknowledgements leave the transmission pending." },
      ],
      storage: "Persist the unique send intent and stable message ID before transport. Journal session and offset before accepting server evidence.",
      failure: "Surface uncertainty without retransmission. Do not allow a separate retrying transport to repeat a parked message outside reconciliation.",
    },
    ...chart("Discovering", ["Accepted","Held"], [
      ["Discovering","Supported","Matching resource advertises receipts","Sending","Submit one direct notice with a receipt request."],
      ["Sending","Handled","Server count covers the send","Accepted","Report server handling."],
      ["Sending","Lost","Transport result uncertain","Checking","Inspect the original stream journal."],
      ["Checking","Reconciled","Explicit reconciliation confirms handling","Accepted","Report handling without sending again."],
      ...["Discovering","Sending","Checking"].map((from): Workflow["edges"][number] =>
        [from,"Block","Unable to proceed safely","Held","Refer the notice without another transmission."]),
    ], [
      ["Server accepts","Supported Handled","Accepted","No client delivery claim."],
      ["Recovered journal","Supported Lost Reconciled","Accepted","One transmission."],
      ["No support","Block","Held","Do not send."],
      ["Send blocked","Supported Block","Held","Preserve dispatch evidence."],
      ["Journal gap","Supported Lost Block","Held","Keep uncertain send parked."],
    ]),
    reference: ref("OfficeDispatch","Tests capability gating, session evidence and explicit recovery with a synthetic message key.","stack"),
  },
  {
    id: "staff.office-response", industry, title: "Office receipt and exception review", pattern: "Late acknowledgement window",
    summary: "Keep a reminder separate from a final review cutoff while observing an optional client receipt and structured errors.",
    keywords: "XMPP direct chat acknowledgement staff message receipt timeout error review",
    owner: "A response journal consumes evidence from the recipient client and the validated error channel.",
    identity: "Pin the same message ID, intended resource and authenticated conversation. Open deadlines only after the send is journalled.",
    invariant: "Neither a warning nor a missed reminder is a delivery failure. Only one correlated client receipt can emit Received.",
    recovery: "Reload both absolute deadlines and receipt history. Queue late or contradictory evidence for review after closure. Do not reopen the transmission.",
    composition: {
      level: "Workflow",
      components: [
        { id: "staff.client-receipt", role: "Receipt observer", contract: "Accept Received during either the ordinary or late observation period. Unconfirmed merely records missing evidence." },
        { id: "staff.stanza-error", role: "Error classifier", contract: "Keep watching on continue. Preserve a blocking classification and send the original reference to review." },
      ],
      storage: "Persist a deduplicated inbound message journal, reminder, review cutoff and one verdict per sender and message.",
      failure: "A final cutoff is an operator handoff. Retain evidence without concluding that an unacknowledged message was lost.",
    },
    ...chart("Watching", ["Reported","Held"], [
      ...["Watching","Late"].flatMap((from): Workflow["edges"] => [
        [from,"Warning","Nonblocking continue classification",from,"Keep waiting."],
        [from,"Deadline","Reminder threshold reached","Late","Permit late evidence."],
        [from,"Receipt","Correlated client receipt","Reported","Emit Received once."],
        [from,"Refer","Blocking error or review cutoff","Held","Refer without retry."],
      ]),
    ], [
      ["Immediate response","Warning Receipt","Reported","Record one receipt."],
      ["Late evidence","Deadline Warning Deadline Receipt","Reported","Keep the original correlation."],
      ["Blocking error","Refer","Held","Do not respond to the error."],
      ["No evidence","Deadline Refer","Held","Escalate an unknown outcome."],
    ]),
    reference: ref("OfficeResponse","Tests a warning, late response, blocking error and local cutoff. Timer persistence stays external.","stack"),
  },
  {
    id: "staff.notice-service", industry, title: "Unclassified staff notice service", pattern: "Two-channel delivery report",
    summary: "Record server handling and client receipt independently for a routine office message such as a room change.",
    keywords: "defence administration unclassified office staff XMPP messaging client delivery receipt report",
    owner: "The administrative office approves one routine direct notice. The service records evidence for that notice only. Operational messaging, urgent alerts and human acknowledgement are outside scope.",
    identity: "Bind the approved message revision, sender, intended full recipient address and stable stanza ID. Correlate each child report with the journalled attempt.",
    invariant: "Record a verified receipt only after both server handling and matching client evidence. This establishes neither human attention nor agreement.",
    recovery: "Resume from the two durable evidence records. Hold unresolved or contradictory results for manual review. Never infer permission to send another notice from silence.",
    composition: {
      level: "System",
      components: [
        { id: "staff.office-dispatch", role: "Outbound record", contract: "Start one discovery and dispatch cycle. Accepted confirms only server handling. A lost result requires explicit reconciliation." },
        { id: "staff.office-response", role: "Inbound record", contract: "Register the response journal before dispatch, correlate receipts only to a recorded send and report Received or review." },
      ],
      storage: "Create the response journal and send intent in one transaction. Deduplicate both child signals. Write one final evidence record under the notice key.",
      failure: "Either channel may complete first. Preserve a single positive record while waiting for the other. Send conflicts to review without initiating another transmission.",
    },
    ...chart("Draft", ["Verified","Review"], [
      ["Draft","Denied","No valid administrative approval","Draft","Reject without transmitting."],
      ["Draft","Begin","Approved routine office notice","Open","Register the watcher and dispatch intent together."],
      ["Open","Accepted","Server handling observed first","ServerOnly","Retain handling evidence."],
      ["Open","Received","Client receipt observed first","ClientOnly","Retain client evidence."],
      ["ServerOnly","Received","Same notice received","Verified","Record the joined receipt."],
      ["ClientOnly","Accepted","Same notice handled","Verified","Record the joined receipt."],
      ...["Open","ServerOnly","ClientOnly"].map((from): Workflow["edges"][number] =>
        [from,"Refer","Blocking error or unresolved evidence","Review","Keep evidence for the office administrator."]),
    ], [
      ["Server first","Denied Begin Accepted Received","Verified","Start only after approval and record one receipt."],
      ["Early client response","Begin Received Accepted","Verified","Wait for server evidence."],
      ["Unavailable client","Begin Refer","Review","No delivery assertion."],
      ["Receipt withheld","Begin Accepted Refer","Review","Do not infer loss."],
      ["Interrupted stream","Begin Received Refer","Review","Retain the client receipt without assuming server reconciliation."],
    ]),
    reference: ref("StaffNotice","Integration drives OfficeDispatch and OfficeResponse through a lost stream result and late receipt. Synthetic inputs only. No network or operational communication procedures.","stack"),
  },
];
