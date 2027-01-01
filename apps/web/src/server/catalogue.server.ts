import { checkpoint, validStep } from "../features/replay/trace.ts";
import { agentBrief, briefPath, guidesFor, labPath, replayPath, trace } from "../catalogue/brief.ts";
import { financeIndex } from "../catalogue/domains/finance.ts";
import { databaseIndex } from "../catalogue/databases/dbCatalogue.ts";
import { bundle, counts, entry, index, markdown, publications, totalScenarios, version } from "../catalogue/library.ts";
import { ofbizReference } from "../catalogue/domains/ofbizReference.ts";
import { lifecycleIndex } from "../catalogue/stacks/lifecycleStack.ts";
import { evidence, industries, levels, patterns, search } from "../catalogue/search.ts";
import { syncGuide, syncMarkdown } from "../catalogue/syncGuide.ts";

const root = "/statecharts/catalogue";
const resource = "/catalogue/v1/";
const choices = { industry: industries, pattern: patterns, evidence, level: levels };
function breakdown(rows: typeof index) {
  return {
    entries: rows.length,
    levelCounts: Object.fromEntries(levels.map(level=>[level,rows.filter(row=>row.level===level).length])),
    evidenceCounts: Object.fromEntries(evidence.map(kind=>[kind,rows.filter(row=>row.evidence===kind).length])),
  };
}
const manifest = {
  ...version, ...breakdown(index), workflows: counts.workflows, scenarios: totalScenarios, counts,
  evidenceGuide: {
    Composition: "An example orchestration of named components. Inspect its storage and failure boundaries.",
    Specification: "Dedicated Blood machine modelling selected rules in the cited publication.",
    Pagination: "An operation-specific pagination profile on the shared PageRule reducer. Verify provider semantics independently of the local checkpoint policy.",
    Waiter: "Published polling state machine. A shared Blood reducer interprets its ordered conditions and rejects stale observations.",
    "API contract": "Operation-specific input and receipt checks on a shared Blood reducer. This tests the service boundary, not the complete business process.",
    Design: "Adaptation requiring domain validation.",
    Simulation: "Blood workflow with synthetic effects.",
    "Blood machine": "Pure Blood example with transition tests.",
  },
  filters: choices,
  search: resource + "search?q=lost+debit&limit=5&offset=0",
  coverage: resource + "coverage.json",
  publications: resource + "publications.json",
  ofbiz: resource + "ofbiz.json",
  finance: resource + "finance.json",
  databases: resource + "databases.json",
  lifecycles: resource + "lifecycles.json",
  integrationGuide: resource + "sync.md",
  architecture: resource + "{id}.architecture.mmd",
  bundle: resource + "{id}.bundle.json",
  agentBrief: resource + "{id}.brief.json?scenario={url-encoded scenario name}",
  editor: "/lab/{id}?scenario={url-encoded scenario name}&step={events applied}",
  model: "/api/lab/{id}",
  replay: "/replay/{id}?scenario={url-encoded scenario name}&step={events applied}",
  developerGuide: "/markdown/docs/catalogue",
  formats: ["json", "md", "mmd"].map(ext => resource + "{id}." + ext),
  usage: "Start with level=System. Follow components[].id to workflows and their machines. Follow usedBy to go back. Filter level=Contract for provider boundaries. Check source.boundary and reference.scope.",
  records: index.map(({id, title, industry, pattern, evidence, level}) => ({id, title, industry, pattern, evidence, level})),
};

function readQuery(request: Request, api = false) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const invalid = (field: string): never => { throw new Response("Invalid " + field, { status: 400 }); };
  if (new TextEncoder().encode(q).length > 256) invalid("query length");
  function filter(name: keyof typeof choices) {
    const input = params.get(name);
    if (!input) return "";
    return choices[name].find(s => s.toLowerCase() === input.toLowerCase()) ?? invalid(name);
  }
  function number(name: string, fallback: number) {
    const input = params.get(name);
    if (input === null) return fallback;
    if (!/^\d+$/.test(input) || !Number.isSafeInteger(Number(input))) invalid(name);
    return Number(input);
  }
  const limit = api ? number("limit", 25) : 25;
  if (limit < 1 || limit > 100) invalid("limit");
  return {q, industry: filter("industry"), pattern: filter("pattern"), evidence: filter("evidence"), level: filter("level"),
    limit, offset: number("offset", 0)};
}

function suffix(query: ReturnType<typeof readQuery>, offset: number) {
  const params = new URLSearchParams();
  for (const name of ["q", "industry", "pattern", "evidence", "level"] as const) {
    if (query[name]) params.set(name, query[name]);
  }
  if (offset) params.set("offset", String(offset));
  return params.size ? "?" + params : "";
}

// The filtered database view can show engine and edition in the space
// otherwise used for a repeated industry and pattern.
const dbContexts = new Map<string, {engine:string; edition:string; system:string}>();
for (const {id,engine,edition,title,workflows} of databaseIndex.systems) {
  const context = {engine,edition,system:title};
  dbContexts.set(id,context);
  for (const workflow of workflows) {
    dbContexts.set(workflow.id,context);
    for (const machine of workflow.machines) dbContexts.set(machine.id,context);
  }
}
const dbSummary = {
  engines: new Set(databaseIndex.systems.map(s=>s.engine)).size,
  systems: databaseIndex.counts.systems,
};

export function cataloguePage(request: Request) {
  const query = readQuery(request);
  const {results, offset, total, limit} = search(query);
  const current = suffix(query, offset);
  const databases = query.industry === databaseIndex.industry ? dbSummary : null;
  const typeLinks = ["", ...levels].filter(level=>!databases || !["Contract","Design"].includes(level) || level===query.level).map(level=>({
    title: level ? ({System:"Systems",Workflow:"Workflows",Machine:"Machines",Contract:"API contracts",Design:"Designs"} as Record<string,string>)[level] : "All",
    count: search({...query,level,offset:0,limit:1}).total.toLocaleString("en-GB"),
    href: root + suffix({...query,level},0),
    current: query.level === level ? "page" as const : "false" as const,
  }));
  const filters = (["industry","pattern","evidence"] as const).map((field, i) => ({
    field, label: ["All industries",databases ? "All database systems" : "All patterns","All references"][i],
    value: query[field], options: databases && field === "pattern"
      ? choices.pattern.filter(name => name === query.pattern || databaseIndex.systems.some(s=>name===s.engine+" · "+s.title))
      : choices[field],
  }));
  const machineLinks = query.level === "Machine" && !query.evidence
    ? Object.entries({Specification:"Dedicated to a specification", "Blood machine":"Pure examples",
        Simulation:"Simulations", Waiter:"Polling rules", Pagination:"Pagination profiles"})
      .map(([evidence,title])=>({
        title, href:root + suffix({...query,evidence},0),
        count:search({...query,evidence,offset:0,limit:1}).total,
      })).filter(item=>item.count).map(item => ({ ...item, count: item.count.toLocaleString("en-GB") }))
    : [];
  const suggestions = ["retry backoff", "defence", "aerospace", "SCIM", "Shopify"].map(term =>
    ({term, href: "?q=" + encodeURIComponent(term)}));
  return { query, databases, typeLinks, machineLinks, filters, suggestions, total, count: index.length.toLocaleString("en-GB"), industries: industries.length,
    specifications: counts.specifications, waiters: counts.waiters, pagination:counts.pagination.toLocaleString("en-GB"), contracts: counts.contracts.toLocaleString("en-GB"),
    scenarios: totalScenarios.toLocaleString("en-GB"),
    results: results.map(row => ({...row, database:databases ? dbContexts.get(row.id) ?? null : null, href: root + "/" + row.id + current})),
    prev: offset ? root + suffix(query, Math.max(0, offset - limit)) : null,
    next: offset + limit < total ? root + suffix(query, offset + limit) : null,
    json: resource + "search" + current,
  };
}

export function catalogueItem(id: string, request: Request) {
  const item = entry(id);
  if (!item) throw new Response("Unknown workflow", { status: 404 });
  const query = readQuery(request);
  const selected = new URL(request.url).searchParams.getAll("scenario");
  if (selected.length > 1) throw new Response("Ambiguous scenario", { status: 400 });
  const current = selected[0] ?? item.scenarios[0].name;
  if (!item.scenarios.some(s => s.name === current)) throw new Response("Unknown scenario", { status: 404 });
  // Showing the paths from the transition list keeps self-loops and alternative
  // outcomes visible without requiring Mermaid or client-side rendering.
  const paths = item.scenarios.map(s => trace(item, s).map(({ event, to }) => ({ event, state: to })));
  const groups = [...new Set(item.edges.map(e => e[0]))].map(state => ({
    state,
    edges: item.edges.flatMap(([from,event,,to],i) => from === state ?
      [{event, to, href: "#edge-" + i, terminal: item.terminals.includes(to)}] : []),
  }));
  const { edges, scenarios, mermaid: _chart, ofbiz: _sourceIndex, ...record } = item;
  return {item: record, hasOfbizIndex: id.startsWith("ofbiz.") || id.startsWith("eca."), replay: replayPath(id,current), guides: guidesFor(item), groups, terminals: item.terminals.join(", ") || "None · continuous lifecycle",
    binding: item.contract || item.waiter || item.pagination ? JSON.stringify(item.contract ?? item.waiter ?? item.pagination,null,2) : "",
    transitions: edges.map(([from,event,guard,to,action]) => ({from,event,guard,to,action})),
    scenarios: scenarios.map(({name,expect}, i) => ({name,expect,path:paths[i],lab:labPath(id,name),replay:replayPath(id,name),brief:briefPath(id, name),open:name === current})),
    industryLink: root + "?industry=" + encodeURIComponent(item.industry),
    patternLink: root + "?pattern=" + encodeURIComponent(item.pattern),
    back: root + suffix(query, query.offset), resource: resource + id};

}

export async function catalogueResponse(request: Request, name: string) {
  const error = (status: number, error: string) => Response.json({error}, {status});
  if (name === "manifest.json") return Response.json(manifest);
  if (name === "publications.json") return Response.json(publications());
  if (name === "ofbiz.json") return Response.json(ofbizReference);
  if (name === "finance.json") return Response.json(financeIndex);
  if (name === "databases.json") return Response.json(databaseIndex);
  if (name === "lifecycles.json") return Response.json(lifecycleIndex);
  if (name === "coverage.json") {
    return Response.json({
      ...version, ...breakdown(index), evidenceGuide:manifest.evidenceGuide,
      scope:"Level and evidence describe the same entries. Count each entry once. Check the cited publication and run the Blood test for the checkout you are using.",
      industries:industries.map(industry=>({
        industry, ...breakdown(index.filter(row=>row.industry===industry)),
        search:resource+"search?industry="+encodeURIComponent(industry),
      })),
    });
  }
  if (name === "sync.json") return Response.json(syncGuide());
  if (name.endsWith(".bundle.json")) {
    const data = bundle(name.slice(0,-".bundle.json".length));
    if (!data) return error(404, "unknown_composition");
    return Response.json(data, {headers:{"content-disposition":'attachment; filename="' + data.root + '.bundle.json"'}});
  }
  if (name.endsWith(".architecture.mmd")) {
    const diagram = entry(name.slice(0,-".architecture.mmd".length))?.architecture?.mermaid;
    if (!diagram) return error(404, "unknown_composition");
    return new Response(diagram, {headers:{"content-type":"text/plain; charset=utf-8","x-content-type-options":"nosniff"}});
  }
  if (name === "sync.md") return new Response(syncMarkdown(), {
    headers: {"content-type":"text/markdown; charset=utf-8","x-content-type-options":"nosniff"},
  });
  if (name === "search") {
    try {
      const query = readQuery(request, true);
      return Response.json(search(query));
    } catch (e) {
      if (e instanceof Response) return error(e.status, await e.text());
      throw e;
    }
  }
  if (name.endsWith(".brief.json")) {
    const item = entry(name.slice(0, -".brief.json".length));
    if (!item) return error(404, "unknown_workflow");
    const params = new URL(request.url).searchParams;
    const selected = params.get("scenario");
    const step = params.get("step");
    if (params.size !== Number(selected !== null) + Number(step !== null) || (step !== null && !selected)) return error(400, "invalid_query");
    const scenario = selected === null ? item.scenarios[0] : item.scenarios.find(s => s.name === selected);
    if (!scenario) return error(404, "unknown_scenario");
    const task = agentBrief(item, scenario);
    if (step === null) return Response.json(task);
    if (!validStep(step, task.scenario.steps.length)) return error(400, "invalid_step");
    return Response.json({
      checkpoint: checkpoint(item.initial, task.scenario.steps, Number(step), task.resources.replay, briefPath(item.id, scenario.name)),
      ...task,
    });
  }
  const ext = name.slice(name.lastIndexOf(".") + 1);
  const id = name.slice(0, name.lastIndexOf("."));
  const item = entry(id);
  if (!item) return error(404, "unknown_workflow");
  if (ext === "json") return Response.json(item);
  if (ext !== "md" && ext !== "mmd") return error(404, "unknown_format");
  const mime = ext === "md" ? "text/markdown" : "text/plain";
  return new Response(ext === "md" ? markdown(id) : item.mermaid, {
    headers: {"content-type": mime + "; charset=utf-8", "x-content-type-options": "nosniff"},
  });
}
