import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { entry } from "../src/catalogue/library.ts";
import { handbook } from "../src/content/generated.ts";
import { cases, lesson } from "../src/features/lab/lesson.ts";
import { model, parse, play, verify } from "../src/features/lab/model.ts";
import { policy } from "../src/server/compiler.server.ts";
import { labApi, labPage } from "../src/server/lab.server.ts";

const m=model(entry("resilience.backoff"));
const url="http://localhost"+m.endpoint;
const post=(source,headers={},body=JSON.stringify({source})) => labApi(m.id,new Request(url,{
  method:"POST",headers:{"content-type":"application/json",...headers},body,
}));

test("the editor is bound to the versioned contract and restores the chosen scenario", async () => {
  assert.equal(handbook.machine,readFileSync(new URL("../../state/machine.blood",import.meta.url),"utf8"));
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
