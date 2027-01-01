import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Logistics";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/visibility_stack_tests.blood";
  return example(symbol, "Pure read-only EPCIS projection with synthetic handles. " + scope, file, file, symbol);
}
function gs1(page:number, section:string, rule:string, boundary:string): Authority {
  return { publisher:"GS1", title:"EPCIS Standard 2.0.1", section, rule, boundary,
    url:"https://ref.gs1.org/standards/epcis/2.0.1/#page=" + page };
}

export const visibilityMachines: Workflow[] = [
  {
    id:"logistics.pallet-history", industry, title:"Reconstruct a case’s pallet membership",
    pattern:"Scoped disaggregation", keywords:"GS1 EPCIS AggregationEvent ADD DELETE OBSERVE pallet SSCC childEPCs traceability",
    summary:"Track one serialised case through packing and disassembly. Keep its parent when a partial observation omits the case.",
    owner:"A repository reader owns the ordered aggregation history for one case. The publisher owns the event assertions.",
    identity:"Pin the case EPC, event cut and parent identifiers. Include whole-pallet removals even when the case is absent from the event payload.",
    invariant:"Attach only on an explicit ADD in this profile. A partial observation does not remove membership. A whole-parent DELETE clears only a matching parent.",
    recovery:"Resolve contradictory parents or unmatched explicit removals before continuing. Rebuild from a verified baseline if prior history is missing. Never manufacture a disaggregation.",
    source:gs1(83,"7.4.3 · AggregationEvent, action, parentID and child lists",
      "An observation may be incomplete. DELETE can remove named children or all children when both lists are empty. ADD and DELETE require a parent.",
      "One direct parent and one serialised child. Class quantities, nested pallets and deriving membership solely from observations are excluded."),
    reference:reducer("PalletHistory","Tests parent equality, partial observation and disassembly. The adapter distinguishes empty child lists from an unrelated list."),
    ...chart("Tracking",["Finished","Conflict"],[
      ["Tracking","Add","Explicit case addition to a named parent","Tracking","Remember the parent."],
      ["Tracking","Observe","Observation supplies no membership change","Tracking","Preserve the link."],
      ["Tracking","Remove","Explicit case removal matches the parent","Tracking","Clear the link."],
      ["Tracking","Clear","Whole pallet dismantled and parent matches","Tracking","Clear this case membership."],
      ["Tracking","Other","A different pallet is dismantled","Tracking","Ignore the unrelated clearance."],
      ["Tracking","Competing","Another parent asserted without release","Conflict","Request history review."],
      ["Tracking","End","Verified cut reached","Finished","Emit the optional parent."],
    ],[
      ["Partial observation","Add Observe Other End","Finished","Keep the original pallet."],
      ["Repacked","Add Remove Add End","Finished","Only the new parent remains."],
      ["Bulk disassembly","Add Clear End","Finished","No remaining parent."],
      ["Double packing","Add Competing","Conflict","No arbitrary choice of pallet."],
    ]),
  },
  {
    id:"logistics.order-association", industry, title:"Trace a case against a purchase order",
    pattern:"Explicit transaction association", keywords:"GS1 EPCIS TransactionEvent purchase order bizTransactionList epcList trace",
    summary:"Determine whether a directly identified case has a supported order link at the selected history revision.",
    owner:"The trade evidence reader resolves one typed business transaction and one serialised case across the event history.",
    identity:"Pin issuer, transaction type, transaction identifier and case EPC. Distinguish a direct TransactionEvent from contextual order references on unrelated event types.",
    invariant:"OBSERVE can corroborate an existing association. An explicit deletion followed by observation without a new ADD requires review under this policy. Lack of evidence cannot establish a link.",
    recovery:"Recheck events covering the entire transaction, including deletions with no named objects. Retain ambiguous histories for investigation and replay after correcting ordering.",
    source:gs1(88,"7.4.4 · TransactionEvent, ADD, OBSERVE and DELETE",
      "Transaction events associate objects, confirm continuing associations or disassociate objects. A deletion can apply to all associated objects.",
      "One direct case-to-order relation. The conflicting observation rule and treatment of insufficient evidence are local reporting policy."),
    reference:reducer("OrderAssociation","Tests confirmed links, explicit removal and contradictory observation. The adapter resolves transaction identity and applicable bulk deletion."),
    ...chart("Unknown",["Closed","Conflict"],[
      ["Unknown","Add","Named case linked to the order","Linked","Record explicit association."],
      ["Unknown","Observe","Continuing link confirmed at first observation","Linked","Record evidence without inventing the original creation."],
      ["Unknown","Delete","Applicable removal precedes other evidence","Removed","Record disassociation."],
      ["Unknown","End","History ends without link evidence","Closed","Return unsupported."],
      ["Linked","Add","Further matching association","Linked","Retain link."],
      ["Linked","Observe","Direct confirmation","Linked","Retain evidence."],
      ["Linked","Delete","Explicit or transaction-wide removal","Removed","Clear current support."],
      ["Linked","End","Link still supported at cut","Closed","Return supported."],
      ["Removed","Delete","Repeated applicable removal","Removed","Remain disassociated."],
      ["Removed","Add","New explicit association","Linked","Restore support."],
      ["Removed","Observe","Observation contradicts prior removal","Conflict","Investigate a possible history gap."],
      ["Removed","End","No new association","Closed","Return unsupported."],
    ],[
      ["Confirmed link","Add Add Observe End","Closed","One continuing association."],
      ["Initial observation","Observe Delete End","Closed","Removal ends the observed association."],
      ["Relink","Delete Delete Add End","Closed","Explicit addition restores support."],
      ["Missing history","End","Closed","No positive link without evidence."],
      ["Contradiction","Add Delete Observe","Conflict","Review before reusing this order."],
    ]),
  },
  {
    id:"logistics.case-location", industry, title:"Distinguish business location from a scan point",
    pattern:"Last supported location", keywords:"GS1 EPCIS ObjectEvent readPoint bizLocation warehouse dock scan GLN",
    summary:"Preserve the last supported business location when a scanner reports only where an event occurred.",
    owner:"The visibility reader tracks location assertions for a single case. An authorised resolver identifies contradictory event evidence.",
    identity:"Use the case EPC and ordered event revision. Resolve read point and business location in separate namespaces and retain evidence timestamps.",
    invariant:"A read point alone cannot fill the business location. A later business location replaces the earlier one. A confirmed contradiction without a replacement leaves location unknown.",
    recovery:"Re-evaluate from the preceding reliable assertion after an error declaration. Display the last supported site with its evidence time. Do not imply live physical presence.",
    source:gs1(80,"7.4.2 · ObjectEvent, readPoint and bizLocation",
      "A read point identifies where an event occurred. The business location describes where the objects may be found until later contradictory evidence.",
      "This profile projects direct case observations only. Inferring location from a parent pallet or routing plan is excluded."),
    reference:reducer("CaseLocation","Checks read-point isolation and replacement. The adapter decides whether subsequent evidence actually contradicts the earlier site."),
    ...chart("Following",["Sealed"],[
      ["Following","ReadPoint","Scan point only","Following","Retain the last business site."],
      ["Following","Business","Valid business location supplied","Following","Replace the site."],
      ["Following","Contradicted","Previous site disproved without replacement","Following","Clear the unsupported site."],
      ["Following","End","History cut reached","Sealed","Emit the optional location."],
    ],[
      ["Dock scan","Business ReadPoint End","Sealed","Keep the warehouse as business location."],
      ["Site changed","Business Business End","Sealed","Use the latest supported site."],
      ["Unresolved move","Business Contradicted End","Sealed","Leave the site unknown."],
      ["Scanner only","ReadPoint End","Sealed","Do not infer a warehouse."],
    ]),
  },
  {
    id:"logistics.persistent-condition", industry, title:"Follow one persistent business condition",
    pattern:"Independent set and unset history", keywords:"GS1 EPCIS persistentDisposition ObjectEvent set unset disposition condition",
    summary:"Preserve a selected condition across unrelated observations. Distinguish an explicit unset from a condition never reported.",
    owner:"One projection owns the state of one condition vocabulary value for a case. Publishers supply explicit set and unset lists.",
    identity:"Bind case EPC, condition URI, vocabulary revision and repository cut. Check both lists for this exact value independently of other conditions.",
    invariant:"Omission preserves the previous value. An ordinary disposition cannot clear a persistent condition. Conflicting lists require review before processing further events.",
    recovery:"Quarantine simultaneous set and unset for the same value. Restore the last verified checkpoint and replay the corrected condition history in order.",
    source:gs1(61,"7.3.6.2.2 · Persistent Disposition and 7.4.2 · ObjectEvent",
      "Persistent conditions can be set or unset independently. A set condition remains in effect until explicitly unset.",
      "Only ObjectEvent observations and one condition are considered. Unknown baseline and ambiguous-list rejection are local choices."),
    reference:reducer("PersistentFlag","Tests explicit removal, omission and contradictory lists. The parser supplies membership of the selected URI in both lists."),
    ...chart("Reading",["Sealed"],[
      ["Reading","Set","Selected URI only in set","Reading","Remember true."],
      ["Reading","Unset","Selected URI only in unset","Reading","Remember false."],
      ["Reading","Other","Neither list names this URI","Reading","Preserve the prior value."],
      ["Reading","Ambiguous","Both lists name the same URI","Reading","Reject and suspend replay."],
      ["Reading","End","Verified history complete","Sealed","Return the optional condition."],
    ],[
      ["Other flag changed","Set Other End","Sealed","Selected condition remains set."],
      ["Explicit removal","Set Unset End","Sealed","Return a known false value."],
      ["Never reported","Other End","Sealed","Return unknown."],
      ["Conflict","Ambiguous","Reading","Do not advance the checkpoint."],
    ]),
  },
];

export const visibilityStack: Workflow[] = [
  {
    id:"logistics.shipment-scope", industry, title:"Verify a packed case against an order",
    pattern:"Independent physical and commercial links", keywords:"GS1 EPCIS traceability shipment pallet order case aggregation",
    summary:"Require a supported parent and a direct order link at the same revision before including a serialised case in a packing report.",
    owner:"The packing analyst owns the query scope. Independent readers resolve pallet membership and transaction history.",
    identity:"Bind tenant, case EPC, typed order, repository revision and query generation. Include the pallet only as evidence of membership.",
    invariant:"Pallet membership cannot confer an order link on a child. A shared order alone cannot prove common physical packing.",
    recovery:"Keep unresolved cases in a review list. Replay both relations against the same corrected revision before including the case.",
    reference:reducer("ShipmentScope","Tests revision equality and the required second relationship. Adapters validate direct case identity and unambiguous histories."),
    composition:{
      level:"Workflow", components:[
        {id:"logistics.epcis-correction",role:"Screen the report history",contract:"Before reading links, suppress declared erroneous events. Hold unresolved corrections. A later applicable declaration invalidates both readers and emits Corrected for this revision."},
        {id:"logistics.pallet-history",role:"Establish the direct parent",contract:"A sealed membership with a parent yields Parent. Missing or conflicting membership holds this query."},
        {id:"logistics.order-association",role:"Check the case itself",contract:"CheckOrder retains the selected pallet for context. Query the case EPC against the specified transaction. Only positive evidence yields Linked."},
      ],
      storage:"Persist case, revision, parent proof and transaction proof independently. Commit Include with both proof references.",
      failure:"An unbound case cannot inherit another case’s association. Route contradictions to review without changing the physical packing history.",
    },
    ...chart("Membership",["Bound","Unresolved"],[
      ["Membership","Parent","Direct parent supported","Association","Check the case order."],
      ["Membership","NoParent","No supported membership or ambiguous parent","Unresolved","Hold for review."],
      ["Association","Stale","Transaction proof from another revision","Association","Reject the proof."],
      ["Association","Linked","Confirmed order link at this revision","Bound","Include the case and parent."],
      ["Association","NoLink","Unsupported or conflicting association","Unresolved","Hold without inferring a link."],
    ],[
      ["Matched case","Parent Stale Linked","Bound","Combine evidence at one revision."],
      ["Unpacked","NoParent","Unresolved","No pallet reported."],
      ["Another order","Parent NoLink","Unresolved","No inherited order link."],
    ]),
  },
  {
    id:"logistics.case-observation", industry, title:"Combine site and condition evidence",
    pattern:"Independent observation histories", keywords:"GS1 EPCIS visibility condition warehouse business location case evidence",
    summary:"Pair the last supported business location with a known persistent condition. The supporting events can have different times.",
    owner:"The observation reader owns one case and selected condition at a pinned revision. It retains separate evidence dates for each fact.",
    identity:"Use tenant, case EPC, condition URI and query cut. Keep source event references, observation times and history coverage with the pair.",
    invariant:"A location cannot imply any condition. Explicit false is reportable. Unknown evidence on either side prevents a complete observation.",
    recovery:"Re-read missing facts from the original cut before escalating. If the repository revision changes, discard mixed results and rebuild both facts.",
    reference:reducer("CaseObservation","Tests the shared revision and explicit false path. The adapter retains the independent dates and verifies the source evidence."),
    composition:{
      level:"Workflow", components:[
        {id:"logistics.case-location",role:"Find the last supported site",contract:"LastKnown with a site opens the condition check. Unknown yields Missing without using the scanner identity."},
        {id:"logistics.persistent-condition",role:"Check one business condition",contract:"Condition carries an explicit boolean at the same revision. Unknown maps to Missing and cannot be defaulted to false."},
      ],
      storage:"Commit both independent evidence references and the Record message in one revision of the observation journal.",
      failure:"Preserve partial evidence for investigation. Do not use a newer observation to fill an older report silently.",
    },
    ...chart("Locating",["Recorded","Incomplete"],[
      ["Locating","Location","Supported business site","CheckingFlag","Read the condition history."],
      ["Locating","Missing","Site unknown","Incomplete","Request site evidence."],
      ["CheckingFlag","Stale","Condition from another revision","CheckingFlag","Reject the result."],
      ["CheckingFlag","Condition","Explicit set or unset at this cut","Recorded","Return site and condition."],
      ["CheckingFlag","Missing","No condition evidence","Incomplete","Request clarification."],
    ],[
      ["Explicit unset","Location Stale Condition","Recorded","Preserve false without mixing cuts."],
      ["Site unknown","Missing","Incomplete","No inferred site."],
      ["Condition unknown","Location Missing","Incomplete","No default condition."],
    ]),
  },
  {
    id:"logistics.trace-report", industry, title:"Serialised case traceability report",
    pattern:"Revision-bound evidence assembly", keywords:"GS1 EPCIS logistics supply chain warehouse trace history error declaration purchase order",
    summary:"Assemble a read-only report for one case, its pallet, a purchase order and the last supported site and condition. Rebuild when corrected history invalidates the selected facts.",
    owner:"The traceability office owns the query and report revision. The EPCIS repository retains immutable event history. The report cannot authorise movement, release stock or prove current custody.",
    identity:"Bind tenant, publisher scope, case EPC, typed purchase order, selected condition, event-time boundary and immutable repository revision. Use one local handle for that complete query binding.",
    invariant:"Every branch uses the same corrected history. Require an unambiguous event order, relevant bulk removals and a verified baseline. A report describes available evidence at the cut without claiming physical simultaneity.",
    recovery:"On an applicable error declaration invalidate the in-progress build, retain the original evidence and recompute on a new cut. Mark already issued reports superseded in a separate index. Never overwrite the original report.",
    reference:reducer("TraceReport","Integration joins both workflows and rejects a stale condition. A repository adapter resolves correction chains, event order and snapshot isolation."),
    composition:{
      level:"System", components:[
        {id:"logistics.shipment-scope",role:"Verify inclusion",contract:"Include supplies a parent after both case links succeed. Hold yields Unresolved. An invalidated cut yields Corrected."},
        {id:"logistics.case-observation",role:"Resolve observation evidence",contract:"ReadCase uses the same immutable revision. Record supplies site and condition. Missing evidence yields Unresolved."},
      ],
      storage:"Index original events and error declarations separately. Persist scope and evidence references by query revision. Atomically compare the active cut and save the immutable report once.",
      failure:"Apply the shipment correction policy before either reader runs. On incomplete history or ambiguous event order hold the report. A correction affecting either branch invalidates both.",
    },
    ...chart("Scoping",["Issued","Held"],[
      ["Scoping","Include","Order and pallet both supported","Collecting","Read site and condition."],
      ["Scoping","Unresolved","Missing or contested relationship","Held","Request investigation."],
      ["Scoping","Corrected","History invalidated during scope selection","Held","Rebuild against corrected events."],
      ["Collecting","Stale","Evidence from another query revision","Collecting","Reject the mixed cut."],
      ["Collecting","Evidence","Bound site and known condition","Issued","Save one immutable report."],
      ["Collecting","Unresolved","Observation incomplete","Held","Inspect missing evidence."],
      ["Collecting","Corrected","History invalidated before report commit","Held","Invalidate both projections."],
    ],[
      ["Matched history","Include Stale Evidence","Issued","One report at the selected revision."],
      ["Scope absent","Unresolved","Held","No observation request."],
      ["Correction before scope","Corrected","Held","Recompute the query."],
      ["Missing site","Include Unresolved","Held","No partial report."],
      ["Late error declaration","Include Corrected","Held","Do not reuse either projection."],
    ]),
  },
];
