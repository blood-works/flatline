import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { entry, index, markdown, totalScenarios } from "../src/catalogue/library.ts";
import { industries, patterns, evidence, search } from "../src/catalogue/search.ts";
import { cataloguePage, catalogueResponse } from "../src/server/catalogue.server.ts";
import { ofbizMachines } from "../src/catalogue/stacks/ofbizStack.ts";
import { tables, ofbizRelease } from "../src/catalogue/generated/ofbizTables.ts";
import { ofbizPage } from "../src/server/ofbizPage.server.ts";
import { releases } from "../src/catalogue/generated/lifecycleTables.ts";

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
    if (!files.has(file)) files.set(file, readFileSync(new URL("../../../" + file, import.meta.url), "utf8"));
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
  const source = readFileSync(new URL("../../../"+file,import.meta.url),"utf8");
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
  assert.equal(recovery.excerpt.trim(),readFileSync(new URL("../../../"+recovery.file,import.meta.url),"utf8").trim());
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

test("downloaded component bundles include every reachable decision and its actual Blood excerpt once", async () => {
  for (const {id,evidence} of index) {
    if (evidence !== "Composition") continue;
    const name = id + ".bundle.json";
    const response = await catalogueResponse(new Request("http://localhost/" + name),name);
    assert.equal(response.status,200);
    assert.ok(response.headers.get("content-disposition").includes(name));
    const {root,architecture,records,sources} = await response.json();
    assert.equal(root,id);
    assert.deepEqual(records.map(w=>w.id),entry(id).architecture.nodes.map(n=>n.id));
    assert.deepEqual(architecture,entry(id).architecture);
    assert.equal(new Set(sources.map(s=>s.code)).size,sources.length);
    for (const item of records) {
      const original = entry(item.id);
      assert.deepEqual(item.scenarios,original.scenarios);
      assert.deepEqual(item.edges,original.edges);
      assert.deepEqual(item.source,original.source);
      assert.deepEqual(item.pagination,original.pagination);
      assert.deepEqual(item.waiter,original.waiter);
      assert.deepEqual(item.reference,original.reference);
      assert.deepEqual(item.lifecycle,original.lifecycle);
      assert.deepEqual(item.durability,original.durability);
      assert.equal(sources[item.sourceIndex].file,original.reference.file);
      assert.ok(sources[item.sourceIndex].code.includes(original.excerpt));
    }
  }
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

test("search retrieves the relevant decision, including symptom and implementation terms", () => {
  const queries = {
    "banking systems":"banking.transfer-desk",
    "healthcare systems":"healthcare.referral-register",
    "defense communication systems":"staff.notice-service",
    "defence communication systems":"circular.register",
    "api sync systems":"mirror.analytics-inventory",
    "webdav state machines":"collection.report-discovery",
    "manufacturing systems":"manufacturing.job-evidence",
    "ERP workflows":"erp.count-intake",
    "worker died after debit":"payments.account-transfer",
    "duplicate payment":"payments.account-transfer",
    "reconcile_intent":"payments.account-transfer",
    "lost debit":"payments.account-transfer",
    "refund race":"payments.partial-refund",
    "payout discrepancy":"payments.payout-reconciliation",
    "stock arrives twice":"retail.backorder-allocation",
    "carrier lost tracking":"retail.carrier-handover",
    "order fulfillment":"retail.order-fulfilment",
    "human OCR":"documents.review-and-index",
    "out of order approval":"documents.approval-revision",
    "stale publish":"documents.publication-withdrawal",
    "fan out fan in":"data.partitioned-import",
    "DLQ batch":"data.partitioned-import",
    "crash after write":"data.incremental-sync",
    "rebuild watermark":"data.projection-rebuild",
    "bill of materials":"manufacturing.bill-of-materials-release",
    "pallet return journey":"logistics.return-journey-booking",
    "regional failover":"cloud.regional-database-failover",
    "payroll salary":"payroll.salary-payment-instruction",
    "port mobile number":"telecoms.mobile-number-port",
    "airtime satellite":"communications.satellite-airtime-reservation",
    "stock preorder":"wholesale.preorder-stock-commitment",
    "transactional outbox loyalty":"retail.loyalty-purchase-delivery",
    "goods receipt purchase":"erp.goods-receipt-matching",
  };
  for (const [q, expected] of Object.entries(queries)) {
    const hits = search({q,limit:3}).results;
    assert.ok(hits.some(h => h.id === expected), q + " → " + hits.map(h => h.id));
  }
  assert.equal(search({q:"lost debit", industry:"Manufacturing"}).total, 0);
  for (const group of evidence) {
    const rows = search({q:"",evidence:group});
    assert.ok(rows.total && rows.results.every(r => r.evidence === group));
  }
});

test("agent endpoints apply strict pagination and stable formats", async () => {
  const machines = cataloguePage(new Request("http://localhost/statecharts/catalogue?level=Machine&offset=25"));
  let machineCount = 0;
  for (const link of machines.machineLinks) {
    const filtered = cataloguePage(new Request(new URL(link.href,"http://localhost")));
    assert.equal(filtered.total.toLocaleString("en-GB"), link.count);
    machineCount += filtered.total;
    assert.ok(filtered.results.every(row=>row.evidence === filtered.query.evidence));
    assert.equal(filtered.query.offset, 0);
  }
  assert.equal(machineCount, machines.total);
  const request = (name, query = "") => catalogueResponse(new Request("http://localhost/" + name + query), name);
  for (const q of ["?limit=0", "?limit=101", "?offset=-1", "?industry=nope", "?level=bogus", "?q=" + "x".repeat(257)]) {
    assert.equal((await request("search",q)).status,400,q);
  }
  const page = await (await request("search","?offset=20&limit=4")).json();
  const manifest = await (await request("manifest.json")).json();
  const coverage = await (await request("coverage.json")).json();
  assert.equal(coverage.industries.length,industries.length);
  assert.equal(coverage.industries.reduce((sum,row)=>sum+row.entries,0),index.length);
  for (const row of coverage.industries) {
    assert.equal(Object.values(row.levelCounts).reduce((sum,n)=>sum+n,0),row.entries);
    assert.equal(Object.values(row.evidenceCounts).reduce((sum,n)=>sum+n,0),row.entries);
    assert.equal(row.entries,search({q:"",industry:row.industry}).total);
  }
  assert.equal(Object.values(manifest.levelCounts).reduce((n,c)=>n+c,0),index.length);
  for (const [level,n] of Object.entries(manifest.levelCounts)) assert.equal(n,search({q:"",level}).total);
  assert.deepEqual(await (await request("search","?level=system")).json(),search({q:"", level:"System"}));
  const guide = await (await request("sync.json")).json();
  assert.equal(await (await request("sync-stack.drawing-release.architecture.mmd")).text(),
    entry("sync-stack.drawing-release").architecture.mermaid);
  assert.equal((await request("resilience.backoff.architecture.mmd")).status,404);
  assert.equal((await request("resilience.backoff.bundle.json")).status,404);
  assert.ok(guide.groups.every(group=>group.rows.length && group.rows.every(row=>entry(row.id))));
  assert.match(guide.example.excerpt,/DriveChangeMachine/);
  assert.deepEqual(page, search({q:"",offset:20,limit:4}));
  const id = "payments.account-transfer";
  assert.deepEqual(await (await request(id+".json")).json(),entry(id));
  assert.equal(await (await request(id+".md")).text(),markdown(id));
  assert.equal(await (await request(id+".mmd")).text(),entry(id).mermaid);
  assert.equal((await request("unknown.md")).status,404);
  assert.equal((await request(id + ".html")).status,404);
});

test("every scenario has a scoped agent brief with the original test and trace", async () => {
  const { agentBrief } = await import("../src/catalogue/brief.ts");
  let checked = 0;
  for (const { id } of index) {
    const item = entry(id);
    const names = new Set();
    for (const scenario of item.scenarios) {
      assert.ok(!names.has(scenario.name), id + " ambiguous scenario " + scenario.name);
      names.add(scenario.name);
      const brief = agentBrief(item, scenario);
      assert.equal(brief.reference.command, item.reference.command);
      assert.equal(brief.evidence, item.evidence);
      assert.equal(brief.scope, item.scope);
      assert.equal(brief.storage, item.composition?.storage);
      assert.equal(brief.failure, item.composition?.failure);
      assert.equal(brief.resources.bundle, item.composition ? "/catalogue/v1/" + id + ".bundle.json" : undefined);
      assert.equal(brief.resources.architecture, item.composition ? "/catalogue/v1/" + id + ".architecture.mmd" : undefined);
      assert.ok(brief.guides.length && brief.limits.length);
      assert.deepEqual(brief.scenario.steps.map(s => s.event), scenario.events, id);
      assert.equal(brief.scenario.steps.at(-1).to, scenario.end, id);
      assert.equal(brief.scenario.expect, scenario.expect);
      checked++;
    }
  }
  assert.equal(checked, totalScenarios);
});

test("database index links each published observation to a tested gated path", async () => {
  async function get(name) {
    const r = await catalogueResponse(new Request("http://localhost/catalogue/v1/" + name), name);
    assert.equal(r.status, 200, name);
    return r.json();
  }
  const manifest = await get("manifest.json");
  assert.equal(manifest.databases, "/catalogue/v1/databases.json");
  const db = await get("databases.json");
  const {machines,workflows,systems} = db.counts;
  assert.ok(machines >= 500 && workflows >= 200 && systems >= 30);
  assert.ok(new Set(db.systems.map(s=>s.engine)).size >= 14);
  assert.equal(search({q:"", industry:db.industry, level:"System"}).total,systems);
  assert.equal(search({q:"", industry:db.industry, level:"Workflow"}).total,workflows);
  assert.equal(search({q:"", industry:db.industry, level:"Machine"}).total,machines);
  const registered = new Set();
  const predicates = new Set();
  const journal = readFileSync(new URL("../../../apps/demo/tests/domains/database_journal_tests.blood",import.meta.url),"utf8").trimEnd();
  function inspect(row,level) {
    assert.ok(!registered.has(row.id),row.id);
    registered.add(row.id);
    const item=entry(row.id);
    assert.equal(item.level,level);
    assert.equal(item.title,row.title);
    assert.equal(item.industry, db.industry);
    assert.equal(item.support.code,journal);
    assert.ok(item.excerpt.includes("verify_db_stage("));
    assert.ok(item.excerpt.includes("db_guard(m.initial(), s, e)"));
    assert.ok(item.excerpt.includes("db_stale("));
    const stale=item.edges.filter(e=>e[1]==="StaleGeneration");
    assert.equal(stale.length,1);
    assert.equal(stale[0][3],item.initial);
    return item;
  }
  function composition(row,children,level) {
    const parent=inspect(row,level);
    assert.deepEqual(parent.components.map(c=>c.id), children.map(c=>c.id));
    let state=parent.initial;
    for(const child of children) {
      const source=entry(child.id);
      assert.ok(parent.excerpt.includes(source.reference.symbol+".outcomes()"),child.id);
      const edges=parent.edges.filter(e=>e[0]===state && e[1]!=="StaleGeneration");
      assert.deepEqual(new Set(edges.map(e=>e[1])),new Set(source.terminals));
      const pass=child.pass ?? source.terminals.find(t=>t.endsWith("Complete"));
      assert.ok(pass && source.terminals.includes(pass));
      const next=edges.find(e=>e[1]===pass)[3];
      for (const [,event,guard,to] of edges) {
        assert.ok(guard.includes(child.id+" reports "+event+" "));
        if (event!==pass) {
          assert.ok(parent.terminals.includes(to) && to!==next && to.startsWith("StoppedAt"),child.id);
        }
      }
      state=next;
    }
    assert.ok(parent.terminals.includes(state) && state.endsWith("Complete"));
  }
  for (const system of db.systems) {
    assert.ok(system.engine && system.edition);
    composition(system,system.workflows,"System");
    const bundle=await get(system.bundle.split("/").at(-1));
    assert.equal(bundle.root,system.id);
    assert.equal(bundle.support.code,journal);
    for(const flow of system.workflows) {
      composition(flow,flow.machines,"Workflow");
      for(const rule of flow.machines) {
        const m=inspect(rule,"Machine");
        assert.equal(m.evidence,"Specification");
        assert.equal(m.source.url,rule.url);
        assert.equal(m.source.section,rule.section);
        assert.equal(new URL(rule.url).protocol,"https:");
        const guards=m.edges.filter(e=>e[1]!=="StaleGeneration").map(e=>e[2].trim().toLowerCase()).sort();
        assert.equal(guards.length,new Set(guards).size,m.id);
        assert.ok(!predicates.has(JSON.stringify(guards)),m.id);
        predicates.add(JSON.stringify(guards));
        assert.equal(m.edges[0][3],rule.pass);
      }
    }
  }
  assert.deepEqual(registered,new Set(index.filter(r=>r.industry===db.industry).map(r=>r.id)));
  assert.equal(predicates.size,machines);
  const verdict = entry("db.pg-write-verdict");
  assert.ok(verdict.durability.excerpt.includes("DbCommitRecovery"));
  assert.ok(verdict.durability.excerpt.includes("reconcile_intent"));
  const unknown=verdict.scenarios.find(s=>s.events.includes("CommitUnknown"));
  assert.ok(unknown.end.startsWith("StoppedAt"));
  for(const [q,id] of [["40001","db.pg-abort-kind"],["SKIP LOCKED","db.pg-batch-lock"],
    ["SQLITE_BUSY","db.sqlite-commit-busy"],["UnknownTransactionCommitResult","db.mongo-commit-unpin"]]) {
    assert.ok(search({q,industry:db.industry}).results.some(item=>item.id===id),q);
  }
});

test("treasury separates bank, FX, payout and accounting evidence through a late failure", async () => {
  const get=async name=>{
    const result=await catalogueResponse(new Request("http://localhost/catalogue/v1/"+name),name);
    assert.equal(result.status,200,name);
    return result.json();
  };
  const manifest=await get("manifest.json");
  assert.equal(manifest.finance,"/catalogue/v1/finance.json");
  const finance=await get("finance.json");
  const ids=new Set(), workflows=new Set(), machines=new Set();
  for (const system of finance.systems) {
    ids.add(system.id);
    assert.equal(system.test,entry(system.id).reference.command);
    assert.equal(system.summary,entry(system.id).summary);
    assert.deepEqual(entry(system.id).components.map(w=>w.id),system.workflows.map(w=>w.id));
    for(const w of system.workflows){
      workflows.add(w.id);
      assert.equal(w.bundle,"/catalogue/v1/"+w.id+".bundle.json");
      assert.equal(w.test,entry(w.id).reference.command);
      assert.deepEqual(entry(w.id).components.map(m=>m.id),w.machines.map(m=>m.id));
      for (const m of w.machines) {
        const record=entry(m.id);
        assert.equal(record.evidence,"Specification");
        assert.equal(m.test,record.reference.command);
        assert.equal(m.publisher,record.source.publisher);
        assert.equal(m.rule,record.source.rule);
        assert.equal(m.boundary,record.source.boundary);
        assert.ok(system.providers.includes(m.publisher));
        assert.ok(finance.providers.find(p=>p.publisher===m.publisher).systems.includes(system.id));
        assert.equal(m.url,record.source.url);
        assert.equal(m.section,record.source.section);
        machines.add(m.id);
      }
    }
  }
  assert.deepEqual(finance.counts,{systems:ids.size,workflows:workflows.size,machines:machines.size});
  assert.ok(ids.size>=24 && workflows.size>=45 && machines.size>=114);
  const results=search({q:"treasury",level:"System",limit:100}).results.map(r=>r.id);
  for(const id of ids) assert.ok(results.includes(id),id);
  for(const [q,id] of [["accounting integrations","accounting.payment-register"],["FX settlement","fx.correspondent-settlement"],
    ["Plaid","banking.feed-reconciliation"],["Airwallex","fx.wallet-exchange"],
    ["multi currency batch payments","airwallex.batch-payments"],["bidirectional ERP sync","xero.contact-sync"],
    ["Xero bank reconciliation","finance.batch-reconciliation"],["Airwallex FX settlement","fx.postfunded-settlement"],
    ["multi currency payments","wise.multi-currency-transfer"],["bank reconciliation","banking.stripe-reconciliation"],
    ["ERP sync","erp.business-central-sync"],["ERPNext","erpnext.receivable-sync"]]) {
    assert.ok(search({q,level:"System"}).results.some(row=>row.id===id),q);
  }
  const root=entry(finance.root);
  const pack=await get(finance.example.split("/").at(-1));
  assert.equal(pack.root,"finance.supplier-settlement");
  assert.deepEqual(root.components.map(c=>c.id), ["banking.posted-entry","fx.conversion-settlement","fx.payout-evidence","accounting.payment-readback"]);
  assert.match(pack.records[0].durability.excerpt,/supplier_current/);
  for (const name of ["verify_fx_receipt","verify_bank_debit","verify_xero_receipt","verify_payout"]) {
    assert.ok(pack.sources.some(s=>s.code.includes("fn "+name+"(")),name);
    assert.ok(root.excerpt.includes("= "+name+"()"),name);
  }
  const complete=root.scenarios.filter(s=>s.end==="Matched");
  assert.equal(new Set(complete.map(s=>s.events.join(" "))).size,24);
  const facts=["BankDebit","BillApplied","PayoutPaid","WalletSettled"];
  for(const {events} of complete) {
    assert.deepEqual(events.toSorted(),facts);
    let state=root.initial;
    for(const [i,e] of events.entries()){
      const from=root.edges.filter(row=>row[0]===state);
      assert.ok(from.some(row=>row[1]==="Dispute" && row[3]==="Review"));
      state=from.find(row=>row[1]===e)[3];
      assert.equal(state==="Matched",i===3);
    }
  }
  assert.equal(root.scenarios.filter(s=>s.end==="Review").length,16);
  assert.deepEqual(root.scenarios.find(s=>s.name==="Late payout failure").events,
    ["BankDebit","WalletSettled","PayoutPaid","BillApplied","Dispute"]);
  assert.deepEqual(root.edges.filter(e=>e[0]==="Matched").map(e=>e[3]),["Review"]);
  assert.ok(!root.terminals.includes("Matched"));
  assert.ok(!entry("fx.payout-delivery").terminals.includes("Paid"));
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

test("interbank close links the payment rail, double-entry journal and independent statement", async () => {
  const id = "banking.interbank-close";
  const path = id+".bundle.json";
  const pack = await (await catalogueResponse(new Request("http://localhost/catalogue/v1/"+path),path)).json();
  const root = pack.records[0];
  assert.equal(root.id,id);
  assert.deepEqual(pack.architecture.links.filter(l=>l.parent===id).map(l=>l.child),["fedwire.confirm-wire","tigerbeetle.journal-posting",
    "tigerbeetle.journal-reconciliation","camt.statement-footing","camt.ledger-match"]);
  const decisions = pack.records.filter(r=>r.level==="Machine");
  assert.deepEqual(new Set(decisions.map(m=>m.source.publisher)),new Set(["SEB","Federal Reserve Financial Services","TigerBeetle"]));
  assert.equal(new Set(decisions.map(m=>m.id)).size,14);
  assert.match(root.durability.excerpt,/test "InterbankRestart /);
  assert.match(root.durability.excerpt,/!wire_close_current/);
  const traces = root.scenarios.filter(s=>s.end==="Reconciled");
  assert.equal(traces.length,6);
  for (const s of traces) assert.deepEqual([...s.events].sort(),["Journal","Statement","Wire"]);
  assert.equal(root.scenarios.find(s=>s.name==="Late statement reversal").end,"Review");
  for (const [q,expected] of [["interbank settlement",id],["camt.053","camt.statement-control"],
    ["Fedwire","fedwire.customer-settlement"],["pacs.004","fedwire.return-case"],
    ["double entry accounting","tigerbeetle.journal-system"],["fee correction","tigerbeetle.fee-correction"]]) {
    assert.ok(search({q,level:"System",limit:5}).results.some(r=>r.id===expected),q);
  }
});

test("finance bundles keep source rules, disputed amounts and correction paths with each system", async () => {
  const cases = [
    ["tigerbeetle.journal-system","TigerBeetle","Late proof","Recorded",["tigerbeetle.journal-posting","tigerbeetle.journal-reconciliation"]],
    ["tigerbeetle.fee-correction","TigerBeetle","Recovered adjustment","Closed",["tigerbeetle.correction-draft","tigerbeetle.correction-audit"]],
    ["fedwire.customer-settlement","Federal Reserve Financial Services","Receiver delay","Settled",["fedwire.prepare-wire","fedwire.confirm-wire"]],
    ["fedwire.return-case","Federal Reserve Financial Services","Recovered credit","Returned",["fedwire.request-return","fedwire.resolve-return"]],
    ["camt.statement-control","SEB","Offsetting differences","Review",["camt.statement-footing","camt.ledger-match"]],
    ["tigerbeetle.transfer-recovery","TigerBeetle","Lost reply after dispatch","Recorded",["tigerbeetle.transfer-intake","tigerbeetle.posting-proof"]],
    ["tigerbeetle.card-authorisation","TigerBeetle","Partial capture","Captured",["tigerbeetle.place-hold","tigerbeetle.resolve-hold"]],
    ["tigerbeetle.liquidity-sweep","TigerBeetle","Late zero","Closed",["tigerbeetle.sweep-preflight","tigerbeetle.sweep-readback"]],
    ["tigerbeetle.fx-settlement","TigerBeetle","Liquidity refusal","Refused",["tigerbeetle.fx-instructions","tigerbeetle.fx-receipt"]],
    ["airwallex.batch-payments","Airwallex","Late payout failure","Review",["airwallex.batch-submission","airwallex.batch-reconciliation"]],
    ["fx.postfunded-settlement","Airwallex","Late conversion reversal","Review",["fx.funding-watch","fx.wallet-postings"]],
    ["xero.contact-sync","Xero","Concurrent edits","Paused",["xero.contact-pull","xero.contact-push"]],
    ["xero.batch-register","Xero","Foreign import","Confirmed",["xero.batch-policy","xero.batch-readback"]],
    ["wise.multi-currency-transfer","Wise Platform","Partial Swift return","Shortfall",["wise.transfer-booking","wise.return-reconciliation"]],
    ["banking.stripe-reconciliation","Stripe","Late payout failure","Review",["banking.stripe-control","banking.stripe-deposit"]],
    ["erp.business-central-sync","Microsoft","Late cancellation","Review",["erp.invoice-amendment","erp.posting-readback"]],
    ["erpnext.receivable-sync","Frappe","Cancellation after reconciliation","Review",["erpnext.split-allocation","erpnext.ledger-readback","erpnext.statement-match"]],
  ];
  for (const [id, publisher, scenario, expected, workflowIds] of cases) {
    const path = id + ".bundle.json";
    const response = await catalogueResponse(new Request("http://localhost/catalogue/v1/"+path),path);
    assert.equal(response.status,200);
    const {records,sources} = await response.json();
    const root = records[0];
    assert.equal(root.id,id);
    assert.deepEqual(records.filter(r=>r.level==="Workflow").map(r=>r.id),workflowIds);
    const machines = records.filter(r=>r.level==="Machine");
    assert.ok(machines.length >= 5);
    for (const m of machines) {
      assert.equal(m.source.publisher,publisher);
      assert.ok(m.source.section && m.source.boundary);
      assert.ok(sources[m.sourceIndex].code.includes('test "' + m.reference.symbol + ' '));
    }
    assert.equal(root.scenarios.find(row=>row.name===scenario)?.end,expected);
    if (id==="erpnext.receivable-sync") {
      assert.match(root.durability.excerpt,/test "ReceiptRecovery /);
      assert.match(root.durability.excerpt,/!receipt_current/);
      assert.deepEqual(root.scenarios.filter(r=>r.end==="Reconciled").map(r=>r.events),[
        ["SplitChecked","LedgerRead","BankCleared"],["SplitChecked","BankCleared","LedgerRead"],
      ]);
    }
  }
});

test("a payment run needs exact book and bank readbacks after all three independent reports", async () => {
  const id = "finance.batch-reconciliation";
  const name = id + ".bundle.json";
  const response = await catalogueResponse(new Request("http://localhost/catalogue/v1/"+name), name);
  const {records, sources} = await response.json();
  const run = records[0];
  assert.deepEqual(records.filter(r=>r.level==="Workflow").map(r=>r.id),
    ["airwallex.batch-reconciliation","xero.batch-readback","banking.batch-debit"]);
  assert.deepEqual([...new Set(records.filter(r=>r.level==="Machine").map(r=>r.source.publisher))].sort(),
    ["Airwallex","TrueLayer","Xero"]);
  for (const fn of ["verify_aw_batch","verify_book_reads","verify_run_debit"]) {
    assert.ok(sources.some(s=>s.code.includes("fn "+fn+"(")));
    assert.ok(sources[run.sourceIndex].code.includes("= "+fn+"("));
  }
  assert.match(run.durability.excerpt,/test "BatchRecovery /);
  assert.match(run.durability.excerpt,/!bridge_current/);
  const confirmed = run.scenarios.filter(r=>r.end==="Confirmed");
  assert.equal(new Set(confirmed.map(r=>r.events.join(" "))).size,6);
  for (const r of confirmed) {
    assert.deepEqual(r.events.slice(0,-1).toSorted(),["BookBatch","DebitAndFee","PartnerPaid"]);
    assert.equal(r.events.at(-1),"BothReconciled");
    let state = run.initial;
    for (const event of r.events) {
      const next = run.edges.filter(e=>e[0]===state);
      assert.ok(next.some(e=>e[1]==="Exception" && e[3]==="Review"));
      const edge = next.find(e=>e[1]===event);
      assert.equal(edge[3]==="Confirmed",event==="BothReconciled");
      state = edge[3];
    }
  }
  assert.equal(run.scenarios.find(r=>r.name==="Awaiting Xero").end,"Candidate");
  assert.equal(run.scenarios.find(r=>r.name==="Late payout return").end,"Review");
  const policy = entry("xero.batch-policy");
  assert.equal(policy.scenarios.find(r=>r.name==="EUR and USD bills").end,"ImportOnly");
  const sync = entry("xero.contact-sync");
  assert.equal(sync.scenarios.find(r=>r.name==="Outbound echo").end,"Ready");
  assert.deepEqual(sync.scenarios.find(r=>r.name==="Interleaved contacts").events,
    ["AdoptXero","OtherWindow","SameValue"]);
});
