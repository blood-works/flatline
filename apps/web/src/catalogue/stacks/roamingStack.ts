import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Energy";
const file = "apps/demo/tests/stacks/roaming_stack_tests.blood";
function reference(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function ocpi(module: "sessions" | "cdrs", section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "EVRoaming Foundation", title: "OCPI 2.2.1 · " + (module === "sessions" ? "Sessions" : "CDRs"),
    url: "https://raw.githubusercontent.com/ocpi/ocpi/release-2.2.1-bugfixes/mod_" + module + ".asciidoc",
    section, rule, boundary,
  };
}

export const roamingMachines: Workflow[] = [
  {
    id: "roaming.session-status", title: "Observe a non-reservation charging session", industry,
    pattern: "Reported session status", keywords: "EV OCPI CPO eMSP charging energy pending active completed invalid",
    summary: "Track a pending session through activity and completion. Exclude an invalid session from billing evidence.",
    owner: "The charge point operator reports status. The roaming observer records it without controlling the charger.",
    identity: "Pin the operator country code, party ID and session ID to one ordered stream of verified snapshots.",
    invariant: "Active does not prove energy transfer or cost. Completion closes session changes. Invalid sessions cannot support billing.",
    recovery: "On missing or contradictory updates obtain an authoritative session history. Never manufacture an active transition from a later billing record.",
    source: ocpi("sessions","SessionStatus enum and Session object","ACTIVE allows zero energy transfer, COMPLETED ends updates and INVALID excludes billing.","Local trace starts at PENDING and requires observed activity before completion. Reservations and incomplete histories are outside this subset."),
    reference: reference("RoamingStatus","Pure observation of non-reservation status reports. No charger commands, tariff calculation or authorisation decisions."),
    ...chart("Pending", ["Completed","Invalid"], [
      ["Pending","Active","Verified ACTIVE observation","Active","Begin tracking reported activity."],
      ["Active","Active","Subsequent ACTIVE observation","Active","Retain the active status."],
      ["Active","Complete","COMPLETED for this session","Completed","Report finality only."],
      ["Pending","Invalidate","INVALID before activity","Invalid","Exclude the session."],
      ["Active","Invalidate","INVALID after activity","Invalid","Withhold billing evidence."],
    ], [
      ["Repeated activity","Active Active Complete","Completed","End observation without inferring any price."],
      ["Invalid at intake","Invalidate","Invalid","Do not start billing review."],
      ["Invalid after activity","Active Invalidate","Invalid","Preserve history without billing."],
    ]),
  },
  {
    id: "roaming.period-projection", title: "Apply OCPI charging period updates", industry,
    pattern: "Append or replace projection", keywords: "OCPI Sessions charging_periods PUT PATCH last_updated CPO eMSP",
    summary: "Replace the charging period list on PUT and append new periods on PATCH. An empty PATCH list preserves previous periods.",
    owner: "The session journal projects accepted receiver updates into a versioned period list.",
    identity: "Scope the projection to operator and session. Pin each local revision to the original request, last_updated value, method and digest.",
    invariant: "PUT may clear the list. PATCH cannot remove periods. Apply a delta once and seal only the current revision.",
    recovery: "Deduplicate before appending. Refetch the full object on ordering gaps or conflicting updates. Never replay an uncertain append on top of a newer snapshot.",
    source: ocpi("sessions","Receiver interface · PUT Method and PATCH Method","A new PUT replaces the object. PATCH requires last_updated and appends supplied periods. Omitted or empty period lists clear on PUT and preserve on PATCH.","A local ordered revision is distinct from last_updated. Sealing and the count projection are application policy."),
    reference: reference("PeriodProjection","Tests list cardinality, overflow and revision checks. The adapter orders updates, validates last_updated and stores actual period objects."),
    ...chart("Missing", ["Sealed"], [
      ["Missing","Put","Positive local revision and full session","Current","Store the supplied period list."],
      ["Current","Put","Newer full session","Current","Replace all periods, including with zero."],
      ["Current","Append","Newer PATCH with periods and no count overflow","Current","Append the supplied list."],
      ["Current","Keep","Newer PATCH omits periods or supplies none","Current","Advance revision without changing the list."],
      ["Current","Seal","Completion revision matches current revision","Sealed","Report revision and period count."],
    ], [
      ["Incremental update","Put Append Keep Seal","Sealed","Two initial periods and three appended periods remain five."],
      ["Empty replacement","Put Put Seal","Sealed","A replacement without periods clears prior observations."],
      ["Awaiting completion","Put Keep","Current","Retain the existing list without finalising."],
    ]),
  },
  {
    id: "roaming.cdr-receipt", title: "Verify the received charge detail record", industry,
    pattern: "Location-bound receipt verification", keywords: "OCPI CDR POST Location GET immutable charge detail record lost response",
    summary: "Compare a submitted charge detail record with the copy visible at the receiver's returned URL. Park a lost reply without repeating the submission.",
    owner: "The operator's audit service compares the original CDR with authenticated receiver evidence.",
    identity: "Bind operator, receiving mobility provider, CDR ID, canonical content digest and original POST attempt. Preserve the opaque Location exactly.",
    invariant: "Only evidence for the returned URL, original ID and unchanged content can confirm this receipt. The CDR ID alone does not determine its URL.",
    recovery: "Recover the authenticated response metadata for the original attempt. If it cannot be recovered keep the case unresolved. Never construct a URL from an ID or infer acceptance from a timeout.",
    source: ocpi("cdrs","Receiver interface · POST Method, Response Headers and GET Method, Response URL","The receiver returns a Location identifying the newly created record. GET uses that URL. The specification does not prescribe a URL structure.","The read-back comparison and uncertainty journal are local audit controls. Posted is an observed request, not a send command."),
    reference: reference("CdrReceipt","Positive tokens represent validated partner URLs, identifiers and digests. The adapter verifies origin and authorisation before accepting read evidence."),
    ...chart("Open", ["Matched","Disputed"], [
      ["Open","Posted","Observed submission has positive ID and content tokens","Awaiting","Retain the original evidence."],
      ["Awaiting","Location","Verified response supplies a URL token","Checking","Inspect the referenced record."],
      ["Awaiting","Lost","Original response uncertain","Unknown","Investigate without another POST."],
      ["Unknown","Recovered","Original Location recovered with attributable evidence","Checking","Use the recovered URL."],
      ["Checking","Match","Location, CDR ID and content agree","Matched","Link the receipt."],
      ["Checking","Mismatch","Same location but different ID or content","Disputed","Preserve both records for review."],
    ], [
      ["Read-back","Posted Location Match","Matched","Retain the authenticated receipt."],
      ["Response recovered","Posted Lost Recovered Match","Matched","Do not duplicate the original submission."],
      ["Altered record","Posted Location Mismatch","Disputed","Do not replace the original evidence."],
    ]),
  },
  {
    id: "roaming.cdr-credit", title: "Link a full credit and replacement CDR", industry,
    pattern: "Immutable billing correction", keywords: "OCPI credit_reference_id total_cost charge detail record credit correction reissue",
    summary: "Retain an original CDR, link its full negative credit and allow a separately identified replacement only after credit.",
    owner: "The roaming audit journal tracks corrections supplied by the original charge point operator.",
    identity: "Scope all CDR IDs to the issuing operator. Retain original currency, exact decimal scale, cost components and immutable non-credit content.",
    invariant: "The credit references the original and uses a different ID. All total_cost amounts must be exact negatives. A replacement must have its own ID and omit the credit fields.",
    recovery: "Buffer out-of-order corrections until the original is available. Reject partial offsets or changed non-credit data. Keep the credited state open when no replacement follows.",
    source: ocpi("cdrs","Flow and Lifecycle · Credit CDRs, and CDR object · credit and credit_reference_id","A sent CDR is immutable. A separate credit references and offsets it. A subsequent corrected CDR may use a fresh ID without the credit fields.","One positive original with one total_cost component. A replacement is optional. The adapter checks all required copied fields, ID uniqueness and exact decimal conversion."),
    reference: reference("CdrCredit","The signed amount is a single exact scaled value. Credit true attests the credit flag and matching copied content. Replacement true attests absence of both credit fields."),
    ...chart("Open", ["Reissued"], [
      ["Open","Record","Positive original ID and scaled cost","Original","Retain the immutable original."],
      ["Original","Credit","New ID, original reference, copied data, credit flag and exact negative total","Credited","Link the offset without removing the original."],
      ["Credited","Replacement","Fresh ID and both credit fields absent","Reissued","Append the corrected record."],
    ], [
      ["Unchanged bill","Record","Original","No correction inferred."],
      ["Credit only","Record Credit","Credited","A credit does not require a replacement."],
      ["Full correction","Record Credit Replacement","Reissued","Preserve three distinct identities."],
    ]),
  },
];

export const roamingStack: Workflow[] = [
  {
    id: "roaming.session-evidence", title: "Seal a completed session and its period history", industry,
    pattern: "Final revision join", keywords: "OCPI session status period snapshot CPO charging data",
    summary: "Wait for both session completion and the period projection at the same revision. Accept a valid snapshot with no periods.",
    owner: "The session evidence coordinator joins status and period observations for a single operator.",
    identity: "Use the operator-scoped session ID and immutable local update revision across both projections.",
    invariant: "Only the snapshot at the completed revision can emit Report. A zero count is distinct from a missing snapshot.",
    recovery: "Pause on projection lag. Rebuild the ordered period history and retry the read at the exact required revision. Escalate unverifiable final reports.",
    composition: {
      level: "Workflow",
      components: [
        {id:"roaming.session-status",role:"Status observer",contract:"Track the non-reservation session. Enrich Final with the accepted update revision. Map Exclude to Invalid."},
        {id:"roaming.period-projection",role:"Period journal",contract:"Apply the completion update before Seal. Return Snapshot with session, revision and exact count, including zero."},
      ],
      storage: "Persist the ordered update journal and both projection positions. Commit the snapshot reference and Report outbox notice under the session revision.",
      failure: "Exclude invalid sessions. Never fill a missing projection with a synthetic empty list.",
    },
    reference: reference("SessionEvidence","Local join of two trusted observations. The adapter binds the revision and retains the underlying session content."),
    ...chart("Open", ["Ready","Excluded"], [
      ["Open","Track","Positive session token","Watching","Observe session updates."],
      ["Watching","Completed","Same session and positive final revision","Sealing","Request the exact snapshot."],
      ["Watching","Invalid","Matching invalid session","Excluded","Report exclusion."],
      ["Sealing","Snapshot","Session and revision both match","Ready","Send session, revision and count."],
    ], [
      ["Projection lag","Track Completed","Sealing","Wait without notifying the billing journal."],
      ["No periods supplied","Track Completed Snapshot","Ready","Preserve a confirmed zero count."],
      ["Invalid session","Track Invalid","Excluded","Do not request a final projection."],
    ]),
  },
  {
    id: "roaming.billing-evidence", title: "Preserve CDR receipts and later adjustments", industry,
    pattern: "Receipt and correction journal", keywords: "OCPI charging roaming billing CDR adjustment replacement credit",
    summary: "Verify the original record before accepting later credit and replacement evidence. Keep each version separately addressable.",
    owner: "The operator's billing evidence service owns the original receipt and its correction chain.",
    identity: "Bind operator, receiver, completed session, original CDR and each subsequent CDR ID. Pin the reporting currency and amount scale.",
    invariant: "A receipt for another session cannot anchor this chain. Credit must name the original and a replacement cannot precede credit.",
    recovery: "Reconcile missing receipts at the provider boundary. Retain early credits and replacements separately until their prerequisites are established.",
    composition: {
      level: "Workflow",
      components: [
        {id:"roaming.cdr-receipt",role:"Receipt audit",contract:"Require a verified Link for each CDR before using its content. Bind the original to the completed session. Disputed originals map to Conflict."},
        {id:"roaming.cdr-credit",role:"Correction validator",contract:"Pin the original cost. Offset supplies the original ID and credit ID. Link for a fresh corrected CDR supplies Reissued after session validation."},
      ],
      storage: "Append receipt metadata and validated correction links under the expected chain revision. Deduplicate notices by operator and CDR ID with content comparison.",
      failure: "Freeze conflicting evidence. Preserve the original when a correction is incomplete. Handle additional correction cycles as linked cases.",
    },
    reference: reference("BillingEvidence","One original and at most one correction cycle. The evidence adapter verifies receipt and credit predicates before these signals."),
    ...chart("Open", ["Revised","Held"], [
      ["Open","Observe","Positive session and CDR IDs","Reading","Inspect the original receipt."],
      ["Reading","Linked","Receipt matches both session and record","Recorded","Report original evidence."],
      ["Reading","Conflict","Original receipt disputed","Held","Escalate the session."],
      ["Recorded","Credited","Verified credit names original with distinct credit ID","Offset","Publish the correction link."],
      ["Offset","Reissued","Same session and new corrected CDR ID","Revised","Append the replacement."],
    ], [
      ["Original retained","Observe Linked","Recorded","Keep a correction path open."],
      ["Receipt dispute","Observe Conflict","Held","Do not accept a credit against a disputed original."],
      ["Corrected receipt","Observe Linked Credited Reissued","Revised","Keep the original, offset and new record."],
    ]),
  },
  {
    id: "roaming.evidence-archive", title: "EV roaming session and billing evidence archive", industry,
    pattern: "Read-only roaming reconciliation", keywords: "electric vehicle utilities energy OCPI 2.2.1 EV eMSP CPO session charge detail record credit billing audit",
    summary: "Connect a completed charging session to an independently received charge detail record. Preserve later credits and replacements without rewriting history.",
    owner: "The roaming audit service coordinates session and billing journals. The partners remain authoritative for their own records.",
    identity: "Scope the archive to operator country, party, receiving provider and session ID. Bind the completed revision and enforce immutable CDR identities per operator.",
    invariant: "Completion alone cannot establish cost. Only matched original evidence can open a correction chain. Never use the number of charging periods as a billing quantity.",
    recovery: "Resume from child receipts. Buffer an early CDR until the final session snapshot arrives. Leave missing records open for reconciliation and preserve prior evidence during disputes.",
    composition: {
      level: "System",
      components: [
        {id:"roaming.session-evidence",role:"Session archive",contract:"Watch binds the session. Report supplies final revision and observed period count. Exclude prevents a billing match for an invalid session."},
        {id:"roaming.billing-evidence",role:"CDR archive",contract:"Locate searches existing records by the completed session. Require Original, then any Credit and optional Replacement in order. Conflict opens an investigation."},
      ],
      storage: "Persist the immutable session snapshot link and consumed child notices with each archive revision. Append records under unique issuer and CDR keys. Retain a separate ordered correction history.",
      failure: "Isolate unmatched records and corrections. No branch changes charger state, posts a bill, issues a refund or infers that a provider was paid.",
    },
    reference: reference("RoamingArchive","Synthetic integration covers both workflows, lost reply and a full correction. This local profile requires a non-reservation session, explicit session link and positive original cost."),
    ...chart("Open", ["Revised","Excluded","Held"], [
      ["Open","Start","Positive session ID","Collecting","Watch session evidence."],
      ["Collecting","Report","Same completed session and positive revision","Awaiting","Locate existing CDR evidence."],
      ["Collecting","Excluded","Matching invalid session","Excluded","Retain exclusion."],
      ["Awaiting","Original","Same session and verified original ID","Documented","Archive the original link."],
      ["Awaiting","Conflict","Matching receipt dispute","Held","Refer to the audit owner."],
      ["Documented","Credit","Same session and original with distinct note ID","Credited","Annotate the archive."],
      ["Credited","Replacement","New record for the same session","Revised","Append the replacement link."],
    ], [
      ["Correction cycle","Start Report Original Credit Replacement","Revised","Keep all three CDR identities."],
      ["Invalid activity","Start Excluded","Excluded","Skip billing lookup."],
      ["Conflicting receipt","Start Report Conflict","Held","No archive match is asserted."],
      ["Delayed record","Start Report","Awaiting","Do not infer free charging from a missing CDR."],
    ]),
  },
];
