import type { Edge, Scenario, Workflow } from "../types.ts";
import { example } from "../protocols.ts";
import { releases } from "../generated/lifecycleTables.ts";

const file = "apps/demo/tests/lifecycles/published_lifecycles_tests.blood";
const ref = (name:string,scope:string) => example(name,scope,file,file,name+" ");
const owners:Record<string,[string,string,string]> = {
  sylius:["Sylius","E-commerce","Named Symfony workflow actions only. Verify listeners, guards, payment evidence and installed bundle overrides separately."],
  plone:["Plone Foundation","Records management","The adapter supplies the effective permission grant for this object and actor. Check role inheritance, workflow bindings and the live access policy separately."],
  helix:["Apache Software Foundation","Distributed infrastructure","Direct builder transitions for one replica or task. Cluster routing, implicit error recovery and controller scheduling are separate. Never move a replica from an audit result."],
  ros:["Open Robotics","Robotics","Read-only ROS 2 RCL event history. The client verifies callback outcomes and source instance identity. No actuation or safety decision."],
};

// An open publication or promotion lifecycle can revisit every state. Its
// history ends at a pinned revision, without adding a fictional final state.
function witnesses(initial:string,edges:Edge[]) {
  const shortest = new Map<string,string[]>([[initial,[]]]);
  const scenarios:Scenario[] = [];
  for (const [phase,prefix] of shortest) for (const [from,action,,to,effect] of edges) {
    if (phase!==from) continue;
    const events = [...prefix,action];
    if (!shortest.has(to)) shortest.set(to,events);
    scenarios.push({name:from+" → "+action,events,end:to,expect:effect});
  }
  if (scenarios.length!==edges.length) throw new Error("Unreachable transition from "+initial);
  const terminals = [...shortest.keys()].filter(s=>!edges.some(e=>e[0]===s));
  return {initial,edges,terminals,scenarios};
}

export type LifecycleBinding = {repo:string; model:string; aliases:string[]; limits:Record<string,string>};
export const lifecycleBindings = new Map<string,LifecycleBinding>();
export const lifecycleMachines:Workflow[] = [];
export const lifecycleStack:Workflow[] = [];
const parts = new Map<string,Workflow>();
function lifecycle(id:string,model:string,symbol:string,title:string,object:string,summary:string,recovery:string,
  limits:Record<string,string>={},aliases:string[]=[]) {
  const repo=id.split(".")[0];
  const product=releases[repo], table=product.graphs[model];
  const [publisher,industry,boundary]=owners[repo];
  const edges:Edge[] = table.edges.map(([a,event,b,permission])=>[a,event,
    permission ? "Effective grant for "+permission+" on this revision" :
      limits[b] ? "Count including this replica fits "+limits[b]+" in the pinned partition view" : "Verified "+event+" event at the next revision",
    b,"Store the "+event+" observation and emit "+b+" once for this revision."]);
  edges.push([table.initial,"Gap","Revision skips a change",table.initial,"Reject without moving the cursor."]);
  edges.push([table.initial,"WrongCase","Foreign origin or object",table.initial,"Reject without emitting an observation."]);
  const row:Workflow={
    id,title,industry,summary,pattern:publisher+" · "+model,keywords:[product.repo,model,object,...table.states,...aliases].join(" "),
    lifecycle:{repo:product.repo,version:product.version,sha:product.sha,model,limits,
      aliases:aliases.map(alias=>"https://github.com/"+product.repo+"/blob/"+product.sha+"/"+product.graphs[alias].file),
      openEnded:table.states.every(state=>table.edges.some(e=>e[0]===state))},
    owner:"The source service owns "+object+". The importer owns only the ordered evidence and its audit cursor.",
    identity:"Bind the tenant, "+object+", source release, model and observation epoch to a positive case key. Sequence changes from one after the initial snapshot.",
    invariant:summary+" A repeated revision is a no-op only if its evidence agrees exactly. Distinct named events can share a target.",
    recovery:recovery+" Rebuild missing changes from the source. Do not retry a remote effect from this history.",
    source:{publisher,title:product.repo+" "+product.version,url:"https://github.com/"+product.repo+"/blob/"+product.sha+"/"+table.file,
      section:model+" · "+table.file.split("/").pop(),rule:"All "+table.edges.length+" directed actions in this definition, starting at "+table.initial+". Version and replay checks are local.",boundary},
    reference:ref(symbol,"Checks each reachable state against all declared actions and an unknown event in "+model+", plus wrong origins, replay and gaps. "+boundary),
    ...witnesses(table.initial,edges),
  };
  lifecycleBindings.set(id,{repo,model,aliases,limits});
  parts.set(id,row);
  lifecycleMachines.push(row);
}

lifecycle("sylius.order","sylius_order","ShopOrder","Order conversion and closure","one basket and resulting order",
  "Conversion creates an order. Only the new order can be cancelled or fulfilled.","Check fulfilment and cancellation evidence independently before closing the order.",{},["sylius_order_order"]);
lifecycle("sylius.checkout","sylius_order_checkout","ShopCheckout","Checkout option revision","one checkout edition",
  "An address change can reopen delivery selection. Skipped payment and selected payment have separate paths to completion.","Revalidate totals, delivery and payment choices after an address edit.");
lifecycle("sylius.payment","sylius_payment","ShopPayment","Core payment attempt","one core payment attempt",
  "Keep processing, authorisation, capture and refund separate. A failed authorised attempt must retain its original reference.","Check processor evidence and the original attempt before initiating any replacement.");
lifecycle("sylius.standalone-payment","sylius_payment_payment","ModulePayment","Standalone PaymentBundle attempt","one payment in the standalone component",
  "The standalone component can mark a void as unknown. Its action set differs from the core payment model.","Hold unknown attempts for independent reconciliation. Never infer non-execution from void.");
lifecycle("sylius.request","sylius_payment_request","ShopRequest","Payment request completion","a payment request bound to a single attempt",
  "A processing request can still be cancelled or fail. A completed request alone cannot establish settlement.","Match the gateway transaction and processor record to the original request.",{},["sylius_payment_request_payment"]);
lifecycle("sylius.balance","sylius_order_payment","ShopBalance","Order payment allocation history","one order currency and allocation set",
  "Preserve partial authorisations, payments and refunds, including repeated partial changes with new revisions.","Reconcile each applied amount and currency against processor receipts before reporting collection.");
lifecycle("sylius.shipping","sylius_order_shipping","ShopShipping","Split shipping progress","one order shipment group",
  "Only a ready group can enter a partial shipment. A partial shipment still requires final despatch.","Reconstruct the group from manifest lines and look up any missing shipment.");
lifecycle("sylius.parcel","sylius_shipment","ShopParcel","Individual consignment release","one fulfilment parcel",
  "A shipment must be ready before cancellation or despatch. Shipping alone supplies no proof of delivery.","Confirm carrier custody independently of the shipping flag.",{},["sylius_shipment_shipping"]);
lifecycle("sylius.promotion","sylius_catalog_promotion","ShopPromotion","Catalogue price campaign recalculation","one catalogue campaign revision",
  "Both activation and deactivation require processing. Recalculation can start again on an active campaign.","Keep the last published price snapshot until the exact recalculation is settled.");
lifecycle("sylius.review","sylius_product_review","ShopReview","Product review moderation","one submitted product review",
  "Acceptance and rejection close this moderation round. Neither can replace the other on replay.","Review corrected submissions as new evidence before reusing a prior decision.");

lifecycle("plone.folder","folder_workflow","PublicFolder","Public folder visibility","one public folder",
  "A published folder can be hidden or retracted to visible. A child needs a separate visibility check.","Recheck inherited access at the same revision as the child.");
lifecycle("plone.item","plone_workflow","PublicItem","Editorial submission and withdrawal","one editorial item",
  "Rejection and retraction use distinct permissions even when they return the item to the same state.","Retain the actor and permission evidence across a second review.");
lifecycle("plone.intranet-folder","intranet_folder_workflow","StaffFolder","Staff folder access history","one internal folder",
  "A hidden staff folder can be shown internally. This profile has no public release action.","Verify effective permissions again after a move or role change.");
lifecycle("plone.intranet","intranet_workflow","StaffItem","Internal and external release review","one staff publication",
  "Internal publication and external publication have distinct audiences. An internal approval cannot prove public visibility.","Reconcile the intended audience and the access decision after retraction.");
lifecycle("plone.publication","simple_publication_workflow","SimpleItem","Direct publication and reviewer return","one simple publication",
  "A reviewer can publish a private item directly. Rejection and retraction remain separate decisions.","Recheck the grant and revision before linking this item to a public listing.");

lifecycle("helix.role","LeaderStandby","ReplicaRole","Exclusive replica role history","one participant and partition",
  "A leader enters and leaves through standby. At most one participant can hold the leader role in the assignment.","Check the complete assignment and participant session before trusting a promotion.",
  {LEADER:"one leader",STANDBY:"the replica count"});
lifecycle("helix.online","OnlineOffline","ReplicaOnline","Replica online membership","one participant membership",
  "Verify online membership against the replica budget. Only an offline member may be dropped.","Refresh the participant view after a session change.",{ONLINE:"the replica count"});
lifecycle("helix.bootstrap","OnlineOfflineWithBootstrap","ReplicaBootstrap","Replica bootstrap and activation","one replica incarnation",
  "A new offline replica passes through bootstrap before going online. Bootstrap is not readiness evidence.","Read the new assignment after a failed bootstrap without assuming data transfer completed.",{ONLINE:"the replica count"});
lifecycle("helix.schema","StorageSchemata","SchemaMembership","Storage schema membership","one partition schema assignment",
  "Master membership in this model is bounded by all candidate nodes. It does not elect an exclusive leader.","Compare the eligible candidate set to the schema deployment before using it.",{MASTER:"the candidate count"});
lifecycle("helix.scheduled","ScheduledTask","ScheduledReceipt","Scheduled partition completion","a named scheduled task partition",
  "A completed assignment has a single owner and may return to offline before the next run.","Check the run generation and durable output before counting a completion.",{COMPLETED:"one completion"});
lifecycle("helix.task","Task","PartitionRun","Task partition execution and reset","one job partition with a fenced run generation",
  "Timeout, task error and abort are distinct. An observed reset to INIT does not resolve an uncertain external outcome.","Reconcile prior effects against the job ledger before any replay.");

lifecycle("ros.node","Node","ManagedNode","Managed node callback outcome","one managed node incarnation",
  "A callback failure and callback error take different paths. Finalisation may follow shutdown failure as well as success.","Check the last transition ID before interpreting finalisation. Never infer equipment safety.");
lifecycle("ros.goal","Goal","ActionGoal","Action cancellation race","one accepted action goal UUID",
  "An accepted cancellation can still race with success or abort. Require the terminal result for the original goal.","Read the action result cache and retain unknown results for operator review.");


// Rows either stop at a documented exception or name a comparison table for
// the second receipt. Only the actual child states may appear as input keys.
type Participant = [id:string,role:string,contract:string];
type Decision = [state:string,effect:string];
type Second = Record<string,Decision>;
type Branches = Record<string,Decision|[state:string,effect:string,second:Second]>;
function join(id:string,symbol:string,industry:string,title:string,subject:string,summary:string,
  left:Participant,right:Participant,branches:Branches,storage:string,failure:string) {
  const components=[left,right].map(([id,role,contract])=>({id,role,contract}));
  const children=components.map(c=>parts.get(c.id)!);
  const level=children[0].composition ? "System":"Workflow";
  const edges:Edge[]=[];
  function add(i:number,from:string,event:string,to:string,action:string) {
    const part=children[i];
    if ((level==="System") !== Boolean(part.composition) ||
        !part.scenarios.some(s=>s.end===event && !["Gap","WrongCase"].includes(s.events[0])) ||
        (level==="System" && !part.terminals.includes(event))) throw new Error(id+" cannot consume "+event+" from "+part.id);
    edges.push([from,event,components[i].role+" at the bound case and version",to,action]);
  }
  for (const [event,[state,effect,continuation]] of Object.entries(branches)) {
    add(0,"Inspect",event,state,effect);
    for (const [observation,[target,action]] of Object.entries(continuation??{})) add(1,state,observation,target,action);
  }
  const row:Workflow={
    id,title,industry,pattern:title,summary,keywords:subject+" "+children.map(r=>r.title).join(" "),
    owner:"The "+industry.toLowerCase()+" audit service owns this case for "+subject+". Each source remains authoritative for its own evidence.",
    identity:"Assign one immutable positive key to "+subject+", the tenant, both source identities, epochs and exact revisions. Change the key on any correction.",
    invariant:summary+" Accept only one distinct report from each participant. Incomplete evidence cannot establish a successful comparison.",
    recovery:failure+" Buffer premature inputs durably. Refer unsupported statuses and conflicting receipts to the source owners. Resume only at the original pinned versions.",
    composition:{level,components,storage:storage+" Commit state, revision and outbox notices together.",failure},
    reference:ref(symbol,"Read-only policy over two fixed observations. Each trace runs its actual children. The adapter checks identities, history, permissions and units before allowing a receipt into this case."),
    ...witnesses("Inspect",edges),
  };
  if (parts.has(id)) throw new Error("Duplicate composition "+id);
  parts.set(id,row);
  lifecycleStack.push(row);
}

const shop="E-commerce", publishing="Records management", cluster="Distributed infrastructure", robotics="Robotics";
join("sylius.purchase","PurchaseRecord",shop,"Checkout conversion evidence","one checked-out basket",
  "Record conversion only after checkout completion and an attributable order.",
  ["sylius.checkout","Checkout","Revalidate price, taxes and current address for the sealed basket."],
  ["sylius.order","Order service","Confirm the exact checkout ID and original order creation."],{
    addressed:["Repriced","Refresh the delivery and payment selections."],
    payment_selected:["AwaitCheckout","Keep the selected payment outside converted sales."],
    completed:["InspectOrder","Read the linked order.",{
      new:["Converted","Retain the new order identity."], fulfilled:["Fulfilled","Retain the completed order."],cancelled:["Voided","Investigate outstanding payment holds."],
    }],
  },"Bind checkout and order totals to the same price edition.","Do not recreate an order when its creation receipt is missing.");

join("sylius.payment-proof","PaymentProof",shop,"Gateway request to payment match","one core gateway attempt",
  "Keep a completed payment request separate from a completed processor transaction.",
  ["sylius.request","Gateway","Authenticate the request, merchant and gateway response."],
  ["sylius.payment","Payment desk","Verify the corresponding transaction ID, amount and currency."],{
    processing:["WaitingGateway","Check for the original response."],cancelled:["RequestStopped","Look up any late transaction."],failed:["RequestFailed","Keep the error receipt."],
    completed:["InspectTransaction","Read the original payment.",{
      authorized:["Held","Report an authorisation only."],completed:["Captured","File the capture evidence."],refunded:["Reversed","File the reversed payment."],
      failed:["Mismatch","Check the failed payment against the request."],processing:["Unresolved","Wait for an authoritative payment record."],
    }],
  },"Store processor references alongside the request key.","Resolve a disagreement with a processor lookup before accepting another attempt.");

join("sylius.checkout-register","CheckoutRegister",shop,"Prepaid checkout register","one newly converted order paid in full",
  "Classify a new prepaid sale from checkout conversion and independently matched capture evidence.",
  ["sylius.purchase","Order desk","Bind the checkout edition to one new order and full payable balance."],
  ["sylius.payment-proof","Payments","Match one core attempt to the complete order total."],{
    Voided:["CancellationReview","Check outstanding holds and any captured value."],AwaitCheckout:["Pending","Keep the order outside the register."],
    Converted:["CheckFunds","Inspect the payment proof.",{
      Captured:["Prepaid","File a prepaid order."],Held:["AwaitCapture","Keep the order uncollected."],Reversed:["ReversalReview","Check the reversal against the live order."],
      Mismatch:["Disputed","Freeze this register row."],WaitingGateway:["RequestOpen","Wait for the original processor receipt."],
    }],
  },"Store the conversion and processor evidence under one checkout generation.","Use the original processor key for investigation. Never initiate another charge from the register.");

join("sylius.parcel-check","ParcelCheck",shop,"Split consignment audit","one selected parcel within a shipment group",
  "Distinguish one shipped parcel from a fully despatched group.",
  ["sylius.shipping","Order shipping","Identify the shipment group and current allocation count."],
  ["sylius.parcel","Warehouse","Match the selected parcel and group membership to the manifest."],{
    cancelled:["ShipmentCancelled","Check for movement after cancellation."],
    partially_shipped:["CheckPartial","Locate the selected parcel.",{
      shipped:["PartSent","Retain the parcel without closing the group."],ready:["PartWaiting","Retain the outstanding parcel."],cancelled:["Replan","Check the replacement allocation."],
    }],
    shipped:["CheckFull","Check the final parcel against the manifest.",{
      shipped:["GroupMatched","Record concordant despatch evidence."],ready:["ParcelMissing","Investigate the premature group closure."],cancelled:["ManifestConflict","Dispute the cancelled parcel link."],
    }],
  },"Persist the selected tracking number and the sealed group manifest.","Obtain the full manifest before asserting closure. A shipped status cannot establish delivery.");

join("sylius.allocation","ShopAllocation",shop,"Order and tender allocation check","one identified contribution to a paid order",
  "Compare the aggregate payment state to one tender without double counting partial or refunded contributions.",
  ["sylius.balance","Allocation ledger","Recompute the order balance from all allocations before delivery."],
  ["sylius.payment","Tender owner","Match the specific transaction, refunded amount and currency to this allocation."],{
    partially_paid:["BalanceOpen","Preserve the outstanding amount."],authorized:["AuthorizationOnly","Retain the hold."],
    paid:["CheckTender","Verify the selected captured contribution.",{
      completed:["Agrees","Record the reconciled allocation."],failed:["FailedTender","Investigate the contribution."],refunded:["Recompute","Rebuild the payment balance."],
    }],
    partially_refunded:["CheckCredit","Inspect the selected credited tender.",{
      refunded:["PartialCredit","Track the credited contribution separately."],completed:["CreditMissing","Obtain the processor credit evidence."],
    }],
  },"Pin the full allocation manifest alongside the chosen tender.","Do not infer the order balance from a single successful tender.");

join("sylius.dispatch-ledger","DispatchLedger",shop,"Paid order despatch exceptions","one paid shipment group",
  "Combine a parcel discrepancy with the order allocation without assuming either proves delivery.",
  ["sylius.parcel-check","Dispatch desk","Match the manifest, shipment group and selected tracking number."],
  ["sylius.allocation","Accounts","Supply the order settlement cut and a matched contribution."],{
    ParcelMissing:["WarehouseReview","Stop the closeout pending a corrected manifest."],ManifestConflict:["CarrierReview","Ask the carrier to confirm custody."],
    PartSent:["Outstanding","Preserve other unshipped parcels."],
    GroupMatched:["CompareBalance","Check the order allocation.",{
      Agrees:["Matched","File a paid despatch."],Recompute:["CreditReview","Resolve the reversed contribution."],BalanceOpen:["Underpaid","Escalate the balance discrepancy."],
      PartialCredit:["Adjusted","Record the supported credit against the despatch."],
    }],
  },"Save one audit row per order and manifest cut.","A correction to either side supersedes the entire row. Do not issue a reshipment automatically.");

join("sylius.legacy-attempt","ModuleAttempt",shop,"Standalone request reconciliation","one standalone PaymentBundle request",
  "An ambiguous void requires processor reconciliation even after a terminal request response.",
  ["sylius.request","Request journal","Check the standalone request model and merchant scope."],
  ["sylius.standalone-payment","Standalone gateway","Supply the standalone payment history without importing core-only actions."],{
    cancelled:["CheckVoid","Verify the processor disposition.",{
      unknown:["VoidUnknown","Seek authoritative evidence of the void."],cancelled:["Stopped","Retain the confirmed cancellation."],completed:["CaptureWithCancellation","Record conflicting capture and cancellation evidence. Resolve their order from authoritative timestamps."],
    }],
    completed:["CheckCompletion","Check what the payment actually recorded.",{
      unknown:["OutcomeUnknown","Block replacement attempts pending reconciliation."],completed:["SettledAttempt","Record the captured attempt."],authorized:["OpenHold","Preserve the authorisation."],
    }],
  },"Bind the request to the exact standalone graph version.","Retain unknown outcomes for a processor investigation. Never translate an unknown void to a failed capture.");

join("sylius.credit-check","CreditCheck",shop,"Refund attribution review","one credit on a cancelled order",
  "Check cancellation against the aggregate credit status before treating a sale as reversed.",
  ["sylius.order","Order owner","Confirm the cancelled order and whether any value had been captured."],
  ["sylius.balance","Allocation ledger","Verify the total captured and credited for this order."],{
    fulfilled:["AfterFulfilment","Use the return process for a fulfilled order."],
    cancelled:["CheckValue","Read the credit totals.",{
      refunded:["Credited","Record full credit evidence."],partially_refunded:["Residual","Escalate the uncredited balance."],
      cancelled:["NoCapture","Retain evidence of cancellation before collection."],paid:["NeedsCredit","Investigate a paid cancellation."],
    }],
  },"Keep original and credited amounts with both document revisions.","Recompute the residual from all payments before considering any financial instruction.");

join("sylius.migration-audit","GatewayMigration",shop,"Payment adapter migration audit","one migrated cancelled order",
  "Compare a historical standalone payment with its imported order and allocation without treating an unknown void as a reversal.",
  ["sylius.legacy-attempt","Source gateway","Match the exported transaction and freeze the standalone generation."],
  ["sylius.credit-check","Target ledger","Verify the immutable source-to-target key map and total migrated value."],{
    VoidUnknown:["BlockedVoid","Hold migration reconciliation."],OutcomeUnknown:["BlockedOutcome","Query the original processor."],
    CaptureWithCancellation:["InspectCredit","Reconcile captured value against the cancellation without assuming chronology.",{
      Credited:["Reconciled","File the matched capture and credit."],Residual:["ShortCredit","Report the remaining balance."],NeedsCredit:["Exposed","Flag outstanding captured value."],
    }],
    Stopped:["InspectCancellation","Look for value introduced by the import.",{
      NoCapture:["Aligned","Retain the matched cancellation."],NeedsCredit:["UnexpectedValue","Investigate the imported payment."],
    }],
  },"Record the migration generation and both ledger references.","Quarantine conflicting imports without creating processor requests.");

join("sylius.campaign-copy","CampaignCopy",shop,"Campaign review qualification","one product in a price campaign",
  "Associate a moderated review with the exact active catalogue promotion without treating it as a pricing approval.",
  ["sylius.promotion","Pricing","Confirm the eligible product, channel, time window and computed price snapshot."],
  ["sylius.review","Moderation","Verify product identity, publication rights and the moderation edition."],{
    inactive:["NoOffer","Drop the expired offer from this edition."],processing:["PriceOpen","Keep the prior edition."],
    active:["CheckReview","Check the referenced product review.",{
      accepted:["ApprovedCopy","Record the eligible review and offer."],rejected:["RemoveCopy","Withhold rejected material."],
    }],
  },"Keep the offer revision with the attributed review.","Withdraw the placement on an expired campaign or superseded review.");

join("plone.public-placement","PublicPlacement",publishing,"Editorial folder placement","one item and its public parent",
  "Compare item publication with its parent folder before adding either to a public index.",
  ["plone.item","Editorial","Verify the live item version and the authorised workflow history."],
  ["plone.folder","Site owner","Verify the containment link and independently evaluate access on the parent."],{
    private:["Hidden","Remove private content from candidate results."],pending:["NeedsReview","Wait for publication."],visible:["DraftVisible","Retain the preview only."],
    published:["CheckParent","Check the containing folder.",{
      published:["Listed","Record matching publication."],private:["ParentHidden","Exclude this path from the index."],visible:["ParentReview","Check the actual inherited permissions."],
    }],
  },"Pin the traversal path, both revisions and effective audience.","Rebuild the path after a move. A published child alone cannot grant traversal.");

join("plone.staff-placement","StaffPlacement",publishing,"Staff audience verification","one intranet document and its staff container",
  "Distinguish internal publication from an external release inside a restricted container.",
  ["plone.intranet","Policy author","Confirm the controlled item identity, audience and reviewed edition."],
  ["plone.intranet-folder","Intranet owner","Verify the parent and actual staff permission checks at this revision."],{
    pending:["PendingReview","Keep the candidate out of distribution."],private:["Withdrawn","Remove the item from this distribution."],
    internally_published:["CheckStaffPath","Inspect staff folder access.",{
      internal:["StaffOnly","Record the internal placement."],private:["AccessHeld","Request a folder review."],
    }],
    external:["CheckException","Confirm the external publication location.",{
      internal:["MixedAudience","Require review of the differing audiences."],private:["Conflict","Flag the private container."],
    }],
  },"Store the audience decision with the access policy version and container path.","Invalidate derived search entries after a reparenting or permission change.");

join("plone.public-copy","PublicCopy",publishing,"Cleared extract comparison","one restricted document and its redacted public extract",
  "Keep a public extract linked to the exact internal document edition that authorised external release.",
  ["plone.intranet","Records officer","Verify the publication mandate on the approved source edition."],
  ["plone.publication","Public editor","Confirm the derivative hash, redaction sign-off and publication history."],{
    internally_published:["NoClearance","Exclude internal-only material."],private:["ClearanceRemoved","Review any earlier external links."],
    external:["CheckDerivative","Read the signed-off public extract.",{
      pending:["ExtractPending","Hold the link for editorial review."],private:["ExtractHidden","Keep the link private."],published:["CurrentCopy","Record the matching extract."],
    }],
  },"Retain source edition, derivative checksum and redaction sign-off with the record.","Invalidate the link on a source change and request renewed approval.");

join("plone.release-register","EditorialRegister",publishing,"Public records release register","one external records release",
  "Require both a cleared public extract and a separately published directory entry before listing a release.",
  ["plone.public-copy","Records desk","Supply the derivative for this release and its exact public URL."],
  ["plone.public-placement","Directory owner","Match the directory link and folder to the approved extract."],{
    NoClearance:["Restricted","Keep distribution internal."],ClearanceRemoved:["RetractionReview","Request delisting of previous entries."],
    ExtractPending:["EditorialHold","Wait for the reviewed extract."],
    CurrentCopy:["CheckDirectory","Inspect the public directory entry.",{
      Listed:["Filed","File the release and public directory evidence."],ParentHidden:["PathBlocked","Check the hidden parent."],NeedsReview:["AwaitListing","Request a directory review."],Hidden:["Delisted","Retain the release without a public path."],
    }],
  },"Journal the release ID, redacted content hash and index revision in a single cut.","Revoke the listing on a changed release mandate and retain its audit history.");

join("plone.restricted-index","IndexSegregation",publishing,"Confidential index separation","a restricted staff document and a legacy public listing",
  "Verify that a staff-only item has a withdrawn public directory entry. Treat a hidden parent as insufficient proof of withdrawal.",
  ["plone.staff-placement","Internal owner","Confirm the staff-only audience and check the current object ACL."],
  ["plone.public-placement","Public index","Check the historical alias for the same document and its last publication."],{
    MixedAudience:["ClassificationReview","Obtain a current audience decision."],AccessHeld:["AccessException","Review the staff folder."],
    StaffOnly:["CheckAlias","Look for an obsolete public alias.",{
      Hidden:["AliasWithdrawn","Record the alias withdrawal for this revision."],Listed:["ExposureReview","Escalate the public alias immediately."],
      ParentHidden:["ResidualLink","Verify the item directly before reporting withdrawal."],DraftVisible:["PreviewReview","Review preview access separately."],
    }],
  },"Persist both index revisions with the audience mandate.","Check caches, direct object access and other aliases separately. A single withdrawal cannot prove global removal.");

join("sylius.offer-page","OfferPublication",shop,"Product campaign page register","one product offer and editorial page",
  "A published product page qualifies for the campaign register only when its reviewed copy and current price agree.",
  ["sylius.campaign-copy","Merchandising","Verify the channel, product, review revision and effective price interval."],
  ["plone.public-placement","Web editorial","Verify the matching product page and folder revision and compare the rendered offer hash."],{
    NoOffer:["Expired","Keep expired offers off the active register."],PriceOpen:["Recalculating","Wait for a complete price revision."],RemoveCopy:["ModerationHold","Suppress the rejected quotation."],
    ApprovedCopy:["CheckPage","Check the public landing page.",{
      Listed:["PageMatched","Record the offer and verified publication."],ParentHidden:["BrokenPath","Report an inaccessible campaign link."],NeedsReview:["AwaitReview","Keep the staged offer private."],Hidden:["PageWithdrawn","Remove the unpublished offer from the candidate list."],
    }],
  },"Pin product, channel and campaign dates to the rendered page digest.","Invalidate the page comparison before switching to a different price snapshot.");

join("helix.replica-view","ReplicaView",cluster,"Read replica placement","a routed shard with a separately bootstrapped replica",
  "Report a candidate read replica only when the control resource has a leader and the replica completed bootstrap.",
  ["helix.role","Control resource","Check the elected role, participant session and controller epoch."],
  ["helix.bootstrap","Read resource","Match the bootstrapped replica to the same shard and resource generation."],{
    STANDBY:["WaitingLeader","Read the leader view again."],DROPPED:["Detached","Retain the partition withdrawal."],
    LEADER:["CheckReplica","Inspect the replica assignment.",{
      ONLINE:["ReplicaReady","Record the online replica."],BOOTSTRAP:["CatchingUp","Keep the replica out of the ready set."],OFFLINE:["ReplicaOffline","Request a new membership observation."],DROPPED:["ReplicaGone","Review the replacement assignment."],
    }],
  },"Save both resource names and independent assignment versions with the partition generation.","Do not promote from this report. A leadership change invalidates the whole comparison.");

join("helix.schema-view","SchemaView",cluster,"Schema and serving membership","one schema participant and a co-located serving resource",
  "Verify membership in the schema placement and the separately replicated serving resource.",
  ["helix.schema","Schema owner","Bind the eligible candidate set and intended schema version to the participant."],
  ["helix.online","Serving resource","Check the same host incarnation and verify the applied schema checksum independently."],{
    OFFLINE:["SchemaOffline","Hold the schema comparison."],DROPPED:["SchemaRemoved","Retain the missing schema assignment."],
    MASTER:["CheckService","Check serving membership.",{
      ONLINE:["Serving","File the matched serving evidence."],OFFLINE:["ServiceOffline","Record a participant awaiting service."],DROPPED:["ServiceRemoved","Clear the obsolete serving association."],
    }],
  },"Store candidate and replica counts separately with the schema digest.","A membership flag cannot prove data compatibility. Require a separate schema readback.");

join("helix.task-receipt","TaskReceipt",cluster,"Scheduled work receipt","a scheduler partition and the task instance launched from its run",
  "Keep scheduler completion distinct from the worker result. Timeout and abort cannot establish completion.",
  ["helix.scheduled","Scheduler","Verify the single run owner and associated task identity."],
  ["helix.task","Task journal","Report the same run epoch and separately verify its output reference."],{
    OFFLINE:["SchedulerOffline","Keep the previous run history after the reset to offline."],DROPPED:["ScheduleGone","Retain the deleted schedule history."],
    COMPLETED:["CheckTask","Read the actual task report.",{
      COMPLETED:["ResultRecorded","File the completed run."],RUNNING:["StillRunning","Keep the case open."],TIMED_OUT:["OutcomeUnclear","Investigate before another attempt."],
      TASK_ERROR:["WorkerError","Retain the failed attempt."],TASK_ABORTED:["Aborted","Inspect abort and cleanup evidence."],STOPPED:["Paused","Wait for a new run decision."],
    }],
  },"Keep schedule generation and output reference separate from task assignment state.","Never reissue timed-out work until its external outcome has been reconciled.");

join("helix.host-retirement","HostRetirement",cluster,"Partition retirement evidence","a serving membership and its bootstrapped mirror",
  "Require removal of both resources before recording retirement. An offline replica still has an assignment.",
  ["helix.online","Serving participant","Verify the vacated resource partition and host session."],
  ["helix.bootstrap","Mirror controller","Match the mirror identity and the same retirement generation."],{
    ONLINE:["StillServing","Keep retirement pending."],OFFLINE:["RemovalPending","Wait for the dropped state."],
    DROPPED:["CheckMirror","Inspect the second assignment.",{
      DROPPED:["AssignmentsGone","File both removals."],ONLINE:["ActiveMirror","Investigate the surviving assignment."],BOOTSTRAP:["RelocationOpen","Verify whether a new copy is starting."],OFFLINE:["MirrorPending","Await definitive removal."],
    }],
  },"Record both assignment tombstones with their controller epoch.","Do not equate assignment removal with erasure or data durability.");

join("helix.read-inventory","ReadInventory",cluster,"Distributed read inventory","one read endpoint in a sharded cluster",
  "File an eligible endpoint only with both placement and schema evidence for the same generation.",
  ["helix.replica-view","Topology owner","Link the endpoint to the elected control resource and ready replica."],
  ["helix.schema-view","Schema owner","Supply the host identity and expected schema generation."],{
    WaitingLeader:["TopologyPending","Recheck leadership."],CatchingUp:["Warmup","Preserve the previous inventory."],ReplicaGone:["Removed","Retain the withdrawal."],
    ReplicaReady:["CheckSchema","Compare the serving schema evidence.",{
      Serving:["Eligible","File a candidate for a separate health check."],ServiceOffline:["Offline","Exclude the offline host."],SchemaRemoved:["Unbound","Require a replacement schema assignment."],
    }],
  },"Publish a versioned inventory snapshot under the controller revision.","Discard mixed controller epochs and rebuild the complete endpoint record.");

join("helix.rebuild-journal","RebuildJournal",cluster,"Shard rebuild verification","one scheduled rebuild and successor replica",
  "Require a completed rebuild task and a bootstrapped successor. A ready replica alone cannot resolve a timed-out task.",
  ["helix.task-receipt","Rebuild owner","Verify the output checksum and original rebuild run."],
  ["helix.replica-view","Topology owner","Bind the successor to the rebuilt shard and intended replica generation."],{
    OutcomeUnclear:["ReconcileRun","Read the durable rebuild result."],Aborted:["Cleanup","Inspect partial output."],WorkerError:["FailureReview","Retain the failed work record."],
    ResultRecorded:["CheckSuccessor","Compare the new replica.",{
      ReplicaReady:["VerifiedView","Record the matched successor."],CatchingUp:["BootstrapOpen","Wait for the assignment to finish."],ReplicaOffline:["SuccessorOffline","Review replica placement."],WaitingLeader:["ElectionOpen","Revalidate the owner."],
    }],
  },"Store the rebuild generation and successor identity alongside the verified result digest.","Recover an uncertain rebuild from its journal without creating another task.");

join("helix.retirement-file","RetirementFile",cluster,"Decommission evidence register","one retired partition host and its archived export",
  "Distinguish removed assignments from a completed archive export. Report missing evidence without authorising destruction.",
  ["helix.host-retirement","Inventory owner","Verify both resource tombstones for the retired host."],
  ["helix.task-receipt","Archive owner","Bind the export run and independent object checksum to the same retirement."],{
    StillServing:["Blocked","Retain the active allocation."],ActiveMirror:["MirrorBlocked","Trace the active mirror."],RemovalPending:["IncompleteRemoval","Await final membership evidence."],
    AssignmentsGone:["CheckArchive","Inspect the preserved export.",{
      ResultRecorded:["EvidenceFiled","File export and assignment evidence."],OutcomeUnclear:["ExportUncertain","Reconcile the archive operation."],WorkerError:["ExportFailed","Preserve the source for recovery."],StillRunning:["ExportOpen","Wait for the export to finish."],
    }],
  },"Bind export version and both membership tombstones in the same evidence record.","Obtain separate retention and restoration approval before any disposal action.");

join("ros.goal-review","LabGoalReview",robotics,"Simulation cancellation report","a simulation goal with an accepted cancellation and a matching node snapshot",
  "Keep a success or abort after cancellation separate from confirmed cancellation. Node termination cannot stand in for a goal result.",
  ["ros.goal","Action journal","Check UUID and prove the history passed through CANCELING in this simulation run."],
  ["ros.node","Simulator log","Verify the same simulator incarnation and exact observation window."],{
    CANCELING:["AwaitResult","Keep the cancellation pending."],SUCCEEDED:["CompletionWon","Retain the result despite the request."],ABORTED:["AbortWon","Record an abort rather than reporting cancellation."],
    CANCELED:["CheckNode","Compare the lifecycle snapshot.",{
      active:["CancelledLive","File cancellation while the node remained active."],inactive:["CancelledIdle","Retain the inactive node observation."],
      finalized:["CancelledClosed","Archive both final receipts."],errorprocessing:["InspectError","Check the error callback history."],
    }],
  },"Pin the goal and node session to a single cancellation window.","Look up missing results by the original UUID. Never resend an action to learn its outcome.");

join("ros.run-result","LabRunResult",robotics,"Simulation result handover","one scheduled simulation and the action result selected for export",
  "Require a terminal simulation result and a completed export task before accepting a result file.",
  ["ros.goal","Simulator","Bind the accepted goal UUID to the simulation manifest."],
  ["helix.task","Export worker","Verify the job partition, export attempt and immutable file checksum."],{
    ABORTED:["AbortedRun","Retain the diagnostic output."],CANCELED:["CancelledRun","Separate cancelled output from completed simulations."],
    SUCCEEDED:["CheckExport","Compare the export run.",{
      COMPLETED:["Exported","File the verified result digest."],TIMED_OUT:["ExportUnknown","Reconcile the original storage write."],
      TASK_ERROR:["ExportError","Retain the error for repair."],RUNNING:["Exporting","Wait for the original export."],
    }],
  },"Save the accepted UUID, partition epoch and result file digest together.","Check the export destination by original object key before any repeat write.");

join("ros.session-report","LabSession",robotics,"Simulator session attendance","one managed simulation node on an assigned worker",
  "Compare the node state with worker membership without inferring shutdown success from finalisation.",
  ["ros.node","Lifecycle observer","Record the exact node identity and observed terminal callback path."],
  ["helix.online","Worker inventory","Locate the same process incarnation on the assigned simulation host."],{
    errorprocessing:["LifecycleError","Review the failing transition."],shuttingdown:["Stopping","Retain the incomplete shutdown."],
    finalized:["CheckHost","Read the worker record after finalisation.",{
      ONLINE:["WorkerRetained","Record the surviving worker."],OFFLINE:["WorkerOffline","Record the offline worker."],DROPPED:["SessionRemoved","File the removed assignment."],
    }],
    active:["CheckActiveHost","Verify current participant membership.",{
      ONLINE:["SessionLive","Report a live session."],DROPPED:["Orphan","Investigate the missing assignment."],
    }],
  },"Retain instance, worker and session generation alongside callback evidence.","Reconcile the lifecycle and host histories after a participant restart.");

join("ros.cancel-register","LabCancellation",robotics,"Simulation cancellation register","a cancelled simulation and scheduled cleanup job",
  "Compare confirmed cancellation with a separately scheduled cleanup result. A cancellation request cannot prove cleanup.",
  ["ros.goal-review","Simulation owner","Verify the accepted cancellation and resulting goal state."],
  ["helix.task-receipt","Cleanup journal","Link the exact run and cleanup output to the original simulation."],{
    CompletionWon:["KeepResult","Preserve completed results for the simulation owner."],AbortWon:["AbortReview","Inspect the failure before closing the case."],
    AwaitResult:["Unresolved","Await the action result."],
    CancelledClosed:["CheckCleanup","Compare cleanup evidence.",{
      ResultRecorded:["CleanupFiled","File the closed simulation and cleanup evidence."],StillRunning:["CleanupOpen","Retain the pending case."],OutcomeUnclear:["CleanupUncertain","Query the original cleanup run."],
    }],
  },"Keep the action result, session close and cleanup job generation in one case.","Do not repeat cleanup when a result is missing. Verify the external outcome separately.");

join("ros.result-library","LabResultLibrary",robotics,"Simulation result library","one archived simulation result and its host session",
  "File a result only with a verified export and the corresponding finalised simulation session.",
  ["ros.run-result","Archive owner","Match the result file and goal UUID to the library edition."],
  ["ros.session-report","Session owner","Verify the node incarnation against the same simulation manifest."],{
    ExportUnknown:["StorageReview","Hold the library entry pending independent readback."],CancelledRun:["ExcludeCancelled","Retain the cancellation record."],AbortedRun:["Diagnostics","Send the failure report to the simulation owner."],
    Exported:["CheckSession","Read the final session report.",{
      SessionRemoved:["Filed","Retain the export with its retired session."],WorkerRetained:["HostReused","Record the retained worker separately."],WorkerOffline:["HostOffline","Retain the finalised session and offline evidence."],
      LifecycleError:["SessionDisputed","Escalate the error path."],SessionLive:["SessionOpen","Wait for the correct session close."],
    }],
  },"Index the result by session, immutable goal and file checksum.","Invalidate the entry when the session attribution is corrected. This register cannot certify a physical system.");

export const lifecycleIndex = {
  scope: "Published action tables at the pinned revisions. The ordering, evidence checks and parent coordination policies are local examples. Read each record's source boundary before using a model.",
  edgeFields: ["from","action","to","permission"],
  releases,
  mappings: Object.fromEntries(lifecycleBindings),
  companions: [
    {repo:"plone",model:"one_state_workflow",reason:"Static profile. No permitted moves."},
    {repo:"helix",model:"MasterSlave",reason:"Same transition structure as LeaderStandby under a role rename."},
  ],
  test: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test "+file,
};
