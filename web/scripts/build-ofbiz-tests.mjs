// Compile published graphs and explicit cross-record policies to native Blood.
// Each reducer has its own transition function. No runtime graph parser, network
// provider or string evaluation. The tests compare each compiled function against the
// projected pairs. Use extract-ofbiz.py --check to verify the source projection.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { ofbizMachines, ofbizStack } from "../src/catalogue/ofbizStack.ts";
import { tables } from "../src/catalogue/ofbizTables.ts";

const all = new Map([...ofbizMachines,...ofbizStack].map(r=>[r.id,r]));
const file = new URL("../../examples/demo/ofbiz_lifecycles_tests.blood",import.meta.url);
const quote = JSON.stringify;
const list = values => "[" + values.map(s=>quote(s)).join(", ") + "]";
const fact = "(u64, str, str, u64)";
const sym = row => row.reference.symbol;
const family = row => row.source.section.split(" ")[0];
function machine(row) {
  const name = sym(row);
  const kind = family(row);
  const pairs = tables[kind].edges;
  const states = [...new Set(row.edges.flatMap(([from,,,to])=>[from,to]))];
  const changes = row.edges.filter(([from,,,to])=>from!==to);
  const paths = row.scenarios.filter(s=>!["WrongCase","Gap"].includes(s.events[0]));
  const first = paths[0].events[0];
  const rules = states.flatMap(state=>{
    const targets = changes.filter(([s])=>s===state).map(e=>e[3]);
    return targets.length ? ["            " + quote(state) + " => " + targets.map(t=>"target == " + quote(t)).join(" || ")] : [];
  });
  return `@derive(Copy, Eq, Show)
priv struct ${name} { key: u64 }

@derive(Eq, Show, std.Json)
priv struct ${name}Snapshot { key: u64, revision: u64, phase: str }

// Input and output are (case key, origin, status, version).
// The adapter verifies the pinned record, authenticates observations and orders its status changes.
impl flatline.state.Machine<${name}Snapshot, ${fact}, ${fact}> for ${name} {
    fn initial(m: ${name}) -> ${name}Snapshot {
        ${name}Snapshot { key: m.key, revision: 0, phase: "${row.initial}" }
    }

    fn step(m: ${name}, s: ${name}Snapshot, e: ${fact})
        -> flatline.state.Transition<${name}Snapshot, ${fact}> {
        let (key, origin, target, version) = e
        let revision = s.revision
        let current = s.phase.clone()
        if key == 0 || key != m.key || s.key != key || origin != "${kind}" || version == 0 {
            return flatline.state.reject(s.clone(), "wrong case, origin or version")
        }
        if version == revision && target == current {
            return flatline.state.ignore(s.clone(), "same status replayed")
        }
        if version <= revision || version - revision != 1 {
            return flatline.state.reject(s.clone(), "stale, conflicting or missing change")
        }
        let allowed = match current {
${rules.join("\n")}
            _ => false
        }
        if !allowed { return flatline.state.reject(s.clone(), "unlisted change") }
        let next = ${name}Snapshot { key, revision: version, phase: target.clone() }
        flatline.state.accept(move next, [(key, "${row.id}", target.clone(), version)])
    }

    fn event_name(_m: ${name}, e: ${fact}) -> str {
        let (_, _, target, _) = e
        target.clone()
    }
    fn events(_m: ${name}, _s: ${name}Snapshot, mut _out: Vec<${fact}>) {}
}

priv fn ${name}.trace(m: ${name}, changes: str) -> ${fact} needs { std.test.Asserts } {
    let s = m.initial()
    let report: ${fact} = (m.key, "${row.id}", "${row.initial}", 0)
    for target in changes.split(" ") {
        let revision = s.revision
        let event: ${fact} = (m.key, "${kind}", target.clone(), revision + 1)
        let .Accepted(done) = m.step(s, event) else {
            assert false
            return report
        }
        assert done.commands.len() == 1
        report = done.commands[0].clone()
        s = done.next.clone()
        assert report == (m.key, "${row.id}", target.clone(), revision + 1)
        assert m.step(s, event).is_ignored()
    }
    report
}

test "${name} checks published ${kind} pairs, wrong record, version gaps and exact replay" {
    let m = ${name} { key: 7 }
    let states: Vec<str> = ${list(states)}
    let valid: Vec<str> = ${list(pairs.map(pair=>pair.join("/")))}
    for current in states {
        for target in states {
            let before = ${name}Snapshot { key: 7, revision: 9, phase: current.clone() }
            let decision = m.step(before, (7, "${kind}", target.clone(), 10))
            if valid.contains("$current/$target") {
                let after = ${name}Snapshot { key: 7, revision: 10, phase: target.clone() }
                assert decision == flatline.state.accept(move after, [(7u64, "${row.id}", target.clone(), 10u64)])
            } else {
                assert decision.is_rejected()
            }
        }
    }
    let start = m.initial()
    assert m.step(start, (8, "${kind}", "${first}", 1)).is_rejected()
    assert m.step(start, (7, "other", "${first}", 1)).is_rejected()
    assert m.step(start, (7, "${kind}", "${first}", 2)).is_rejected()
    assert m.step(${name} { key: 8 }.initial(), (7, "${kind}", "${first}", 1)).is_rejected()
    let seen = ${name}Snapshot { key: 7, revision: 1, phase: "${first}" }
    assert m.step(seen, (7, "${kind}", "${row.initial}", 1)).is_rejected()
    for changes in ${list(paths.map(s=>s.events.join(" ")))} {
        let _ = m.trace(changes)
    }
}`;
}

// For each scenario, construct the actual upstream path that supplies each
// input. This is deliberately stricter than fabricating a child success event.
function evidence(row,path) {
  if (!row.composition) return sym(row) + ' { key: 7 }.trace("' + path.join(" ") + '")';
  const children = row.composition.components.map(c=>all.get(c.id));
  assert.ok(path.length >= 1 && path.length <= children.length);
  const inputs = path.map((event,i)=>{
    const match = children[i].scenarios.find(s=>s.end===event && !["Gap","WrongCase"].includes(s.events[0]));
    assert.ok(match,row.id+" cannot receive "+event+" from "+children[i].id);
    return evidence(children[i],match.events);
  });
  return sym(row) + ".verify(" + inputs[0] + ", " + (inputs.length>1?".Some("+inputs[1]+")":".None") + ")";
}

function composition(row) {
  const name = sym(row);
  const [left,right] = row.composition.components.map(c=>c.id);
  assert.ok(row.scenarios.some(s=>s.events.length===2),row.id+" does not reach both children");
  const routes = row.edges.map(([from,event,,to])=>{
    const src = from===row.initial ? left:right;
    return '            "' + from + '" if origin == "' + src + '" && target == "' + event + '" => "' + to + '"';
  });
  const checks = row.scenarios.map(s=>'    assert ' + evidence(row,s.events) + ' == (7u64, "' + row.id + '", "'+s.end+'", '+s.events.length+'u64)');
  const integrated = row.composition.level==="System" ? "integration " : "";
  return `@derive(Copy, Eq, Show, std.Json)
priv struct ${name} { key: u64, first_version: u64, second_version: u64 }

@derive(Eq, Show, std.Json)
priv struct ${name}Snapshot { binding: ${name}, phase: str, first: str = "", second: str = "" }

// Input and output are (case key, origin, status, version). Versions identify
// the two snapshots pinned to this case by the owner before receipt delivery.
// A rejected early observation stays in the inbox for ordered delivery.
impl flatline.state.Machine<${name}Snapshot, ${fact}, ${fact}> for ${name} {
    fn initial(m: ${name}) -> ${name}Snapshot {
        ${name}Snapshot { binding: m, phase: "${row.initial}" }
    }

    fn step(m: ${name}, s: ${name}Snapshot, e: ${fact})
        -> flatline.state.Transition<${name}Snapshot, ${fact}> {
        let (key, origin, target, version) = e
        if s.binding != m || m.key == 0 || key != m.key || m.first_version == 0 || m.second_version == 0 {
            return flatline.state.reject(s.clone(), "case or snapshot missing")
        }
        let primary = origin == "${left}"
        if !primary && origin != "${right}" {
            return flatline.state.reject(s.clone(), "foreign source")
        }
        let expected = if primary { m.first_version } else { m.second_version }
        if version != expected { return flatline.state.reject(s.clone(), "wrong snapshot version") }
        let previous = if primary { s.first.clone() } else { s.second.clone() }
        if !previous.is_empty() {
            if previous == target { return flatline.state.ignore(s.clone(), "receipt replay") }
            return flatline.state.reject(s.clone(), "conflicting receipt")
        }
        let next = match s.phase {
${routes.join("\n")}
            _ => return flatline.state.reject(s.clone(), "unsupported or out of order")
        }
        if primary {
            let saved = ${name}Snapshot { binding: m, phase: next.clone(), first: target.clone() }
            flatline.state.accept(move saved, [(key, "${row.id}", next.clone(), 1u64)])
        } else {
            let saved = ${name}Snapshot { binding: m, phase: next.clone(), first: s.first.clone(), second: target.clone() }
            flatline.state.accept(move saved, [(key, "${row.id}", next.clone(), 2u64)])
        }
    }

    fn event_name(_m: ${name}, e: ${fact}) -> str {
        let (_, _, target, _) = e
        target.clone()
    }
    fn events(_m: ${name}, _s: ${name}Snapshot, mut _out: Vec<${fact}>) {}
}

priv fn ${name}.verify(a: ${fact}, b: Option<${fact}>) -> ${fact} needs { std.test.Asserts } {
    let (key, origin, event, version) = a
    let second = match b { .Some((_, _, _, v)) => v, .None => 1u64 }
    let m = ${name} { key: 7, first_version: version, second_version: second }
    let start = m.initial()
    let other = ${name} { key: 7, first_version: version, second_version: second + 1 }
    assert other.step(start, a).is_rejected()
    assert m.step(start, (8, origin.clone(), event.clone(), version)).is_rejected()
    assert m.step(start, (key, origin.clone(), event.clone(), version + 1)).is_rejected()
    assert m.step(start, (key, "foreign", event.clone(), version)).is_rejected()
    let .Accepted(first) = m.step(start, a) else {
        assert false
        return a.clone()
    }
    assert first.commands.len() == 1
    assert m.step(first.next, a).is_ignored()
    assert m.step(first.next, (key, origin.clone(), "conflict", version)).is_rejected()
    let .Some(input) = b else { return first.commands[0].clone() }
    assert m.step(start, input).is_rejected()
    let (_, who, what, stamp) = input
    assert m.step(first.next, (8, who.clone(), what.clone(), stamp)).is_rejected()
    assert m.step(first.next, (key, who.clone(), what.clone(), stamp + 1)).is_rejected()
    let .Accepted(done) = m.step(first.next, input) else {
        assert false
        return a.clone()
    }
    assert done.commands.len() == 1
    assert m.step(done.next, input).is_ignored()
    assert m.step(done.next, a).is_ignored()
    done.commands[0].clone()
}

test "${name} ${integrated}checks every child handoff and rejects stale or premature evidence" {
${checks.join("\n")}
}`;
}

const text = "namespace flatline.example.demo\n\n// Generated by web/scripts/build-ofbiz-tests.mjs. Apache OFBiz 24.09.09.\n// See web/public/catalogue-notices.txt for provenance and licence.\n\n" +
  [...all.values()].map(row=>row.composition ? composition(row) : machine(row)).join("\n\n") + "\n";
if (process.argv.includes("--check")) assert.equal(readFileSync(file,"utf8")===text,true,"Outdated OFBiz reducers");
else writeFileSync(file,text);
