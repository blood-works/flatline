import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "API synchronisation";
const file = "apps/demo/tests/stacks/collection_stack_tests.blood";
function reference(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function dav(section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "IETF", title: "RFC 6578 · Collection Synchronization for WebDAV",
    url: "https://www.rfc-editor.org/rfc/rfc6578.html#section-" + section.split(" ")[0],
    section, rule, boundary,
  };
}

export const collectionMachines: Workflow[] = [
  {
    id: "collection.report-discovery", title: "Discover WebDAV collection sync support", industry,
    pattern: "Collection-scoped capability selection", keywords: "WebDAV DAV:supported-report-set sync-collection PROPFIND Depth sync-level",
    summary: "Check the target collection's report set before attempting a level-one sync. Keep missing discovery evidence distinct from a confirmed absence.",
    owner: "The client capability cache scopes decisions to the authenticated collection.",
    identity: "Bind the origin, principal, canonical collection URL, requested scope and discovery generation.",
    invariant: "Select sync-collection only when advertised on this collection. An unreadable property cannot prove the report is unsupported.",
    recovery: "Repeat discovery on a fresh generation after an access change. Preserve the existing mirror during discovery failures.",
    source: dav("3.2 and 3.3 · Report advertisement and depth","A supporting collection lists sync-collection in its supported report set. REPORT uses Depth 0. Sync level 1 covers immediate members.","This client chooses immediate members only. Alternative listing and deferred discovery are local routes."),
    reference: reference("DavCapability","Assumes authenticated property retrieval. The adapter distinguishes a complete list from unavailable property data."),
    ...chart("Checking", ["Eligible","Unsupported","Deferred"], [
      ["Checking","Advertised","Complete report set includes sync-collection","Eligible","Select level 1 and Depth 0."],
      ["Checking","Absent","Complete report set omits sync-collection","Unsupported","Route to another listing strategy."],
      ["Checking","Unavailable","Discovery inconclusive","Deferred","Hold the current generation."],
    ], [
      ["Eligible collection","Advertised","Eligible","Use this collection's own capability."],
      ["Unsupported collection","Absent","Unsupported","Do not send a sync report."],
      ["Property unavailable","Unavailable","Deferred","Do not cache a negative capability."],
    ]),
  },
  {
    id: "collection.report-pages", title: "Continue a truncated WebDAV sync report", industry,
    pattern: "Partial sync-token continuation", keywords: "WebDAV REPORT 207 507 truncation valid-sync-token number-of-matches-within-limits limit",
    summary: "Recognise truncation from the request URI inside a multistatus response. Continue with its opaque partial token and keep the final checkpoint separate.",
    owner: "The report reader owns one ordered sequence of collection responses.",
    identity: "Scope each opaque token to origin, collection and principal. Associate every response with its actual request token and fenced attempt.",
    invariant: "A 507 for the request URI inside a 207 indicates more results. A request rejected for an unsatisfiable limit has no resumable page.",
    recovery: "Commit page content with the continuation. On valid-sync-token failure abandon the staged generation and restart with an empty token. Treat loops and malformed responses as incomplete.",
    source: dav("3.2 and 3.6–3.7 · Preconditions, truncation and limits","Truncated reports include a request-URI 507 and a token representing the partial result. Unfulfillable limits can fail the request. Invalidated tokens require full synchronisation.","Zero denotes the empty request token. Positive handles stand for opaque values, with no numeric ordering. A repeated partial token is blocked locally."),
    reference: reference("DavPages","Tests partial and complete page correlation. The XML adapter distinguishes request-URI status from request failure and member status."),
    ...chart("Open", ["Complete","Rebuild","Blocked"], [
      ["Open","Start","Empty or previously committed token","Requesting","Request changes from that anchor."],
      ["Requesting","Partial","Matching base, truncated 207 and different nonempty token","Requesting","Stage this page and request the continuation."],
      ["Requesting","Final","Matching base and nonempty final token without truncation","Complete","Seal the candidate token."],
      ["Requesting","InvalidToken","Current nonempty token explicitly rejected as invalid","Rebuild","Require a full scan."],
      ["Requesting","Limit","Current request failed the match limit precondition","Blocked","Review the limit without consuming a page."],
    ], [
      ["Partial results","Start Partial Final","Complete","Use the partial token for continuation only."],
      ["History discarded","Start InvalidToken","Rebuild","Do not resume from the unusable token."],
      ["Limit impossible","Start Limit","Blocked","Do not parse request failure as a partial result."],
      ["Quiet round","Start Final","Complete","Allow an unchanged final token."],
    ]),
  },
  {
    id: "collection.member-change", title: "Distinguish WebDAV removal from a missing property", industry,
    pattern: "Multistatus member classification", keywords: "WebDAV DAV:response DAV:status DAV:propstat 404 href tombstone removal",
    summary: "Interpret the shape of one sync response. A property-level failure cannot substitute for a removed member URL.",
    owner: "The report decoder owns the classification of one member response.",
    identity: "Identify a member by its resolved href within the scoped report. Keep separate URLs distinct even when they map to the same underlying resource.",
    invariant: "A removed member has a response-level 404 and no property blocks. Changed members have property blocks and no response-level status.",
    recovery: "Reject conflicting shapes, duplicate hrefs within a response and unrecognised errors. Keep the previous mirror intact pending a valid report.",
    source: dav("3.2 · DAV:response content and member URL uniqueness","Changed resources have propstat entries. Removed members carry an overall 404. Unsupported child traversal has a separate 403 error form.","TraversalError assumes a validated DAV error. The level-one mirror treats any unsupported scope as a review condition."),
    reference: reference("DavMember","Shape uses zero for no overall status and a count of property blocks. XML parsing, scope checks and href uniqueness belong to the adapter."),
    ...chart("Open", ["Changed","Removed","Blocked"], [
      ["Open","Properties","No overall status and one or more property blocks","Changed","Inspect properties before requesting content."],
      ["Open","Removed","Overall 404 with no property blocks","Removed","Stage a tombstone for this href only."],
      ["Open","TraversalError","Validated unsupported child traversal response","Blocked","Investigate scope without deleting."],
    ], [
      ["Property missing","Properties","Changed","An individual property 404 is not a deletion."],
      ["Member removed","Removed","Removed","Tombstone only this URL."],
      ["Unsupported collection","TraversalError","Blocked","Keep the subtree intact."],
    ]),
  },
  {
    id: "collection.guarded-read", title: "Fetch the reported file version with If-Match", industry,
    pattern: "Strong validator read", keywords: "HTTP WebDAV conditional GET ETag If-Match 412 strong validator concurrent edit",
    summary: "Fetch a changed member only against its reported strong entity tag. Detect edits and removals that race the content read.",
    owner: "The content reader verifies one representation before admitting its bytes to private storage.",
    identity: "Bind the authenticated href, representation selection headers, reported strong ETag and generation. Compare opaque tags exactly.",
    invariant: "Install only a complete body with the matching strong validator. A missing GET result is insufficient to stage a deletion.",
    recovery: "Rescan after a failed precondition, disappearance or changed representation. Hold unsupported validators for another retrieval strategy.",
    source: {
      publisher:"IETF", title:"RFC 9110 · HTTP Semantics", url:"https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1",
      section:"13.1.1 · If-Match", rule:"If-Match uses strong entity-tag comparison and can condition a request that selects a representation.",
      boundary:"This WebDAV reader requires a strong ETag on both report and successful GET. Rechecking the returned tag and rescheduling a collection scan are local consistency controls.",
    },
    reference: reference("DavRead","Pure checks on tag handles and strength flags. The adapter validates body completeness and the chosen representation."),
    ...chart("Open", ["Verified","Rescan","Blocked"], [
      ["Open","Strong","Positive token for a strong entity tag","Fetching","Request GET with this If-Match value."],
      ["Open","Unsupported","No usable strong tag","Blocked","Withhold automatic retrieval."],
      ["Fetching","Match","Complete body has matching strong tag","Verified","Stage the pinned representation."],
      ["Fetching","Mismatch","Response tag differs or is weak","Rescan","Discard the candidate."],
      ["Fetching","PreconditionFailed","Conditional read returns 412","Rescan","Refresh the report."],
      ["Fetching","Missing","Member GET returns 404","Rescan","Require authoritative membership evidence."],
    ], [
      ["Pinned content","Strong Match","Verified","Keep the exact version."],
      ["Weak report tag","Unsupported","Blocked","No conditional fetch is authorised."],
      ["Body mismatch","Strong Mismatch","Rescan","Do not install a later edit."],
      ["Concurrent write","Strong PreconditionFailed","Rescan","Refresh before another read."],
      ["Concurrent removal","Strong Missing","Rescan","Never derive a tombstone from this GET."],
    ]),
  },
];

export const collectionStack: Workflow[] = [
  {
    id: "collection.scan", title: "Prepare a private WebDAV change manifest", industry,
    pattern: "Capability-gated report scan", keywords: "enterprise WebDAV collection sync-token generation partial report staging",
    summary: "Discover collection support and consume every page into a private manifest. Expose only the final candidate token to the mirror.",
    owner: "The scan service owns the generation and the private report journal.",
    identity: "Pin collection, account, level and base token to a unique run. Key each page by run, issued token and attempt.",
    invariant: "The manifest contains one effective entry per href after folding pages in order. Never advance the public checkpoint from a partial report.",
    recovery: "Resume from the last atomically staged page. Abandon invalid tokens and restart from an empty baseline in a new generation. Investigate repeated continuations.",
    composition: {
      level:"Workflow",
      components:[
        {id:"collection.report-discovery",role:"Scope the scan",contract:"Only Eligible maps to Supported. Route deferred and unsupported results to Unavailable without touching the current mirror."},
        {id:"collection.report-pages",role:"Order the report pages",contract:"Continue yields More after staging a page. Seal yields Final with the folded manifest size. Reset and Review stop this scan."},
      ],
      storage:"Write the private page, input token and continuation together. Seal the ordered href manifest, final token and count in one commit before sending Manifest.",
      failure:"Reject stale run or base tokens. A blocked scan cannot publish an incomplete member list.",
    },
    reference:reference("CollectionScan","Local scan coordinator. The journal authenticates each page and assigns stable one-based positions in the sealed manifest."),
    ...chart("Open", ["Prepared","Rebuild","Held"], [
      ["Open","Begin","Fresh positive run token","Discovering","Inspect the target collection."],
      ["Discovering","Supported","Matching run supports the report","Paging","Request the first page."],
      ["Discovering","Unavailable","Discovery failed or support absent","Held","Stop automated scanning."],
      ["Paging","More","Matching run and base with a distinct continuation","Paging","Request the next staged page."],
      ["Paging","Final","Matching run and base with a nonempty final token","Prepared","Send the sealed manifest and size."],
      ["Paging","Invalid","Current nonempty token invalidated","Rebuild","Require a fresh generation."],
      ["Paging","Blocked","Current scan failed validation or limits","Held","Escalate without publication."],
    ], [
      ["Paged scan","Begin Supported More Final","Prepared","Seal only after the last response."],
      ["No capability","Begin Unavailable","Held","Leave the active mirror unchanged."],
      ["Expired cursor","Begin Supported Invalid","Rebuild","Do not reuse the old partial scan."],
      ["Rejected page","Begin Supported Blocked","Held","Keep provisional entries private."],
    ]),
  },
  {
    id:"collection.member-stage", title:"Stage a WebDAV file or tombstone", industry,
    pattern:"Member evidence routing", keywords:"sync staging conditional read race tombstone deletion href file content",
    summary:"Classify each manifest entry before deciding whether to stage a deletion or a version-checked file.",
    owner:"The staging worker owns a single sealed manifest position and its private result.",
    identity:"Bind generation and one-based position to a canonical member href and reported validator. Use the same key for the durable staging receipt.",
    invariant:"A tombstone requires a removal in the report. Changed content must match the reported tag. Never reinterpret a failed fetch as a removal.",
    recovery:"Reopen the private slot after interruption and verify any existing staged receipt. On drift discard the generation and request another scan.",
    composition:{
      level:"Workflow",
      components:[
        {id:"collection.member-change",role:"Interpret membership",contract:"Map Tombstone to Remove. For Changed inspect the reported getetag. Hold unsupported entries and missing strong tags."},
        {id:"collection.guarded-read",role:"Bind downloaded bytes",contract:"Only a verified strong-tag read can emit Verified. Route failed preconditions, mismatches or missing bodies to Drift."},
      ],
      storage:"Persist Store or Drop in the generation's private slot and send Staged only after durable commit. Scope every callback to the current read attempt.",
      failure:"Fail closed on incomplete properties and stale versions. Never delete source data or modify a published generation from this worker.",
    },
    reference:reference("MemberStage","Local single-position reducer. The storage adapter verifies actual bytes and commits them before signalling the parent."),
    ...chart("Open", ["Ready","Stale","Held"], [
      ["Open","Begin","Positive run and manifest position","Classifying","Decode the member response."],
      ["Classifying","Remove","Matching report removal","Ready","Stage the tombstone."],
      ["Classifying","Changed","Matching position with positive strong tag token","Fetching","Fetch that representation."],
      ["Classifying","Unsupported","No supported membership or tag evidence","Held","Report the incomplete slot."],
      ["Fetching","Verified","Position and tag match","Ready","Store the verified representation."],
      ["Fetching","Drift","Current position changed or disappeared during read","Stale","Request a new scan."],
    ], [
      ["Removed href","Begin Remove","Ready","Stage no file bytes."],
      ["Changed file","Begin Changed Verified","Ready","Preserve the reported tag."],
      ["Read race","Begin Changed Drift","Stale","Do not stage a deletion."],
      ["Unusable tag","Begin Unsupported","Held","Prevent partial publication."],
    ]),
  },
  {
    id:"collection.mirror", title:"Enterprise WebDAV collection mirror", industry,
    pattern:"Atomic mirror generation", keywords:"WebDAV enterprise files replication RFC 6578 collection sync checkpoint atomic publication",
    summary:"Build a read-only mirror of a flat file collection. Publish the candidate token and content together only after every manifest entry is staged.",
    owner:"The mirror service owns the visible generation pointer and checkpoint. The WebDAV origin owns all source content.",
    identity:"Bind origin, principal, collection and selected representation to the committed generation. Allocate a new run for every replacement and pin its source pointer revision.",
    invariant:"Only a fully staged generation may replace the visible one. A partial report, failed read or duplicate receipt cannot advance the visible token.",
    recovery:"Restore the next expected position after a crash. On drift start a fresh run from the committed checkpoint. On invalidation rebuild from empty. Reconcile ambiguous publication by checking the generation pointer.",
    composition:{
      level:"System",
      components:[
        {id:"collection.scan",role:"Build a consistent change plan",contract:"Scan receives the committed opaque token or the empty sentinel. Manifest binds run, candidate token and sealed size. Reset requests a full rebuild under a fresh run."},
        {id:"collection.member-stage",role:"Materialise one slot at a time",contract:"Stage addresses a specific manifest position. Accept Staged only from its committed private result. A stale read maps to Drift. Unsupported members block the run."},
      ],
      storage:"For incremental runs clone the committed view privately. For a full scan start empty. Record each consumed slot and next intent atomically. Publish by comparing the original pointer revision and switching view and token together.",
      failure:"Keep the last complete view on any error. On concurrent publication abandon this candidate. Reclaim abandoned storage only after readers release it. Publication represents a checked generation, not continuous freshness.",
    },
    reference:reference("CollectionMirror","Synthetic integration exercises two report pages, a removal, a conditional read and an alternate missing-file race. No live server, recursive traversal or durable adapter."),
    ...chart("Open", ["Published","Restart","Held"], [
      ["Open","Start","Positive run and pinned checkpoint","Scanning","Start a private scan."],
      ["Scanning","Empty","Matching sealed manifest with zero entries and valid candidate token","Published","Publish the prepared base and token."],
      ["Scanning","Manifest","Matching sealed manifest with positive size and token","Staging","Request the first position."],
      ["Scanning","Reset","Current token rejected","Restart","Request a new full generation."],
      ["Scanning","Blocked","Current scan blocked","Held","Escalate the collection."],
      ["Staging","Next","Current run and expected nonfinal position committed","Staging","Request the next position."],
      ["Staging","Last","Current run and expected final position committed","Published","Commit the generation and token together."],
      ["Staging","Drift","Current member read raced the report","Restart","Request a fresh round from committed state."],
      ["Staging","Blocked","Current staging worker blocked","Held","Keep the prior mirror visible."],
    ], [
      ["Deletion and pinned file","Start Manifest Next Last","Published","Do not switch the pointer after the first slot."],
      ["Empty manifest","Start Empty","Published","Publish an empty full rebuild or the unchanged incremental base."],
      ["Invalid checkpoint","Start Reset","Restart","Use a fresh full scan."],
      ["Report unavailable","Start Blocked","Held","Do not publish a partial listing."],
      ["Later read raced","Start Manifest Next Drift","Restart","Discard even the successfully staged first slot."],
      ["Member unsupported","Start Manifest Blocked","Held","Preserve the previous generation."],
    ]),
  },
];
