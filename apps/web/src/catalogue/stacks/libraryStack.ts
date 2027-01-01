import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Libraries";
const file = "apps/demo/tests/stacks/library_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function folio(page: "requests" | "check-in", section: string, rule: string, boundary: string): Authority {
  const requests = page === "requests";
  return { publisher: "FOLIO", title: requests ? "Requests" : "Check in",
    url: "https://docs.folio.org/docs/access/" + (requests ? "requests/requests/" : "check-in/checkin/"),
    section, rule, boundary };
}

export const libraryMachines: Workflow[] = [
  {
    id: "library.pickup-route", industry, title: "Route a copy to the pickup service point", pattern: "Destination check-in",
    summary: "Distinguish a transit scan from the check-in that places a requested copy on the pickup shelf.",
    keywords: "FOLIO item barcode request hold shelf pickup transit library branch service point",
    source: folio("check-in","Checking in an item on route to another service point and Checking in an item with a request (hold shelf fulfillment)",
      "A routed copy can be In transit. Check-in at the requested pickup point triggers Awaiting pickup and FOLIO sets the shelf expiry from that point’s configuration.",
      "One hold-shelf request. Delivery, floating collections and patron notices are outside this example."),
    owner: "Circulation staff scan the item. The library platform supplies the item status and exact shelf expiry.",
    identity: "Bind the request, physical copy barcode, requested service point and scan receipt. Verify the current request mapping on each scan.",
    invariant: "Only verified Awaiting pickup at the requested location supplies a shelf deadline. A routing slip alone cannot establish availability.",
    recovery: "Read the current request and item before acting on a delayed scan. Preserve the platform deadline. Do not infer shelf arrival from elapsed travel time.",
    ...chart("Located", ["Shelved"], [
      ...["Located","Transit"].flatMap((from): Workflow["edges"] => [
        [from,"Routed","Receipt routes the copy to the requested destination","Transit","Keep the route open."],
        [from,"Invalid","Wrong point or missing shelf expiry",from,"Reject the observation."],
        [from,"Pickup","Matching pickup check-in and expiry","Shelved","Emit the shelf expiry once."],
      ]),
    ], [
      ["Local copy","Pickup","Shelved","Open the pickup window immediately."],
      ["Two scans","Routed Routed Pickup","Shelved","Only the destination establishes readiness."],
      ["Unrelated station","Invalid Routed Invalid","Transit","No shelf deadline yet."],
    ]),
    reference: ref("PickupRoute","Checks location handles and provider-assigned expiry. The adapter correlates the request and copy."),
  },
  {
    id: "library.pickup-closure", industry, title: "Close a hold shelf request", pattern: "Competing request deadlines",
    summary: "Apply the hold shelf deadline independently of general request expiry and distinguish checkout from non-collection.",
    keywords: "FOLIO open awaiting pickup closed filled cancelled pickup expired loan hold request deadline",
    source: folio("requests","Request Types and Statuses · Open - Awaiting pickup, Closed - Filled, Closed - Pickup expired and Closed - Unfilled",
      "An awaiting-pickup request stays open past general request expiry until shelf expiry. Checkout by the requester fills the hold. Cancellation and pickup expiry are separate closures.",
      "Inputs are authoritative request records. A local timer cannot close a request. A delayed checkout receipt is accepted only after the platform confirms the filled state."),
    owner: "The platform owns request closure. The pickup desk records which follow-up is required.",
    identity: "Pin the current request, copy, requester, pickup service point and platform shelf deadline. Match checkout evidence to the original request.",
    invariant: "General expiry alone cannot remove a shelved hold. A filled request never issues a clearance instruction.",
    recovery: "Recheck the latest platform state at the deadline. Resolve competing cancellation and loan events against the current record before accepting closure.",
    ...chart("Awaiting", ["Filled","Clearance"], [
      ["Awaiting","GeneralExpiry","Only the request expiration passed","Awaiting","Preserve the shelf hold."],
      ["Awaiting","Invalid","Unrelated loan or premature closure","Awaiting","Reject stale evidence."],
      ["Awaiting","Loan","Matching checkout and Closed - Filled","Filled","Report collection."],
      ["Awaiting","Cancelled","Confirmed cancellation while shelved","Clearance","Request a queue check."],
      ["Awaiting","PickupExpired","Confirmed pickup expiry after the shelf deadline","Clearance","Request a queue check."],
    ], [
      ["Collected later","GeneralExpiry Invalid Loan","Filled","Honour the valid pickup window."],
      ["Cancelled","Cancelled","Clearance","Inspect the current queue first."],
      ["Not collected","PickupExpired","Clearance","Do not mark the item available."],
    ]),
    reference: ref("PickupClosure","Tests delayed status processing, mismatched loans and a strict past-deadline guard. False signals review for clearance."),
  },
  {
    id: "library.shelf-check", industry, title: "Protect the next patron’s hold", pattern: "Clearance report eligibility",
    summary: "Check the current queue head before acting on an older cancelled or expired request for the same copy.",
    keywords: "FOLIO hold shelf clearance report queue top request cancellation pickup expired",
    source: folio("requests","Exporting a hold shelf clearance report · three inclusion conditions",
      "The item must be awaiting pickup and the old request cancelled or pickup-expired. An empty queue qualifies, but a new top request already awaiting pickup excludes the copy.",
      "A local version covers the item, old request and current queue. Missing queue evidence requires a new read."),
    owner: "The circulation desk evaluates a fresh snapshot of all three records.",
    identity: "Use the copy barcode and original closed request. Bind the current queue head, item state and request revision to one snapshot version.",
    invariant: "Do not clear a successor’s existing pickup. Unknown queue state cannot be treated as an empty queue.",
    recovery: "Discard a stale clearance report. Read the live queue again and compare its version immediately before recording the next check-in.",
    ...chart("Checking", ["Eligible","Protected","Review"], [
      ["Checking","Eligible","Valid closed hold and no awaiting-pickup successor","Eligible","Return the snapshot version."],
      ["Checking","Successor","Current top request already awaiting pickup","Protected","Leave the new hold intact."],
      ["Checking","Invalid","Missing snapshot or invalid item or closure","Review","Request fresh evidence."],
    ], [
      ["Empty queue","Eligible","Eligible","Allow a version check before scanning."],
      ["Copy reassigned","Successor","Protected","Do not clear again."],
      ["Stale export","Invalid","Review","No scan authority."],
    ]),
    reference: ref("ShelfCheck","Tests empty, waiting, awaiting-pickup and unknown queue states. The joint version is an adapter responsibility."),
  },
  {
    id: "library.rescan-result", industry, title: "Record the disposition after a shelf scan", pattern: "Independent inventory receipt",
    summary: "Record whether a checked-in copy became available, entered transit or went to a new hold.",
    keywords: "library FOLIO check in available transit awaiting pickup physical item inventory",
    source: folio("check-in","Checking in an item, Checking in an item on route to another service point and Checking in an item with a request (hold shelf fulfillment)",
      "A check-in can make an unrequested copy available at its effective location, route the item elsewhere or trigger pickup for a request.",
      "Only these three observed outcomes qualify in this local profile. Other item states require staff review."),
    owner: "The platform’s check-in record supplies the copy disposition. The old request owner records completion separately.",
    identity: "Correlate one authorised rescan, barcode and service point. Verify a successor request is distinct from the closed request before accepting a new hold.",
    invariant: "A closed request alone cannot prove that stock became available. Record only a verified disposition of this copy.",
    recovery: "Inspect the original scan record after missing feedback. Preserve destination or successor evidence without repeating the check-in.",
    ...chart("Awaiting", ["Available","Routed","Reserved"], [
      ["Awaiting","Invalid","Wrong copy or incomplete disposition","Awaiting","Reject the record."],
      ["Awaiting","Available","At effective location with no further request","Available","Record availability."],
      ["Awaiting","Transit","Platform supplies another service point","Routed","Record routing."],
      ["Awaiting","Hold","Verified new request now awaiting pickup","Reserved","Retain successor binding."],
    ], [
      ["Back to stock","Invalid Available","Available","Use only the verified scan."],
      ["Next branch","Transit","Routed","No claim of availability."],
      ["New local hold","Hold","Reserved","Protect the new request."],
    ]),
    reference: ref("RescanResult","Checks copy identity and three distinct scan outcomes using synthetic location and request identifiers."),
  },
];

export const libraryStack: Workflow[] = [
  {
    id: "library.hold-journey", industry, title: "Track a requested copy through pickup", pattern: "Custody and request closure",
    summary: "Follow one routed copy onto the shelf and use its actual request closure to distinguish collection from clearance work.",
    keywords: "library hold pickup transfer collected request loan routing",
    owner: "The pickup branch coordinates item receipts and authoritative request updates.",
    identity: "Bind copy, original request, requester, service point and expiry. A changed pickup point requires a new evaluation.",
    invariant: "A request cannot be reported collected before the hold evidence is established. Only uncollected closure requests clearance.",
    recovery: "Replay verified check-in and request receipts in order. Refer cancellations before arrival and any mismatched loan to staff.",
    composition: {
      level: "Workflow",
      components: [
        { id: "library.pickup-route", role: "Arrival observer", contract: "Supply the shelf deadline only after the destination check-in." },
        { id: "library.pickup-closure", role: "Request observer", contract: "Use the shelf deadline to validate closure. Emit collection or request clearance review." },
      ],
      storage: "Persist the destination receipt and shelf deadline with the closure watcher. Journal one outcome for the request.",
      failure: "Missing or conflicting evidence triggers a staff review without changing the physical item or loan.",
    },
    ...chart("Routing", ["Filled","Release","Review"], [
      ["Routing","Shelved","Verified arrival and deadline","Waiting","Observe closure at this deadline."],
      ["Routing","Exception","Unresolved route","Review","Investigate the copy."],
      ["Waiting","Collected","Confirmed requester checkout","Filled","Report collection."],
      ["Waiting","Uncollected","Confirmed shelf cancellation or expiry","Release","Ask for a clearance check."],
      ["Waiting","Exception","Conflicting closure","Review","Withhold the result."],
    ], [
      ["Checkout","Shelved Collected","Filled","No shelf clearance."],
      ["Expired","Shelved Uncollected","Release","Only request review of the shelf."],
      ["Routing dispute","Exception","Review","Do not start the deadline."],
      ["Loan mismatch","Shelved Exception","Review","Do not report collection."],
    ]),
    reference: ref("HoldJourney","Coordinates one copy, the verified shelf deadline and a boolean collection verdict."),
  },
  {
    id: "library.shelf-release", industry, title: "Recheck and clear an expired hold", pattern: "Queue-fenced check-in",
    summary: "Stop a stale clearance task if another hold took effect before the staff scan.",
    keywords: "library circulation hold queue shelf clearance after expiry rescan version",
    owner: "The circulation team owns one authorised clearance task and the physical scan.",
    identity: "Bind the item and original request to the latest queue version. Require the same version under exclusive control at check-in.",
    invariant: "Never request a scan for an already protected successor. Require one verified scan receipt before reporting clearance.",
    recovery: "On queue change, stop and rebuild the decision. Reconcile an uncertain check-in against the original receipt under the item lock before any further scan.",
    composition: {
      level: "Workflow",
      components: [
        { id: "library.shelf-check", role: "Queue reviewer", contract: "Provide Eligible with version, protect an active successor or refer inconsistent evidence." },
        { id: "library.rescan-result", role: "Scan receipt observer", contract: "Record the verified destination of this copy. Clearance of the old hold does not imply availability." },
      ],
      storage: "Persist the queue snapshot and operation key. Serialize check-in with queue changes and retain the final disposition alongside the completion signal.",
      failure: "If the deployment cannot enforce the required queue fence, require supervised review. Never infer success or retry a missing scan response.",
    },
    ...chart("Checking", ["Finished","Protected","Review"], [
      ["Checking","Eligible","Valid snapshot version","Ready","Wait for the authorised physical scan."],
      ["Checking","Protected","Successor already on the shelf","Protected","Leave the new hold untouched."],
      ["Ready","Scan","Current queue version matches","Scanning","Record one check-in intent."],
      ["Ready","Changed","Queue version differs","Review","Stop before scanning."],
      ["Scanning","Receipt","Verified disposition for this copy","Finished","Report the old hold cleared."],
      ...["Checking","Ready","Scanning"].map((from): Workflow["edges"][number] =>
        [from,"Exception","Uncertain or conflicting evidence","Review","Preserve the item journal."]),
    ], [
      ["Successful scan","Eligible Scan Receipt","Finished","One check-in."],
      ["Successor protected","Protected","Protected","No scan."],
      ["Changed queue","Eligible Changed","Review","Invalidate the old decision."],
      ["Unknown head","Exception","Review","No scan authority."],
      ["Missing item","Eligible Exception","Review","Keep the task unresolved."],
      ["Response lost","Eligible Scan Exception","Review","Reconcile before any repeat."],
    ]),
    reference: ref("ShelfRelease","Tests version comparison, wrong copy and duplicate scan rejection. The adapter supplies the exclusive fence."),
  },
  {
    id: "library.circulation-desk", industry, title: "Branch hold and circulation service", pattern: "Request and shelf reconciliation",
    summary: "Close one branch pickup case through collection, a verified clearance scan or preservation of another patron’s hold.",
    keywords: "library circulation FOLIO hold shelf checkout collection expired request next patron",
    owner: "The circulation desk owns the administrative case. The library platform owns loans, requests and current item state.",
    identity: "Pin tenant, source request, copy barcode and pickup branch. Correlate both workflows by immutable request generation, not by title.",
    invariant: "File one final outcome per request. A cancellation alone cannot release inventory. Never file collection and shelf clearance for the same case.",
    recovery: "Resume the pending workflow from its evidence journal. Reconcile uncertain scans separately. Preserve any later hold and retain only the minimum patron references for review.",
    composition: {
      level: "System",
      components: [
        { id: "library.hold-journey", role: "Pickup coordinator", contract: "Report Collected for the matching loan or Clear for a closed uncollected shelf request." },
        { id: "library.shelf-release", role: "Clearance coordinator", contract: "Recheck the current queue and report Cleared after a valid rescan or Preserve for an existing successor." },
      ],
      storage: "Keep one request journal with linked item receipts. Commit the clearance task or final filing exactly once under the request revision.",
      failure: "Route disputes and unresolved scans to staff. A cleared old case may leave the copy reserved or in transit. Do not manufacture an available status.",
    },
    ...chart("Holding", ["Collected","Released","Preserved","Review"], [
      ["Holding","Collected","Matching requester checkout","Collected","File the collection."],
      ["Holding","Clear","Closed uncollected shelf request","Clearing","Review the live queue."],
      ["Holding","Refer","Pickup dispute","Review","Refer without a scan."],
      ["Clearing","Cleared","Verified check-in disposition","Released","Close the old hold only."],
      ["Clearing","Preserve","Successor already waiting for pickup","Preserved","File without disturbing it."],
      ["Clearing","Refer","Unresolved clearance","Review","Refer the item record."],
    ], [
      ["Collected","Collected","Collected","No rescan."],
      ["Clearance completed","Clear Cleared","Released","Record the resulting destination separately."],
      ["Existing successor","Clear Preserve","Preserved","No repeat check-in."],
      ["Unknown loan","Refer","Review","No assumed checkout."],
      ["Uncertain rescan","Clear Refer","Review","Preserve the pending attempt."],
    ]),
    reference: ref("CirculationDesk","Integration drives both workflows and four machines through transfer, shelf expiry and a successor reservation. All scans and evidence are synthetic."),
  },
];
