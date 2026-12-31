import type { Workflow } from "../../catalogue/types.ts";

export const blood = "0.0.28";
export const signature = "priv fn decide(s: Phase, e: Event) -> Option<Phase> {";
export const limit = 8192;
export const scope = "Synthetic state transitions only. Each event assumes its guard. A matching chart cannot verify commands, external effects, receipts or durability.";
export type Rule = { from: string; event: string; to: string | null };

function variant(label: string) {
  const name = label.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => c?.toUpperCase() ?? "")
    .replace(/^[a-z]/, c => c.toUpperCase());
  return name === "Self" ? "SelfEvent" : name;
}

export function model(item: Workflow) {
  const states = [...new Set([item.initial, ...item.edges.flatMap(([s,,,t]) => [s,t])])];
  const events = [...new Set(item.edges.map(edge => edge[1]))];
  for (const names of [states, events]) {
    if (new Set(names.map(variant)).size !== names.length ||
        names.some(name => !/^[A-Z][A-Za-z0-9]{0,127}$/.test(variant(name)))) {
      throw Error("Invalid Blood variants for " + item.id);
    }
  }
  const edges = item.edges.map(([from,event,guard,to,action]) => ({from,event,guard,to,action}));
  return { id: item.id, title: item.title, initial: item.initial, invariant: item.invariant, recovery: item.recovery,
    states, events, edges, scenarios: item.scenarios, reference: item.reference,
    phases: states.map(variant), signals: events.map(variant), blood, scope,
    source: render(edges), endpoint: "/api/lab/" + item.id };
}

export type Model = ReturnType<typeof model>;
export function render(rules: Rule[]) {
  return [signature, "    match e {", ...rules.map(({from,event,to}) =>
    `        .${variant(event)} if s is .${variant(from)} => ${to ? ".Some(." + variant(to) + ")" : ".None"}`),
    "        _ => .None", "    }", "}", ""].join("\n");
}

export class InvalidRule extends Error {
  line: number;
  constructor(line: number, reason: string) {
    super(`Line ${line} · ${reason}`);
    this.line = line;
  }
}

// Parse the entire editor input. The compiler receives canonical Blood rebuilt
// from trusted catalogue names only. No user text reaches a file or a shell.
export function parse(m: Model, source: string) {
  if (typeof source !== "string" || source.length > limit) throw new InvalidRule(1, "Supply up to 8,192 characters of Blood.");
  const rows = source.split("\n").map((text,i) => ({
    text: text.split("//")[0].trim().replace(/\s+/g," "), line: i+1,
  })).filter(r => r.text);
  for (const [i, expected] of [signature,"match e {"].entries()) {
    if (rows[i]?.text !== expected) throw new InvalidRule(rows[i]?.line ?? i+1, "Keep the header “" + expected + "”.");
  }
  const rules: (Rule & {line:number})[] = [];
  const lookup = (name:string, group:"state"|"event", line:number) => {
    const i = (group === "state" ? m.phases : m.signals).indexOf(name);
    if (i < 0) throw new InvalidRule(line, "Unknown " + group + " ." + name + ". Check the available names.");
    return (group === "state" ? m.states : m.events)[i];
  };
  let i = 2;
  for (; i < rows.length && rows[i].text !== "_ => .None"; i++) {
    const { text, line } = rows[i];
    const hit = /^\.(\w+) if s is \.(\w+) => (?:\.Some\(\.(\w+)\)|\.None)$/.exec(text);
    if (!hit) throw new InvalidRule(line, "Use .Event if s is .State => .Some(.Next) or .None, one rule per line.");
    const event = lookup(hit[1],"event",line);
    const from = lookup(hit[2],"state",line);
    const to = hit[3] ? lookup(hit[3],"state",line) : null;
    if (rules.some(r => r.from === from && r.event === event)) throw new InvalidRule(line, "Duplicate event for " + from + ".");
    rules.push({from,event,to,line});
  }
  if (!rules.length || rules.length > 64) throw new InvalidRule(3, "Keep between 1 and 64 rules.");
  for (const expected of ["_ => .None","}","}"]) {
    if (rows[i]?.text !== expected) throw new InvalidRule(rows[i]?.line ?? (rows.at(-1)!.line+1), "Expected “" + expected + "”.");
    i++;
  }
  if (rows[i]) throw new InvalidRule(rows[i].line, "Only the decision function can be edited.");
  return rules;
}

export function step(table: Rule[], from: string, event: string) {
  return table.find(r => r.from === from && r.event === event)?.to ?? null;
}

export function play(m: Model, table: Rule[], events: string[]) {
  let current = m.initial;
  return events.map(event => {
    if (!m.events.includes(event)) throw Error("Unknown input " + event);
    const from = current;
    const to = step(table,from,event);
    current = to ?? from;
    return {from,event,to, state:current, expected:step(m.edges,from,event)};
  });
}

// Both the browser and the headless runner inspect the actual WASM outputs.
// 0 means no matching rule, while a self-loop has a positive state ID.
export async function verify(m: Model, bytes: Uint8Array<ArrayBuffer>) {
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error("Unexpected WebAssembly imports.");
  const instance = await WebAssembly.instantiate(module, {});
  const run = instance.exports.chart_step;
  if (typeof run !== "function") throw Error("Missing chart_step export.");
  const table: Rule[] = [], differences = [];
  for (const [s,from] of m.states.entries()) {
    for (const [e,event] of m.events.entries()) {
      const id = run(s,e);
      if (!Number.isInteger(id) || id < 0 || id > m.states.length) throw Error("Invalid state from Blood.");
      const to = m.states[id-1] ?? null;
      const expected = step(m.edges,from,event);
      if (to) table.push({from,event,to});
      if (to !== expected) differences.push({from,event,expected,to});
    }
  }
  const scenarios = m.scenarios.map(({name,events,end}) => {
    const trace = play(m,table,events);
    const first = trace.findIndex(r => r.to !== r.expected);
    return {name, end, actual:trace.at(-1)?.state ?? m.initial, firstMismatch:first < 0 ? null : first+1};
  });
  const matches = !differences.length && scenarios.every(s => s.end === s.actual && s.firstMismatch === null);
  return {blood, table, differences, pairs:m.states.length*m.events.length, scenarios, matches};
}

export type Result = Awaited<ReturnType<typeof verify>>;
