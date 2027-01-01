import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Aerospace";
function stac(section: string, rule: string, boundary: string): Authority {
  return {
    publisher:"Open Geospatial Consortium", title:"OGC 25-005 · STAC API Community Standard",
    url:"https://docs.ogc.org/cs/25-005/25-005.html", section, rule, boundary,
  };
}
function reference(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/imagery_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const imageryMachines: Workflow[] = [
  {
    id:"imagery.stac-landing", title:"Discover STAC search and collection routes", industry,
    pattern:"Catalogue capability discovery", keywords:"STAC satellite imagery landing page conformsTo core data search links",
    summary:"Read the landing page declarations and locate both the collection directory and GET search endpoint for this catalogue.",
    owner:"The discovery client owns a capability snapshot scoped to the catalogue root.",
    identity:"Bind provider, authenticated principal, root URI and landing page revision. Never inherit a parent's capabilities for a child catalogue.",
    invariant:"Only the required conformance declarations together with usable links can authorise this search profile.",
    recovery:"Refresh incomplete landing metadata. Retain a browse-only catalogue separately from an invalid response.",
    source:stac("STAC API - Core · Landing Page, and STAC API - Collections","Core advertises conformance classes and resource links scoped to the declaring catalogue. Collection support includes a data link.","Local policy requires Core, collection access via Collections or Features, and Item Search. Browse means insufficient coverage for this profile."),
    reference:reference("StacLanding","Inspect carries three validated capability flags. Routes are positive handles for resolved data and GET search links."),
    ...chart("Open",["Ready","Browse","Hold"],[
      ["Open","Supported","Core, collection access and Item Search declared","Supported","Locate both routes."],
      ["Open","Partial","Core present but required capability absent","Browse","Do not launch this search."],
      ["Open","Invalid","Core absent","Hold","Review the root response."],
      ["Supported","Links","Data and GET search links resolved","Ready","Pin both routes."],
      ["Supported","Missing","Required link unavailable","Hold","Review capability mismatch."],
    ],[
      ["Ready catalogue","Supported Links","Ready","Use the advertised routes."],
      ["Browse only","Partial","Browse","No item query."],
      ["Missing declaration","Invalid","Hold","Do not guess the endpoint."],
      ["Broken link set","Supported Missing","Hold","No search on incomplete evidence."],
    ]),
  },
  {
    id:"imagery.stac-binding", title:"Bind a satellite collection to its STAC root", industry,
    pattern:"Collection identity check", keywords:"STAC earth observation collectionId self root canonical federated catalog",
    summary:"Verify the requested collection identity and required root and self references before using it as a search constraint.",
    owner:"The collection reader owns the pinned metadata response for one selected dataset.",
    identity:"Use the catalogue root and collection ID together. Retain the resolved self and any canonical links as separate metadata.",
    invariant:"A similarly named collection under another root cannot substitute for the requested collection.",
    recovery:"Re-read the directory on a missing collection or inconsistent links. Escalate unresolved federation aliases without silently changing roots.",
    source:stac("Collections and Features · Collection (/collections/{collectionId})","The Collection response requires root and self links. The preferred canonical location may differ from the request URL.","Local policy compares the requested ID and validated root identity. It does not require literal equality between self and request URLs."),
    reference:reference("StacBinding","The adapter resolves links, checks media types and passes root identity plus a valid-self flag."),
    ...chart("Open",["Bound","Held"],[
      ["Open","Target","Positive root and collection tokens","Reading","Request the selected metadata."],
      ["Reading","Match","Root and collection match with valid self link","Bound","Pin this collection."],
      ["Reading","Mismatch","Wrong identity or invalid self link","Held","Quarantine the response."],
      ["Reading","Absent","Requested collection unavailable","Held","Request fresh discovery."],
    ],[
      ["Verified metadata","Target Match","Bound","Retain the selected collection."],
      ["Foreign root","Target Mismatch","Held","Avoid cross-catalogue substitution."],
      ["Removed collection","Target Absent","Held","Do not broaden the search."],
    ]),
  },
  {
    id:"imagery.stac-query", title:"Prepare a bounded STAC spatial search", industry,
    pattern:"Spatial filter validation", keywords:"STAC Item Search bbox intersects collections geometry page limit",
    summary:"Reject a conflicting bounding box and intersection geometry. Derive the effective item limit from the advertised maximum.",
    owner:"The query planner owns the exact collection filter and spatial request.",
    identity:"Bind collection, canonical geometry or bounding box, temporal interval and service limit profile to a query revision.",
    invariant:"Do not combine bbox and intersects. Keep the selected collection in scope when reducing an excessive requested limit.",
    recovery:"Reject contradictory filters locally. Obtain corrected search inputs under a new revision before dispatch.",
    source:stac("Item Search · Request parameters, collections, limit, bbox and intersects","The spatial filters are mutually exclusive. A request above the advertised maximum is treated at the maximum. Collections limits the matching set.","One collection, explicit positive limit and locally validated geometry. The reducer computes the effective cap before dispatch."),
    reference:reference("StacQuery","Scope takes a collection ID and two presence flags. The adapter validates geometry, coordinates, dates and advertised limits."),
    ...chart("Open",["Ready","Invalid"],[
      ["Open","Scope","Positive collection ID and at most one spatial filter","Scoped","Check the requested page limit."],
      ["Open","Conflict","Both bbox and intersects supplied","Invalid","Reject before dispatch."],
      ["Scoped","Limit","Positive limit at or below the maximum","Ready","Keep the requested cap."],
      ["Scoped","Clamp","Requested limit exceeds the positive maximum","Ready","Use the advertised maximum."],
    ],[
      ["Intersection search","Scope Limit","Ready","Keep the supplied limit."],
      ["Large bounding-box request","Scope Clamp","Ready","Reduce the page size without changing the area."],
      ["Conflicting shapes","Conflict","Invalid","Send no query."],
    ]),
  },
  {
    id:"imagery.stac-traversal", title:"Follow STAC ItemCollection links", industry,
    pattern:"Hypermedia page traversal", keywords:"STAC ItemCollection FeatureCollection GET next link paging short page",
    summary:"Follow the supplied next link even after a short page. Seal only the final valid ItemCollection.",
    owner:"The search reader owns one immutable GET query and its continuation chain.",
    identity:"Scope every request handle to a query generation and exact resolved URL. Fence each response against the active handle.",
    invariant:"Page size cannot establish finality. Require a valid collection of items within the effective limit and inspect its next relation.",
    recovery:"Journal the current page and next request together. Hold malformed results, continuation loops or changed scope. Restart a fresh run if the provider expires a link.",
    source:stac("Item Search · Response and Pagination, GET","Search returns an ItemCollection. GET pagination uses next links whose parameters can be specific to the server. A page may be shorter than the limit.","Zero next means confirmed absence. The adapter checks link safety, full cycle history, page shape and collection membership. POST pagination is outside this profile."),
    reference:reference("StacTraversal","Uses opaque request handles and item counts. A direct cycle is rejected even when the response is short."),
    ...chart("Open",["Ended","Held"],[
      ["Open","Start","Positive initial request and cap","Reading","Request the first page."],
      ["Reading","Next","Matching valid page within cap and distinct next link","Reading","Follow the complete supplied link."],
      ["Reading","End","Matching valid page within cap and no next link","Ended","Report the final request handle."],
      ["Reading","Unsafe","Current page exceeds cap or points to itself","Held","Stop traversal."],
      ["Reading","Invalid","Current response fails validation","Held","Hold unpublished results."],
    ],[
      ["Short page","Start Next End","Ended","Continue after two of ten possible items."],
      ["Empty result","Start End","Ended","Accept a valid empty final page."],
      ["Immediate cycle","Start Unsafe","Held","Issue no repeated request."],
      ["Malformed collection","Start Invalid","Held","Do not seal the result."],
    ]),
  },
];

export const imageryStack: Workflow[] = [
  {
    id:"imagery.scene-scope", title:"Resolve an imagery collection for dissemination", industry,
    pattern:"Discovery and dataset binding", keywords:"STAC satellite imagery catalogue discovery collection root",
    summary:"Keep the search endpoint and dataset metadata tied to the same catalogue root.",
    owner:"The imagery discovery service owns a single catalogue selection revision.",
    identity:"Pin root, requested collection and capability snapshot. Deduplicate link and metadata results by generation.",
    invariant:"Offer a route only for a collection verified against the root that supplied the route.",
    recovery:"Refresh discovery after stale links. A replacement catalogue or collection requires a new selection.",
    composition:{
      level:"Workflow",
      components:[
        {id:"imagery.stac-landing",role:"Discover service routes",contract:"Routes carries the data directory and search endpoint. Unsupported or incomplete capability maps to Issue."},
        {id:"imagery.stac-binding",role:"Verify the selected dataset",contract:"Read the requested collection through the data route. Pin only a verified identity. Forward absent or inconsistent metadata as Issue."},
      ],
      storage:"Commit the capability snapshot, metadata revision and search route with one immutable selection offer.",
      failure:"Withhold search rather than redirecting an unresolved selection to an unfiltered catalogue.",
    },
    reference:reference("SceneScope","Local correlation checks for a single selected catalogue and dataset."),
    ...chart("Open",["Prepared","Held"],[
      ["Open","Select","Positive root and dataset","Discovering","Read the landing page."],
      ["Discovering","Routes","Both routes belong to this root","Inspecting","Read collection metadata."],
      ["Discovering","Issue","Current discovery failed","Held","Hold the selection."],
      ["Inspecting","Pin","Root and dataset match","Prepared","Offer the pinned search route."],
      ["Inspecting","Issue","Current collection failed validation","Held","Withhold the offer."],
    ],[
      ["Bound selection","Select Routes Pin","Prepared","Retain the root-scoped route."],
      ["No capability","Select Issue","Held","Skip collection retrieval."],
      ["Wrong collection","Select Routes Issue","Held","Do not issue a search offer."],
    ]),
  },
  {
    id:"imagery.scene-search", title:"Stage a complete satellite scene index", industry,
    pattern:"Validated search traversal", keywords:"STAC scene index spatial search pagination metadata staging",
    summary:"Build a private index from validated pages of one collection-scoped search.",
    owner:"The scene reader owns the query generation and its private result index.",
    identity:"Pin collection, search route, effective limit, filters and request generation. Key staged items by collection and item ID.",
    invariant:"Only a validated last page of this query can seal the index. A continuation cannot change dataset or effective scope.",
    recovery:"Resume from the committed continuation. Collapse identical item repeats, hold conflicting metadata and restart on expired links.",
    composition:{
      level:"Workflow",
      components:[
        {id:"imagery.stac-query",role:"Bound the search",contract:"Plan carries the validated collection and effective page cap. Block contradictory filters."},
        {id:"imagery.stac-traversal",role:"Traverse returned links",contract:"After private page commit map Get to Next and Finish to End. Preserve the original link without rebuilding provider parameters."},
      ],
      storage:"Commit each page, observed item identities and next request atomically. Bind the final handle to the sealed manifest within this generation.",
      failure:"A malformed page or changed scope blocks the whole candidate. Page traversal alone gives no provider snapshot isolation.",
    },
    reference:reference("SceneSearch","Synthetic ordered GET receipts. The adapter validates page contents, preserves links and associates them with the selected dataset."),
    ...chart("Open",["Collected","Held"],[
      ["Open","Begin","Positive dataset and search route","Planning","Validate the search."],
      ["Planning","Plan","Matching dataset and positive cap","Paging","Request the first page."],
      ["Planning","Blocked","Invalid request","Held","Stop before retrieval."],
      ["Paging","Next","Active request with distinct link and same dataset","Paging","Follow the supplied route."],
      ["Paging","End","Active request and verified final result","Collected","Seal the private result."],
      ["Paging","Blocked","Invalid traversal","Held","Preserve diagnostics."],
    ],[
      ["Paged search","Begin Plan Next End","Collected","Seal only the final page chain."],
      ["Rejected request","Begin Blocked","Held","No pages dispatched."],
      ["Untrusted page","Begin Plan Blocked","Held","Do not publish a partial index."],
    ]),
  },
  {
    id:"imagery.scene-release", title:"Civil Earth observation scene catalogue release", industry,
    pattern:"Staged imagery metadata dissemination", keywords:"STAC civil aerospace satellite imagery dissemination public metadata index",
    summary:"Discover a satellite collection and prepare a complete search result before switching a local metadata catalogue.",
    owner:"The dissemination service owns the published index pointer. The source catalogue retains control of imagery assets.",
    identity:"Use a release generation bound to the root, dataset, query and expected local pointer revision. Scope the final-page handle to that generation.",
    invariant:"Switch only to the sealed result for the selected dataset. A final search page alone cannot establish publication.",
    recovery:"Resume the active generation by child receipt. Reconcile an uncertain switch against the persisted pointer before any new release.",
    composition:{
      level:"System",
      components:[
        {id:"imagery.scene-scope",role:"Dataset selection",contract:"Scope pins the root and dataset. Only a matching Offer may launch the supplied search route."},
        {id:"imagery.scene-search",role:"Index preparation",contract:"Search stages the approved query. Seal references its immutable result through the final request handle. Issue prevents publication."},
      ],
      storage:"Persist child decisions with the next intent under expected revision. Switch the local pointer and write the generation receipt atomically. Retain the prior index for readers.",
      failure:"Preserve the active release on confirmed failure. Leave uncertain switches pending reconciliation. This process neither redistributes source files nor grants usage rights.",
    },
    reference:reference("ImageryRelease","Synthetic integration covers a capped query, short first page, stale callback and local publication receipt. No live imagery retrieval."),
    ...chart("Open",["Released","Held"],[
      ["Open","Start","Positive root and dataset","Scoping","Resolve the selected source."],
      ["Scoping","Offer","Matching source and positive search route","Searching","Prepare the index."],
      ["Scoping","Issue","Source selection failed","Held","Review catalogue metadata."],
      ["Searching","Seal","Matching dataset and positive final handle","Publishing","Request local publication."],
      ["Searching","Issue","Incomplete search","Held","Retain the previous index."],
      ["Publishing","Published","Receipt matches dataset and sealed generation","Released","Archive the release receipt."],
      ["Publishing","Issue","Definitively rejected switch","Held","Review the pointer conflict."],
    ],[
      ["Complete release","Start Offer Seal Published","Released","One verified local switch."],
      ["Selection blocked","Start Issue","Held","No search started."],
      ["Search interrupted","Start Offer Issue","Held","No partial release."],
      ["Concurrent release","Start Offer Seal Issue","Held","Do not overwrite another generation."],
    ]),
  },
];
