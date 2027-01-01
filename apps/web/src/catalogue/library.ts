import { compilerReference } from "./compiler.ts";
import { ofbizReference } from "./domains/ofbizReference.ts";
import { coordination } from "./domains/coordination.ts";
import { machines } from "./pilot.ts";
import { references } from "./references.ts";
import { digital } from "./domains/digital.ts";
import { services } from "./domains/services.ts";
import { business } from "./domains/business.ts";
import { industrial } from "./domains/industrial.ts";
import { contracts } from "./contracts.ts";
import { pageMachines } from "./pageMachines.ts";
import { waiterMachines } from "./waiterMachines.ts";
import { specified, compositions } from "./specified.ts";
import { excerpts } from "./generated/excerpts.ts";
import type { Workflow } from "./types.ts";

export const version = { schema: 1, flatline: "0.1.1", blood: "0.0.28" };
export const guidance = [
  "Keep Machine.step pure. Reject unauthorised or mismatched inputs and ignore exact replays without emitting commands. Test both state and command count.",
  "Bind intake deduplication to the business key and immutable payload. Commit state, intents and signal acknowledgement through apply_event. On a revision conflict reload and re-evaluate.",
  "Fence workers by attempt. Consume each DispatchTicket exactly once. Never retry UnknownOutcome automatically. Require explicit reconcile_intent with authoritative evidence. Missing or delayed evidence is inconclusive.",
  "Serialise all reconciliation decisions per key, including operator actions. reconcile_intent takes no expected attempt. Under exclusive ownership, read the current unknown attempt, validate fresh evidence for it and hold ownership through the decision. Reject stale evidence and stop if ownership is uncertain.",
  "Run the cited test in the checkout after blood pkg fetch. Add adapter tests for a lost reply, a duplicate input and a stale worker before using the design.",
];
const designs = [...business, ...industrial, ...digital, ...services, ...coordination];
// Keep the small, dedicated examples discoverable ahead of model projections.
const evidenceOrder = ["Composition", "Specification", "Blood machine", "Simulation", "Waiter", "Pagination", "Design", "API contract"];
const records: (Workflow & {evidence:string, level:string, reference: {compiler: ReturnType<typeof compilerReference>}})[] = [
  ...compositions.map(w => ({ ...w, evidence: "Composition" })),
  ...specified.map(w => ({ ...w, evidence: "Specification" })),
  ...pageMachines.map(w=>({...w,evidence:"Pagination"})),
  ...waiterMachines.map(w => ({ ...w, evidence: "Waiter" })),
  ...contracts.map(w => ({ ...w, evidence: "API contract" })),
  ...references.map(w => ({ ...w, evidence: "Simulation" })),
  ...machines.map(w => ({ ...w, evidence: "Blood machine" })),
  ...designs.map(w => ({ ...w, evidence: "Design" })),
].map(w=>({...w,reference: {...w.reference, compiler: compilerReference(w.reference)},level:w.composition?.level ?? (w.contract ? "Contract" : w.evidence === "Design" ? "Design" : "Machine")}))
  .sort((a,b) => Number(b.level === "System") - Number(a.level === "System") ||
    Number(b.level === "Workflow") - Number(a.level === "Workflow") ||
    evidenceOrder.indexOf(a.evidence) - evidenceOrder.indexOf(b.evidence) ||
    a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id, "en"));

const entries = new Map(records.map(item => [item.id, item]));
if (entries.size !== records.length) throw new Error("Duplicate workflow ID");
const parents = new Map<string, {id:string; title:string; level:string}[]>();
for (const {id, title, level, composition} of records) {
  if (!composition) continue;
  const expected = level === "System" ? "Workflow" : "Machine";
  const used = new Set<string>();
  for (const part of composition.components) {
    if (entries.get(part.id)?.level !== expected || used.has(part.id)) throw new Error("Invalid component " + id + " → " + part.id);
    used.add(part.id);
    if (!parents.has(part.id)) parents.set(part.id, []);
    parents.get(part.id)!.push({id,title,level});
  }
  if (used.size < 2) throw new Error("Incomplete composition " + id);
}

export const totalScenarios = records.reduce((sum, w) => sum + w.scenarios.length, 0);
export const counts = { specifications: specified.length, contracts: contracts.length, waiters: waiterMachines.length, pagination:pageMachines.length,
  systems: records.filter(r=>r.level === "System").length, workflows: records.filter(r=>r.level === "Workflow").length,
  simulations: references.length, machines: machines.length, designs: designs.length };

// Index exact publication anchors. Distinct sections and versions can share a
// publisher. Neither a service profile nor an assembly creates a new source.
export function publications() {
  const bySource = new Map<string, {
    publisher:string; title:string; url:string; records:{id:string; evidence:string; section:string}[];
    workflows:Set<string>; systems:Set<string>;
  }>();
  for (const {id,evidence,source} of records) {
    if (!source) continue;
    const {publisher,title,url,section} = source;
    const key = JSON.stringify([publisher,title,url]);
    if (!bySource.has(key)) bySource.set(key,{publisher,title,url,records:[],workflows:new Set(),systems:new Set()});
    const group = bySource.get(key)!;
    group.records.push({id,evidence,section});
    for (const workflow of parents.get(id) ?? []) {
      group.workflows.add(workflow.id);
      for (const system of parents.get(workflow.id) ?? []) group.systems.add(system.id);
    }
  }
  const sources = [...bySource.values()].sort((a,b)=>a.publisher.localeCompare(b.publisher,"en") || a.title.localeCompare(b.title,"en"));
  return {...version,
    scope:"Cited publications in this edition, grouped by publisher, title and exact URL. Each record models a selected rule. Workflow and system links identify local compositions. Multiple links can cite one publication.",
    publishers:new Set(sources.map(s=>s.publisher)).size,
    sources:sources.map(({workflows,systems,...source})=>({...source,workflows:[...workflows],systems:[...systems]}))};
}
// Group once. Avoid comparing every pair of contracts when exporting the CLI.
const neighbours = new Map<string, typeof records>();
function groups(w: typeof records[number]) {
  return [w.source?.url, w.industry + "|" + w.pattern, w.industry, w.pattern, w.reference.symbol]
    .filter((key): key is string => !!key);
}
for (const record of records) {
  for (const key of groups(record)) {
    if (!neighbours.has(key)) neighbours.set(key, []);
    neighbours.get(key)!.push(record);
  }
}
function related(item: typeof records[number]) {
  const found = new Map<string, string>();
  const linked = new Set([...(item.composition?.components ?? []), ...(parents.get(item.id) ?? [])].map(w=>w.id));
  for (const key of groups(item)) {
    const group = neighbours.get(key)!;
    const start = group.indexOf(item);
    for (let i=1; i<group.length && found.size<4; i++) {
      const row = group[(start+i)%group.length];
      if (linked.has(row.id)) continue;
      found.set(row.id,row.title);
    }
    if (found.size === 4) break;
  }
  return [...found].map(([id,title])=>({id,title}));
}
export const index = records.map(w => {
  const { id, title, industry, pattern, summary, evidence, level } = w;
  // Restrict indexing to decision-specific fields. Generic operating guidance
  // would otherwise cause every workflow to match "retry" and "reconciliation".
  const terms = [w.keywords, w.source?.publisher, w.source?.title, w.source?.section, w.reference.symbol, level,
    level + "s", level === "Machine" ? "state machines statemachine statemachines" : "",
    w.industry === "API synchronisation" ? "api integration sync synchronization" +
      (w.composition ? " coordination orchestration" : "") : "",
    w.industry.startsWith("Defence") ? "defense" : "",
    w.industry === "E-commerce" ? "ecommerce" : "",
    w.industry === "Banking" ? "banking patterns" : "",
    ...(w.composition?.components.map(c=>c.id + " " + c.role) ?? []),
    ...(w.contract ? w.contract.required : w.edges.flatMap(e => [e[1],e[2]])),
    ...w.scenarios.map(s => s.name)].join(" ").toLowerCase().split(/[^a-z0-9_]+/);
  return {id, title, industry, pattern, summary, evidence, level, keywords: [...new Set(terms)].join(" ")};
});

export function mermaid(w: Workflow) {
  return ["stateDiagram-v2", "    [*] --> " + w.initial,
    ...w.edges.map(([from, event,, to]) => `    ${from} --> ${to} : ${event}`),
    ...w.terminals.map(s => "    " + s + " --> [*]")].join("\n");
}

// A containment graph. A workflow can use the same machine as its sibling
// without sharing its runtime instance, journal or retry budget.
function architecture(root: typeof records[number]) {
  const nodes = new Map<string, typeof root>();
  const links: {parent:string; child:string; role:string; contract:string}[] = [];
  function visit(item: typeof root) {
    if (nodes.has(item.id)) return;
    nodes.set(item.id,item);
    for (const {id,role,contract} of item.composition?.components ?? []) {
      links.push({parent:item.id,child:id,role,contract});
      visit(entries.get(id)!);
    }
  }
  visit(root);
  const labels = new Map([...nodes.keys()].map((id,i)=>[id,"n"+i]));
  const graph = [...nodes.values()].map(({id,title,level,evidence,owner,invariant,reference,composition})=>({
    id,title,level,evidence,owner,invariant,reference,
    ...(composition ? {storage:composition.storage,failure:composition.failure} : {}),
  }));
  const diagram = ["flowchart TD",
    ...graph.map(n=>'    ' + labels.get(n.id) + '["' + n.level + ' · ' + n.id + '"]'),
    ...links.map(e=>'    ' + labels.get(e.parent) + ' --> ' + labels.get(e.child)),
  ].join("\n");
  return { root:root.id, nodes:graph, links, mermaid:diagram };
}

export function entry(id: string) {
  const item = entries.get(id);
  if (!item) return;
  const design = item.evidence === "Design";
  return {
    ...version, ...item,
    ...(id.startsWith("db.") ? {support:{file:"apps/demo/tests/domains/database_journal_tests.blood",code:excerpts.DatabaseJournal}} : {}),
    ...(id === "ofbiz.status-change" ? {ofbiz:ofbizReference} : {}),
    usedBy: parents.get(id) ?? [],
    ...(item.composition ? {architecture:architecture(item)} : {}),
    components: item.composition?.components.map(part=>{
      const child = entries.get(part.id)!;
      return {...part,title:child.title, machines: child.composition?.components.map(({id})=>({id,title:entries.get(id)!.title})) ?? []};
    }) ?? [],
    ...(id === "banking.interbank-close" ? { durability: {
      file: "apps/demo/tests/domains/interbank_restart_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/interbank_restart_tests.blood -k InterbankRestart",
      excerpt: excerpts.InterbankRestart,
      scope: "Three SQLite histories reopen before and after the $100 wire, $102 debit and $125 statement close are matched. A conflicting sender status, changed journal or statement reversal invalidates an older notice. This test checks the consumer guard locally.",
    }} : id === "tigerbeetle.transfer-recovery" ? { durability: {
      file: "apps/demo/tests/domains/tiger_journal_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/tiger_journal_tests.blood -k TigerRecovery",
      excerpt: excerpts.TigerRecovery,
      scope: "Three SQLite reopens cover an expired worker, an empty lookup and a second interruption after explicit reconciliation. Synthetic ledger evidence resolves one original intent. The test performs no external writes.",
    }} : id === "finance.batch-reconciliation" ? { durability: {
      file: "apps/demo/tests/domains/batch_bridge_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/batch_bridge_recovery_tests.blood -k BatchRecovery",
      excerpt: excerpts.BatchRecovery,
      scope: "Three independent SQLite histories cover a payout failure, a deleted Xero batch and a disputed debit. Delayed notices cannot clear a hold. Only local audit messages are produced.",
    }} : id === "erpnext.receivable-sync" ? { durability: {
      file: "apps/demo/tests/domains/erp_receipt_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/erp_receipt_recovery_tests.blood -k ReceiptRecovery",
      excerpt: excerpts.ReceiptRecovery,
      scope: "Three SQLite reopens preserve a synthetic two-invoice allocation, bank match and subsequent ERP cancellation. The old notice cannot publish over the hold. No external calls.",
    }} : id === "finance.supplier-settlement" ? { durability: {
      file: "apps/demo/tests/domains/supplier_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/supplier_recovery_tests.blood -k SupplierRecovery",
      excerpt: excerpts.SupplierRecovery,
      scope: "Real SQLite reopens around synthetic financial observations. A delayed match cannot override a later payout failure. No external payment, reversal or accounting entry is issued.",
    }} : id === "db.pg-write-verdict" ? { durability: {
      file: "apps/demo/tests/domains/database_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine native apps/demo/tests/domains/database_recovery_tests.blood -k DbCommitRecovery",
      excerpt: excerpts.DbCommitRecovery,
      scope: "A synthetic PostgreSQL COMMIT loses its reply. Across two real SQLite reopens, the closed verdict stays uncertain, duplicate dispatch remains blocked and explicit business-key reconciliation resolves the separate application intent.",
    }} : id === "sync.google-drive-catchup" ? { durability: {
      file: "apps/demo/tests/domains/drive_sync_tests.blood",
      command: "blood --frozen test apps/demo/tests/domains/drive_sync_tests.blood -k DriveChangeMachine",
      excerpt: excerpts.DriveChangeMachine,
      scope: "SQLite close and reopen with a bounded file index and synthetic pages. The cursor and projected files share a single snapshot.",
    }} : id === "ofbiz.sales-close" ? { durability: {
      file: "apps/demo/tests/domains/ofbiz_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/domains/ofbiz_recovery_tests.blood -k SalesCut",
      excerpt: excerpts.SalesCut,
      scope: "The SQLite fixture keeps an early delivery signal unacknowledged. A second owner reclaims it after reopen and lease expiry, rejects a different order version and creates one closing intent.",
    }} : id === "plone.publication" ? { durability: {
      file: "apps/demo/tests/domains/publication_recovery_tests.blood",
      command: "BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/demo/tests/domains/publication_recovery_tests.blood -k EditionNotice",
      excerpt: excerpts.EditionNotice,
      scope: "After SQLite reopen the importer retains the authorised editorial action and rejects a conflicting action at the same revision, even if both actions reach the same state.",
    }} : {}),
    scope: item.composition ? "Tested orchestration example. The coordination policy belongs to this design. Check each component’s evidence and implement the external adapters."
      : item.contract ? "Source-backed operation boundary. The shared Blood reducer checks this operation’s submission, evidence and recovery guards with synthetic inputs."
      : item.pagination ? "A tested pagination profile for this published API. The shared Blood reducer stages pages and fences cursor advances. It does not provide a provider adapter or guarantee snapshot isolation."
      : item.waiter ? "Published polling rules tested with a shared Blood reducer. The adapter supplies typed observations for each expression. Test the adapter against the pinned service model."
      : item.source ? "A dedicated Blood reducer tests selected decisions from the cited specification with synthetic events."
      : design
      ? "Illustrative adaptation. The Blood reference covers a related mechanism. The business rules and external systems need independent validation."
      : "The reference exercises selected paths with synthetic inputs. Integration and recovery assumptions are listed separately.",
    guidance,
    edgeFields: ["from", "event", "guard", "to", "action"],
    mermaid: mermaid(item),
    excerpt: excerpts[item.reference.symbol] ?? null,
    related: related(item),
  };
}

// Provide the transitive closure in one read. A system test file includes its
// child reducers, so point those children at the same source exactly once.
export function bundle(id: string) {
  const root = entry(id);
  if (!root?.architecture) return;
  const sources: {file:string; code:string}[] = [];
  const records = root.architecture.nodes.map(node=>{
    const item = entry(node.id)!;
    const code = item.excerpt;
    if (!code || item.evidence === "Design") throw new Error("Missing implementation for " + item.id);
    let sourceIndex = sources.findIndex(s=>s.file === item.reference.file && s.code.includes(code));
    if (sourceIndex < 0) sourceIndex = sources.push({file:item.reference.file,code}) - 1;
    const {id,title,level,evidence,summary,scope,initial,terminals,edges,scenarios,identity,recovery,reference,source} = item;
    return {id,title,level,evidence,summary,scope,initial,terminals,edges,scenarios,identity,recovery,
      reference,sourceIndex,...(source ? {source} : {}),...(item.waiter ? {waiter:item.waiter} : {}),...(item.pagination ? {pagination:item.pagination} : {}),
      ...(item.lifecycle ? {lifecycle:item.lifecycle} : {}),
      ...(item.durability ? {durability:item.durability} : {})};
  });
  return {...version,root:id,architecture:root.architecture,edgeFields:root.edgeFields,guidance,records,sources,...(root.support ? {support:root.support} : {})};
}

export function markdown(id: string) {
  const item = entry(id);
  if (!item) throw new Error(`Unknown workflow ${id}`);
  const { reference } = item;
  return [
    `# ${item.title}`, "", `${item.id} · ${item.level} · ${item.industry} · ${item.pattern} · ${item.evidence}`, "",
    `Flatline ${item.flatline} · Blood ${item.blood} · Catalogue schema ${item.schema}`, "",
    item.summary, "", item.scope,
    ...(item.composition ? ["", "## Components", "", "Arrows show which components each parent uses. Each instance has its own state.", "",
      "```mermaid", item.architecture!.mermaid, "```", "",
      ...item.components.map(c=>"- **" + c.role + "** · " + c.title + " · `" + c.id + "` · " + c.contract),
      "", "### Storage", "", item.composition.storage, "", "### Failure isolation", "", item.composition.failure] : []),
    ...(item.usedBy.length ? ["", "## Used by", "", ...item.usedBy.map(w=>"- " + w.level + " · " + w.title + " · `" + w.id + "`")] : []),
    ...(item.source ? ["", "## Specification", "", "[" + item.source.publisher + " · " + item.source.title +
      "](" + item.source.url + ")", "", item.source.section, "", item.source.rule, "", item.source.boundary] : []),
    ...(item.ofbiz ? ["","## Published rules","",
      "Search [the OFBiz index](/statecharts/catalogue/ofbiz) or read the ofbiz field of this record in JSON. Changes name their source by zero-based file index. Service and entity declarations include exact XML locations.",
      "", item.ofbiz.limits, "", "| From | To | Module |","| --- | --- | --- |",
      ...item.ofbiz.statuses.changes.map(r=>{
        const f = ofbizReference.statuses.files[r.file];
        return "| `"+r.before+"` | `"+r.after+"` | ["+f.module+"]("+f.url+") |";
      })] : []),
    ...(item.contract ? ["", "## OperationRule", "", "```json", JSON.stringify(item.contract,null,2), "```"] : []),
    ...(item.pagination ? ["", "## PageRule", "", "```json", JSON.stringify(item.pagination,null,2), "```"] : []),
    ...(item.waiter ? ["", "## WaitRule", "", "```json", JSON.stringify(item.waiter,null,2), "```"] : []),
    "", "## Ownership and identity", "", item.owner, "", item.identity,
    "", "## Invariant", "", item.invariant, "", "## Recovery", "", item.recovery,
    "", "## Transitions", "",
    `Initial state **${item.initial}**. ` + (item.terminals.length ? `Terminal states **${item.terminals.join(", ")}**.` : "The lifecycle can continue indefinitely. Pin the revision used for each observation."), "",
    "| From | Event | Guard | To | Action |", "| --- | --- | --- | --- | --- |",
    ...item.edges.map(edge => "| " + edge.map(s => s.replaceAll("|", "\\|")).join(" | ") + " |"),
    "", "## Scenarios", "",
    ...item.scenarios.map(({ name, events, end, expect }) =>
      `- **${name}** · ${events.join(" → ")} → **${end}**. ${expect}`),
    "", "## Implementation", "", ...guidance.map(s => "- " + s),
    "", `Source · \`${reference.file}\` · ${reference.symbol}`, "",
    reference.scope, "", "```sh", reference.command, "```",
    ...(item.support ? ["", "Shared receipt journal in `"+item.support.file+"`", "", "```blood", item.support.code, "```"] : []),
    ...(item.excerpt ? ["", "Source excerpt", "", "```blood", item.excerpt, "```"] : []),
    ...(item.durability ? ["", "## Restart test", "", item.durability.scope, "", "```sh",item.durability.command,"```",
      "", "```blood",item.durability.excerpt,"```"] : []),
    "", "## Related workflows", "", ...item.related.map(w => `- ${w.title} · \`${w.id}\``),
  ].join("\n");
}
