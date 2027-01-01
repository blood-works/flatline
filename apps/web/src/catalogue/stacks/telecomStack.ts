import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Telecoms";
function tmf(model: 642 | 621, section: string, rule: string, boundary: string): Authority {
  const alarm = model === 642;
  return {
    publisher:"TM Forum", title:alarm ? "TMF642 · Alarm Management v4.0.0" : "TMF621 · Trouble Ticket v4.0.0",
    url: alarm
      ? "https://raw.githubusercontent.com/tmforum-apis/TMF642_AlarmManagement/main/TMF642-Alarm-v4.0.0.swagger.json"
      : "https://raw.githubusercontent.com/tmforum-apis/TMF621_TroubleTicket/main/TMF621-TroubleTicket-v4.0.0.swagger.json",
    section, rule, boundary,
  };
}
function reference(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/telecom_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const telecomMachines: Workflow[] = [
  {
    id:"telecoms.alarm-acknowledgement", title:"Track the current alarm acknowledgement", industry,
    pattern:"Acknowledgement attribution", keywords:"TMF642 alarm ackState ackUserId ackSystemId operator withdrawal",
    summary:"Identify the actor behind an acknowledgement and remove that attribution on withdrawal. Capture the current actor for one review.",
    owner:"The operations support system supplies acknowledgement state. The audit observer preserves the last change.",
    identity:"Bind provider, alarm ID, occurrence and change revision. Map the acknowledging system and user to a stable actor token.",
    invariant:"An acknowledgement identifies the observing actor. It neither clears the alarm nor proves a repair.",
    recovery:"Reload the authoritative alarm after out-of-order changes. Seal only a consistent snapshot and retain prior actor history.",
    source:tmf(642,"definitions.Alarm · ackState, ackSystemId, ackUserId","These fields describe acknowledgement state and the system or user responsible for its last change.","The adapter normalises provider values and checks ordering. Seal freezes a local observation, leaving the source alarm mutable."),
    reference:reference("AlarmAcknowledgement","Models acknowledgement, replacement and withdrawal with synthetic actor tokens. No remote acknowledgement operation."),
    ...chart("Open",["Sealed"],[
      ["Open","Ack","Positive verified actor token","Assigned","Record the current actor."],
      ["Assigned","Ack","Newer acknowledged snapshot","Assigned","Replace the current attribution."],
      ["Assigned","Withdraw","Current alarm is now unacknowledged","Unassigned","Remove active attribution."],
      ["Unassigned","Ack","Fresh acknowledged snapshot","Assigned","Restore attribution."],
      ["Assigned","Seal","Consistent observation available","Sealed","Freeze the actor for this review."],
    ],[
      ["Changed actor","Ack Ack Seal","Sealed","Use the latest actor only."],
      ["Withdrawal","Ack Withdraw","Unassigned","Keep history without active attribution."],
      ["Acknowledged again","Ack Withdraw Ack Seal","Sealed","Require fresh acknowledgement."],
    ]),
  },
  {
    id:"telecoms.alarm-clearance", title:"Validate alarm clearance evidence", industry,
    pattern:"Terminal severity observation", keywords:"TMF642 perceivedSeverity cleared alarmRaisedTime alarmClearedTime",
    summary:"Compare the reported clearance with the alarm occurrence and the final perceived severity.",
    owner:"The alarm-owning system records source times and severity. The observer checks the same episode throughout.",
    identity:"Use provider, alarm ID and normalised source occurrence timestamp. Order observations separately by trusted source revision.",
    invariant:"Require cleared severity and clearance no earlier than occurrence. Do not overwrite a cleared episode with a later active severity.",
    recovery:"Investigate inconsistent clocks or conflicting severity. Bind a recurrence to a separate episode after authoritative confirmation.",
    source:tmf(642,"definitions.Alarm · alarmRaisedTime, alarmClearedTime, perceivedSeverity","The resource distinguishes source occurrence and clearance times. Once cleared, perceived severity is cleared and cannot be changed.","Chronology checks and escalation are local rules over normalised timestamps. This observer cannot clear equipment alarms."),
    reference:reference("AlarmClearance","The boolean on Clear denotes confirmed cleared severity. Severity represents a non-cleared observation on the same episode."),
    ...chart("Open",["Cleared","Disputed"],[
      ["Open","Raised","Positive normalised source time","Active","Pin the occurrence."],
      ["Active","Severity","Non-cleared observation at or after occurrence","Active","Keep the episode open."],
      ["Active","Clear","Cleared severity and valid clearance timestamp","Cleared","Record clearance time."],
      ["Active","Conflict","Irreconcilable evidence","Disputed","Request investigation."],
    ],[
      ["Severity changed","Raised Severity Clear","Cleared","Use the original occurrence as the lower bound."],
      ["No intermediate update","Raised Clear","Cleared","Accept a valid clearance directly."],
      ["Conflicting observations","Raised Conflict","Disputed","Do not infer a repair."],
    ]),
  },
  {
    id:"telecoms.ticket-notice", title:"Correlate trouble-ticket status notifications", industry,
    pattern:"Ticket event inbox", keywords:"TMF621 TroubleTicketStatusChangeEvent eventId correlationId notification replay",
    summary:"Bind one notification ID to its ticket and immutable payload. Reuse the existing claim for an identical replay.",
    owner:"The trouble-ticket listener owns the durable notification inbox.",
    identity:"Scope eventId to provider and destination. Bind the nested ticket ID and normalised event digest. Retain correlationId separately.",
    invariant:"A replay may reuse a claim only if its ticket and content agree. Another event ID belongs to a separate inbox row.",
    recovery:"Re-read the ticket by ID for a new event. Preserve both payloads on conflict and stop the affected review until reconciled.",
    source:tmf(621,"definitions.TroubleTicketStatusChangeEvent and TroubleTicketStatusChangeEventPayload","The notification has an event identifier and can carry the involved trouble ticket in its event payload.","Local policy requires both IDs, durable capture and canonical comparison. The API schema alone does not guarantee ordered delivery."),
    reference:reference("TicketNotice","Checks one event key at a time. The adapter authenticates incoming events and inserts the fetch intent with the inbox row."),
    ...chart("Open",["Conflict"],[
      ["Open","Capture","Positive event, ticket and digest tokens","Claimed","Request the latest ticket."],
      ["Claimed","Replay","Same event, ticket and digest","Claimed","Return the existing claim."],
      ["Claimed","Mismatch","Same event but different ticket or payload","Conflict","Escalate both versions."],
    ],[
      ["First delivery","Capture","Claimed","Request one read."],
      ["Delivery repeated","Capture Replay","Claimed","Do not duplicate the read."],
      ["Event ID reused","Capture Mismatch","Conflict","Freeze the key."],
    ]),
  },
  {
    id:"telecoms.ticket-outcome", title:"Distinguish trouble-ticket resolution from closure", industry,
    pattern:"Provisional resolution", keywords:"TMF621 TroubleTicketStatusType resolutionDate pending inProgress closed resolved cancelled rejected",
    summary:"Retain resolution as provisional until an authoritative closed ticket confirms the same resolution date.",
    owner:"The provider ticket journal owns lifecycle status and the recorded resolution date.",
    identity:"Pin provider, trouble ticket ID, review revision and resolutionDate. Compare exact timestamps after normalisation.",
    invariant:"A resolved ticket is not yet closed. Returning to work invalidates the prior provisional resolution.",
    recovery:"Retrieve missing history when closure arrives first. Hold changed dates, cancellation and rejection for separate review.",
    source:tmf(621,"definitions.TroubleTicketStatusType and TroubleTicket.resolutionDate","The status vocabulary includes distinct resolved and closed values. The ticket may supply a resolution timestamp.","The API defines values. This local audit path requires observed resolution before closure, one stable date and ordered snapshots."),
    reference:reference("TicketOutcome","Working covers acknowledged, pending, held or inProgress observations. Closed carries the retained resolution date, not the closure time."),
    ...chart("Tracking",["Closed","Review"],[
      ["Tracking","Working","Nonfinal working status","Tracking","Wait for resolution."],
      ["Tracking","Resolved","Resolved with a positive reported date","Resolved","Save provisional evidence."],
      ["Resolved","Working","Ticket has returned to work","Tracking","Drop the provisional date."],
      ["Resolved","Closed","Closed with matching resolution date","Closed","Seal the ticket observation."],
      ["Tracking","Rejected","Rejected by provider","Review","Escalate without completion."],
      ["Tracking","Cancelled","Cancelled by provider","Review","Investigate cancellation."],
    ],[
      ["Confirmed resolution","Working Resolved Closed","Closed","Check the retained resolution date."],
      ["Returned to work","Resolved Working Resolved Closed","Closed","Use only the latest resolution."],
      ["Refusal","Rejected","Review","No resolution recorded."],
      ["Cancellation","Cancelled","Review","No closure inferred."],
    ]),
  },
];

export const telecomStack: Workflow[] = [
  {
    id:"telecoms.alarm-review", title:"Correlate alarm acknowledgement and clearance", industry,
    pattern:"Attributed clearance review", keywords:"TMF642 network operations support system alarm acknowledgement clearance",
    summary:"Require current acknowledgement evidence at the verified clearance of one alarm episode.",
    owner:"The network assurance journal correlates two views of the same alarm.",
    identity:"Pin the alarm episode and the snapshot revision shared by acknowledgement and clearance observations.",
    invariant:"Only a matching cleared episode with a current acknowledging actor can emit a verified report.",
    recovery:"Read a consistent provider snapshot after gaps. If the alarm cleared without attribution preserve that fact and refer it for review.",
    composition:{
      level:"Workflow",
      components:[
        {id:"telecoms.alarm-acknowledgement",role:"Actor history",contract:"Forward actor updates and withdrawals. Verify the sealed actor at clearance against the latest tracked owner."},
        {id:"telecoms.alarm-clearance",role:"Source clearance",contract:"Map Record to Cleared only for this alarm. Route inconsistent severity or time evidence to Conflict."},
      ],
      storage:"Journal each source revision and its actor. Atomically persist the final snapshot, time and report notice under the case revision.",
      failure:"Hold a clearance with missing attribution. Never write a synthetic acknowledgement back to the provider.",
    },
    reference:reference("AlarmReview","Local attribution policy, independent of provider alarm-clearing operations."),
    ...chart("Open",["Verified","Held"],[
      ["Open","Begin","Positive alarm token","Watching","Observe the episode."],
      ["Watching","Owner","Matching alarm and identified actor","Assigned","Track the actor."],
      ["Assigned","Owner","Matching replacement actor","Assigned","Update attribution."],
      ["Assigned","Vacant","Matching acknowledgement withdrawn","Watching","Wait for new evidence."],
      ["Assigned","Cleared","Same episode with verified time","Verified","Report actor and clearance."],
      ["Watching","Cleared","No current actor","Held","Request manual review."],
      ["Assigned","Conflict","Inconsistent clearance evidence","Held","Preserve the actor."],
      ["Watching","Conflict","Inconsistent source without an actor","Held","Escalate the episode."],
    ],[
      ["Attributed","Begin Owner Owner Cleared","Verified","Report the latest actor."],
      ["Acknowledgement lost","Begin Owner Vacant Cleared","Held","No automatic attribution."],
      ["Source conflict","Begin Conflict","Held","Retain the open evidence."],
      ["Conflict after assignment","Begin Owner Conflict","Held","Do not report clearance."],
    ]),
  },
  {
    id:"telecoms.ticket-review", title:"Check a ticket resolution against alarm clearance", industry,
    pattern:"Cross-system time check", keywords:"TMF621 fault service desk status notification verification replay",
    summary:"Read the current ticket after a notification and compare its resolution date with the verified alarm clearance.",
    owner:"The service desk audit worker owns this ticket review and its pinned clearance time.",
    identity:"Bind the provider ticket ID and case revision to one matched alarm episode. Retain event IDs and source revisions separately.",
    invariant:"A current closed snapshot must preserve the verified resolution date, which cannot precede the case's clearance under this policy.",
    recovery:"Recover missing observations from the authoritative ticket journal. Review clock uncertainty or changes to the reported resolution instead of guessing order.",
    composition:{
      level:"Workflow",
      components:[
        {id:"telecoms.ticket-notice",role:"Notification correlation",contract:"Fetch initiates an authoritative read for the bound ticket. Existing schedules no duplicate work. Alert becomes Conflict."},
        {id:"telecoms.ticket-outcome",role:"Status evidence",contract:"Provisional supplies the candidate resolution date. Working invalidates it. Archive confirms the retained date on closure. Escalate rejected or cancelled cases."},
      ],
      storage:"Keep a durable notification inbox even before clearance. Save the provisional date and the active review revision with each read request.",
      failure:"Do not archive unresolved date differences. Resuming work discards the candidate while preserving the original clearance cutoff.",
    },
    reference:reference("TicketReview","Local chronology and correlation checks. Both timestamps must have a comparable clock basis."),
    ...chart("Open",["Verified","Held"],[
      ["Open","Fetch","Positive ticket token and clearance cutoff","Inspecting","Read the provider ticket."],
      ["Inspecting","Provisional","Same ticket resolved no earlier than clearance","Resolved","Request closure evidence."],
      ["Resolved","Working","Same ticket returned to work","Inspecting","Invalidate the provisional resolution."],
      ["Resolved","Archive","Matching ticket and resolution date","Verified","Report confirmed closure."],
      ["Inspecting","Conflict","Conflicting event or unsupported outcome","Held","Review the ticket."],
      ["Resolved","Conflict","Resolution no longer verifiable","Held","Hold the evidence."],
    ],[
      ["Reopened work","Fetch Provisional Working Provisional Archive","Verified","Confirm the new date only."],
      ["Conflicting notice","Fetch Conflict","Held","Do not publish resolution."],
      ["Disputed outcome","Fetch Provisional Conflict","Held","Keep the prior evidence available."],
    ]),
  },
  {
    id:"telecoms.fault-case", title:"Network fault and trouble-ticket evidence register", industry,
    pattern:"Alarm and ticket reconciliation", keywords:"TM Forum TMF642 TMF621 telecom service assurance OSS alarm ticket closure network incident",
    summary:"Archive one pre-correlated fault case only after attributed alarm clearance and an independently confirmed ticket closure.",
    owner:"Network assurance owns the case binding. Alarm and ticket providers remain authoritative for their own observations.",
    identity:"Pin tenant, case version, provider alarm occurrence and trouble ticket ID. Require an explicit correlation record before starting the review.",
    invariant:"Neither alarm acknowledgement nor ticket resolution alone permits archive. Both reports must belong to the pinned case and satisfy its chronology.",
    recovery:"Resume the active evidence review from its journal. Buffer early ticket notifications. If source chronology cannot be established route the case to an investigator.",
    composition:{
      level:"System",
      components:[
        {id:"telecoms.alarm-review",role:"Operations evidence",contract:"CheckAlarm identifies one episode. Report supplies actor and source clearance timestamp. An unverified episode becomes AlarmIssue."},
        {id:"telecoms.ticket-review",role:"Service desk evidence",contract:"CheckTicket binds the matched ticket to the clearance cutoff. Only verified closure yields Closed. Route unresolved exceptions to TicketIssue."},
      ],
      storage:"Commit child receipts and the next request under expected case revision. Deduplicate by sender and notice ID. Keep the immutable alarm and ticket evidence with the archive.",
      failure:"A held review leaves both provider resources untouched. Reopen an investigation under a new revision for later conflicting evidence.",
    },
    reference:reference("FaultCase","Synthetic integration joins two providers and a repeated event. It archives evidence only and does not prove end-user service restoration."),
    ...chart("Open",["Archived","Held"],[
      ["Open","Bind","Verified alarm and ticket binding","Alarm","Request operations evidence."],
      ["Alarm","Cleared","Matching alarm, actor and clearance time","Ticket","Start the ticket review."],
      ["Alarm","AlarmIssue","Matching review blocked","Held","Escalate the alarm."],
      ["Ticket","Closed","Correct ticket and qualifying resolution date","Archived","Store both evidence links."],
      ["Ticket","TicketIssue","Matching ticket blocked","Held","Escalate the case."],
    ],[
      ["Verified evidence","Bind Cleared Closed","Archived","Archive once despite replayed notifications."],
      ["Alarm unresolved","Bind AlarmIssue","Held","Do not infer ticket closure."],
      ["Ticket unresolved","Bind Cleared TicketIssue","Held","Retain the verified alarm report."],
    ]),
  },
];
