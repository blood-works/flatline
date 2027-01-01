import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Hospitality";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/lodging_stack_tests.blood";
  return example(symbol, "Pure decisions on synthetic reservation handles. " + scope, file, file, symbol);
}
function ota(ack:boolean, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Booking.com", title:(ack ? "Acknowledging" : "Retrieving") + " modified or cancelled reservations",
    url:"https://developers.booking.com/connectivity/docs/reservations-api/" +
      (ack ? "acknowledging-modif-cancel-reservations-ota" : "retrieving-modifcancel-reservations-ota"), section, rule, boundary};
}

export const lodgingMachines: Workflow[] = [
  {
    id:"lodging.room-index", industry, title:"Index booked rooms in a hotel modification",
    pattern:"Distinct room identities", keywords:"Booking.com OTA RoomStay IndexNumber RoomTypeCode hotel modification property",
    summary:"Check a two-room reservation against the complete list of booked rooms before matching occupants.",
    owner:"The channel reader indexes all RoomStay records in one modified reservation. The property owns the corresponding local stay records.",
    identity:"Bind property, reservation and retrieved message to each IndexNumber. Intern the actual values as positive handles. Room type and list order cannot distinguish two identical room types.",
    invariant:"Require two distinct booked-room identifiers in this local profile. Wait for the closing room list before admitting either room.",
    recovery:"Keep malformed or differently sized modifications outside this profile. Retrieve the matching reservation and compare against property records before changing a stay.",
    source:ota(false,"Booked room details · RoomStay.IndexNumber and RoomType.RoomTypeCode",
      "IndexNumber identifies a particular booked room within a reservation. RoomTypeCode identifies the type of room.",
      "This projection handles exactly two booked rooms in a modification. Other counts, new reservations and cancellations need separate handlers."),
    reference:reducer("StayIndex","Checks distinct room handles and list completion. The adapter preserves wire identifiers and distinguishes reservation types."),
    ...chart("Empty",["Invalid","Sealed"],[
      ["Empty","Room","First valid booked room","First","Store its handle."],
      ["Empty","Invalid","Missing first room or ID","Invalid","Refer the envelope."],
      ["First","Distinct","Second valid and distinct ID","Pair","Retain both handles."],
      ["First","Invalid","Repeated ID or missing second room","Invalid","Reject the room pair."],
      ["Pair","Extra","Another room follows","Invalid","Refer to a wider profile."],
      ["Pair","End","Room list ends with exactly two entries","Sealed","Start occupant matching."],
    ],[
      ["Same type twice","Room Distinct End","Sealed","Two separate booked rooms."],
      ["Duplicate room","Room Invalid","Invalid","Never bind one room twice."],
      ["Wider reservation","Room Distinct Extra","Invalid","Do not silently drop room three."],
      ["No room","Invalid","Invalid","No occupant assignment."],
    ]),
  },
  {
    id:"lodging.guest-link", industry, title:"Resolve a room’s guest reference",
    pattern:"Envelope-local cross-reference", keywords:"Booking.com OTA ResGuestRPH RPH ResGuest RoomStay guest assignment",
    summary:"Resolve a room reference against the actual guest list and detect ambiguous matches before writing the stay.",
    owner:"The property connector owns a private guest index for one retrieved message. Only local opaque references leave the index.",
    identity:"Bind reservation revision, booked room and room-side RPH. Resolve ResGuest.ResGuestRPH within this message only. Do not reuse positional references between revisions.",
    invariant:"Match the explicit reference regardless of guest list order. One match remains provisional until the end of the list excludes another matching record.",
    recovery:"Hold missing or repeated links for correction. Do not fall back to a booker name or assume the first guest belongs to the first room.",
    source:ota(false,"Booked room details and Guest details · ResGuestRPH.RPH and ResGuest.ResGuestRPH",
      "Guest records link to booked rooms through matching guest reference values.",
      "One expected guest record per selected reference. Multiple guests and other occupancy policies need explicit handling."),
    reference:reducer("StayGuest","Checks an entire guest list against one room reference. Parsing and protected guest storage remain external."),
    ...chart("Looking",["Resolved","Review"],[
      ["Looking","Other","Reference differs","Looking","Continue scanning."],
      ["Looking","Match","Reference matches a valid guest","Found","Remember the candidate."],
      ["Looking","End","No match before end","Review","Request clarification."],
      ["Found","Other","Later reference differs","Found","Keep the match."],
      ["Found","Duplicate","A second matching reference","Review","Reject ambiguous linkage."],
      ["Found","End","One verified match at end","Resolved","Return its private handle."],
    ],[
      ["Changed order","Other Match Other End","Resolved","Resolve by reference only."],
      ["Repeated reference","Match Duplicate","Review","No arbitrary choice."],
      ["No match","Other End","Review","No guest inferred."],
    ]),
  },
  {
    id:"lodging.reply-key", industry, title:"Bind the reservation response token",
    pattern:"Paired acknowledgement identifiers", keywords:"Booking.com OTA ota_res_response_token HotelReservationID ResID_Type 14 18",
    summary:"Use the identifier set from the exact retrieval being acknowledged. Reject stale or invented response tokens.",
    owner:"The connector retains the original HotelReservationID elements under the retrieved message. A reply builder reuses those elements.",
    identity:"Bind property and message generation to the BOOKING.COM type 14 reservation ID and optional type 18 response token. Keep the opaque values protected.",
    invariant:"Require the reservation ID even when a token exists. If a token is supplied, both values must match. A newer token cannot acknowledge an older message.",
    recovery:"Reload the original protected envelope after interruption. Quarantine missing or inconsistent identifiers. Never substitute the latest retrieval for an already committed reply intent.",
    source:ota(true,"Request body parameters · HotelReservationID, ResID_Source, ResID_Type and ResID_Value",
      "Acknowledgement requires the reservation identity and both returned values when the changed-message token is present.",
      "Single reservation with OTA response tokens enabled and default Booking.com source. Local handles stand for validated XML elements."),
    reference:reducer("HotelReplyKey","Checks mandatory identity and optional token equality. The adapter validates type, source and exact XML attribute values."),
    ...chart("Expected",["Bound"],[
      ["Expected","WrongBooking","Missing or different type 14","Expected","Reject the reply."],
      ["Expected","WrongToken","Missing, extra or different type 18","Expected","Reject the token set."],
      ["Expected","Exact","Matching reservation and token presence","Bound","Echo the stored elements."],
    ],[
      ["Original identifier","Exact","Bound","Use type 14 alone when no token arrived."],
      ["Changed since last read","WrongToken Exact","Bound","Use both original values."],
      ["Only a token","WrongBooking","Expected","No acknowledgement without the reservation ID."],
    ]),
  },
  {
    id:"lodging.queue-receipt", industry, title:"Interpret a hotel modification acknowledgement",
    pattern:"Processing and transport outcomes", keywords:"Booking.com OTA_HotelResModifyNotifRS queue Success Errors modification acknowledgement",
    summary:"Distinguish acceptance of an error report from acceptance of a successful reservation update.",
    owner:"The channel owns its delivery queue. The connector records the outgoing processing result and the provider response separately.",
    identity:"Bind the exact acknowledgement body, processing polarity, provider message key and fenced attempt. Retain the response and support reference under restricted access.",
    invariant:"Only a positive processing report with confirmed provider success can close the local acknowledgement. A successful response to an error report leaves work outstanding.",
    recovery:"On a lost response inspect the original acknowledgement under exclusive ownership. Require explicit reconciliation. Queue absence alone cannot prove success because a timeout may trigger fallback delivery.",
    source:ota(true,"Acknowledging modified/cancelled reservations · Processing statuses and Response body elements",
      "Successful processing permits queue removal. Unsuccessful processing keeps work pending until success or timeout. Responses can include errors.",
      "Local acknowledgement state only. Fencing, uncertain outcome review and evidence retention are connector policy."),
    reference:reducer("HotelReceipt","Tests response polarity, attempt identity and explicit reconciliation. Supply authoritative outcome evidence and correct XML classification."),
    ...chart("Sent",["Confirmed","Attention"],[
      ["Sent","Success","Positive report and provider success","Confirmed","Archive the receipt."],
      ["Sent","Error","Provider errors or accepted negative report","Attention","Investigate unresolved work."],
      ["Sent","Lost","Reply unavailable after dispatch","Resolving","Inspect the original attempt."],
      ["Resolving","Late","Ordinary late response","Resolving","Require explicit verification."],
      ["Resolving","Verified","Positive report confirmed by reconciliation","Confirmed","Archive the recovered receipt."],
      ["Resolving","Failure","Confirmed failure or negative report","Attention","Investigate the attempt."],
    ],[
      ["Positive receipt","Success","Confirmed","Close once."],
      ["Error report accepted","Error","Attention","Do not infer queue removal."],
      ["Missing reply","Lost Late Verified","Confirmed","No second acknowledgement."],
      ["Unsuccessful attempt","Lost Failure","Attention","Preserve the committed modification."],
    ]),
  },
];

export const lodgingStack: Workflow[] = [
  {
    id:"lodging.stay-projection", industry, title:"Prepare both rooms of a modified reservation",
    pattern:"Room-specific guest barrier", keywords:"Booking.com OTA hotel two rooms guest property management system PMS",
    summary:"Build one property update after both booked rooms have independently resolved their guest links.",
    owner:"The property adapter owns one staging area per message. Each room reader verifies a separate guest link.",
    identity:"Pin the modified reservation envelope and both IndexNumber values. Deduplicate guest results by room and compare their immutable contents before admitting a replay.",
    invariant:"A replay for one room cannot complete the other. SaveBoth proposes one atomic property update and never implies that storage succeeded.",
    recovery:"Restart unresolved links from the original envelope. Keep conflicting guest evidence in protected review storage without emitting a partial modification.",
    reference:reducer("StayProjection","Tests independent receipt membership and reversed completion order. The property writer supplies the final commit evidence."),
    composition:{
      level:"Workflow",components:[
        {id:"lodging.room-index",role:"Identify the two stays",contract:"BindRooms supplies the complete pair. Any invalid or unsupported list stops this profile."},
        {id:"lodging.guest-link",role:"Resolve each room",contract:"Resolve starts one lookup per room. Link carries the verified guest handle within the room envelope. Only both distinct Linked results enable SaveBoth."},
      ],
      storage:"Persist room keys and protected guest mappings by envelope. Store the complete pair and save intent together.",
      failure:"A repeated or unrelated room never advances the other side. Ambiguous guest evidence blocks both writes.",
    },
    ...chart("Indexing",["Ready","Held"],[
      ["Indexing","Pair","Two distinct room identities","Waiting","Resolve each room."],
      ["Indexing","Invalid","Invalid room list","Held","Refer the envelope."],
      ["Waiting","First","First known room resolved","Waiting","Store its mapping."],
      ["Waiting","Replay","Same room resolved again","Waiting","Ignore the duplicate."],
      ["Waiting","Other","Unrelated room result","Waiting","Reject the result."],
      ["Waiting","Second","Other required room resolved","Ready","Propose a single update."],
      ["Waiting","Invalid","Guest reference unresolved","Held","Keep both rooms private."],
    ],[
      ["Reverse order","Pair Other First Replay Second","Ready","One proposal after both rooms."],
      ["Incomplete link","Pair First Invalid","Held","No one-room write."],
      ["Room mismatch","Invalid","Held","No guest lookup."],
    ]),
  },
  {
    id:"lodging.modification-reply", industry, title:"Acknowledge the committed reservation version",
    pattern:"Versioned reply and receipt", keywords:"OTA hotel reservation acknowledgement modification token retry reconciliation",
    summary:"Bind a positive processing report to one committed change and wait for the outcome of that exact acknowledgement.",
    owner:"The reply coordinator owns the positive acknowledgement intent. Its input must include a durable property receipt.",
    identity:"Bind a positive processing result to property, reservation, immutable message revision, original identifier set and current dispatch attempt.",
    invariant:"No acknowledgement before a property commit. Once an intent exists, later retrievals cannot change its token or replace its outcome.",
    recovery:"Reconcile uncertain acknowledgements against the original intent before any resend decision. Route unrecoverable token discrepancies to the property operations team.",
    reference:reducer("HotelAcknowledgement","Tests version matching and single intent creation. Child adapters verify identifiers and the actual provider receipt."),
    composition:{
      level:"Workflow",components:[
        {id:"lodging.reply-key",role:"Build the reply identity",contract:"Echo supplies Exact with the validated element-set handle. A persistent mismatch blocks dispatch."},
        {id:"lodging.queue-receipt",role:"Classify the provider response",contract:"Acknowledge uses the stored positive report. Confirmed yields Complete. Attention routes to review with the attempt evidence."},
      ],
      storage:"Persist the exact identifier set, commit receipt and intent before dispatch. Record completion and provider evidence under the same revision.",
      failure:"Preserve the property commit on channel failure. A missing acknowledgement cannot justify another stay update.",
    },
    ...chart("Matching",["Archived","Review"],[
      ["Matching","Exact","Identifiers verified for this version","Pending","Create one acknowledgement intent."],
      ["Matching","Mismatch","Identity cannot be established","Review","Hold the reply."],
      ["Pending","Stale","Confirmation for another revision","Pending","Reject the stale result."],
      ["Pending","Confirmed","Positive report acknowledged","Archived","Notify the parent."],
      ["Pending","Attention","Unresolved provider error","Review","Inspect the receipt."],
    ],[
      ["Confirmed revision","Exact Stale Confirmed","Archived","One confirmed report."],
      ["Invalid token","Mismatch","Review","No request sent."],
      ["Provider error","Exact Attention","Review","No second property update."],
    ]),
  },
  {
    id:"lodging.channel-register", industry, title:"Two-room hotel channel modification register",
    pattern:"Property commit before queue acknowledgement", keywords:"hospitality hotel channel manager Booking.com reservations XML OTA PMS integration",
    summary:"Apply a modification to an existing two-room stay, then acknowledge the exact channel message without repeating the property update.",
    owner:"The channel manager serialises modifications per property and reservation. The property system owns committed stay versions. The channel owns delivery status.",
    identity:"Bind account, property, acknowledged original reservation, retrieved modification, local revision and immutable payload. Keep guest details, messages and tokens in restricted storage.",
    invariant:"Use an atomic two-room commit with a unique message key and expected prior revision. Only a matching durable receipt enables the positive reply. Never use this profile for a cancellation or a new reservation.",
    recovery:"Reconcile an uncertain property write by its original receipt. Replayed channel delivery resumes the saved phase. Inspect fallback notifications and unresolved replies before another action. Keep later modifications separate.",
    reference:reducer("HotelChannel","Integration drives the two-room barrier, synthetic commit receipt and reply. The adapter owns provider calls, durable writes and authorisation."),
    composition:{
      level:"System",components:[
        {id:"lodging.stay-projection",role:"Prepare the property change",contract:"SaveBoth becomes Prepared for the active envelope. Save applies the complete pair conditionally. Only Committed with a durable receipt opens the reply stage."},
        {id:"lodging.modification-reply",role:"Close the delivery",contract:"Reply carries the current revision and property receipt. Complete acknowledges this message only. A held or failed reply yields Problem."},
      ],
      storage:"Use a deduplicating inbox, protected staging and transactional property receipt. Save the receipt and reply work together. Archive once per envelope after confirmation.",
      failure:"An invalid envelope prevents positive acknowledgement. Escalate uncertain commits and missed delivery deadlines while preserving the last confirmed property state.",
    },
    ...chart("Parsing",["Done","Review"],[
      ["Parsing","Prepared","Both rooms mapped","Saving","Request atomic property update."],
      ["Parsing","Problem","Envelope invalid","Review","Inspect the message."],
      ["Saving","Early","Positive acknowledgement before commit","Saving","Reject the response."],
      ["Saving","Committed","Current nonempty property receipt","Acknowledging","Start the matched reply."],
      ["Saving","Problem","Storage result needs review","Review","Investigate the original write."],
      ["Acknowledging","Confirmed","Channel confirms this revision","Done","Archive once."],
      ["Acknowledging","Problem","Unresolved channel receipt","Review","Preserve the property commit."],
    ],[
      ["Committed update","Prepared Early Committed Confirmed","Done","No early positive acknowledgement."],
      ["Parsing failure","Problem","Review","No property change."],
      ["Property conflict","Prepared Problem","Review","No success report."],
      ["Channel error","Prepared Committed Problem","Review","Never replay a committed stay update."],
    ]),
  },
];
