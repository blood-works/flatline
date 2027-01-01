import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Transport";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/transit_stack_tests.blood";
  return example(symbol, "Pure decisions on synthetic GTFS Realtime facts. " + scope, file, file, symbol);
}
function gtfs(anchor:string, section:string, rule:string, boundary:string): Authority {
  return { publisher:"MobilityData", title:"GTFS Realtime Reference",
    url:"https://gtfs.org/documentation/realtime/reference/#" + anchor, section, rule, boundary };
}

export const transitMachines: Workflow[] = [
  {
    id:"transport.feed-entity", industry, title:"Route one GTFS Realtime feed entity",
    pattern:"Exclusive payload classification", keywords:"rail bus transit GTFS FeedEntity is_deleted FULL_DATASET protobuf",
    summary:"Validate a unique entity ID and exactly one payload before routing a full-feed record to its decoder.",
    owner:"The full-feed importer owns an ID index per immutable candidate. Each payload decoder validates its own fields.",
    identity:"Bind publisher, feed generation, static dataset and entity ID. Use a positive local handle for a validated ID. The entity ID alone cannot identify a running train.",
    invariant:"Only one payload can route. Count all supported payload alternatives before selecting a decoder. A repeated ID inside a candidate invalidates the candidate.",
    recovery:"Keep duplicate detection separate from transport replay. Reject conflicting or unsupported data in private staging. A malformed full feed must not erase the current view.",
    source:gtfs("message-feedentity","FeedEntity · id, is_deleted and payload alternatives",
      "An entity has a feed-unique ID and one payload when it is not being deleted. Full feeds should omit the deletion field.",
      "Strict FULL_DATASET policy rejects even an explicitly present false deletion field. Differential updates are excluded."),
    reference:reducer("TransitEnvelope","Checks handle presence, payload count, repeated ID and deletion field presence. The parser supplies presence bits and the feed-wide ID check."),
    ...chart("Reading",["Routed","Invalid"],[
      ["Reading","Payload","Positive unique ID, one payload, deletion field absent","Routed","Send this handle to its decoder."],
      ["Reading","Count","Payload missing or ambiguous","Invalid","Quarantine the candidate."],
      ["Reading","Repeated","ID already used in this feed","Invalid","Reject the duplicate."],
      ["Reading","Deletion","Deletion field present in a full feed","Invalid","Reject the envelope."],
      ["Reading","Missing","ID has no valid handle","Invalid","Do not dispatch."],
    ],[
      ["Single update","Payload","Routed","Decode this entity once."],
      ["Two alternatives","Count","Invalid","Do not select the first available payload."],
      ["Repeated entity","Repeated","Invalid","Do not overwrite a previous record."],
      ["Deletion marker","Deletion","Invalid","No deletion applied."],
      ["Empty ID","Missing","Invalid","No anonymous payload."],
    ]),
  },
  {
    id:"transport.trip-disposition", industry, title:"Resolve one timetable trip in a full feed",
    pattern:"Cancellation precedence", keywords:"GTFS TripUpdate trip instance CANCELED SCHEDULED train bus prediction",
    summary:"Distinguish a cancelled service from a trip without predictions. Reject competing updates for one actual trip instance.",
    owner:"The trip resolver reads a complete immutable index against the operator timetable. It owns one decision per actual trip instance.",
    identity:"Resolve the TripDescriptor against the pinned static dataset and service date. Include start time when needed. Group distinct feed entities by that resolved instance.",
    invariant:"Reject duplicate trip updates before classification. Cancellation overrides supplied stop predictions. A scheduled update must contain at least one stop update. Absence never proves punctuality.",
    recovery:"Resolve absence only after a complete index. Hold ambiguous trip bindings or malformed records for correction and recompute from the next accepted generation.",
    source:gtfs("message-tripupdate","TripUpdate · trip and stop_time_update",
      "Each actual trip permits at most one update. A missing update supplies no prediction. Cancellation takes priority over stop updates.",
      "Fixed scheduled services and cancellations only. Other trip relationships require a separate resolver."),
    reference:reducer("TripDisposition","Checks classification and nonempty scheduled updates. The adapter resolves the trip key and counts matching entries across the entire index."),
    ...chart("Searching",["Found","Cancelled","Missing","Conflict"],[
      ["Searching","Scheduled","Single scheduled update with stops","Found","Request stop processing."],
      ["Searching","Empty","Scheduled update lacks stop data","Conflict","Reject the candidate."],
      ["Searching","Duplicate","Two updates for the same trip","Conflict","Reject the ambiguous trip."],
      ["Searching","Cancel","Single cancelled trip","Cancelled","Suppress service forecasts."],
      ["Searching","Absent","No update in the completed index","Missing","Clear previous predictions."],
    ],[
      ["Scheduled run","Scheduled","Found","Read the single pinned update."],
      ["No stops","Empty","Conflict","Do not convert malformed data to an absence."],
      ["Collision","Duplicate","Conflict","No last-writer selection."],
      ["Cancelled with stale times","Cancel","Cancelled","Ignore any supplied stop times."],
      ["No prediction","Absent","Missing","Show no realtime prediction."],
    ]),
  },
  {
    id:"transport.departure-clock", industry, title:"Resolve a departure time and effective delay",
    pattern:"Absolute and relative time precedence", keywords:"GTFS StopTimeEvent POSIX time negative delay early departure prediction",
    summary:"Select the absolute departure time when both fields are available. Otherwise apply a signed delay to the pinned timetable.",
    owner:"The prediction reader normalises a scheduled departure to POSIX seconds. The feed supplies the event fields.",
    identity:"Bind timetable version, service date, resolved trip, stop sequence and departure event. Retain both reported fields and their presence bits for audit.",
    invariant:"Preserve zero and negative delays. Derive the effective offset from the selected time and scheduled base. Never interpret an absent event as a zero delay.",
    recovery:"Reject impossible local time ranges or a missing prediction on this path. Recompute under the correct pinned timetable after resolving service-day or timezone issues.",
    source:gtfs("message-stoptimeevent","StopTimeEvent · delay and time",
      "Delay is signed in seconds. Absolute time takes precedence over delay when both are supplied.",
      "Local profile accepts scheduled departures with POSIX times from zero through 4102444800. Resolve calendar time and validate wire types before reduction."),
    reference:reducer("DepartureClock","Tests source precedence, signed offsets and range limits. Calendar resolution and uncertainty metadata remain external."),
    ...chart("Resolving",["Resolved"],[
      ["Resolving","Absolute","Valid time supplied, with or without delay","Resolved","Select time and derive the effective offset."],
      ["Resolving","Relative","Only a valid delay supplied","Resolved","Apply it to scheduled seconds."],
      ["Resolving","Missing","Neither field present","Resolving","Reject the prediction."],
      ["Resolving","Range","Time outside the accepted horizon","Resolving","Reject without producing a departure."],
    ],[
      ["Disagreeing fields","Absolute","Resolved","Time 1005 wins over a 90 second delay from 1000."],
      ["Early service","Relative","Resolved","A delay of minus 20 produces 980 from 1000."],
      ["Absent timing","Missing","Resolving","No prediction emitted."],
      ["Outside bounds","Range","Resolving","No arithmetic wrap."],
    ]),
  },
  {
    id:"transport.stop-propagation", industry, title:"Carry delay past skipped stops",
    pattern:"Ordered stop traversal", keywords:"GTFS StopTimeUpdate SKIPPED NO_DATA schedule_relationship propagation sequence",
    summary:"Carry a previous delay across an untimed skipped stop. Clear it at NO_DATA and resume only on new timing evidence.",
    owner:"One trip reader walks the complete static stop sequence, merging the ordered updates for this trip only.",
    identity:"Bind trip instance, feed generation and static stop sequence. A loop may visit one stop ID multiple times. Resolve each occurrence individually.",
    invariant:"Process strictly increasing sequence values without requiring contiguous numbers. Skip applies only to the marked call. An omitted update inherits the current offset or remains unknown.",
    recovery:"Reject repeated or descending sequences. Persist the emitted row, last sequence and optional carried offset together. Resume only against the original static and realtime versions.",
    source:gtfs("message-stoptimeupdate","StopTimeUpdate · schedule_relationship and ScheduleRelationship · SKIPPED, NO_DATA",
      "A skipped call does not skip subsequent stops. Earlier delay can carry past it. NO_DATA propagates the absence of timing.",
      "Scheduled trips with departure predictions, untimed skipped calls and untimed NO_DATA only. Other cases require separate validation."),
    reference:reducer("StopPropagation","Tests sparse sequences, skip scope, unknown timing and renewed explicit offsets. The adapter supplies each scheduled call, including omissions."),
    ...chart("Reading",["Closed"],[
      ["Reading","Prediction","Next call has a resolved offset","Reading","Emit and remember this offset."],
      ["Reading","Skip","Next call skipped without timing","Reading","Mark only this call skipped."],
      ["Reading","NoData","Next call marks timing unavailable","Reading","Clear the carried delay."],
      ["Reading","Omitted","No marker for this scheduled call","Reading","Use the prior delay if known."],
      ["Reading","OrderError","Repeated or descending sequence","Reading","Reject the row."],
      ["Reading","End","Verified end of static calls","Closed","Finish this traversal."],
    ],[
      ["Express train","Prediction Skip Omitted End","Closed","Preserve the earlier offset after the skipped call."],
      ["Lost predictions","Prediction NoData Omitted End","Closed","No inherited prediction beyond the break."],
      ["Restored data","NoData Prediction End","Closed","Allow a fresh explicit zero delay."],
      ["Duplicate call","Prediction OrderError","Reading","Do not emit the duplicate."],
    ]),
  },
];

export const transitStack: Workflow[] = [
  {
    id:"transport.trip-manifest", industry, title:"Index a complete feed before resolving service",
    pattern:"Sealed index and trip selection", keywords:"GTFS transit trip manifest full dataset cancellation absent update",
    summary:"Finish validating the entity set before deciding whether a scheduled service has predictions, is cancelled or is missing from the feed.",
    owner:"One importer owns the candidate index. Per-trip workers may query only a sealed index.",
    identity:"Use publisher, feed generation, static dataset and actual trip instance. Keep separate indexes for entity ID and resolved trip instance.",
    invariant:"Neither an early update nor a missing record is conclusive until the full document passes validation. An invalid candidate cannot clear forecasts.",
    recovery:"On a failed decode retain the previous generation subject to freshness limits. Rebuild the private index from the immutable feed and discard any obsolete lookup replies.",
    reference:reducer("TripManifest","Tests sealing, generation matching and distinct trip dispositions. The parser and index own the completeness proof."),
    composition:{
      level:"Workflow", components:[
        {id:"transport.feed-entity",role:"Validate each record",contract:"Route each unique payload. Sealed requires a complete decode and durable index. Any invalid entity yields Invalid."},
        {id:"transport.trip-disposition",role:"Select the actual trip",contract:"ResolveTrip queries the sealed generation. Return a single update handle, cancellation, missing prediction or a conflict."},
      ],
      storage:"Commit entity and trip indexes under a private generation. Persist the seal before scheduling any trip lookup.",
      failure:"Quarantine conflicts across the feed. Do not interpret failed indexing as a missing train.",
    },
    ...chart("Reading",["Timed","Unknown","Cancelled","Held"],[
      ["Reading","Sealed","Full index verified","Indexed","Resolve the trip."],
      ["Reading","Invalid","Envelope or decoding failed","Held","Retain the current generation."],
      ["Indexed","Stale","Different feed generation","Indexed","Reject the reply."],
      ["Indexed","Update","Unique scheduled update","Timed","Project the stops."],
      ["Indexed","Cancel","Trip explicitly cancelled","Cancelled","Suppress its service times."],
      ["Indexed","Missing","Trip absent from complete index","Unknown","Clear stale predictions."],
      ["Indexed","Conflict","Trip cannot be resolved uniquely","Held","Reject the candidate."],
    ],[
      ["Time projection","Sealed Stale Update","Timed","Ignore the earlier generation."],
      ["Malformed entity","Invalid","Held","Keep the previous pointer."],
      ["Cancellation","Sealed Cancel","Cancelled","No stop projection."],
      ["No prediction","Sealed Missing","Unknown","No on-time assertion."],
      ["Trip collision","Sealed Conflict","Held","Do not select a winner."],
    ]),
  },
  {
    id:"transport.departure-rows", industry, title:"Build departure rows for an entire trip",
    pattern:"Ordered durable row receipts", keywords:"GTFS timetable forecast stop sequence display skipped platform",
    summary:"Produce one staged result for every call, including skipped and unknown calls. Seal only after the complete timetable traversal.",
    owner:"One fenced trip builder owns the ordered static manifest, current carried delay and remaining receipt count.",
    identity:"Bind generation, immutable trip update, timetable revision and call ordinal. Record the expected count before each write separately from the sparse GTFS stop sequence.",
    invariant:"Only a verified receipt for the expected call consumes one remaining row. An explicit NO_DATA row is durable evidence. A missing receipt is not.",
    recovery:"Recover uncertain writes by matching the original call identity and payload. Restart malformed builds in a new generation. Never emit an incomplete list of stops.",
    reference:reducer("DepartureRows","Tests receipt order, duplicate suppression by rejection, matching trip and completion. The adapter verifies call identity and timing semantics."),
    composition:{
      level:"Workflow", components:[
        {id:"transport.departure-clock",role:"Resolve explicit times",contract:"UseTime supplies the selected seconds and effective signed delay. Malformed predictions fail the private build."},
        {id:"transport.stop-propagation",role:"Walk the static timetable",contract:"Resolve each departure, skip or unknown marker in sequence. Validate inherited times before saving each row. End follows the final verified call."},
      ],
      storage:"Commit one row, timing carry and countdown checkpoint per call. Seal the immutable row set and queue AttachRows atomically.",
      failure:"Reject another trip’s receipts. On a malformed row discard private staging without clearing live departures.",
    },
    ...chart("Building",["Sealed","Invalid"],[
      ["Building","Saved","Current call receipt matches remaining count","Building","Consume exactly one call."],
      ["Building","Wrong","Different trip or stale count","Building","Reject without decrement."],
      ["Building","Early","End before every call has a receipt","Building","Keep the candidate private."],
      ["Building","End","Verified end with zero remaining","Sealed","Attach all staged rows."],
      ["Building","Malformed","Invalid stop or time supplied","Invalid","Discard the candidate."],
    ],[
      ["Two calls","Saved Wrong Saved End","Sealed","Repeated receipt cannot satisfy another call."],
      ["Missing row","Saved Early","Building","No attachment before completion."],
      ["Invalid clock","Saved Malformed","Invalid","No partial timetable."],
    ]),
  },
  {
    id:"transport.departure-board", industry, title:"Publish a realtime rail departure board",
    pattern:"Generation-bound display preparation", keywords:"rail passenger information station GTFS Realtime service disruption board bus departures",
    summary:"Prepare the display for one scheduled run within a full-feed replacement. Distinguish cancellation, unavailable predictions and failed ingestion.",
    owner:"A station board coordinator prepares one candidate per scheduled trip. The feed importer owns the shared reader pointer and the final whole-feed publication decision.",
    identity:"Bind operator, feed generation, static service day, trip instance and display revision. Link a row set to the selected trip update through its immutable handle.",
    invariant:"Only a sealed row set matching this generation and trip enables predicted times. A cancelled service and an unknown prediction require different display proposals. A proposal alone cannot change the live board.",
    recovery:"Collect all expected trip proposals under the same feed fence. Resolve uncertain publication against the shared pointer before retiring staging. Label stale information and suppress expired realtime values under local freshness policy.",
    reference:reducer("DepartureBoard","Integration sequences both workflow reducers and verifies a premature end cannot produce a proposal. Whole-feed publication, freshness and rendering are separate."),
    composition:{
      level:"System", components:[
        {id:"transport.trip-manifest",role:"Resolve the scheduled service",contract:"Timed supplies the pinned update handle. Cancel or Missing bypasses row projection. A held candidate yields Failed."},
        {id:"transport.departure-rows",role:"Prepare display rows",contract:"Build takes generation and trip handle. Ready requires all durable calls. An invalid set yields Failed."},
      ],
      storage:"Journal proposals by generation and trip. Require the full expected set and successful validation before the outer GTFS full-feed replacement swaps its reader pointer.",
      failure:"Reject the generation if any required proposal fails. Keep the preceding pointer separate from a valid missing prediction. Never mix timetable revisions.",
    },
    ...chart("Collecting",["Prepared","Retained"],[
      ["Collecting","Timed","Current scheduled update selected","Rendering","Build all calls."],
      ["Collecting","Cancel","Current cancellation verified","Prepared","Propose cancelled service."],
      ["Collecting","Missing","Completed lookup lacks predictions","Prepared","Propose unknown timing."],
      ["Collecting","Failed","Manifest invalid","Retained","Keep the current board."],
      ["Rendering","Stale","Receipt from another generation or trip","Rendering","Reject the rows."],
      ["Rendering","Ready","Bound row set sealed","Prepared","Propose this trip display."],
      ["Rendering","Failed","Projection invalid","Retained","Block the full replacement."],
    ],[
      ["Forecast ready","Timed Stale Ready","Prepared","Propose only the correct row set."],
      ["Cancelled train","Cancel","Prepared","Do not project service times."],
      ["Unavailable timing","Missing","Prepared","Clear predictions without cancelling the run."],
      ["Invalid index","Failed","Retained","No new publication."],
      ["Broken projection","Timed Failed","Retained","No partial display."],
    ]),
  },
];
