import { chart, example } from "../protocols.ts";
import type { Authority, Edge, Workflow } from "../types.ts";

const industry = "Defence communications";
const file = "apps/demo/tests/stacks/circular_stack_tests.blood";
const reference = (symbol:string, scope:string) => example(symbol, scope, file, file, symbol);
function rfc(number:number, title:string, section:string, rule:string, boundary:string): Authority {
  return {publisher:"RFC Editor", title:"RFC " + number + " · " + title, section:"Section " + section,
    url:"https://www.rfc-editor.org/rfc/rfc" + number + ".html#section-" + section, rule, boundary};
}

const reports = [
  ["Delivered","Delivered","Record delivery at the reported destination."],
  ["Relayed","Forwarded","The next environment may provide no further report."],
  ["Expanded","Expanded","Resolve successor addresses outside this hop."],
  ["Failed","Abandoned","Record failure for this address and hop."],
] as const;

export const circularMachines: Workflow[] = [
  {
    id:"circular.heading", industry, title:"Office circular heading review", pattern:"Authorisation date fallback",
    summary:"Check two mapping prerequisites for an unclassified circular addressed to one primary recipient. Hold a missing primary precedence for local review.",
    keywords:"defense military office mail MMHS ACP 123 P772 date header administrative",
    owner:"The correspondence desk owns one approved version with a single To address and no copies.",
    identity:"Bind the immutable original headers and target address to the case revision. A date handle points to one parsed, validated date.",
    invariant:"Use the Date field only if extended authorisation is absent. A malformed authorisation cannot silently fall back to Date.",
    recovery:"Retain original headers with the decision. Correct an invalid field under a new revision and repeat the review.",
    source:rfc(6477,"MMHS header fields","6","Rules a and b recommend using the message date for missing extended authorisation and requiring primary precedence for a To address.",
      "This is a two-field office policy inspired by informational P772 mapping guidance. No conversion, security decision or full gateway conformance is implied."),
    reference:reference("CircularHeading","The parser must distinguish absence from invalid input and verify field integrity. This reducer checks the selected date and primary precedence decision."),
    ...chart("Received",["Prepared","Manual"],[
      ["Received","Authorisation","Explicit validated date reference","Dated","Pin the extended authorisation date."],
      ["Received","DateOnly","Extended field absent and Date valid","Dated","Record the fallback and its origin."],
      ["Dated","Primary","Primary precedence valid","Prepared","Release the selected date reference."],
      ["Dated","Missing","Primary precedence unavailable","Manual","Hold the original for review."],
    ],[
      ["Original authority","Authorisation Primary","Prepared","Preserve the explicit date."],
      ["Default date","DateOnly Primary","Prepared","Pass the fallback date once."],
      ["Local decision","Authorisation Missing","Manual","Do not issue a heading approval."],
    ]),
  },
  {
    id:"circular.notify", industry, title:"Per-recipient notification request", pattern:"Exclusive option selection",
    summary:"Choose which delivery status events to request for a recipient. Reject conflicting notification options before submitting any mail.",
    keywords:"SMTP DSN NOTIFY SUCCESS NEVER FAILURE DELAY RCPT TO",
    owner:"The submission adapter owns the parsed option set for a single accepted recipient.",
    identity:"Pin sender, envelope key, accepted recipient, recipient ordinal and proposed notification flags before sending the envelope.",
    invariant:"NEVER must stand alone. A nonempty explicit set may independently select success, delay and failure.",
    recovery:"Reject malformed explicit parameters before submission. Preserve the flags for any investigation into missing reports.",
    source:rfc(3461,"SMTP delivery status notifications","4.1","An explicit NOTIFY selection is either NEVER alone or a combination of SUCCESS, FAILURE and DELAY.",
      "Only the option set is checked. Omitted NOTIFY, extension negotiation and raw syntax belong to the SMTP adapter."),
    reference:reference("NoticeRequest","The test distinguishes explicit empty input from suppression, mixed flags and valid combinations. A request guarantees no response."),
    ...chart("Draft",["Requested","Suppressed","Invalid"],[
      ["Draft","Select","At least one positive selection and NEVER absent","Requested","Preserve exactly the selected flags."],
      ["Draft","Never","Only NEVER present","Suppressed","Request no notifications."],
      ["Draft","Mixed","NEVER with another flag","Invalid","Reject conflicting options."],
      ["Draft","Empty","Explicit parameter without a value","Invalid","Reject the empty parameter."],
    ],[
      ["Observe delays","Select","Requested","Carry both success and delay when requested."],
      ["Suppress","Never","Suppressed","Retain the suppression choice."],
      ["Conflict","Mixed","Invalid","Issue no recipient option."],
      ["Malformed input","Empty","Invalid","Do not interpret this as omission."],
    ]),
  },
  {
    id:"circular.recipient-report", industry, title:"Recipient delivery status", pattern:"Per-hop disposition",
    summary:"Attribute each delivery status notification to one reporting hop and recipient. A delayed attempt can still end in several different ways.",
    keywords:"email DSN original recipient mail final action forwarded expanded relayed failed",
    owner:"The delivery journal records one reporting server’s account of one accepted recipient.",
    identity:"Match the envelope key, reporting server, original recipient and final address. Keep expanded addresses separate.",
    invariant:"Only Delivered contributes delivery evidence to this case. A relay handoff or address expansion carries no final mailbox proof.",
    recovery:"Keep waiting after a delay. Store conflicting final reports separately and escalate them without overwriting the recorded terminal observation.",
    source:rfc(3464,"Delivery status notifications","2.3.3","The recipient Action distinguishes delayed attempts, failures, delivery, relaying and expansion.",
      "The reporting hop can finish while downstream processing continues. Parsing, sender validation and any follow-on reports are outside this reducer."),
    reference:reference("RecipientReport","The test drives all five actions before and after a delay. A single hop emits only one final observation."),
    ...chart("Open",["Delivered","Abandoned","Forwarded","Expanded"],["Open","Deferred"].flatMap(from=>[
      [from,"Delayed","Matching recipient and pending attempts","Deferred","Keep this hop open."] as Edge,
      ...reports.map(([event,to,action]):Edge=>[from,event,"Matching recipient and final action for this hop",to,action]),
    ]),[
      ["Multiple delays","Delayed Delayed","Deferred","Do not assert failure or success."],
      ...reports.flatMap(([event,to,action])=>[
        [event,event,to,action] as [string,string,string,string],
        ["Delayed then " + event,"Delayed " + event,to,action] as [string,string,string,string],
      ]),
    ]),
  },
  {
    id:"circular.disposition", industry, title:"Mail client disposition", pattern:"Reported client action",
    summary:"Record a client’s reported action without interpreting it as a person’s agreement, understanding or response.",
    keywords:"MDN displayed processed dispatched deleted mail read receipt",
    owner:"The correspondence journal owns one correlated client disposition for this copy of a notice.",
    identity:"Use the original message, recipient, pinned copy revision and validated reporting context. A public message identifier alone is insufficient.",
    invariant:"Only the displayed action is display evidence. Automated processing, deletion and onward dispatch have separate meanings.",
    recovery:"Do not infer delivery failure from a missing optional report. Retain contradictory or unverifiable reports for review.",
    source:rfc(8098,"Message disposition notifications","3.2.6.2","A disposition can indicate display, processing, dispatch or deletion. Display does not prove the recipient has read the content.",
      "The caller authenticates the evidence and checks privacy and recipient policy. This record does not establish non-repudiation."),
    reference:reference("DispositionRecord","The reducer preserves the first verified report for one copy, rejects wrong originals and ignores terminal replay."),
    ...chart("Waiting",["Shown","Processed","Dispatched","Deleted"],[
      ["Waiting","Displayed","Client reports display","Shown","Store a display observation."],
      ["Waiting","Processed","Automatic processing reported","Processed","Store the processing event."],
      ["Waiting","Dispatched","Forwarding or dispatch reported","Dispatched","Record onward dispatch."],
      ["Waiting","Deleted","Deletion reported","Deleted","Record deletion."],
    ],[
      ["Rendered","Displayed","Shown","No human acknowledgement follows."],
      ["Automation","Processed","Processed","No display assumed."],
      ["Onward dispatch","Dispatched","Dispatched","No new recipient is enrolled."],
      ["Removed","Deleted","Deleted","Do not infer whether it was read."],
    ]),
  },
];

export const circularStack: Workflow[] = [
  {
    id:"circular.submission", industry, title:"Administrative mail submission", pattern:"Single submission with relay reconciliation",
    summary:"Review the original heading and notification choices before releasing an office circular. Park a lost relay result for explicit reconciliation.",
    keywords:"defense unclassified correspondence MMHS mail DSN SMTP lost DATA reply",
    owner:"The outbox owns one submission intent. A reviewer resolves uncertain acceptance against the original relay.",
    identity:"Use the frozen envelope, revision, recipient, body digest and outbound queue key. Journal the connection and attempt separately.",
    invariant:"Only an approved heading and complete reporting request can release this case. No timeout can generate another send.",
    recovery:"After a lost reply, inspect the original relay queue and audit log. Keep inconclusive evidence parked and reconcile only an attributable acceptance.",
    composition:{level:"Workflow",components:[
      {id:"circular.heading",role:"Heading reviewer",contract:"Require Prepared for the current version after the two office metadata checks. A manual case cannot progress."},
      {id:"circular.notify",role:"Notification selector",contract:"Require a valid selection including success, failure and delay for this office policy. Confirm the relay supports DSN."},
      {id:"communications.smtp-data-transfer",role:"Submission adapter",contract:"Send once under the persisted intent. Map a final positive reply to Accepted, definitive refusal to Refuse and possible transmission without an answer to Lost."},
    ],storage:"Commit the review snapshot and unique outbound intent together. Persist the relay result or unknown outcome before emitting any handoff.",
    failure:"Keep failed reviews and definitive refusals for the desk. An uncertain send can only resume tracking after explicit confirmation of the original acceptance."},
    reference:reference("CircularSubmission","Models one reviewed send with normalised adapter decisions. The adapter enforces authentication, policy, SMTP dialogue and durable dispatch."),
    ...chart("Review",["Accepted","Held"],[
      ["Review","Release","Both reviews passed for the frozen envelope","Sending","Request the single submission."],
      ["Review","Block","Heading or notification selection unsuitable","Held","Escalate the unmet prerequisite."],
      ["Sending","Accepted","Positive final relay reply","Accepted","Start receipt tracking."],
      ["Sending","Refuse","Proved final refusal","Held","Refer to the desk."],
      ["Sending","Lost","Final relay result unknown","Investigating","Inspect the original submission."],
      ["Investigating","Inconclusive","Evidence insufficient","Investigating","Leave the intent parked."],
      ["Investigating","Reconciled","Acceptance explicitly verified","Accepted","Start receipt tracking without another send."],
    ],[
      ["Prompt acceptance","Release Accepted","Accepted","Track the original copy once."],
      ["Missing heading","Block","Held","No send intent."],
      ["Relay refusal","Release Refuse","Held","Withhold tracking."],
      ["Lost result","Release Lost Inconclusive Reconciled","Accepted","One send and one investigation."],
    ]),
  },
  {
    id:"circular.evidence", industry, title:"Delivery and display evidence join", pattern:"Out-of-order receipt pairing",
    summary:"Join a delivery status and a client display report for the same recipient in either order. Escalate missing or insufficient evidence.",
    keywords:"mail receipt DSN MDN reconciliation deadline late display evidence",
    owner:"The evidence inbox owns both verified observations for one recipient copy and the review deadline.",
    identity:"Match the immutable submission, recipient and message copy on each report. Deduplicate by kind and source receipt key.",
    invariant:"Both matching observations are necessary to issue one pair. Two instances of the same report can never complete the join.",
    recovery:"Buffer early observations. Persist the first half before acknowledging it. On expiry preserve evidence and refer the case without resending.",
    composition:{level:"Workflow",components:[
      {id:"circular.recipient-report",role:"Delivery observer",contract:"Map Delivered to positive evidence. Delay keeps the wait open. Refer a failed, relayed or expanded result for this single-recipient policy."},
      {id:"circular.disposition",role:"Client observer",contract:"Require a verified Displayed observation for the same copy. Route other dispositions to review."},
    ],storage:"Persist inbox deduplication keys, first observation, absolute deadline and decision outbox atomically under the expected case revision.",
    failure:"Expiry and nonqualifying actions refer the evidence. Late conflicting reports go into a separate review record and cannot reopen a closed join."},
    reference:reference("CircularEvidence","This local filing rule accepts two independent normalised reports. The inbox authenticates each one and the scheduler supplies the deadline."),
    ...chart("Watching",["Paired","Held"],[
      ["Watching","Displayed","Matching display","ShownFirst","Await the delivery report."],
      ["Watching","Delivered","Matching delivery","DeliveredFirst","Await the client disposition."],
      ["ShownFirst","Delivered","Delivery matches stored display","Paired","Issue a single pair."],
      ["DeliveredFirst","Displayed","Display matches stored delivery","Paired","Issue a single pair."],
      ...["Watching","ShownFirst","DeliveredFirst"].map((s):Edge=>[s,"Refer","Deadline or nonqualifying evidence","Held","Send the available evidence for review."]),
    ],[
      ["Display arrived early","Displayed Delivered","Paired","Store both observations once."],
      ["Delivery arrived early","Delivered Displayed","Paired","File the matching pair."],
      ["Expired","Refer","Held","Issue no pair."],
      ["Relay only","Displayed Refer","Held","Display alone is insufficient."],
      ["Automated processing","Delivered Refer","Held","Delivery alone is insufficient."],
    ]),
  },
  {
    id:"circular.register", industry, title:"Defence office correspondence register", pattern:"Submission and receipt register",
    summary:"Trace one unclassified administrative circular from desk approval to a filed delivery and display record. Keep exceptions open for a records officer.",
    keywords:"defense communications military office admin circular MMHS SMTP DSN MDN email evidence",
    owner:"The records office owns the register. The outbox owns transmission and the evidence inbox owns the two independent reports.",
    identity:"Allocate a permanent case key per revision and recipient. Bind it to one envelope, approved body, address and outgoing message copy.",
    invariant:"Start tracking only after relay acceptance. File exactly one matching evidence pair. A filed pair carries no claim of human acknowledgement.",
    recovery:"Recover the current revision and replay persisted child decisions in order. Only an unresolved submission needs relay reconciliation. Route exceptions to the records officer.",
    composition:{level:"System",components:[
      {id:"circular.submission",role:"Correspondence outbox",contract:"Wait for Track or Hold from the matching submission. The register never initiates a second send."},
      {id:"circular.evidence",role:"Receipt inbox",contract:"Open the join only after Track. Drain verified early reports for this case. Pair or Refer must carry the original case key."},
    ],storage:"Append case events and outbox rows in the same transaction. Maintain a deduplicated early inbox and a unique filing key per case. Retain evidence separately under office policy.",
    failure:"A stale decision cannot file a newer version. Keep delayed notices in the inbox, escalate missing evidence at deadline and withhold any automatic resubmission."},
    reference:reference("CircularRegister","Synthetic unclassified office mail. The integration test recovers an unknown relay reply and contrasts a matched pair with a relay-only report. It exercises no live gateway."),
    ...chart("Pending",["Filed","Held"],[
      ["Pending","Track","Submission accepted for this case","Tracking","Activate the evidence join."],
      ["Pending","Hold","Submission blocked for this case","Held","Open desk review."],
      ["Tracking","Pair","Both reports match the original case","Filed","Issue one filing command."],
      ["Tracking","Refer","Insufficient evidence for this case","Held","Retain partial reports for review."],
    ],[
      ["Paired reports","Track Pair","Filed","File the two observations exactly once."],
      ["Preflight failed","Hold","Held","No tracking is opened."],
      ["Unconfirmed delivery","Track Refer","Held","Record no successful pair."],
    ]),
  },
];
