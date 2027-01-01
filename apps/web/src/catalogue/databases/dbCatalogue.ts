import { postgres } from "./dbPostgres.ts";
import type { DbCheck, DbSystem } from "./dbTypes.ts";
import type { Edge, Scenario, Workflow } from "../types.ts";
import { example } from "../protocols.ts";

import { documentSystems } from "./dbDocument.ts";
import { distributed } from "./dbDistributed.ts";
import { relational } from "./dbRelational.ts";
const specs = [...postgres,...documentSystems,...distributed,...relational];
const industry = "Database operations";
const symbols = new Set<string>();
const byId = new Map<string, Workflow>();
export const databaseMachines: Workflow[] = [];
export const databaseStack: Workflow[] = [];
// Only terminal receipts cross an ownership boundary. A child that is
// still observing the engine cannot open the next step in a workflow.
export type DbStage = {
  from: string; origin: string;
  routes: { event: string; guard: string; to: string; effect: string }[];
};
export const programs = new Map<string, { stages: DbStage[]; pass: string }>();
const pascal = (slug:string) => slug.replace(/(^|-)([a-z0-9])/g,(_,dash,s:string)=>s.toUpperCase())
  .replace(/\d/g,n=>["Zero","One","Two","Three","Four","Five","Six","Seven","Eight","Nine"][Number(n)]);
const fail = (message:string):never => {throw new Error("Database catalogue: "+message)};

function record(system:DbSystem, slug:string, title:string, summary:string, recovery:string,
    pass:string, stages:DbStage[], detail:Pick<Workflow,"source"|"composition">) {
  const id = "db."+slug;
  const symbol = "Db"+pascal(slug);
  if (!/^[a-z][a-z0-9-]+$/.test(slug) || symbols.has(symbol) || byId.has(id)) fail("Duplicate or invalid "+id);
  symbols.add(symbol);
  const file = "apps/demo/tests/db/db_"+system.slug.replaceAll("-","_")+"_tests.blood";
  const scenarios:Scenario[] = [];
  const edges:Edge[] = [];
  const prefix:string[] = [];
  const terminals = new Set<string>();
  for (const [i,stage] of stages.entries()) {
    const next = stages[i+1]?.from;
    const seen = new Set<string>();
    for(const {event,guard,to,effect} of stage.routes) {
      if (seen.has(event) || ![event,to].every(s=>/^[A-Za-z][a-zA-Z0-9]*$/.test(s)) || !guard.trim())
        fail(id+" invalid branch "+stage.from+" "+event+" "+to);
      seen.add(event);
      edges.push([stage.from,event,guard,to,effect]);
      if(to === next) continue;
      terminals.add(to);
      scenarios.push({name:stage.from+" · "+event,events:[...prefix,event],end:to,expect:effect});
    }
    if(next && stage.routes[0]?.to !== next) fail("Broken dependency "+id);
    prefix.push(stage.routes[0].event);
  }
  if(!terminals.has(pass) || terminals.size < 2 || stages.some(s=>terminals.has(s.from))) fail("Unreachable decision in "+id);
  const initial=stages[0].from;
  edges.push([initial,"StaleGeneration","Different operation key or obsolete evidence generation",initial,"Reject without emitting or replacing a receipt."]);
  scenarios.push({name:"Stale generation",events:["StaleGeneration"],end:initial,expect:"Keep the current generation unchanged."});
  const row:Workflow = {
    ...detail,id,title,industry,summary,
    pattern:system.engine+" · "+system.title,
    keywords:[system.engine,system.edition,system.slug,"database operations dbms",detail.source?.rule,pass].join(" "),
    owner:detail.composition ? system.storage : system.engine+" owns the reported state. The adapter checks the observation for "+title+".",
    identity:"Bind a positive case key to the tenant, database, object and operation. Store immutable raw evidence by origin. Pin one generation of "+system.title+" across the complete receipt chain.",
    invariant:"Only "+pass+" satisfies this check. A conflicting receipt for a consumed source cannot revise a completed decision.",
    recovery:recovery+" Reconcile any uncertain write with the authoritative record before allowing another attempt.",
    reference:example(symbol,
      (detail.composition ? "The integration test feeds actual child outcomes into the ordered journal. " : "The adapter classifies the engine observation using the cited predicates. ")+
      "Synthetic evidence checks routing, fencing, conflicts and replay. Receipts describe observations and never dispatch database operations.",
      file,file,symbol+" "),
    initial,terminals:[...terminals],edges,scenarios,
  };
  byId.set(id,row);
  programs.set(id,{stages,pass});
  (row.composition ? databaseStack : databaseMachines).push(row);
  return row;
}

function decision(system:DbSystem, check:DbCheck) {
  const [slug,title,url,section,recovery,...branches] = check;
  if(!url.startsWith("https://") || !section || branches.length<2) fail(slug+" lacks a published decision");
  const pass=branches[0][2];
  const routes=branches.map(([event,guard,to])=>({event,guard,to,
    effect:to===pass ? "Record "+to+" for this operation and generation." : "Record "+to+". "+recovery}));
  const rule=branches.map(([,guard,end])=>guard+" → "+end).join(". ")+".";
  // Keep recovery instructions off the positive path. Some observations
  // share a terminal (e.g. two valid ways to rewind a savepoint).
  const stop=branches.find(([, ,end])=>end!==pass);
  if (!stop) throw new Error("No stop branch for "+slug);
  const summary=branches[0][1]+" → "+pass+". "+stop[1]+" → "+stop[2]+".";
  return record(system,slug,title,summary,recovery,pass,
    [{from:"Observe",origin:"input."+slug,routes}],{
      source:{publisher:system.publisher,title:system.edition.startsWith(system.engine) ? system.edition : system.engine+" "+system.edition,url,section,rule,
        boundary:"The cited behaviour informs this decision. The application supplies authenticated observations. The choice to stop, receipt binding and recovery policy are local."},
    });
}

function compose(system:DbSystem, slug:string, title:string, summary:string, recovery:string,
    children:Workflow[], level:"Workflow"|"System") {
  if (children.length < 2) fail("Single component in "+slug);
  const pass=pascal(slug)+"Complete";
  const states=children.map(c=>"Check"+pascal(c.id.slice(3)));
  const stages=children.map((child,i)=>{
    const good=programs.get(child.id)!.pass;
    const outcomes=[good,...child.terminals.filter(t=>t!==good)];
    return {from:states[i],origin:child.id,routes:outcomes.map((event,n)=>{
      const to=n ? "StoppedAt"+pascal(child.id.slice(3)) : states[i+1]??pass;
      const guard=child.id+" reports "+event+" at the pinned generation";
      const effect=n ? "Keep the "+event+" receipt. "+recovery : children[i+1] ? "Await "+children[i+1].title+"." : "Record "+pass+" once.";
      return {event,guard,to,effect};
    })};
  });
  return record(system,slug,title,summary,recovery,pass,stages,{composition:{
    level,storage:system.storage+" Persist each child journal with its outgoing receipt atomically. Retain stopped children for the exact failure reason.",
    failure:recovery+" Park out-of-order reports. Keep all rejected inputs outside the accepted journal.",
    components:children.map(c=>({id:c.id,role:c.title,
      contract:"Require "+programs.get(c.id)!.pass+" from "+c.id+". "+c.summary})),
  }});
}

export const databaseSystems=specs.map(system=>{
  const workflows=system.workflows.map(([slug,title,handoff,recovery,...checks])=>
    compose(system,slug,title,handoff,recovery,checks.map(c=>decision(system,c)),"Workflow"));
  return compose(system,system.slug,system.title,system.summary,system.recovery,workflows,"System");
});

export const databaseIndex = {
  industry, counts:{machines:databaseMachines.length, workflows:databaseStack.length-databaseSystems.length, systems:databaseSystems.length},
  scope:"Each machine classifies one observation. Only a passing receipt advances its parent. Each published rule has a synthetic Blood test. The coordinating policies and adapter classifications belong to this catalogue.",
  recovery:"Preserve the raw observation and journal per origin. A closed stop requires explicit recovery. Never retry an uncertain operation automatically.",
  example:"/catalogue/v1/db.pg-write-verdict.bundle.json",
  probes:[
    {engine:"PostgreSQL",file:"apps/web/scripts/tests/ops/test-database-postgres.ts",scope:"Selected serializable writes, online migration and logical replication in a disposable PostgreSQL 17 instance."},
    {engine:"SQLite",file:"apps/web/scripts/tests/ops/test-database-sqlite.ts",scope:"Selected write conflicts, recovery, schema change and backup outcomes in temporary files."},
    {engine:"Redis",file:"apps/web/scripts/tests/ops/test-database-document.ts",scope:"Selected stream recovery and key transfer outcomes in two disposable Redis 7 instances."},
  ],
  systems:specs.map(({engine,edition,slug,title,workflows})=>({engine,edition,title,id:"db."+slug,
    bundle:"/catalogue/v1/db."+slug+".bundle.json",
    workflows:workflows.map(([id,title,,, ...checks])=>({id:"db."+id,title,
      machines:checks.map(([slug,title,url,section,,...branches])=>({id:"db."+slug,title,url,section,pass:branches[0][2]}))})),
  })),
};
