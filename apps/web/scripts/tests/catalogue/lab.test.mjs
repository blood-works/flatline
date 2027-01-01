import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { entry } from "../../../src/catalogue/library.ts";
import { handbook } from "../../../src/content/generated.ts";
import { cases, lesson } from "../../../src/features/lab/lesson.ts";
import { course } from "../../../src/content/academy.ts";
import { experiment } from "../../../src/content/experiments.ts";
import { decisionLine, playback, firstDifference } from "../../../src/features/academy/playback.ts";
import { model, parse, play, verify } from "../../../src/features/lab/model.ts";
import { policy } from "../../../src/server/compiler.server.ts";
import { labApi, labPage } from "../../../src/server/lab.server.ts";

test("every Academy frame and code line follows the catalogue and stops on a changed rule", () => {
  for (const lesson of course) {
    const demo = experiment(lesson);
    const table = parse(demo.chart,demo.chart.source);
    assert.equal(firstDifference(demo,table),null);
    assert.equal(decisionLine(demo.chart,demo.chart.source,undefined),0);
    assert.equal(demo.paths.length,3);
    const start = demo.paths[0];
    assert.equal(start.stopAt, Number(new URL("http://localhost"+lesson.checkpoint).searchParams.get("step")));
    assert.equal(new Set(demo.paths.map(p=>p.label)).size,3);
    for (const [index,path] of demo.paths.entries()) {
      const scenario = demo.chart.scenarios.find(s=>s.name===path.scenario);
      const events = path.steps.map(s=>s.event);
      assert.deepEqual(events,scenario.events);
      const expected = play(demo.chart,table,events);
      assert.equal(expected.at(-1).state,scenario.end);
      for (const [i,s] of path.steps.entries()) {
        const frame = playback(demo,index,i+1,table);
        assert.equal(frame.changed,false);
        assert.equal(frame.to,expected[i].to);
        assert.deepEqual(frame.trail.at(-1),{from:s.from,to:s.to});
        const number = table.find(r=>r.from===s.from&&r.event===s.event).line;
        const source = demo.chart.source;
        assert.equal(decisionLine(demo.chart,source,frame.event),number);
        assert.equal(decisionLine(demo.chart,"// draft\n\n"+source,frame.event),number+2);
        const removed = source.split("\n");
        removed[number-1] = "// removed branch, expect _ => .None";
        const fallback = removed.indexOf("        _ => .None");
        removed[fallback] = "        _  =>   .None // no match";
        assert.equal(decisionLine(demo.chart,removed.join("\n"),frame.event),fallback+1);
        const broken = table.filter(r=>r.from!==s.from||r.event!==s.event);
        const stopped = playback(demo,index,events.length,broken);
        assert.ok(stopped.changed);
        assert.equal(stopped.to,null);
        assert.ok(stopped.cursor<=i+1);
        assert.equal(stopped.trail.length,stopped.cursor-1);
        assert.ok(firstDifference(demo,broken));
      }
    }
  }
});

const m=model(entry("resilience.backoff"));

test("Blood variants preserve the original catalogue labels and reject ambiguous mappings", () => {
  const chart = model(entry("sylius.checkout"));
  assert.ok(chart.source.includes(".PaymentSelected"));
  assert.deepEqual(parse(chart,chart.source).map(({from,event,to})=>({from,event,to})),
    chart.edges.map(({from,event,to})=>({from,event,to})));
  const item = entry("sylius.checkout");
  assert.throws(()=>model({...item,edges:[...item.edges,["PaymentSelected","Extra","",item.initial,""]]}),
    /Invalid Blood variants/);
});

const url="http://localhost"+m.endpoint;
const post=(source,headers={},body=JSON.stringify({source})) => labApi(m.id,new Request(url,{
  method:"POST",headers:{"content-type":"application/json",...headers},body,
}));

test("the editor is bound to the versioned contract and restores the chosen scenario", async () => {
  assert.equal(handbook.machine,readFileSync(new URL("../../../../../packages/state/machine.blood",import.meta.url),"utf8"));
  const chart=(await (await labApi(m.id,new Request(url))).json());
  assert.equal(chart.source,m.source);
  assert.equal(chart.blood,"0.0.28");
  assert.equal((await labApi("bad.id",new Request(url))).status,404);
  const restored=labPage(m.id,new Request(url+"?scenario=Unknown%20outcome&step=1"));
  assert.equal(restored.cursor,1);
  assert.equal(m.scenarios[restored.index].events[0],"Uncertain");
  assert.throws(()=>labPage(m.id,new Request(url+"?step=-1")),e=>e.status===400);
  assert.throws(()=>labPage(m.id,new Request(url+"?scenario=bad")),e=>e.status===404);
});

test("only closed, unambiguous decision rules reach the compiler", async () => {
  assert.equal(policy(m,m.source),policy(m,"// local comment\n"+m.source));
  assert.ok(!policy(m,m.source+"// annotation").includes("annotation"));
  const line=m.source.split("\n")[2];
  for(const invalid of ["",m.source+"priv fn extra() {}",m.source.replace(line,line+"\n"+line),
    m.source.replace(".Waiting",".Typo"),m.source.replace("Attempt","Attempt || true"),
    m.source.replace(".Some(.Waiting)","loop {}"),m.source.replace("_ => .None","_ => .Some(.Waiting)")]) {
    assert.throws(()=>parse(m,invalid));
    const error=await post(invalid);
    assert.equal(error.status,422);
    assert.ok((await error.json()).line>0);
  }
  assert.equal((await post("x".repeat(8193))).status,413);
  assert.equal((await post("x".repeat(20000))).status,413);
  assert.equal((await post("",{},"{")).status,400);
  assert.equal((await post("",{},"{}")).status,400);
  assert.equal((await post("",{"content-type":"text/plain"})).status,415);
  assert.equal((await post("",{"sec-fetch-site":"cross-site"})).status,403);
});

async function run(source) {
  for(let i=0;i<24;i++) {
    const response=await post(source);
    const result=await response.json();
    if(response.status===202) continue;
    assert.equal(response.status,200,result.error);
    assert.match(result.version,/^blood 0\.0\.28 /);
    return verify(m,Buffer.from(result.wasm,"base64"));
  }
  assert.fail("Compiler did not finish");
}

test("pinned WASM changes the graph and detects a silent retry, missing edge and extra edge",async()=>{
  const initial=await run(m.source);
  assert.ok(initial.matches);
  assert.equal(initial.pairs,m.states.length*m.events.length);
  assert.equal(initial.scenarios.length,m.scenarios.length);
  const inputs=["Uncertain","Wake"];
  assert.deepEqual(play(m,initial.table,inputs).map(r=>r.to),["Investigating",null]);
  const changed=await run(m.source.replace(".Some(.Investigating)",".Some(.Waiting)"));
  assert.equal(changed.matches,false);
  const edited = m.source.replace(".Some(.Investigating)",".Some(.Waiting)");
  const lost = m.scenarios.findIndex(s => s.name === "Unknown outcome");
  assert.match(lesson(m,initial.table,lost,inputs,m.source).heading,/No second attempt/);
  assert.match(lesson(m,changed.table,lost,inputs,edited).heading,/second charge/);
  assert.match(lesson(m,changed.table,lost,["Uncertain"],edited).code,/Waiting/);
  assert.equal(changed.scenarios.find(s=>s.name==="Unknown outcome").firstMismatch,1);
  assert.deepEqual(play(m,changed.table,inputs).map(r=>r.to),["Waiting","Attempt"]);
  const missing=await run(m.source.replace("Early if s is .Waiting => .Some(.Waiting)","Early if s is .Waiting => .None"));
  assert.equal(missing.differences[0].to,null);
  assert.equal(missing.matches,false);
  const extra=await run(m.source.replace("_ => .None",".Wake if s is .Investigating => .Some(.Attempt)\n        _ => .None"));
  assert.equal(extra.matches,false);
  assert.equal(extra.differences[0].expected,null);
  assert.ok(extra.scenarios.every(s=>s.firstMismatch===null));
  assert.ok((await run(m.source)).matches);
});

test("payment choices explain their own rules and follow the named events",()=>{
  assert.deepEqual(new Set(cases.map(([name])=>name)),new Set(m.scenarios.map(s=>s.name)));
  for(const [i,path] of m.scenarios.entries()){
    for(let n=0;n<=path.events.length;n++){
      const view=lesson(m,m.edges,i,path.events.slice(0,n),m.source);
      assert.ok(view.heading && view.detail && view.note && view.code);
      if(n>0) assert.ok(view.code.includes("."+path.events[n-1]),path.name);
      if(n < path.events.length){
        assert.equal(view.action,path.events[n]);
        assert.ok(view.button);
      }else if(path.name==="Unknown outcome") assert.equal(view.action,"Wake");
      else assert.equal(view.action,undefined);
    }
  }
  const {index,cursor} = labPage(m.id,new Request(url+"?scenario=Permanent%20error"));
  assert.equal(cursor,1);
  const refusal=lesson(m,m.edges,index,m.scenarios[index].events,m.source);
  assert.match(refusal.heading,/declined/i);
  assert.match(refusal.code,/Permanent.*Failed/);
  assert.doesNotMatch(refusal.note,/Uncertain|Waiting/);
  assert.equal(labPage(m.id,new Request(url+"?step=0")).cursor,0);
});
