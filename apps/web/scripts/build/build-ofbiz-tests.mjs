// Compile published graphs and explicit cross-record policies to native Blood.
// Each reducer has its own transition function. No runtime graph parser, network
// provider or string evaluation. The tests compare each compiled function against the
// projected pairs. Use bun scripts/extract/extract-ofbiz.ts --check to verify the source projection.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { ofbizMachines, ofbizStack } from "../../src/catalogue/stacks/ofbizStack.ts";
import { compileJoin } from "../tools/compile-join.mjs";
import { tables } from "../../src/catalogue/generated/ofbizTables.ts";

const all = new Map([...ofbizMachines,...ofbizStack].map(r=>[r.id,r]));
const file = new URL("../../../../apps/demo/tests/lifecycles/ofbiz_lifecycles_tests.blood",import.meta.url);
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

const text = "namespace flatline.example.demo\n\n// Generated by apps/web/scripts/build/build-ofbiz-tests.mjs. Apache OFBiz 24.09.09.\n// See apps/web/public/catalogue-notices.txt for provenance and licence.\n\n" +
  [...all.values()].map(row=>row.composition ? compileJoin(row,all) : machine(row)).join("\n\n") + "\n";
if (process.argv.includes("--check")) assert.equal(readFileSync(file,"utf8")===text,true,"Outdated OFBiz reducers");
else writeFileSync(file,text);
