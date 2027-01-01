// Compile each installed declaration into a pure reducer. Expected pairs come
// from the pinned projections, including restrictions on named actions.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { releases } from "../../src/catalogue/generated/lifecycleTables.ts";
import { lifecycleMachines, lifecycleStack, lifecycleBindings } from "../../src/catalogue/stacks/lifecycleStack.ts";
import { compileJoin } from "../tools/compile-join.mjs";

const parts = new Map([...lifecycleMachines,...lifecycleStack].map(row=>[row.id,row]));
const file = new URL("../../../../apps/demo/tests/lifecycles/published_lifecycles_tests.blood",import.meta.url);
const list = a => JSON.stringify(a);
const fixture = role => role === "one leader" || role === "one completion" ? "1u64" :
  role === "the candidate count" ? "m.candidates" : "m.replicas";

function reducer(row,source,limits) {
  const name = row.reference.symbol;
  const ros = row.id.startsWith("ros.");
  const receipt = ros ? "(u64, str, str, (u64, bool))" : "(u64, str, str, u64)";
  const stamp = (version, proof) => ros ? "("+version+", "+proof+")" : version;
  const chart = row.edges.filter(e=>!["WrongCase","Gap"].includes(e[1]));
  const permission = ([from,event]) => source.edges.find(([s,a])=>from===s && event===a)[3];
  const rules = chart.map(([s,a,,b])=>'            "'+s+'" if e.action == "'+a+'" => ("'+b+'", "'+permission([s,a])+'")');
  const expected = source.edges.map(([s,a,b,p])=>'        ("'+s+'", "'+a+'", "'+b+'", "'+p+'"),');
  const observed = chart.length ? row.scenarios.filter(s=>!["Gap","WrongCase"].includes(s.events[0])) : [];
  const guards = Object.entries(limits).map(([target,role])=>{
    const bound = fixture(role);
    return '            "'+target+'" => e.peers >= m.candidates' + (bound==="m.candidates" ? "" : " || e.peers >= "+bound);
  });
  const goal = row.id === "ros.goal";
  const qualifying = goal ? 's.saw_cancel_goal || e.action == "CANCEL_GOAL"' : "false";
  const qualified = goal ? 'state == "CANCELING" || action == "CANCEL_GOAL"' : "false";
  const enabled = [...new Set(source.edges.map(([,a,,p])=>'            ("'+a+'", "'+p+'"),'))];
  const guardTest = Object.keys(limits).map(target=>'                    if target == "'+target+'" {\n                        let excess = event.clone()\n                        excess.peers = '+fixture(limits[target])+'\n                        assert m.step(before, excess).is_rejected()\n                    }');
  const shortage = guards.length ? `
                    // The observed target alone determines whether capacity applies.
                    let reduced = ${name} { key: 7, replicas: 2, candidates: 1 }
                    let partial = ${name}Snapshot { binding: reduced, phase: state.clone(), version: 5 }
                    assert reduced.step(partial, event).is_accepted()
                    let absent = ${name} { key: 7, replicas: 2, candidates: 0 }
                    let empty = ${name}Snapshot { binding: absent, phase: state.clone(), version: 5 }
                    let available: Vec<${name}Event> = []
                    absent.events(empty, mut available)
                    let bounded = ${Object.keys(limits).map(t=>'target == "'+t+'"').join(" || ")}
                    assert available.contains(event) == !bounded
                    if bounded {
                        let full = event.clone()
                        full.peers = 1
                        assert reduced.step(partial, full).is_rejected()
                        assert absent.step(empty, event).is_rejected()
                    } else {
                        assert absent.step(empty, event).is_accepted()
                    }` : "";
  const [,action,,grant] = source.edges.find(([s])=>s===row.initial);
  const extras = guards.length ? ", replicas: u64 = 2, candidates: u64 = 3" : "";
  const permissionMap = [...new Set(source.edges.map(([,action,,permission])=>permission ? '            "'+action+'" => "'+permission+'"' : ""))].filter(Boolean);
  const traces = observed.map(s=>'    assert m.trace("'+s.events.join(" ")+'") == (7u64, "'+row.id+'", "'+s.end+'", '+stamp(s.events.length+"u64",goal && s.events.includes("CANCEL_GOAL"))+')');
  return `@derive(Copy, Eq, Show, std.Json)
priv struct ${name} { key: u64${extras} }

@derive(Eq, Show, std.Json)
priv struct ${name}Event {
    key: u64
    origin: str
    action: str
    version: u64
    grant: str = ""${guards.length ? "\n    peers: u64 = 0" : ""}
}

@derive(Eq, Show, std.Json)
priv struct ${name}Snapshot {
    binding: ${name}
    phase: str
    version: u64
    previous: Option<${name}Event> = .None${goal ? "\n    saw_cancel_goal: bool = false" : ""}
}

// The caller verifies record identity, permissions and provider evidence.
${ros ? "// The ROS receipt pairs each revision with evidence of accepted cancellation.\n// Only the action goal journal sets this flag after CANCEL_GOAL." : "// The receipt identifies the case, producer, status and observed revision."}
impl flatline.state.Machine<${name}Snapshot, ${name}Event, ${receipt}> for ${name} {
    fn initial(m: ${name}) -> ${name}Snapshot {
        ${name}Snapshot { binding: m, phase: "${row.initial}", version: 0 }
    }

    fn step(m: ${name}, s: ${name}Snapshot, e: ${name}Event) -> flatline.state.Transition<${name}Snapshot, ${receipt}> {
        if s.binding != m || m.key == 0 || e.key != m.key || e.origin != "${row.id}" || e.version == 0 {
            return flatline.state.reject(s.clone(), "wrong case or source")
        }
        if s.previous is .Some(last) {
            if last == e { return flatline.state.ignore(s.clone(), "exact replay") }
        }
        if e.version <= s.version || e.version - s.version != 1 {
            return flatline.state.reject(s.clone(), "stale, conflicting or missing event")
        }
        let (target, required) = match s.phase {
${rules.join("\n")}
            _ => return flatline.state.reject(s.clone(), "unlisted action in this state")
        }
        if e.grant != required { return flatline.state.reject(s.clone(), "missing or mismatched permission") }${guards.length ? `
        // Direct builder limits only, not final controller allocation. Count
        // other replicas in the target state. Unbounded exits remain available
        // during a candidate shortage, including when the last host is gone.
        let full = match target {
${guards.join("\n")}
            _ => false
        }
        if full {
            return flatline.state.reject(s.clone(), "assignment exceeds the pinned bound")
        }` : ""}
${ros ? "        let saw_cancel_goal = "+qualifying+"\n" : ""}        let next = ${name}Snapshot { binding: m, phase: target.clone(), version: e.version, previous: .Some(e.clone())${goal ? ", saw_cancel_goal" : ""} }
        flatline.state.accept(move next, [(m.key, "${row.id}", target.clone(), ${stamp("e.version","saw_cancel_goal")})])
    }
    fn event_name(_m: ${name}, e: ${name}Event) -> str { e.action.clone() }
    // One witness per enabled action. The host supplies actual evidence.${guards.length ? "\n    // Enumerate with zero peers in the target role." : ""}
    fn events(m: ${name}, s: ${name}Snapshot, mut out: Vec<${name}Event>) {
        if s.version == std.u64.MAX { return }
        let options: Vec<(str, str)> = [
${enabled.join("\n")}
        ]
        for option in options {
            let (action, grant) = option
            let candidate = ${name}Event { key: m.key, origin: "${row.id}", action: action.clone(), version: s.version + 1, grant: grant.clone() }
            if m.step(s, candidate).is_accepted() { out.push(candidate.clone()) }
        }
    }
}

priv fn ${name}.trace(m: ${name}, actions: str) -> ${receipt} needs { std.test.Asserts } {
    let s = m.initial()
    let result: ${receipt} = (m.key, "${row.id}", s.phase.clone(), ${stamp("0",false)})
    for action in actions.split(" ") {
        let grant = ${permissionMap.length ? 'match action {\n'+permissionMap.join('\n')+'\n            _ => ""\n        }' : '""'}
        let event = ${name}Event { key: m.key, origin: "${row.id}", action: action.clone(), version: s.version + 1, grant }
        let .Accepted(step) = m.step(s, event) else {
            assert false
            return result
        }
        assert step.commands.len() == 1
        result = step.commands[0].clone()
        s = step.next.clone()
        assert m.step(s, event).is_ignored()
        let altered = event.clone()
        altered.action = "different"
        assert m.step(s, altered).is_rejected()
    }
    result
}

test "${name} checks enabled events, projected pairs and matching receipt identity" {
    let m = ${name} { key: 7 }
    let declared: Vec<(str, str, str, str)> = [
${expected.join("\n")}
    ]
    let states: Vec<str> = ${list(source.states)}
    let actions: Vec<str> = ${list([...new Set(source.edges.map(e=>e[1])),"unlisted"])}
    let covered: u64 = 0
    for state in states {
        let before = ${name}Snapshot { binding: m, phase: state.clone(), version: 5${goal ? ', saw_cancel_goal: state == "CANCELING"' : ""} }
        let enabled: Vec<${name}Event> = []
        m.events(before, mut enabled)
        let count: u64 = 0
        for action in actions {
            let event = ${name}Event { key: 7, origin: "${row.id}", action: action.clone(), version: 6 }
            let listed = false
            for pair in declared {
                let (from, code, target, grant) = pair
                if from == state && code == action {
                    assert !listed
                    listed = true
                    covered += 1
                    if !grant.is_empty() { assert m.step(before, event).is_rejected() }
                    event.grant = grant.clone()
                    assert enabled.contains(event)
                    count += 1
${ros ? "                    let saw_cancel_goal = "+qualified+"\n" : ""}                    let done = ${name}Snapshot { binding: m, phase: target.clone(), version: 6, previous: .Some(event.clone())${goal ? ", saw_cancel_goal" : ""} }
                    assert m.step(before, event) == flatline.state.accept(move done, [(7u64, "${row.id}", target.clone(), ${stamp("6u64","saw_cancel_goal")})])${shortage}
${guardTest.join("\n")}
                }
            }
            if !listed { assert m.step(before, event).is_rejected() }
        }
        assert enabled.len() == count
    }
    let exhausted = ${name}Snapshot { binding: m, phase: "${row.initial}", version: std.u64.MAX }
    let none: Vec<${name}Event> = []
    m.events(exhausted, mut none)
    assert none.is_empty()
    assert covered == ${source.edges.length}
    let start = m.initial()
    let first = ${name}Event { key: 7, origin: "${row.id}", action: "${action}", grant: "${grant}", version: 2 }
    assert m.step(start, first).is_rejected()
    first.version = 1
    first.key = 8
    assert m.step(start, first).is_rejected()
    first.key = 7
    first.origin = "other"
    assert m.step(start, first).is_rejected()
${traces.join("\n")}
}`;
}

const blocks = lifecycleMachines.map(row=>{
  const {repo,model,aliases,limits} = lifecycleBindings.get(row.id);
  const graphs = releases[repo].graphs;
  for (const alias of aliases) {
    const {file:ignored,...a} = graphs[alias],{file:original,...b} = graphs[model];
    assert.deepEqual(a,b,alias);
  }
  return reducer(row,graphs[model],limits);
});
// Keep a second spelling of the same leader model and the fixed one-state
// profile under test without counting either as a new catalogue decision.
{
  const repo="helix",model="MasterSlave",symbol="ArchiveMaster";
  const g = releases[repo].graphs[model];
  const row = {id:repo+"."+model,initial:g.initial,reference:{symbol},edges:g.edges.map(([a,e,b])=>[a,e,"",b]),scenarios:[]};
  blocks.push(reducer(row,g,{MASTER:"one leader",SLAVE:"the replica count"}));
}
const fixed = releases.plone.graphs.one_state_workflow;
assert.deepEqual(fixed.states,["published"]);
assert.deepEqual(fixed.edges,[]);
const attempts = [...new Set(Object.values(releases.plone.graphs).flatMap(g=>g.edges.map(e=>e[1])))];
blocks.push(`@derive(Copy, Eq, Show)
priv enum FixedPublication { Published }

priv fn FixedPublication.step(s: FixedPublication, _event: str) -> flatline.state.Transition<FixedPublication, str> {
    flatline.state.reject(s, "no transition declared for one_state_workflow")
}

test "FixedPublication rejects every default Plone action in the one-state profile" {
    let actions: Vec<str> = ${list([...attempts,"unlisted"])}
    for action in actions {
        assert FixedPublication.Published.step(action).is_rejected()
    }
}`);
for (const row of lifecycleStack) blocks.push(compileJoin(row,parts,{lifecycle:true}));
const output = "namespace flatline.example.demo\n\n// Generated by apps/web/scripts/build/build-lifecycle-tests.mjs. See apps/web/public/catalogue-notices.txt.\n\n" +
  blocks.join("\n\n").replaceAll("\n\n                }","\n                }")+"\n";
if (process.argv.includes("--check")) assert.ok(readFileSync(file,"utf8")===output,"Published lifecycle drift");
else writeFileSync(file,output);
