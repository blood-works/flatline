// Compile an ordered reconciliation of two frozen child snapshots.
// Only ROS receipts need a separate cancellation history bit.
import assert from "node:assert/strict";

const sym = row => row.reference.symbol;

// For each scenario, construct the actual upstream path that supplies each
// input. This is deliberately stricter than fabricating a child success event.
function evidence(row,path,all) {
  if (!row.composition) return sym(row) + ' { key: 7 }.trace("' + path.join(" ") + '")';
  const children = row.composition.components.map(c=>all.get(c.id));
  assert.ok(path.length >= 1 && path.length <= children.length);
  const inputs = path.map((event,i)=>{
    const cancellation = row.id==="ros.goal-review" && i===0;
    const match = children[i].scenarios.find(s=>s.end===event && !["Gap","WrongCase"].includes(s.events[0])
      && (!cancellation || s.events.includes("CANCEL_GOAL")));
    assert.ok(match,row.id+" cannot receive "+event+" from "+children[i].id);
    const receipt = evidence(children[i],match.events,all);
    return row.id.startsWith("ros.") && !children[i].id.startsWith("ros.")
      ? sym(row)+".from_cluster("+receipt+")" : receipt;
  });
  return sym(row) + ".verify(" + inputs[0] + ", " + (inputs.length>1?".Some("+inputs[1]+")":".None") + ")";
}

export function compileJoin(row,all,{lifecycle=false}={}) {
  const ros = row.id.startsWith("ros.");
  const fact = ros ? "(u64, str, str, (u64, bool))" : "(u64, str, str, u64)";
  const open = ros ? "(" : "";
  const unused = ros ? ", _)" : "";
  const flag = ros ? ", saw_cancel_goal)" : "";
  const output = ros ? ", false)" : "";
  const cancel = row.id==="ros.goal-review";
  const name = sym(row);
  const [left,right] = row.composition.components.map(c=>c.id);
  const adapter = ros && !right.startsWith("ros.") ? `
// A Helix receipt has no action goal history. Keep its origin and revision.
priv fn ${name}.from_cluster(input: (u64, str, str, u64)) -> ${fact} {
    let (key, origin, status, version) = input
    (key, origin.clone(), status.clone(), (version, false))
}
` : "";
  assert.ok(row.scenarios.some(s=>s.events.length===2),row.id+" does not reach both children");
  const routes = row.edges.map(([from,event,,to])=>{
    const src = from===row.initial ? left:right;
    return '            "' + from + '" if origin == "' + src + '" && target == "' + event + '" => "' + to + '"';
  });
  const checks = row.scenarios.map(s=>'    assert ' + evidence(row,s.events,all) + ' == (7u64, "' + row.id + '", "'+s.end+'", '+open+s.events.length+'u64'+output+')');
  const goal = left === "ros.goal";
  const enabled = row.edges.flatMap(([from,event])=>{
    const first = from===row.initial;
    const journal = first && goal;
    const variants = !journal ? [false] : cancel || event==="CANCELED" ? [true] : [false,true];
    return variants.map(proof=>'            ("'+from+'", (m.key, "'+(first?left:right)+'", "'+event+'", '+open+'m.'+(first?'first':'second')+'_version'+(ros?', '+proof+')':'')+')),');
  });
  const historyGuard = !ros ? "" : goal ? `
        if !primary && saw_cancel_goal { return flatline.state.reject(s.clone(), "unexpected goal history") }
        if primary && !saw_cancel_goal${cancel?'':' && target == "CANCELED"'} {
            return flatline.state.reject(s.clone(), "missing accepted cancellation")
        }` : `
        if saw_cancel_goal { return flatline.state.reject(s.clone(), "unexpected goal history") }`;
  const extra = cancel ? `
    // Same status and revision. Only the history through CANCELING qualifies.
    let journal = ${sym(all.get(left))} { key: 7 }
    let review = ${name} { key: 7, first_version: 2, second_version: 1 }
    let start = review.initial()
    for ending in ["SUCCEED", "ABORT"] {
        let ordinary = journal.trace("EXECUTE \${ending}")
        let raced = journal.trace("CANCEL_GOAL \${ending}")
        assert review.step(start, ordinary).is_rejected()
        assert review.step(start, raced).is_accepted()
    }` : "";
  const integrated = row.composition.level==="System" ? "integration " : "";
  return `@derive(Copy, Eq, Show, std.Json)
priv struct ${name} { key: u64, first_version: u64, second_version: u64 }

@derive(Eq, Show, std.Json)
priv struct ${name}Snapshot { binding: ${name}, phase: str, first: str = "", second: str = ""${goal ? ", first_saw_cancel_goal: bool = false" : ""} }

${ros ? "// Receipt: case, origin, status, (version, saw_cancel_goal). A workflow or system\n// emits false because its own status captures the decision. Versions identify" : "// Input and output are (case key, origin, status, version). Versions identify"}
// the two snapshots pinned to this case by the owner before receipt delivery.
// A rejected early observation stays in the inbox for ordered delivery.
impl flatline.state.Machine<${name}Snapshot, ${fact}, ${fact}> for ${name} {
    fn initial(m: ${name}) -> ${name}Snapshot {
        ${name}Snapshot { binding: m, phase: "${row.initial}" }
    }

    fn step(m: ${name}, s: ${name}Snapshot, e: ${fact})
        -> flatline.state.Transition<${name}Snapshot, ${fact}> {
        let (key, origin, target, ${open}version${flag}) = e
        if s.binding != m || m.key == 0 || key != m.key || m.first_version == 0 || m.second_version == 0 {
            return flatline.state.reject(s.clone(), "case or snapshot missing")
        }
        let primary = origin == "${left}"${historyGuard}
        if !primary && origin != "${right}" {
            return flatline.state.reject(s.clone(), "foreign source")
        }
        let expected = if primary { m.first_version } else { m.second_version }
        if version != expected { return flatline.state.reject(s.clone(), "wrong snapshot version") }
        let previous = if primary { s.first.clone() } else { s.second.clone() }
        if !previous.is_empty() {
            if previous == target${goal ? " && (!primary || saw_cancel_goal == s.first_saw_cancel_goal)" : ""} { return flatline.state.ignore(s.clone(), "receipt replay") }
            return flatline.state.reject(s.clone(), "conflicting receipt")
        }
        let next = match s.phase {
${routes.join("\n")}
            _ => return flatline.state.reject(s.clone(), "unsupported or out of order")
        }
        if primary {
            let saved = ${name}Snapshot { binding: m, phase: next.clone(), first: target.clone()${goal ? ", first_saw_cancel_goal: saw_cancel_goal" : ""} }
            flatline.state.accept(move saved, [(key, "${row.id}", next.clone(), ${open}1u64${output})])
        } else {
            let saved = ${name}Snapshot { binding: m, phase: next.clone(), first: s.first.clone(), second: target.clone()${goal ? ", first_saw_cancel_goal: s.first_saw_cancel_goal" : ""} }
            flatline.state.accept(move saved, [(key, "${row.id}", next.clone(), ${open}2u64${output})])
        }
    }

    fn event_name(_m: ${name}, e: ${fact}) -> str {
        let (_, _, target, ${open}_${unused}) = e
        target.clone()
    }
${lifecycle ? `    fn events(m: ${name}, s: ${name}Snapshot, mut out: Vec<${fact}>) {
        let routes: Vec<(str, ${fact})> = [
${enabled.join("\n")}
        ]
        for route in routes {
            let (phase, candidate) = route
            if phase == s.phase && m.step(s, candidate).is_accepted() {
                out.push(candidate.clone())
            }
        }
    }` : `    fn events(_m: ${name}, _s: ${name}Snapshot, mut _out: Vec<${fact}>) {}`}
}

${adapter}priv fn ${name}.verify(a: ${fact}, b: Option<${fact}>) -> ${fact} needs { std.test.Asserts } {
    let (key, origin, event, ${open}version${flag}) = a
    let second = match b { .Some((_, _, _, ${open}v${unused})) => v, .None => 1u64 }
    let m = ${name} { key: 7, first_version: version, second_version: second }
    let start = m.initial()
    let other = ${name} { key: 7, first_version: version, second_version: second + 1 }
    assert other.step(start, a).is_rejected()
    assert m.step(start, (8, origin.clone(), event.clone(), ${open}version${flag})).is_rejected()
    assert m.step(start, (key, origin.clone(), event.clone(), ${open}version + 1${flag})).is_rejected()
    assert m.step(start, (key, "foreign", event.clone(), ${open}version${flag})).is_rejected()
${lifecycle ? `    let initial: Vec<${fact}> = []
    m.events(start, mut initial)
    assert initial.contains(a)
    for candidate in initial { assert m.step(start, candidate).is_accepted() }
` : ""}    let .Accepted(first) = m.step(start, a) else {
        assert false
        return a.clone()
    }
    assert first.commands.len() == 1
    assert m.step(first.next, a).is_ignored()
    assert m.step(first.next, (key, origin.clone(), "conflict", ${open}version${flag})).is_rejected()
${lifecycle ? `    let following: Vec<${fact}> = []
    m.events(first.next, mut following)
    for candidate in following { assert m.step(first.next, candidate).is_accepted() }
    let closed = ${row.terminals.map(t=>'first.next.phase == "' + t + '"').join(' || ')}
    assert following.is_empty() == closed
` : ""}    let .Some(input) = b else { return first.commands[0].clone() }
    assert m.step(start, input).is_rejected()
${lifecycle ? "    assert following.contains(input)\n" : ""}    let (_, who, what, ${open}stamp${unused}) = input
    assert m.step(first.next, (8, who.clone(), what.clone(), ${open}stamp${output})).is_rejected()
    assert m.step(first.next, (key, who.clone(), what.clone(), ${open}stamp + 1${output})).is_rejected()
    let .Accepted(done) = m.step(first.next, input) else {
        assert false
        return a.clone()
    }
    assert done.commands.len() == 1
    assert m.step(done.next, input).is_ignored()
    assert m.step(done.next, a).is_ignored()
${lifecycle ? `    let terminal: Vec<${fact}> = []
    m.events(done.next, mut terminal)
    assert terminal.is_empty()
` : ""}    done.commands[0].clone()
}

test "${name} ${integrated}checks every child handoff and rejects stale or premature evidence" {
${checks.join("\n")}${extra}
}`;
}
