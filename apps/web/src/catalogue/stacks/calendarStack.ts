import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Enterprise software";
const file = "apps/demo/tests/stacks/calendar_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function rfc(number: 5546 | 6638, clause: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "IETF", title: number === 6638 ? "RFC 6638 · CalDAV Scheduling" : "RFC 5546 · iCalendar Transport-Independent Interoperability Protocol (iTIP)",
    url: "https://www.rfc-editor.org/rfc/rfc" + number + ".html#section-" + clause,
    section: clause + " · " + section, rule, boundary };
}

export const calendarMachines: Workflow[] = [
  {
    id: "calendar.schedule-identity", industry, title: "Calendar scheduling UID ownership", pattern: "Owner-wide uniqueness check",
    summary: "Detect an event UID already associated with a different scheduling resource in the same owner’s calendar collections.",
    keywords: "IETF RFC 6638 CalDAV UID calendar collection unique-scheduling-object-resource DAV href collision",
    source: rfc(6638, "3.2.4.1", "CALDAV:unique-scheduling-object-resource",
      "A server may refuse a new scheduling resource when another collection belonging to the same user already contains a scheduling resource with that UID.",
      "This local profile elects to enforce the optional rule. An existing location is a recovery lookup, never permission to overwrite its content. Ordinary within-collection checks are separate."),
    owner: "The calendar ingestion service owns an index of scheduling resources across the authenticated owner’s collections.",
    identity: "Key the index by tenant, calendar owner and exact iCalendar UID. Resolve resource URLs to stable identities within the trusted service.",
    invariant: "Only a complete absence check or an exact existing resource can supply a candidate location. An owner-wide collision cannot redirect a reply.",
    recovery: "Restore the ownership index before evaluating absence. Recheck the binding under the same lock as admission. Require independent verification of the original invitation at an existing URL.",
    ...chart("Searching", ["Available","Existing","Conflict"], [
      ["Searching","Partial","Incomplete index or missing resource ID","Searching","Reject the lookup."],
      ["Searching","Absent","Full owner index proves absence","Available","Return the proposed location for validation."],
      ["Searching","Same","Existing binding is the proposed location","Existing","Return the verified location without writing."],
      ["Searching","Other","Another location uses this UID","Conflict","Stop the proposed binding."],
    ], [
      ["Index rebuilding","Partial Absent","Available","No location until the index is complete."],
      ["Resume existing meeting","Same","Existing","Do not create another event."],
      ["Cross-calendar duplicate","Other","Conflict","Preserve the original binding."],
    ]),
    reference: ref("ScheduleIdentity","Tests canonical location handles. The adapter validates the owner-wide lookup, resource contents and same-collection constraints."),
  },
  {
    id: "calendar.organizer-set", industry, title: "Recurring event organiser consistency", pattern: "Component manifest agreement",
    summary: "Check the master event and every explicit recurrence exception against the expected organiser before accepting a calendar resource.",
    keywords: "RFC 6638 CalDAV VEVENT ORGANIZER recurrence exception same-organizer-in-all-components",
    source: rfc(6638, "3.2.4.2", "CALDAV:same-organizer-in-all-components",
      "Calendar components within one scheduling resource must agree on the ORGANIZER value wherever it is present.",
      "This stricter local profile requires the expected organiser on every VEVENT. The adapter excludes timezone definitions and validates calendar syntax and ownership."),
    owner: "The organiser’s calendar service seals the parsed component manifest and verifies it against the authenticated principal.",
    identity: "Bind the immutable calendar resource version, expected organiser address and ordered manifest of the master and explicit VEVENT exceptions. Use exact component positions.",
    invariant: "A matching master cannot excuse a conflicting exception. Seal only after all expected components were checked exactly once.",
    recovery: "Checkpoint the manifest version and verified count together. Resume only on the same bytes. Restart validation when the resource changes.",
    ...chart("Reading", ["Agreed","Conflict"], [
      ["Reading","Component","Next component matches the expected organiser","Reading","Advance the verified count."],
      ["Reading","Invalid","Duplicate position, gap or incomplete seal","Reading","Reject without advancing."],
      ["Reading","Different","Missing or conflicting organiser","Conflict","Hold the entire resource."],
      ["Reading","Seal","Positive expected count equals verified count","Agreed","Return the verified organiser."],
    ], [
      ["Master and exception","Component Invalid Component Seal","Agreed","An early seal does not skip an exception."],
      ["Conflicting exception","Component Different","Conflict","Withhold the resource."],
      ["Missing organiser","Different","Conflict","Enforce the selected local profile."],
    ]),
    reference: ref("OrganizerSet","Tests one-based manifest positions and a complete seal. Numeric organiser handles represent verified calendar addresses."),
  },
  {
    id: "calendar.attendance-reply", industry, title: "Classify a direct meeting response", pattern: "Restricted RSVP intake",
    summary: "Identify a direct acceptance, tentative answer or decline while separating delegated, changed or unsuccessful responses.",
    keywords: "RFC 5546 iTIP METHOD REPLY VEVENT ATTENDEE PARTSTAT COUNTER REQUEST-STATUS RSVP",
    source: rfc(5546, "3.2.3", "REPLY for VEVENT",
      "A REPLY can express participation or a processing failure. It can come from delegates or uninvited users. Proposed changes to the original optional properties belong in COUNTER.",
      "This example supports direct invited attendees only. Delegation, SENT-BY, unsolicited replies and processing errors require separate handling. It never sends a cancellation."),
    owner: "The organiser’s response processor verifies authenticated sender identity and the original attendee list.",
    identity: "Bind tenant, original organiser, UID, occurrence and attendee calendar address. Validate the responding party, relevant event properties and processing outcome before classifying participation.",
    invariant: "A failure reply or proposed change is never an acceptance. Preserve tentative, accepted and declined as distinct values.",
    recovery: "Retain the original response and comparison evidence for review. Do not rewrite the original event, infer attendance from comments or automatically invite an unknown responder.",
    ...chart("Checking", ["Classified","Review"], [
      ["Checking","Direct","Verified direct attendee and supported participation","Classified","Preserve the participation value."],
      ["Checking","Indirect","Delegated, unknown or unauthorised responder","Review","Separate from direct replies."],
      ["Checking","Problem","Processing failure, changed event fields or unsupported status","Review","Route for investigation."],
    ], [
      ["Tentative reply","Direct","Classified","Preserve tentative rather than marking accepted."],
      ["Delegate replies","Indirect","Review","Do not assign a delegate’s response to the original attendee."],
      ["Different meeting time","Problem","Review","Do not update meeting details."],
    ]),
    reference: ref("AttendanceReply","Tests the original attendee, response flags and typed participation. Parsing and sender authentication are external."),
  },
  {
    id: "calendar.reply-order", industry, title: "Order replies for one meeting occurrence", pattern: "Revision and timestamp precedence",
    summary: "Compare RSVP revisions before timestamps so a late reply to an older invitation cannot replace newer evidence.",
    keywords: "IETF RFC 5546 iTIP SEQUENCE DTSTAMP UID RECURRENCE-ID out of order duplicate reply",
    source: rfc(5546, "2.1.5", "Message Sequencing, rules 1 through 4",
      "UID and recurrence identifier select the occurrence. Higher SEQUENCE takes precedence. Within one revision the most recent DTSTAMP wins. The organiser tracks response history per attendee.",
      "Local policy quarantines conflicting payloads with identical ordering keys. This projection selects a candidate and leaves durable acceptance to the parent transaction."),
    owner: "The organiser’s response journal owns an independent ordering record per attendee and occurrence.",
    identity: "Pin organiser, UID, RECURRENCE-ID where applicable and attendee. Preserve the original sequence, normalised UTC timestamp and canonical message token.",
    invariant: "Neither a lower sequence with a newer timestamp nor a duplicate update can displace the winning reply. Compare timestamps only within equal sequences.",
    recovery: "Restore the last committed response tuple before evaluation. Reject missing content evidence. On an ambiguous tie preserve both payloads and refer the case without choosing by arrival order.",
    ...chart("Empty", ["Conflict"], [
      ["Empty","First","Verified first response","Latest","Select the message token."],
      ["Latest","Revision","Higher sequence","Latest","Replace the candidate independently of timestamp."],
      ["Latest","Later","Same sequence and higher timestamp","Latest","Select the later answer."],
      ["Latest","Old","Lower sequence or earlier timestamp within a revision","Latest","Keep the prior reply."],
      ["Latest","Duplicate","Same sequence, timestamp and content","Latest","Suppress duplicate work."],
      ["Latest","Tie","Same ordering keys but different content","Conflict","Hold the competing replies."],
    ], [
      ["Late prior invitation","First Revision Old","Latest","Keep the higher sequence."],
      ["Changed RSVP","First Later Duplicate","Latest","Apply a newer same-revision response once."],
      ["Clock collision","First Tie","Conflict","Do not guess the intended answer."],
    ]),
    reference: ref("ReplyOrder","Tests sequence precedence, within-revision timestamps, duplicates and equal-time conflicts on canonical content handles."),
  },
];

export const calendarStack: Workflow[] = [
  {
    id: "calendar.meeting-admission", industry, title: "Admit an organiser’s meeting resource", pattern: "Scheduling resource admission",
    summary: "Verify one original invitation’s storage location and organiser across the complete calendar object before processing replies.",
    keywords: "calendar import CalDAV resource UID recurring event ownership organiser",
    owner: "The calendar indexer owns a local projection of a trusted original invitation supplied independently of the incoming RSVP.",
    identity: "Bind the owner, proposed resource, immutable invitation digest, UID and component manifest. Keep candidate and authoritative invitation versions separate.",
    invariant: "Require a permitted location and a consistent organiser before issuing an admission signal. A reply cannot create an invitation.",
    recovery: "Revalidate the trusted invitation and owner index if stale. Existing resources require a verified content match. Keep incomplete component checks private.",
    composition: {
      level: "Workflow",
      components: [
        { id: "calendar.schedule-identity", role: "Owner index", contract: "Return a verified location for an existing meeting or a trusted baseline imported into the local index. Stop on collisions." },
        { id: "calendar.organizer-set", role: "Manifest verifier", contract: "Supply the expected organiser only after the complete immutable VEVENT set agrees." },
      ],
      storage: "Journal the invitation version and verified manifest together. Check the owner UID index under lock before publishing the local admission record.",
      failure: "Refer conflicts and incomplete ownership evidence. Do not create, move or overwrite a remote resource to resolve an incoming reply.",
    },
    ...chart("Lookup", ["Ready","Held"], [
      ["Lookup","Location","Verified resource corresponds to the trusted invitation","Components","Check all event components."],
      ["Lookup","Problem","Owner index conflict or unverifiable original","Held","Keep the original mapping."],
      ["Components","Organizer","Complete matching organiser evidence","Ready","Supply the verified resource and organiser."],
      ["Components","Problem","Invalid calendar manifest","Held","Withhold admission."],
    ], [
      ["Verified original","Location Organizer","Ready","Release one binding."],
      ["UID conflict","Problem","Held","No redirection."],
      ["Exception differs","Location Problem","Held","No partial admission."],
    ]),
    reference: ref("MeetingAdmission","Tests ordering and resource identity. The adapter provides the independent invitation and validates matching existing content."),
  },
  {
    id: "calendar.reply-evaluation", industry, title: "Evaluate a reply against attendee history", pattern: "Occurrence-specific RSVP selection",
    summary: "Classify a single response for the current invitation revision, then compare it with the same attendee’s prior answer.",
    keywords: "iTIP calendaring SEQUENCE DTSTAMP event invitation RSVP response history",
    owner: "The response worker evaluates one immutable incoming message for an admitted calendar occurrence.",
    identity: "Bind occurrence, attendee, expected invitation sequence and canonical reply token. The token resolves to the message and its verified participation classification.",
    invariant: "Only a direct reply to this revision can produce an update candidate. A stale or identical response cannot overwrite the recorded answer.",
    recovery: "Re-read the original invitation on a revision mismatch. Retain unmatched messages separately. Recompute against the last committed attendee response under a fresh fence.",
    composition: {
      level: "Workflow",
      components: [
        { id: "calendar.attendance-reply", role: "Response classifier", contract: "Accept only the recognised direct attendee. Attach the classified participation to the original immutable token." },
        { id: "calendar.reply-order", role: "Ordering projection", contract: "Compare against the last committed tuple for this attendee. Return the winning token, skip an obsolete response or escalate a tie." },
      ],
      storage: "Store the classified candidate separately from the published attendance record. Commit the selected tuple only with the parent’s revision check.",
      failure: "Do not silently move a prior answer to a new revision. Isolate future revisions pending refresh and escalate unresolved ties or unsupported replies.",
    },
    ...chart("Inspecting", ["Candidate","Unchanged","Held"], [
      ["Inspecting","Invalid","Foreign token or different invitation revision","Inspecting","Reject the observation and refresh evidence."],
      ["Inspecting","Classified","Direct reply for the expected sequence","Ordering","Check the attendee history."],
      ["Inspecting","Problem","Unsupported or unverifiable reply","Held","Refer the original message."],
      ["Ordering","Newest","Same token wins the ordering check","Candidate","Send a proposed update."],
      ["Ordering","Obsolete","Same token already applied or older","Unchanged","Send a no-change result."],
      ["Ordering","Problem","Conflicting tie or unavailable history","Held","Hold both versions."],
    ], [
      ["Current response","Classified Newest","Candidate","Expose a candidate only."],
      ["Duplicate delivery","Classified Obsolete","Unchanged","Do not update attendance."],
      ["Revision mismatch","Invalid Problem","Held","Preserve the accepted history."],
      ["Equal-time conflict","Classified Problem","Held","No tie broken by arrival order."],
    ]),
    reference: ref("ReplyEvaluation","Checks message identity and the invitation sequence before accepting an ordered reply. The journal retains the actual response fields."),
  },
  {
    id: "calendar.meeting-register", industry, title: "Recurring meeting response register", pattern: "Revision-fenced attendance projection",
    summary: "Record one attendee’s answer to a specific occurrence without overwriting a later invitation, cancellation or newer response.",
    keywords: "enterprise calendar scheduling CalDAV iTIP RSVP recurring invitation attendee reply duplicate recovery",
    owner: "The organiser’s calendar service owns a local participation projection. The example neither sends invitations nor changes remote calendars.",
    identity: "Pin owner, resource, UID, recurrence identifier, organiser, attendee, invitation version, sequence and canonical reply token. Verify all references against the same tenant.",
    invariant: "Only a current invitation and a winning direct response can alter participation. Keep different occurrences and attendees isolated. Duplicate replies cause no new write.",
    recovery: "Reload the authoritative invitation and attendee history after interruption. Under the same transaction check membership, cancellation, current resource and expected history revision. On conflict retain the old answer and evaluate afresh.",
    composition: {
      level: "System",
      components: [
        { id: "calendar.meeting-admission", role: "Original invitation resolver", contract: "Require a trusted resource and matching organiser for the original meeting before examining the reply." },
        { id: "calendar.reply-evaluation", role: "Response selector", contract: "Return the exact sequence and token of the proposed update, an obsolete-message result or a review referral." },
      ],
      storage: "Deduplicate incoming messages by tenant and canonical evidence. Atomically record participation, reply ordering tuple and message acknowledgement under the occurrence and attendee lock.",
      failure: "A cancelled meeting, changed organiser, removed attendee or concurrent response prevents commit. Retain conflicting evidence without publishing or sending a response.",
    },
    ...chart("Pending", ["Filed","Unchanged","Held"], [
      ["Pending","Admit","Resource and organiser match the current invitation","Reviewing","Request evaluation of this sequence and token."],
      ["Pending","Refer","Missing admission or obsolete invitation","Held","Stop before response processing."],
      ["Reviewing","Use","Winning reply with current event and attendee fences","Filed","Record the classified response and its ordering tuple."],
      ["Reviewing","Skip","Current evaluation found a duplicate or obsolete reply","Unchanged","Acknowledge without changing participation."],
      ["Reviewing","Refer","Evidence conflict, cancellation or changed history","Held","Keep the prior response and investigate."],
    ], [
      ["Accepted occurrence","Admit Use","Filed","Write only the selected attendee and occurrence."],
      ["Replay","Admit Skip","Unchanged","No participation write."],
      ["Unknown original","Refer","Held","No invitation generated."],
      ["Cancellation race","Admit Refer","Held","Do not reinstate attendance."],
    ]),
    reference: ref("MeetingRegister","Integration drives four machines and two workflows with a master event, recurrence exception and ordered RSVP. Storage, authentication, parsing and revision checks remain adapter responsibilities."),
  },
];
