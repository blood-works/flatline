// Compile published, engine-specific checks and their composition policies.
// The runtime is pure Blood. The test for each parent calls its real children.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { databaseMachines, databaseStack, programs } from "../../src/catalogue/databases/dbCatalogue.ts";

const rows = new Map([...databaseMachines,...databaseStack].map(r=>[r.id,r]));
const files = new Map();
const root = new URL("../../../../",import.meta.url);
const check = process.argv.includes("--check");
const targets = new Set();
// Use the public scenario traces as the oracle. The reducer itself is
// generated from the receipt program. Reject an undocumented transition.
function expectations(row) {
  const seen = new Map();
  for (const {events,end} of row.scenarios) {
    let current = row.initial;
    for (const event of events) {
      const edges = row.edges.filter(([state,name]) => current===state && name===event);
      assert.equal(edges.length,1,row.id+" ambiguous "+event);
      const to=edges[0][3];
      seen.set(current+"/"+event, to);
      current=to;
    }
    assert.equal(current,end,row.id);
  }
  assert.equal(seen.size,row.edges.length,row.id);
  assert.equal(seen.get(row.initial+"/StaleGeneration"),row.initial);
  seen.delete(row.initial+"/StaleGeneration");
  return seen;
}

function emit(row) {
  const oracle = expectations(row);
  const {stages, pass}=programs.get(row.id);
  const name=row.reference.symbol;
  const routes=[], candidates=[], checks=[];
  for (const {from,origin,routes:edges} of stages) {
    const child=rows.get(origin);
    const argumentsFor = edges.map(e=>'db_receipt(state, "'+origin+'", "'+e.event+'")');
    const inputs = child ? child.reference.symbol+".outcomes()" : "["+argumentsFor.join(", ")+"]";
    const cases=[];
    for (const {event,guard,to} of edges) {
      const closed=row.terminals.includes(to);
      routes.push("            // "+guard.replace(/[\r\n]+/g," "),
        '            ("'+from+'", "'+origin+'", "'+event+'") => ("'+to+'", '+closed+')');
      const end=oracle.get(from+"/"+event);
      assert.ok(end && oracle.delete(from+"/"+event),row.id+" "+event);
      cases.push('("'+event+'", "'+end+'", '+row.terminals.includes(end)+')');
    }
    candidates.push('        if s.phase == "'+from+'" {',
      ...edges.map(e=>'            out.push(db_receipt(s, "'+origin+'", "'+e.event+'"))'), '        }');
    if (from===row.initial) {
      candidates.splice(-1,0,'            out.push(db_stale(s, "'+origin+'", "'+edges[0].event+'"))');
    }
    checks.push("    state = verify_db_stage(m, state, "+inputs+",\n        ["+cases.join(", ")+"], mut terminals)")
  }
  // Return the permitted terminal first, regardless of when a stop was seen.
  const order=[pass,...row.terminals.filter(t=>t!==pass)];
  const label=row.composition?.level==="System"?"integration ":"";
  assert.equal(oracle.size,0,row.id);
  assert.ok(order.length>1);
  return `@derive(Copy, Eq, Show, std.Json)
priv struct ${name} { key: u64, generation: u64 }

// ${row.title}
impl flatline.state.Machine<DbJournal, DbReceipt, DbReceipt> for ${name} {
    fn initial(m: ${name}) -> DbJournal {
        db_open(m.key, m.generation, "${row.id}", "${row.initial}")
    }
    fn step(m: ${name}, s: DbJournal, e: DbReceipt) -> flatline.state.Transition<DbJournal, DbReceipt> {
        if db_guard(m.initial(), s, e) is .Some(prior) { return prior }
        let (target, closed) = match (s.phase, e.origin, e.code) {
${routes.join("\n")}
            _ => return flatline.state.reject(s.clone(), "unsupported or out of order")
        }
        db_record(s, e, target, closed)
    }
    fn events(m: ${name}, s: DbJournal, mut out: Vec<DbReceipt>) {
        if !db_bound(m.initial(), s) || s.closed { return }
${candidates.join("\n")}
    }
    fn event_name(m: ${name}, e: DbReceipt) -> str { db_event(m.key, m.generation, e) }
}

priv fn ${name}.outcomes() -> Vec<DbReceipt> needs { std.test.Asserts } {
    let m = ${name} { key: 7, generation: 2 }
    let state = m.initial()
    let terminals: Vec<DbReceipt> = []
${checks.join("\n")}
    assert state.closed && state.phase == "${pass}"
    assert terminals.len() == ${order.length}
    let ordered: Vec<DbReceipt> = []
    for code in ${JSON.stringify(order)} {
        for item in terminals {
            if item.code == code { ordered.push(item.clone()) }
        }
    }
    assert ordered.len() == terminals.len()
    ordered
}

test "${name} ${label}checks every outcome, ordering, generation and replay" {
    let outcomes = ${name}.outcomes()
    assert outcomes.len() == ${order.length}
    assert outcomes[0].origin == "${row.id}" && outcomes[0].code == "${pass}"
}`;
}
for(const row of rows.values()){
  const {file}=row.reference;
  if(!files.has(file)) files.set(file,[]);
  files.get(file).push(emit(row));
}
for(const [file,blocks] of files) {
  const target=new URL(file,root);
  const output = "namespace flatline.example.demo\n\n// Generated by apps/web/scripts/build/build-database-tests.mjs. Shared receipt handling is in database_journal_tests.blood.\n\n"+blocks.join("\n\n")+"\n";
  targets.add(file);
  if(check) assert.ok(readFileSync(target,"utf8")===output,"Stale database example "+file);
  else writeFileSync(target,output);
}
for(const f of readdirSync(new URL("apps/demo/tests/db/",root))) {
  if(/^db_.*_tests\.blood$/.test(f)) assert.ok(targets.has("apps/demo/tests/db/"+f),"Unregistered database example "+f);
}
console.log(databaseMachines.length+" database machines, "+databaseStack.length+" compositions, "+files.size+" systems");
