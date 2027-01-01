import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { entry, index, markdown, totalScenarios } from "../../../src/catalogue/library.ts";
import { industries, patterns, search } from "../../../src/catalogue/search.ts";
import { catalogueResponse } from "../../../src/server/catalogue.server.ts";
import { ofbizMachines } from "../../../src/catalogue/stacks/ofbizStack.ts";
import { tables, ofbizRelease } from "../../../src/catalogue/generated/ofbizTables.ts";
import { ofbizPage } from "../../../src/server/ofbizPage.server.ts";
import { releases } from "../../../src/catalogue/generated/lifecycleTables.ts";

// Check the documented graph and its examples independently of the compiled
// pack. A valid path does not demonstrate that an adapter enforces its guards.
function checkChart(w) {
  const states = new Set(w.edges.map(edge => edge[0]));
  const paths = new Set();
  const seen = new Map();
  const covered = new Set();
  assert.ok(states.has(w.initial), w.id);
  assert.ok(w.terminals.length || w.lifecycle?.openEnded, "missing terminal for " + w.id);
  assert.ok(w.scenarios.length >= 3,w.id);
  for (const t of w.terminals) {
    assert.ok(!states.has(t) && w.edges.some(e => e[3] === t), "invalid terminal " + t);
  }
  for (const [from, event, guard, to, action] of w.edges) {
    assert.ok([from, event, guard, to, action].every(s => s.trim()), w.id);
    assert.ok(states.has(to) || w.terminals.includes(to), "dangling state " + to);
    const key = from + "/" + event;
    assert.ok(!seen.has(key), "ambiguous event " + key);
    seen.set(key, to);
    // An unresolved effect must have an explicit decision, even if its lease
    // has expired. Check the shape of the recovery contract as well as paths.
    if (from === "UnknownOutcome") {
      const outcomes = {Inconclusive:"UnknownOutcome", StaleEvidence:"UnknownOutcome", ConfirmedNotExecuted:"Pending",
        ConfirmedSucceeded:"Recorded", ConfirmedFailed:"Refused"};
      assert.equal(to, outcomes[event], "unsafe exit from UnknownOutcome");
      if (to === "Pending") assert.match(guard, /no possible late commit/);
    }
    if (from === "CheckingCommit" && to === "Releasing") assert.equal(event, "Failed");
    if (from === "Checking" && ["Writing","Switching","Queued"].includes(to)) {
      assert.match(event, /^(ConfirmedNotExecuted|NotExecuted|Absent)$/);
      assert.match(guard, /no (possible )?(queued or )?late/);
    }
  }
  for (const scenario of w.scenarios) {
    const trace = JSON.stringify(scenario.events);
    assert.ok(!paths.has(trace) && scenario.name && scenario.expect && scenario.events.length, w.id);
    paths.add(trace);
    let state = w.initial;
    for (const event of scenario.events) {
      const key = state + "/" + event;
      assert.ok(seen.has(key), "unknown event " + key);
      covered.add(key);
      state = seen.get(key);
    }
    assert.equal(state, scenario.end, w.id + " " + scenario.name);
  }
  assert.deepEqual(covered, new Set(seen.keys()), "untested edge in " + w.id);
}

test("every edge has a deterministic trace and a concrete reference", () => {
  const files = new Map();
  function source(file) {
    if (!files.has(file)) files.set(file, readFileSync(new URL("../../../../../" + file, import.meta.url), "utf8"));
    return files.get(file);
  }
  for (const {id} of index) {
    const w = entry(id);
    assert.match(id, /^[a-z0-9-]+\.[a-z0-9-]+$/);
    assert.ok([w.owner, w.identity, w.invariant, w.recovery, w.reference.scope].every(s => s.length > 24));
    checkChart(w);
    assert.ok(source(w.reference.file).includes(w.reference.symbol), id);
    const filter = w.reference.command.split(" -k ")[1]?.replace(/^['"]|['"]$/g,"");
    assert.ok(filter && w.reference.command.includes(" test " + w.reference.test + " -k "), id);
    assert.ok([...source(w.reference.test).matchAll(/^test "([^"]+)"/gm)]
      .some(([,name]) => name.includes(filter)), "missing test for " + id);
    if (w.evidence !== "Design") assert.ok(w.excerpt, id);
    if (w.source) {
      assert.ok(w.source.url.startsWith("https://") && w.source.rule && w.source.section && w.source.boundary, id);
      assert.ok(markdown(id).includes(w.source.url), id);
    }
    assert.ok(markdown(id).includes(w.invariant));
    for (const link of w.related) assert.ok(entry(link.id) && link.id !== id);
    assert.equal(search({q:id,limit:1}).results[0]?.id,id);
  }
  assert.ok(index.length >= 400 && industries.length >= 30 && totalScenarios >= 4000);
  console.log(index.length, "entries,", totalScenarios, "scenarios,", patterns.length, "patterns");
});

// Give each reachable state its discovery number in deterministic event order.
// This ignores titles, state names, presentation order and implementation IDs.
function decisionSignature(chart) {
  const ids = new Map([[chart.initial,0]]);
  const decisions = [];
  for (const [state,n] of ids) {
    const outgoing = chart.edges.filter(e=>e[0]===state)
      .sort((a,b)=>a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    for (const [,event,,to] of outgoing) {
      if (!ids.has(to)) ids.set(to,ids.size);
      decisions.push([n,event,ids.get(to)]);
    }
  }
  return JSON.stringify(decisions);
}

test("dedicated decisions remain distinct after renaming states and reordering edges", () => {
  const seen = new Map();
  for (const {id,level,evidence} of index) {
    if (!["Specification","Composition"].includes(evidence)) continue;
    const chart = entry(id);
    if (evidence === "Specification") assert.ok(chart.source?.section,id);
    const key = level + " " + decisionSignature(chart);
    assert.ok(!seen.has(key), "same event decisions in " + id + " and " + seen.get(key));
    seen.set(key,id);
  }
  const sample = entry("fix.cancel-register");
  const renamed = {initial:"new_"+sample.initial, edges:sample.edges.toReversed()
    .map(([from,event,guard,to,action])=>["new_"+from,event,guard,"new_"+to,action])};
  assert.equal(decisionSignature(renamed),decisionSignature(sample));
});

test("systems compose tested workflows and link to machines in both directions", () => {
  const systems = search({q:"", level:"sYsTem", limit:100});
  assert.ok(systems.total >= 73);
  assert.ok(search({q:"",level:"Workflow"}).total >= 141);
  const symbols = new Set();
  const policies = new Set();
  for (const {id, level} of index) {
    const record = entry(id);
    if (["Specification","Composition"].includes(record.evidence)) {
      assert.ok(!symbols.has(record.reference.symbol), "shared dedicated reducer " + id);
      symbols.add(record.reference.symbol);
    }
    if (level === "Machine") assert.ok(entry(id).excerpt && entry(id).evidence !== "Design");
    if (level === "Design") assert.equal(entry(id).evidence,"Design");
    if (level !== "System" && level !== "Workflow") continue;
    const item = entry(id);
    assert.equal(item.evidence, "Composition");
    const policy = JSON.stringify([item.components.map(c=>c.id).sort(),item.initial,item.edges.map(([from,event,,to])=>[from,event,to]).sort()]);
    assert.ok(!policies.has(policy), "duplicate coordination policy " + id);
    policies.add(policy);
    const graph = item.architecture;
    assert.equal(graph.root, id);
    assert.equal(graph.nodes.length,new Set(graph.nodes.map(n=>n.id)).size);
    assert.ok(graph.nodes.some(n=>n.level === "Machine"));
    for (const node of graph.nodes) {
      assert.ok(graph.mermaid.includes(node.id));
      const children = entry(node.id).components.map(c=>c.id);
      assert.deepEqual(graph.links.filter(l=>l.parent === node.id).map(l=>l.child),children);
    }
    assert.ok(item.composition.storage && item.composition.failure && item.components.length >= 2);
    if (level === "System") assert.match(item.excerpt, /test "[A-Za-z]+ integration /);
    else assert.ok(item.usedBy.some(r => r.level === "System"), id);
    for (const part of item.components) {
      const child = entry(part.id);
      assert.equal(child.level, level === "System" ? "Workflow" : "Machine");
      assert.ok(child.excerpt && child.evidence !== "Design", part.id);
      assert.ok(part.contract && part.role && child.usedBy.some(p=>p.id === id));
      assert.ok(markdown(id).includes(part.id) && markdown(part.id).includes(id));
    }
  }
  assert.ok(entry("resilience.backoff").usedBy.some(w=>w.id === "sync-stack.drawing-intake"));
});

test("published lifecycle index accounts for every definition, guard and open-ended graph", async () => {
  async function get(path) {
    const response = await catalogueResponse(new Request("http://localhost"+path),path.split("/").at(-1));
    assert.equal(response.status,200,path);
    return response.json();
  }
  const manifest = await get("/catalogue/v1/manifest.json");
  assert.equal(manifest.lifecycles,"/catalogue/v1/lifecycles.json");
  const model = await get(manifest.lifecycles);
  assert.deepEqual(model.edgeFields,["from","action","to","permission"]);
  assert.deepEqual(model.releases,releases);
  const file = "apps/demo/tests/lifecycles/published_lifecycles_tests.blood";
  assert.equal(model.test,"BLOOD_NO_VERDICT_CACHE=1 blood --frozen test "+file);
  const source = readFileSync(new URL("../../../../../"+file,import.meta.url),"utf8");
  const expected = {
    sylius:["v2.3.6",13,107], plone:["6.2.4",6,37],
    helix:["helix-2.0.1",7,43], ros:["10.6.3",2,33],
  };
  const unclaimed = new Set();
  let transitions = 0;
  for (const [repo,{version,graphs,sha}] of Object.entries(model.releases)) {
    const rows = Object.values(graphs).reduce((n,g)=>n+g.edges.length,0);
    assert.deepEqual([version,Object.keys(graphs).length,rows],expected[repo],repo);
    assert.match(sha,/^[a-f0-9]{40}$/);
    transitions += rows;
    for (const name of Object.keys(graphs)) unclaimed.add(repo+"/"+name);
  }
  assert.equal(unclaimed.size,28);
  assert.equal(transitions,220);
  const aliases = {};
  const open = [];
  const limits = {
    "helix.role":{LEADER:"one leader",STANDBY:"the replica count"},
    "helix.online":{ONLINE:"the replica count"},
    "helix.bootstrap":{ONLINE:"the replica count"},
    "helix.schema":{MASTER:"the candidate count"},
    "helix.scheduled":{COMPLETED:"one completion"},
  };
  assert.equal(Object.keys(model.mappings).length,23);
  for (const [id,binding] of Object.entries(model.mappings)) {
    const {repo,model:name} = binding;
    assert.ok(unclaimed.delete(repo+"/"+name),id);
    const release = model.releases[repo];
    const graph = release.graphs[name];
    const url = key=>"https://github.com/"+release.repo+"/blob/"+release.sha+"/"+release.graphs[key].file;
    const row = entry(id);
    assert.equal(row.level,"Machine",id);
    assert.equal(row.reference.file,file,id);
    assert.equal(row.initial,graph.initial,id);
    assert.equal(row.source.url,url(name),id);
    assert.deepEqual(binding.limits,limits[id] ?? {},id);
    const terminal = graph.states.filter(s=>!graph.edges.some(([from])=>from===s));
    assert.deepEqual([...row.terminals].sort(),terminal,id);
    if (!terminal.length) open.push(id);
    assert.deepEqual(row.lifecycle,{
      repo:release.repo, version:release.version, sha:release.sha, model:name,
      aliases:binding.aliases.map(url), limits:binding.limits, openEnded:!terminal.length,
    },id);
    if (binding.aliases.length) aliases[id] = binding.aliases;
    for (const alias of binding.aliases) {
      assert.ok(unclaimed.delete(repo+"/"+alias),alias);
      const copy = release.graphs[alias];
      assert.notEqual(copy.file,graph.file);
      assert.deepEqual(copy,{...graph,file:copy.file},alias);
    }
    // Match by origin and action. Two differently authorised events can reach the same state.
    const edges = new Map(row.edges.map(edge=>[edge[0]+"/"+edge[1],edge]));
    assert.equal(edges.size,row.edges.length,id);
    for (const [from,action,to,permission] of graph.edges) {
      const key = from+"/"+action;
      const edge = edges.get(key);
      assert.ok(edge,id+" "+key);
      assert.equal(edge[3],to,id+" "+key);
      if (repo==="plone") assert.ok(permission && edge[2].includes(permission),id+" "+key);
      else assert.equal(permission,"");
      if (binding.limits[to]) assert.ok(edge[2].includes(binding.limits[to]),id+" "+key);
      edges.delete(key);
    }
    assert.deepEqual([...edges.keys()].sort(),["Gap","WrongCase"].map(event=>row.initial+"/"+event),id);
    for (const edge of edges.values()) assert.equal(edge[3],row.initial,id);
    checkChart(row);
  }
  assert.deepEqual(aliases,{
    "sylius.order":["sylius_order_order"], "sylius.request":["sylius_payment_request_payment"],
    "sylius.parcel":["sylius_shipment_shipping"],
  });
  assert.deepEqual(open.sort(),["plone.folder","plone.intranet","plone.intranet-folder","plone.item","plone.publication","sylius.promotion"]);
  assert.equal(model.companions.length,2);
  for (const {repo,model:name,reason} of model.companions) {
    assert.ok(reason && unclaimed.delete(repo+"/"+name),name);
  }
  assert.equal(unclaimed.size,0);
  const fixed = releases.plone.graphs.one_state_workflow;
  assert.deepEqual(fixed.states,["published"]);
  assert.deepEqual(fixed.edges,[]);
  const {MasterSlave,LeaderStandby} = releases.helix.graphs;
  const rename = value=>({MASTER:"LEADER",SLAVE:"STANDBY"})[value] ?? value;
  assert.equal(MasterSlave.initial,LeaderStandby.initial);
  assert.deepEqual(MasterSlave.edges.map(edge=>edge.map(rename)).sort(),[...LeaderStandby.edges].sort());
  assert.match(source,/test "FixedPublication /);
  assert.match(source,/test "ArchiveMaster /);
});

test("Plone publication includes the SQLite reopen test for conflicting actions", () => {
  const row = entry("plone.publication");
  const recovery = row.durability;
  assert.equal(recovery.file,"apps/demo/tests/domains/publication_recovery_tests.blood");
  assert.ok(recovery.command.endsWith(recovery.file+" -k EditionNotice"));
  assert.equal(recovery.excerpt.trim(),readFileSync(new URL("../../../../../"+recovery.file,import.meta.url),"utf8").trim());
  assert.equal(recovery.excerpt.match(/sqlite\.Store\.open\(path\)/g)?.length,2);
  assert.match(recovery.excerpt,/test "EditionNotice /);
  assert.match(recovery.excerpt,/replay\.transition\.is_ignored\(\)/);
  assert.match(recovery.excerpt,/conflict\.transition\.is_rejected\(\)/);
  assert.ok(markdown(row.id).includes(recovery.excerpt));
});

test("OFBiz lifecycles preserve published moves and differ even without status names", () => {
  const shapes = new Set();
  let transitions = 0;
  for (const {id} of ofbizMachines) {
    const {initial, source, edges} = entry(id);
    const table = tables[source.section.split(" ")[0]];
    assert.equal(source.url, "https://github.com/apache/ofbiz-framework/blob/" + ofbizRelease + "/" + table.file);
    // Independently traverse all published pairs starting at this snapshot.
    const pending = [initial], reached = new Set(), expected = [];
    while (pending.length) {
      const status = pending.pop();
      if (reached.has(status)) continue;
      reached.add(status);
      for (const [from,to] of table.edges) if (from === status) {
        expected.push([from,to,to]);
        pending.push(to);
      }
    }
    const actual = edges.filter(e => !["Gap","WrongCase"].includes(e[1]));
    assert.deepEqual(actual.map(([from,event,,to])=>[from,event,to]).sort(),expected.sort(),id);
    transitions += expected.length;
    // Different rooted degree multisets rule out relabelled copies.
    const degrees = [...reached].map(s => [s === initial,
      actual.filter(e=>e[0]===s).length, actual.filter(e=>e[3]===s).length]);
    const key = JSON.stringify(degrees.sort());
    assert.ok(!shapes.has(key), "indistinguishable status graph " + id);
    shapes.add(key);
  }
  assert.equal(shapes.size,29);
  assert.equal(transitions,269);
  const recovery = entry("ofbiz.sales-close").durability;
  assert.equal(recovery.file,"apps/demo/tests/domains/ofbiz_recovery_tests.blood");
  assert.match(recovery.excerpt,/test "SalesCut recovers/);
});

test("the source index covers every pinned status change and keeps declarations separate", async () => {
  const api = await catalogueResponse(new Request("http://localhost/ofbiz.json"),"ofbiz.json");
  assert.equal(api.status,200);
  const model = await api.json();
  assert.deepEqual(model,entry("ofbiz.status-change").ofbiz);
  assert.equal(entry(model.ruleMachine).reference.symbol,"ObRuleMatch");
  assert.ok(model.ruleSources.every(url=>url.includes(ofbizRelease)));
  assert.deepEqual(model.counts,{types:86,statuses:318,changes:360,framework:330,plugins:30,crossType:19,serviceRules:337,entityRules:50});
  const {items,files,changes,types,rawRows} = model.statuses;
  assert.deepEqual(rawRows,{framework:331,plugins:30});
  const pairs = new Set();
  for (const {before,after,file} of changes) {
    assert.ok(types[items[before].type] && types[items[after].type]);
    assert.ok(files[file].url.includes(files[file].module==="framework" ? ofbizRelease : model.statuses.plugins));
    const pair = before+"/"+after;
    assert.ok(!pairs.has(pair),pair);
    pairs.add(pair);
  }
  assert.ok(!pairs.has("PARTY_ENABLED/LEAD_CONVERTED"));
  for (const graph of ofbizMachines) {
    for (const [from,action,,to] of graph.edges)
      if (!["WrongCase","Gap"].includes(action)) assert.ok(pairs.has(from+"/"+to));
  }
  for (const group of [model.services,model.entities]) {
    assert.equal(group.rules.length,group.counts.rules);
    assert.equal(new Set(group.rules.map(r=>r.id)).size,group.rules.length);
    for (const rule of group.rules) {
      const anchor = new URL(rule.url).hash.match(/^#L(\d+)-L(\d+)$/);
      assert.equal(Number(anchor[1]),rule.line);
      assert.ok(Number(anchor[2]) >= (rule.steps.at(-1)?.line ?? rule.line));
      assert.ok(rule.url.includes(rule.plugin ? model.statuses.plugins : ofbizRelease));
      assert.ok(rule.steps.every((step,i)=>step.line>= (i ? rule.steps[i-1].line : rule.line)));
    }
  }
  const page = query=>ofbizPage(new Request("http://localhost/ofbiz?"+query));
  assert.equal(page("").total,1151);
  for (const [kind,count] of Object.entries({moves:360,types:86,statuses:318,services:337,entities:50})) {
    let rows = [];
    for (let offset=0;offset<count;offset+=25) {
      const result = page("kind="+kind+"&offset="+offset);
      assert.equal(result.total,count);
      rows = rows.concat(result.results);
    }
    assert.equal(new Set(rows.map(r=>r.title+"|"+r.sources[0].url)).size,count);
  }
  assert.equal(page("kind=services&scope=example").total,3);
  assert.equal(page("scope=disabled").total,4);
  assert.equal(page("kind=moves&scope=plugin").total,30);
  assert.equal(page("kind=moves&q=CRQ_COMPLETED+CRQ_REOPENED&scope=core").total,0);
  assert.equal(page("kind=statuses&q=WEPR_COMPLETE").results[0].detail.includes("No listed moves"),true);
  for (const query of ["kind=unknown","q=a&q=b","offset=1","scope=x","offset=99950","kind=__proto__"])
    assert.throws(()=>page(query),e=>e.status===400);
});

test("each direct citation links back to its record and any parent systems", async () => {
  const response = await catalogueResponse(new Request("http://localhost/publications.json"),"publications.json");
  const {publishers,sources} = await response.json();
  assert.equal(publishers,new Set(sources.map(r=>r.publisher)).size);
  const seen = new Set();
  for (const source of sources) {
    const workflows = new Set(), systems = new Set();
    for (const {id,evidence,section} of source.records) {
      const r = entry(id);
      assert.ok(!seen.has(id));
      seen.add(id);
      assert.equal(r.source.url,source.url);
      assert.equal(r.source.section,section);
      assert.equal(r.evidence,evidence);
      for (const p of r.usedBy) {
        workflows.add(p.id);
        for (const root of entry(p.id).usedBy) systems.add(root.id);
      }
    }
    assert.deepEqual(new Set(source.workflows),workflows);
    assert.deepEqual(new Set(source.systems),systems);
  }
  assert.deepEqual(seen,new Set(index.filter(r=>entry(r.id).source).map(r=>r.id)));
});

test("pagination bindings are distinct without service names, operation IDs or version labels", () => {
  const signatures = new Set();
  for (const row of index.filter(w => w.evidence === "Pagination")) {
    const {pagination:r, source, level, reference} = entry(row.id);
    assert.equal(level, "Machine");
    assert.equal(reference.symbol, "PageRule");
    assert.equal(r.id, row.id);
    assert.match(r.publication, /\/blob\/[0-9a-f]{40}\//);
    assert.equal(source.url, r.publication);
    assert.ok(r.inputToken && r.outputToken && r.items && !r.required.includes(r.inputToken));
    const key = JSON.stringify([[...r.required].sort(),r.inputToken,r.outputToken,
      r.items,r.mandatory,r.pageSize,[...r.partial].sort()]).toLowerCase();
    assert.ok(!signatures.has(key), row.id);
    signatures.add(key);
  }
  assert.ok(signatures.size >= 3690);
  assert.equal(search({q:"",evidence:"Pagination"}).total, signatures.size);
  assert.ok(entry("pages.aws-dynamodb-list-tables").usedBy.some(w => w.id === "mirror.table-collection"));
});

test("contract IDs and provider releases alone do not qualify a new operation", () => {
  const signatures = new Set();
  for (const row of index) {
    if (row.level !== "Contract") continue;
    const {contract:c, source} = entry(row.id);
    assert.match(source.url, /\/blob\/[0-9a-f]{40}\//);
    assert.equal(c.publication,source.url);
    assert.equal(c.operation,row.id);
    const signature = JSON.stringify([c.required.map(k=>k.toLowerCase()), c.receipts.map(k=>k.toLowerCase()), c.tracking, c.values, !!c.token]);
    assert.ok(!signatures.has(signature), row.id);
    signatures.add(signature);
  }
  assert.ok(signatures.size >= 8842);
});

test("ordered polling decisions are unique and match the pinned acceptor outcomes", () => {
  const signatures = new Set();
  const target = {success:"Succeeded",failure:"Failed",retry:"Waiting"};
  for (const {id,evidence,level} of index) {
    if (evidence !== "Waiter") continue;
    const {waiter:w,edges,source} = entry(id);
    assert.equal(level,"Machine");
    assert.equal(w.id,id);
    assert.equal(w.publication,source.url);
    assert.match(w.publication,/\/blob\/[a-f0-9]{40}\//);
    assert.ok(w.minDelay > 0 && w.maxDelay >= w.minDelay);
    const signature = JSON.stringify(w.acceptors);
    assert.ok(!signatures.has(signature),id);
    signatures.add(signature);
    const matches = edges.filter(([,event])=>event.startsWith("Match"));
    assert.equal(matches.length,w.acceptors.length,id);
    for (const [i,a] of w.acceptors.entries()) {
      assert.ok(matches[i][1].startsWith("Match" + (i+1) + "_"));
      assert.equal(matches[i][3],target[a.state]);
    }
    const fallback = event=>edges.find(e=>e[1]===event)?.[3];
    assert.equal(fallback("OtherOutput"),w.acceptors.some(a=>a.kind==="success" && a.expected==="true") ? undefined : "Waiting");
    assert.equal(fallback("OtherError"),w.acceptors.some(a=>a.kind==="success" && a.expected==="false") ? undefined : "Failed");
  }
  assert.ok(signatures.size >= 331);
});

test("blind retries, non-determinism and missing traces fail validation", () => {
  const w = structuredClone(entry("payments.card-capture"));
  const retry = w.edges.find(e => e[1] === "Inconclusive");
  retry[3] = "Pending";
  assert.throws(() => checkChart(w), /unsafe exit/);
  retry[3] = "UnknownOutcome";
  w.edges.push(retry);
  assert.throws(() => checkChart(w), /ambiguous event/);
  w.edges.pop();
  w.scenarios = w.scenarios.filter(s => !s.events.includes("Stale"));
  assert.throws(() => checkChart(w), /untested edge/);
});

test("TigerBeetle banking patterns expose verified ledger rules and keep recovery read-only", () => {
  const cases = ["tigerbeetle.transfer-recovery","tigerbeetle.card-authorisation","tigerbeetle.liquidity-sweep","tigerbeetle.fx-settlement"];
  for (const q of ["TigerBeetle", "tiger beetle patterns", "banking patterns", "double entry ledger"]) {
    const rows = search({q,level:"System",industry:"Banking"}).results;
    for (const id of cases) assert.ok(rows.some(r=>r.id===id),q+" missing "+id);
  }
  for (const [level,minimum] of [["Machine",21],["Workflow",8],["System",4]]) {
    const rows = search({q:"TigerBeetle",level,limit:100}).results;
    assert.ok(rows.length >= minimum);
    for (const row of rows) {
      const record = entry(row.id);
      checkChart(record);
      if (level === "Machine") assert.equal(new URL(record.source.url).hostname,"docs.tigerbeetle.com");
    }
  }
  const root = entry(cases[0]);
  assert.match(root.durability.excerpt,/test "TigerRecovery /);
  assert.match(root.durability.excerpt,/recover_expired_intents/);
  assert.match(root.durability.excerpt,/reconcile_intent/);
  assert.deepEqual(root.edges.filter(e=>e[0]==="Parked").map(e=>e[3]).sort(),["Parked","Recorded","Review"]);
  assert.equal(root.edges.filter(e=>e[3]==="Issued").length,1);
  assert.deepEqual(root.scenarios.find(s=>s.name==="Lost reply after dispatch").events,["Reserve","Lost","Inconclusive","Reconcile"]);
});
