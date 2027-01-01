import { ofbizModel as statuses } from "../generated/ofbizTables.ts";
import { ofbizServices as services } from "../generated/ofbizServices.ts";
import { ofbizEntities as entities } from "../generated/ofbizEntities.ts";
import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

for (const rules of [services,entities]) {
  if (rules.sha !== statuses.framework || rules.pluginSha !== statuses.plugins || rules.version !== statuses.version)
    throw new Error("Inconsistent OFBiz editions");
}
const items:Record<string,{type:string}> = statuses.items;
const framework = statuses.changes.filter(e=>statuses.files[e.file].module === "framework").length;
export const ofbizReference = {
  schema:1, release:statuses.version, machine:"ofbiz.status-change", ruleMachine:"ofbiz.rule-match",
  ruleSources:["framework/service/dtd/service-eca.xsd","framework/entity/dtd/entity-eca.xsd",
    "framework/service/src/main/java/org/apache/ofbiz/service/eca/ServiceEcaRule.java#L123-L151",
    "framework/entityext/src/main/java/org/apache/ofbiz/entityext/eca/EntityEcaRule.java#L128-L162"]
    .map(file=>"https://github.com/apache/ofbiz-framework/blob/"+statuses.framework+"/"+file),
  scope:"Published production seed status pairs for Apache OFBiz Framework and optional plugins. Service and entity rules are indexed declarations. Run the individual machine tests for the selected executable decisions.",
  limits:"Verify customisations, service guards, security context and enabled plugins against the target installation. No inference from status labels, ordering, parent types or transitive paths. Demo changes are excluded.",
  counts:{
    types:Object.keys(statuses.types).length, statuses:Object.keys(items).length,
    changes:statuses.changes.length, framework, plugins:statuses.changes.length-framework,
    crossType:statuses.changes.filter(e=>items[e.before].type!==items[e.after].type).length,
    serviceRules:services.rules.length, entityRules:entities.rules.length,
  },
  statuses, services, entities,
};
const file = "apps/demo/tests/lifecycles/ofbiz_status_tests.blood";
export const statusChange:Workflow = {
  id:"ofbiz.status-change", title:"OFBiz status change audit", industry:"ERP", pattern:"Published change lookup",
  summary:"Check an observed change against all 360 distinct seed pairs in Apache OFBiz 24.09.09, with separate switches for Project Manager and Scrum.",
  keywords:["StatusValidChange StatusType StatusItem ECA service entity projectmgr scrum webpos",
    ...Object.keys(items),...Object.keys(statuses.types),...Object.values(statuses.types).map(t=>t.name),
    ...services.rules.map(r=>r.service),...entities.rules.map(r=>r.entity)].join(" "),
  owner:"The ERP adapter supplies the authenticated source revision and installed plugins. The audit journal records one observation.",
  identity:"Pin the tenant, object, prior status, prior revision and active plugin set to one immutable case. Allocate a new key for the next revision.",
  invariant:"Accept only the immediate next revision and the exact directed pair from an active module. An identical replay emits nothing and a conflicting result cannot replace it.",
  recovery:"Refetch the authoritative history for a gap. Keep custom changes outside the seeded model until the installed tables and service permissions have been reviewed.",
  source:{publisher:"Apache Software Foundation", title:"Apache OFBiz Framework and Plugins 24.09.09",
    url:"https://github.com/apache/ofbiz-framework/tree/"+statuses.framework+"/applications/datamodel/data/seed",
    section:"StatusValidChange · all production seed files in the two release archives",
    rule:"330 framework pairs and 30 optional plugin pairs include 19 changes between status types. Follow statuses.changes[].file into statuses.files in the source index to identify the exact XML.",
    boundary:"An allowed pair records a fact. It cannot authorise a service call. The static event-condition-action index is separate from this decision."},
  reference:example("ObStatusChange","Check every published pair, wrong versions, unknown statuses, disabled plugins and replay. Count accepted pairs across the entire 318 × 318 vocabulary. The adapter authenticates the case. No ERP calls.",file,file,"ObStatusChange"),
  ...chart("Review",["Recorded"],[
    ["Review","Listed","Exact pair in framework seed data at the next revision","Recorded","Emit one observation of the authoritative status change."],
    ["Review","PluginMove","The pair belongs to a plugin enabled for the pinned case","Recorded","Retain the plugin-specific change under this binding."],
    ["Review","Disabled","The required plugin is absent","Review","Reject the extension without advancing the record."],
    ["Review","Unlisted","The directed pair is absent from both releases","Review","Reject the proposed move. Check custom tables separately."],
    ["Review","Stale","Wrong record, prior status, binding or revision","Review","Preserve the current snapshot and request a consistent change."],
  ],[
    ["Invoice enters review","Listed","Recorded","Observe INVOICE_IN_PROCESS to INVOICE_RECEIVED once despite a repeated seed row."],
    ["Reopen under Scrum","PluginMove","Recorded","Allow CRQ_COMPLETED to CRQ_REOPENED only with Scrum enabled."],
    ["Plugin disabled","Disabled","Review","Reject PAS_ASSIGNED to PAS_COMPLETED without Project Manager."],
    ["Demo shortcut","Unlisted","Review","Do not accept PARTY_ENABLED to LEAD_CONVERTED from demo data."],
    ["Revision gap","Stale","Review","A move two revisions ahead emits no notice."],
  ]),
};

const policyFile = "apps/demo/tests/domains/ofbiz_routing_tests.blood";
export const ruleMatch:Workflow = {
  id:"ofbiz.rule-match",title:"OFBiz event rule eligibility",industry:"ERP",pattern:"Ordered predicate audit",
  summary:"Decide whether a registered service or entity rule qualifies for consideration. Distinguish errors from failures and stop at the first false predicate.",
  keywords:"OFBiz ECA SECA EECA event condition action service rule error failure operation run-on-error run-on-failure",
  owner:"The adapter resolves the active component and authenticates the event. The journal owns a single eligibility receipt for this rule and occurrence.",
  identity:"Pin the release, component, rule location, tenant, subject, reader and invocation to one case key. Only the main entity reader is represented. Use the service operation marker for services.",
  invariant:"Record eligibility once for the exact trigger. A missing, repeated or reordered predicate cannot confer eligibility. A replay cannot emit another rule ID.",
  recovery:"Retrieve missing facts at the same revision. Reconcile conflicting results before replacing a binding. Eligibility alone cannot prove execution or justify retrying a service.",
  source:{publisher:"Apache Software Foundation", title:"Apache OFBiz 24.09.09 · Event-condition-action eligibility",
    url:ofbizReference.ruleSources[0],section:"Service and entity ECA schemas and eligibility checks. See ruleSources in the OFBiz index.",
    rule:"Match the subject, event and operation. Apply the declared failure and error flags. Evaluate conditions in order until a false result. This projection emits the ID of the eligible rule.",
    boundary:"The adapter evaluates field comparisons, supplies old values, resolves plugin configuration and binds predicate results to their XML lines. No execution of conditions, services or assignments. Multiple rules can target one action."},
  reference:example("ObRuleMatch","One reducer with all 337 service and 50 entity fixtures in apps/demo/tests/lifecycles/ofbiz_rule_cases_tests.blood. Tests supply Boolean condition results, opt into enabled plugins and exclude examples and disabled components. Flag service failures separately from errors.",policyFile,policyFile,"ObRuleMatch"),
  ...chart("Inspect",["Eligible","Excluded"],[
    ["Inspect","TriggerMismatch","A different occurrence, rule, subject, event or operation","Inspect","Reject the mismatched receipt."],
    ["Inspect","Inactive","Disabled component or example in this fixture","Excluded","Record exclusion without evaluating conditions."],
    ["Inspect","FlagMismatch","The rule excludes this failure or error","Excluded","Keep the event out of this rule."],
    ["Inspect","Incomplete","Missing, repeated, unordered or excess condition results","Inspect","Reject the incomplete or inconsistent receipt."],
    ["Inspect","FirstFalse","A predicate in the ordered prefix is false","Excluded","Stop without evaluating later conditions."],
    ["Inspect","AllPassed","Every required predicate is true for an admitted trigger","Eligible","Emit the rule ID once for audit."],
  ],[
    ["Wrong operation","TriggerMismatch","Inspect","Reject a remove receipt for a store-only entity rule."],
    ["Disabled plugin","Inactive","Excluded","Suppress a disabled component without requesting results."],
    ["Failure on error-only rule","FlagMismatch","Excluded","Do not conflate run-on-error and run-on-failure."],
    ["Missing result","Incomplete","Inspect","Keep the original binding open."],
    ["First failing condition","FirstFalse","Excluded","Accept only the evaluated prefix."],
    ["Error permitted","AllPassed","Eligible","Report the matching rule without running its action."],
  ]),
};
