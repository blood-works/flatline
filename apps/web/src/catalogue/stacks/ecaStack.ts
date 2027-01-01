import { ofbizServices } from "../generated/ofbizServices.ts";
import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "ERP";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/eca_stack_tests.blood";
  return example(symbol, "Pure OFBiz rule projection. No service execution. " + scope, file, file, symbol);
}

// Bind the audited rule IDs to their published XML ranges rather than to a
// trigger name alone. A service may have several independent commit rules.
function declaration(component:string, first:number, last:number, rule:string, boundary:string):Authority {
  const file = "applications/" + component + "/servicedef/secas.xml";
  const rows = ofbizServices.rules.filter(row => row.file === file && row.line >= first && row.line <= last);
  if (!rows.length || rows[0].line !== first || !rows[rows.length-1].url.endsWith("-L" + last) ||
      rows.some(row => row.event !== "commit" || !["createRequirement","updateRequirement"].includes(row.service))) {
    throw new Error("Recheck OFBiz requirement rule locations in " + file);
  }
  return {publisher:"Apache Software Foundation", title:"Apache OFBiz " + ofbizServices.version + " · " + component + " service ECAs",
    url:rows[0].url.split("#")[0] + "#L" + first + "-L" + last,
    section:rows.map(row => row.service + " · " + row.id).join(" and "), rule, boundary};
}

export const ecaMachines: Workflow[] = [
  {
    id:"eca.customer-requirement", industry, title:"Check the customer request item link",
    pattern:"Two-field association predicate", keywords:"Apache OFBiz ERP order createRequirement createRequirementCustRequest custRequestId custRequestItemSeqId",
    summary:"Identify the customer request association rule only when the new requirement names both the request and its item.",
    owner:"The order component declares the rule. A read-only reviewer records matches for one successful requirement creation or update.",
    identity:"Bind the parent service invocation, requirement ID and immutable request context. Preserve the original item sequence including any leading zeros.",
    invariant:"The request ID cannot substitute for an item sequence. Both fields must be nonempty on createRequirement. An update never matches this creation rule.",
    recovery:"Rebuild from the original context if field presence is ambiguous. Do not reconstruct missing request IDs from later order records.",
    source:declaration("order",347,351,"Creation with both customer fields present selects createRequirementCustRequest in sync mode.",
      "The match records the declaration only. No customer relationship is created or verified."),
    reference:reducer("RequirementLink","Zero represents a verified empty field. Positive handles refer to the exact original values."),
    ...chart("Evaluate",["Matched","Absent"],[
      ["Evaluate","Pair","Creation with both customer identifiers","Matched","Record expected synchronous association."],
      ["Evaluate","Incomplete","At least one customer field empty","Absent","Omit the association."],
      ["Evaluate","Update","Different service trigger","Absent","Keep the existing relationship outside this check."],
    ],[
      ["Customer item","Pair","Matched","Record the two handles together."],
      ["Missing item","Incomplete","Absent","No request-level fallback."],
      ["Later update","Update","Absent","No repeated creation match."],
    ]),
  },
  {
    id:"eca.requirement-history", industry, title:"Detect a requirement status history entry",
    pattern:"Initial value or changed status", keywords:"OFBiz createRequirementStatus async oldStatusId updateRequirement statusId run-on-error",
    summary:"Predict the asynchronous history rule from initial status presence or a later change between two known values.",
    owner:"The order component declares separate create and update predicates. The audit reader compares the status fields captured for this invocation.",
    identity:"Bind service, requirement, commit evidence, original status and current status. Intern identical status strings to the same handle.",
    invariant:"Creation requires a nonempty status. Update compares current and old values. Both rules explicitly exclude error execution. A selected async rule cannot prove a history row exists.",
    recovery:"Require both sides of the comparison on update. Quarantine missing comparison evidence instead of substituting the current database value. Inspect service history separately if execution evidence is required.",
    source:declaration("order",352,359,"Both commit rules declare createRequirementStatus in async mode with run-on-error false. Creation tests presence and update tests inequality.",
      "Typed status comparisons only. A known empty initial value differs from an unavailable event field. No runtime queue behaviour is inferred."),
    reference:reducer("RequirementHistory","Tests the service-specific conditions and error exclusion. The adapter resolves OFBiz field comparisons."),
    ...chart("Evaluate",["Expected","Absent"],[
      ["Evaluate","Initial","Successful creation with nonempty status","Expected","Record the initial history match."],
      ["Evaluate","Changed","Successful update with different statuses","Expected","Record the transition match."],
      ["Evaluate","Empty","Creation without status","Absent","Omit the history rule."],
      ["Evaluate","Same","Update leaves status unchanged","Absent","No new match."],
      ["Evaluate","Error","Error path excluded","Absent","Do not imply history creation."],
    ],[
      ["Initial status","Initial","Expected","One async expectation."],
      ["Status transition","Changed","Expected","Keep both original values."],
      ["No initial status","Empty","Absent","No entry expected."],
      ["Metadata edit","Same","Absent","No duplicate history."],
      ["Failed service","Error","Absent","No positive expectation."],
    ]),
  },
  {
    id:"eca.supplier-selection", industry, title:"Identify the supplier assignment rule",
    pattern:"Typed product requirement", keywords:"OFBiz sourcing createRequirement autoAssignRequirementToSupplier PRODUCT_REQUIREMENT productId",
    summary:"Identify the specific creation rule that considers a product requirement for supplier assignment.",
    owner:"The order component defines the supplier rule. The reviewer evaluates product presence and requirement type from one captured creation.",
    identity:"Pin the triggering service, invocation, requirement type and product handle. Do not infer type from the presence of product data.",
    invariant:"Only createRequirement with PRODUCT_REQUIREMENT and a nonempty productId can match. No approval test is declared on this rule.",
    recovery:"Resolve missing type information from the original event. A missing supplier outcome must be investigated independently without replaying the service.",
    source:declaration("order",360,364,"The two creation conditions select autoAssignRequirementToSupplier in sync mode.",
      "Matching the declaration does not select a supplier, establish availability or create a purchase order."),
    reference:reducer("RequirementSupplier","Tests product identity, service trigger and the exact type predicate as separate inputs."),
    ...chart("Evaluate",["Candidate","Absent"],[
      ["Evaluate","Product","Creation has product type and product ID","Candidate","Record assignment rule selection."],
      ["Evaluate","NoProduct","Product ID empty","Absent","Omit supplier selection."],
      ["Evaluate","OtherType","Different requirement type","Absent","Do not infer purchase demand."],
      ["Evaluate","Update","Update trigger","Absent","Exclude the creation rule."],
    ],[
      ["Sourcing candidate","Product","Candidate","Record only the expected match."],
      ["Missing item","NoProduct","Absent","No supplier claim."],
      ["Internal demand","OtherType","Absent","Do not substitute a product ID for a type."],
      ["Product edited","Update","Absent","No repeated assignment rule."],
    ]),
  },
  {
    id:"eca.production-selection", industry, title:"Detect an internal requirement entering approval",
    pattern:"Approval transition predicate", keywords:"Apache OFBiz manufacturing INTERNAL_REQUIREMENT REQ_APPROVED createProductionRunFromRequirement oldStatusId",
    summary:"Distinguish creation in the approved state from a later approval transition and from an edit to an already approved requirement.",
    owner:"The manufacturing component declares the approval predicates. The audit reader checks the exact before and after status facts.",
    identity:"Bind requirement, service invocation and type to the captured status comparison. Resolve an old status for update independently of the new value.",
    invariant:"Only an approved internal requirement qualifies. The update rule additionally requires a prior status other than REQ_APPROVED. The creation rule has no old-status predicate.",
    recovery:"Reject indeterminate prior status evidence on updates. Rebuild from the recorded transition without calling a production service or inferring a run exists.",
    source:declaration("manufacturing",23,33,"Creation in approved internal status or transition into that status selects createProductionRunFromRequirement in sync mode.",
      "This is static rule evaluation. It neither starts production nor evaluates manufacturing prerequisites."),
    reference:reducer("RequirementProduction","Checks the approved-state edge on update and the independent creation route. Adapter maps exact type and status codes."),
    ...chart("Evaluate",["Candidate","Absent"],[
      ["Evaluate","ApprovedCreate","New approved internal requirement","Candidate","Record creation match."],
      ["Evaluate","NewApproval","Internal requirement transitions to approved","Candidate","Record update match."],
      ["Evaluate","StillApproved","Internal requirement already approved","Absent","Exclude a non-transition."],
      ["Evaluate","Other","Wrong type or current status","Absent","Omit production expectation."],
    ],[
      ["Created approved","ApprovedCreate","Candidate","No prior state required."],
      ["Later approval","NewApproval","Candidate","Approval edge selects the rule."],
      ["Description edited","StillApproved","Absent","No second run expectation."],
      ["Different type","Other","Absent","No internal production match."],
    ]),
  },
];

export const ecaStack: Workflow[] = [
  {
    id:"eca.requirement-context", industry, title:"Audit customer linkage and status history",
    pattern:"Independent synchronous and asynchronous matches", keywords:"OFBiz requirement audit customer association history sync async commit",
    summary:"Record customer linkage and status history as independent expectations for a successful requirement service commit.",
    owner:"A local rule reviewer owns the immutable invocation snapshot. Its evaluation order is independent of OFBiz runtime ordering.",
    identity:"Use one positive commit handle bound to tenant, service, invocation occurrence, requirement and captured context revision.",
    invariant:"Both predicates must be evaluated even when the customer association does not match. A negative result is distinct from a missing rule evaluation.",
    recovery:"Reload both decisions from the same invocation on interrupted review. Hold incomplete event evidence without inferring absence.",
    reference:reducer("RequirementContext","Tests independent outcomes and rejects a history result from another commit."),
    composition:{
      level:"Workflow",components:[
        {id:"eca.customer-requirement",role:"Check the customer link",contract:"Customer carries the association match bit for the pinned commit. Keep linked request and item handles in the evidence store."},
        {id:"eca.requirement-history",role:"Check asynchronous history",contract:"CheckHistory reads the same commit. Status carries predicate selection only. RecordContext stores both independent results."},
      ],
      storage:"Save the customer match, history match and source line references together under the immutable invocation key.",
      failure:"A delayed check from a different requirement update cannot complete this context. Never turn an expectation into an execution receipt.",
    },
    ...chart("Inspecting",["Classified"],[
      ["Inspecting","Customer","Customer predicate evaluated, true or false","History","Evaluate the status rule independently."],
      ["Inspecting","Early","History result before context binding","Inspecting","Reject the premature result."],
      ["History","Wrong","Different invocation","History","Reject the stale result."],
      ["History","Status","Matching status predicate evaluated","Classified","Record both match bits."],
    ],[
      ["Customer-linked creation","Customer Status","Classified","Preserve both matches independently."],
      ["Update only","Customer Wrong Status","Classified","Record the current history decision only."],
      ["Out-of-order review","Early Customer Status","Classified","Do not bypass the customer check."],
    ]),
  },
  {
    id:"eca.requirement-route", industry, title:"Compare sourcing and manufacturing rule selection",
    pattern:"Mutually exclusive type checks", keywords:"OFBiz supply procurement internal production product requirement ERP sourcing",
    summary:"Compare both service declarations against a common type. Distinguish a legitimate no-match from contradictory classification.",
    owner:"The audit coordinator supplies one immutable requirement type to the order and manufacturing rule readers.",
    identity:"Bind commit, service trigger and original requirementTypeId. Resolve the two type comparisons from the same captured value.",
    invariant:"The two literal requirement types cannot both match. Neither rule may apply to a valid commit. No service is executed by this comparison.",
    recovery:"Quarantine contradictory matches and check source version, trigger and field decoding. Re-evaluate from the original evidence after repair.",
    reference:reducer("RequirementRoute","Tests both routing alternatives, a valid no-match and incompatible results."),
    composition:{
      level:"Workflow",components:[
        {id:"eca.supplier-selection",role:"Evaluate product sourcing",contract:"Supplier reports the product creation match. A false result still triggers the production check."},
        {id:"eca.production-selection",role:"Evaluate internal demand",contract:"Production reports the approval match for that commit. RecordRoute retains both booleans unless they conflict."},
      ],
      storage:"Journal both evaluations against the same source digest. Persist the route classification separately from operational service logs.",
      failure:"Reject cross-invocation matches. Never break a tie by choosing either production or sourcing.",
    },
    ...chart("Classifying",["Supplier","Production","Neither","Conflict"],[
      ["Classifying","Supplier","Supplier predicate evaluated","Comparing","Evaluate production."],
      ["Comparing","Wrong","Production decision for another commit","Comparing","Reject mixed evidence."],
      ["Comparing","ProductOnly","Only supplier rule matched","Supplier","Record the product route."],
      ["Comparing","InternalOnly","Only production rule matched","Production","Record the internal route."],
      ["Comparing","None","Both evaluations negative","Neither","Record no route."],
      ["Comparing","Both","Both type predicates appear true","Conflict","Quarantine this evaluation."],
    ],[
      ["Product creation","Supplier ProductOnly","Supplier","No production match."],
      ["Internal approval","Supplier Wrong InternalOnly","Production","Use only the current evaluation."],
      ["Unrelated edit","Supplier None","Neither","Valid empty selection."],
      ["Inconsistent types","Supplier Both","Conflict","Do not choose a winner."],
    ]),
  },
  {
    id:"eca.requirement-report", industry, title:"OFBiz requirement commit rule audit",
    pattern:"Cross-component predicate consistency", keywords:"Apache OFBiz service event condition action ECA requirement change audit production sourcing trace",
    summary:"Compare six published service rules for one successful requirement creation or update. Flag impossible combinations without executing any OFBiz service.",
    owner:"An ERP change reviewer owns the report. The inputs are captured service contexts and a pinned OFBiz rule index. Runtime service outcomes require separate evidence.",
    identity:"Bind one tenant, service invocation, successful commit, immutable field snapshot and OFBiz source revision. A requirement ID alone cannot distinguish repeated updates.",
    invariant:"A production match implies a history match in this successful-commit profile. Approved creation has nonempty status and an approval update changes status. Product sourcing and internal production are mutually exclusive.",
    recovery:"Quarantine impossible combinations. Compare invocation identity, source revision and all condition fields before rebuilding. If a field was never recorded keep the report incomplete. Never replay the original service.",
    reference:reducer("RequirementReport","Integration drives all four predicate reducers and both workflow reducers on a newly approved internal requirement. Only local report commands are modelled."),
    composition:{
      level:"System",components:[
        {id:"eca.requirement-context",role:"Collect order-side expectations",contract:"RecordContext supplies Customer and Status match bits with commit identity. Exclude failed invocations before this report."},
        {id:"eca.requirement-route",role:"Check sourcing and production",contract:"ReadRoute evaluates the same commit. RecordRoute supplies Supplier and Production bits. Conflict holds the report for review."},
      ],
      storage:"Store the original event reference, declared rule IDs, match vector and diagnostics under one idempotent report key. Keep service execution evidence in a separate ledger.",
      failure:"Reject a stale report and hold an unmatched approval history. An asynchronous declaration gives no guarantee of delivery, ordering or success.",
    },
    ...chart("Waiting",["Filed","Held"],[
      ["Waiting","Early","Route before matching context","Waiting","Reject the premature result."],
      ["Waiting","Context","Both context checks complete","CheckingRoute","Read the route results."],
      ["CheckingRoute","Wrong","Route from another commit","CheckingRoute","Reject the stale evidence."],
      ["CheckingRoute","Conflict","Mutually exclusive routes both selected","Held","Investigate classifier input."],
      ["CheckingRoute","MissingHistory","Production selected without matching history","Held","Inspect approval status evidence."],
      ["CheckingRoute","Consistent","Complete and consistent match vector","Filed","Retain one audit record."],
    ],[
      ["Approved internal update","Context Consistent","Filed","Record production and async history expectations only."],
      ["Product creation","Early Context Wrong Consistent","Filed","Keep the product match for the active commit."],
      ["Type mismatch","Context Conflict","Held","No valid routing conclusion."],
      ["Approval inconsistency","Context MissingHistory","Held","Do not infer successful processing."],
    ]),
  },
];
