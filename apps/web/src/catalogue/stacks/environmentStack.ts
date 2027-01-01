import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Water utilities";
function sensing(section: string, rule: string, boundary: string): Authority {
  return {
    publisher:"Open Geospatial Consortium", title:"OGC 18-088 · SensorThings API Part 1 · Sensing 1.1",
    url:"https://docs.ogc.org/is/18-088/18-088.html", section, rule, boundary,
  };
}
function reference(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/environment_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const environmentMachines: Workflow[] = [
  {
    id:"environment.stream-binding", title:"Bind a river gauge measurement stream", industry,
    pattern:"Measurement identity check", keywords:"OGC SensorThings Datastream river gauge Sensor ObservedProperty unitOfMeasurement",
    summary:"Check that the selected numeric stream reports the expected property from the right sensor in the expected unit.",
    owner:"The hydrology data service owns the station plan and its accepted unit definitions.",
    identity:"Pin provider, Thing, Datastream, Sensor, ObservedProperty and the unit definition URI at one metadata revision.",
    invariant:"Only matching sensor, property, numeric observation type and unit can enter this river gauge series.",
    recovery:"Hold unexpected stream changes for metadata review. Keep different unit definitions separate even if their display symbols agree.",
    source:sensing("8.2.4 · Datastream, requirements 9 and 10, Tables 10–12","A Datastream groups observations of one property by one sensor. The stream declares the observation type and unit metadata.","Local policy selects numeric measurements and requires an exact unit match without conversion. Other observation types remain valid outside this profile."),
    reference:reference("WaterStream","Tokens represent verified sensor, property and unit identifiers. The adapter checks Thing identity and numeric observation type."),
    ...chart("Open",["Matched","Held"],[
      ["Open","Plan","Positive sensor, property and unit tokens","Expected","Request stream metadata."],
      ["Expected","Match","Numeric measurement and all identities agree","Matched","Bind the approved unit."],
      ["Expected","Mismatch","Wrong identity, unit or result type","Held","Request metadata review."],
    ],[
      ["Awaiting metadata","Plan","Expected","Withhold interpretation of raw values."],
      ["Station verified","Plan Match","Matched","Retain the expected unit definition."],
      ["Unit changed","Plan Mismatch","Held","Do not blend measurements across units."],
    ]),
  },
  {
    id:"environment.observation-window", title:"Select measurements by phenomenon time", industry,
    pattern:"Observation time classification", keywords:"OGC SensorThings Observation phenomenonTime resultTime null window interval",
    summary:"Select point observations by when the phenomenon occurred. Preserve whether the time of result generation is known.",
    owner:"The observation processor owns the reporting interval and time normalisation.",
    identity:"Bind provider observation ID, FeatureOfInterest, datastream and a fixed reporting window with normalised timestamps.",
    invariant:"Include the start and exclude the end. Never substitute resultTime for phenomenonTime or substitute zero for a missing timestamp.",
    recovery:"Reapply the same window to replayed records. Route interval observations to a separate allocation policy without clipping them silently.",
    source:sensing("8.2.7 · Observation, Table 18","Phenomenon time can be an instant or period. Result time describes when the result was generated and can be null when omitted on submission.","This report uses a half-open interval and supports point observations only. The adapter retains timestamp provenance including any server-assigned values."),
    reference:reference("ObservedWindow","Instant carries normalised phenomenon time and a result-time presence flag. The original observation remains in staging."),
    ...chart("Open",["Included","Outside","Review"],[
      ["Open","Range","Window start precedes end","Window","Pin the interval."],
      ["Window","Inside","Instant at or after start and before end","Included","Keep the instant and result-time flag."],
      ["Window","Outside","Instant before start or at or after end","Outside","Skip this reporting window."],
      ["Window","Interval","Observation covers a period","Review","Request an interval policy."],
    ],[
      ["Missing result time","Range Inside","Included","Include a point at the start and preserve its null result time."],
      ["End boundary","Range Outside","Outside","Leave the exact end for the next window."],
      ["Period observation","Range Interval","Review","Do not assign an arbitrary instant."],
    ]),
  },
  {
    id:"environment.array-layout", title:"Decode SensorThings observation arrays", industry,
    pattern:"Ordered observation columns", keywords:"SensorThings dataArray components resultFormat observation rows column positions",
    summary:"Resolve time and result positions from the component list and reject rows whose width differs from the declaration.",
    owner:"The feed decoder owns the declared layout for one returned dataArray group.",
    identity:"Pin page, group, Datastream navigation link and ordered component names. Use one-based column tokens for the selected fields.",
    invariant:"Require distinct valid positions for phenomenonTime and result. Every accepted row must have the declared width.",
    recovery:"Discard a malformed private group and re-read it under a new attempt. Recompute component positions for every group.",
    source:sensing("13.1.1–13.1.2 · Retrieve a Datastream’s Observation entities in dataArray, Table 29","The response groups rows by stream. Each row supplies values in the order declared by components.","This client selects time and result explicitly, checks names for ambiguity and excludes MultiDatastream. It does not use expand on dataArray requests."),
    reference:reference("ArrayLayout","Checks column positions and row shape. The decoder validates field names, types and actual values against the pinned stream."),
    ...chart("Open",["Ready","Held"],[
      ["Open","Columns","Distinct time and result positions within declared width","Rows","Retain both positions."],
      ["Open","Invalid","Required components absent or ambiguous","Held","Reject the layout."],
      ["Rows","Row","Row width matches the component list","Rows","Decode using the stored positions."],
      ["Rows","WrongWidth","Row width differs","Held","Reject this group."],
      ["Rows","End","All rows inspected","Ready","Freeze the validated group."],
    ],[
      ["Result first","Columns Row End","Ready","Read the result from position one and time from two."],
      ["Missing component","Invalid","Held","Do not infer a default order."],
      ["Short row","Columns WrongWidth","Held","No partial group committed."],
      ["Empty group","Columns End","Ready","Produce no fabricated observation."],
    ]),
  },
  {
    id:"environment.next-link", title:"Continue a SensorThings observation query", industry,
    pattern:"Opaque server paging", keywords:"SensorThings @iot.nextLink continuation page query options observations",
    summary:"Follow a server-provided continuation unchanged. Stop at a response with no next link.",
    owner:"The query reader owns one server-driven continuation chain.",
    identity:"Bind the original query and each exact returned URL to the stream, provider, reporting generation and current request attempt.",
    invariant:"Never append query options to a continuation or infer completion from page size.",
    recovery:"Persist the fetched page before following its link. Check the complete visited set, enforce origin policy and restart privately if the cursor expires.",
    source:sensing("9.3.3.6 · Server-Driven Paging and 13.1.1","Partial responses provide a nextLink. Clients must treat it as opaque and leave query options unchanged. The final page omits the link.","The adapter validates the destination and prevents longer cycles. This reducer checks response correlation and immediate repetition."),
    reference:reference("SensorPaging","URL tokens preserve the original link. Final denotes a validated response with no continuation."),
    ...chart("Open",["Complete","Held"],[
      ["Open","Start","Positive first request token","Fetching","Read the first response."],
      ["Fetching","Link","Current response with approved distinct continuation","Fetching","Follow the supplied URL as received."],
      ["Fetching","Unsafe","Current response has invalid or repeated continuation","Held","Stop without sealing."],
      ["Fetching","Final","Current complete response omits nextLink","Complete","Report the last request."],
    ],[
      ["Several pages","Start Link Final","Complete","Do not rebuild the continuation."],
      ["One page","Start Final","Complete","Stop without inventing an offset."],
      ["Loop","Start Unsafe","Held","Issue no repeated request."],
    ]),
  },
];

export const environmentStack: Workflow[] = [
  {
    id:"environment.observation-feed", title:"Stage a paged SensorThings data array", industry,
    pattern:"Schema-checked feed ingestion", keywords:"river dataArray SensorThings observation collection ingestion paging",
    summary:"Validate each page's stream and row layout before following a continuation or sealing a private observation inventory.",
    owner:"The ingestion service owns the private observation set for one datastream query.",
    identity:"Pin the requested datastream and generation. Deduplicate staged records by provider observation ID and immutable content.",
    invariant:"Only decoded pages can advance the reader. The final count is the number of unique staged observations across all pages.",
    recovery:"Resume at the last committed response. Recheck layout on every page. Preserve conflicting repeats for review without overwriting earlier observations.",
    composition:{
      level:"Workflow",
      components:[
        {id:"environment.array-layout",role:"Decode page groups",contract:"Validate stream navigation and all groups before Rows. An empty final response can yield an empty staged page. Reject inconsistent layouts."},
        {id:"environment.next-link",role:"Control server paging",contract:"Inspect continuation only after staging. Follow yields Next for the current page. Seal produces Final with the committed unique row count."},
      ],
      storage:"Persist private rows, page receipt and continuation together. Seal a deterministic ordered row manifest before reporting Inventory.",
      failure:"Invalid groups and unsafe links prevent publication. Restart under a new generation if a page cannot be reconciled.",
    },
    reference:reference("ObservationFeed","A single-stream reader over validated pages. The adapter stores and counts unique rows and checks all links."),
    ...chart("Open",["Prepared","Held"],[
      ["Open","Begin","Positive stream and request tokens","Reading","Read the observation page."],
      ["Reading","Rows","Validated current page on the same stream","Decoded","Inspect the continuation."],
      ["Reading","Failure","Page validation failed","Held","Isolate the page."],
      ["Decoded","Next","Current page has a distinct valid continuation","Reading","Read the unchanged link."],
      ["Decoded","Final","Current page complete and inventory sealed","Prepared","Report the full inventory size."],
      ["Decoded","Failure","Continuation invalid","Held","Withhold the inventory."],
    ],[
      ["Paged observations","Begin Rows Next Rows Final","Prepared","Report the complete inventory once."],
      ["Row error","Begin Failure","Held","Do not advance the page."],
      ["Broken continuation","Begin Rows Failure","Held","Keep the staged page private."],
    ]),
  },
  {
    id:"environment.water-reading", title:"Qualify a river observation for reporting", industry,
    pattern:"Stream and time eligibility", keywords:"water gauge river observation phenomenon time unit metadata station",
    summary:"Check the sensor, measured property and unit before deciding whether a staged observation falls in this report.",
    owner:"The hydrology reporting worker owns one immutable inventory slot.",
    identity:"Bind run, slot, station, observation ID, feature of interest and expected measurement unit to the same frozen row.",
    invariant:"Preserve the measured value and time provenance. Only an otherwise valid point outside the reporting window may be skipped automatically.",
    recovery:"Replay the same row against frozen metadata. A changed sensor, unit or unsupported time shape requires review.",
    composition:{
      level:"Workflow",
      components:[
        {id:"environment.stream-binding",role:"Check stream identity",contract:"Use supplies the accepted unit for this slot. A different sensor or property maps to Issue."},
        {id:"environment.observation-window",role:"Check reporting time",contract:"Map Include to Included with time and the result-time flag. Skip maps to Outside. A period needs separate review."},
      ],
      storage:"Commit the row decision alongside its observation reference, original value, unit and time evidence. Emit the parent receipt under the same slot key.",
      failure:"Hold disputed readings. Never convert a missing measurement into zero or treat a unit mismatch as an out-of-window record.",
    },
    reference:reference("WaterReading","Checks unit correlation and time classification. The actual numerical value remains in the referenced source record."),
    ...chart("Open",["Eligible","Excluded","Held"],[
      ["Open","Review","Positive slot and unit","Binding","Inspect stream metadata."],
      ["Binding","Matched","Same slot and verified expected unit","Timing","Check phenomenon time."],
      ["Binding","Issue","Stream profile disputed","Held","Report metadata issue."],
      ["Timing","Included","Same slot and eligible instant","Eligible","Record unit, time and result-time presence."],
      ["Timing","Outside","Same slot outside this window","Excluded","Skip this observation."],
      ["Timing","Issue","Unsupported temporal evidence","Held","Escalate the row."],
    ],[
      ["Selected observation","Review Matched Included","Eligible","Retain missing result-time provenance."],
      ["Adjacent window","Review Matched Outside","Excluded","Do not count this slot."],
      ["Sensor changed","Review Issue","Held","Do not reinterpret the measurement."],
      ["Ambiguous period","Review Matched Issue","Held","No automatic inclusion."],
    ]),
  },
  {
    id:"environment.river-register", title:"River gauge observation register", industry,
    pattern:"Verified environmental reporting window", keywords:"water utilities river gauge hydrology OGC SensorThings dataArray reporting telemetry",
    summary:"Build a reporting window from a complete staged feed. Distinguish an empty result from genuine zero readings.",
    owner:"The environmental records service owns one station's report window and publication revision.",
    identity:"Pin station, provider stream, feature, unit, time boundaries and generation. Match each ordered slot to exactly one immutable observation.",
    invariant:"Publish only after every slot has a decision. Count included observations once regardless of value. No readings is a separate outcome.",
    recovery:"Restore the next slot and accepted count together. Ignore already consumed receipts at the inbox. Start a linked revision for late data without mutating a published report.",
    composition:{
      level:"System",
      components:[
        {id:"environment.observation-feed",role:"Build the source inventory",contract:"Collect pins one stream and request. Inventory supplies the unique staged count. Empty inventory terminates with NoReadings."},
        {id:"environment.water-reading",role:"Review each slot",contract:"Review carries ordinal and expected unit. Keep maps to a positive decision and Skip to a negative one using the assigned unit. Hold stops publication."},
      ],
      storage:"Atomically record each slot receipt, accepted count and next request. Publish the private selection and local report pointer with the final decision under expected revision.",
      failure:"A blocked page or disputed observation leaves the prior register visible. This report does not control equipment or evaluate water safety.",
    },
    reference:reference("RiverRegister","Synthetic integration decodes a reordered array, follows a continuation and retains a null result time. No live telemetry, storage or safety assessment."),
    ...chart("Open",["Published","Empty","Held"],[
      ["Open","Begin","Positive stream, request and unit","Collecting","Request the private inventory."],
      ["Collecting","Empty","Same stream with zero rows","Empty","Report no observations."],
      ["Collecting","Inventory","Same stream with positive row count","Reviewing","Review slot one."],
      ["Collecting","Issue","Feed incomplete","Held","Stop this revision."],
      ["Reviewing","Keep","Current nonfinal slot included with matching unit","Reviewing","Increment the count and advance."],
      ["Reviewing","Skip","Current nonfinal slot excluded with matching unit","Reviewing","Advance without incrementing."],
      ["Reviewing","LastIncluded","Current final slot included","Published","Publish the selection including this row."],
      ["Reviewing","LastExcluded","Final slot excluded after earlier inclusions","Published","Publish only earlier selected rows."],
      ["Reviewing","None","Final slot excluded with no prior selections","Empty","Report no qualifying observations."],
      ["Reviewing","Issue","Current slot cannot be classified","Held","Hold the candidate report."],
    ],[
      ["Mixed window","Begin Inventory Keep LastExcluded","Published","Count the first row only."],
      ["Boundary start","Begin Inventory Skip LastIncluded","Published","Include the eligible final row."],
      ["No qualifying rows","Begin Inventory Skip None","Empty","Do not invent a zero measurement."],
      ["Empty source","Begin Empty","Empty","Do not open a row review."],
      ["Incomplete page","Begin Issue","Held","Do not publish a partial inventory."],
      ["Disputed reading","Begin Inventory Issue","Held","Preserve the prior report."],
    ]),
  },
];
