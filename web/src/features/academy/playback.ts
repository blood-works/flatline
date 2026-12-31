import type { Experiment } from "../../content/experiments.ts";
import { parse, step, type Model, type Rule } from "../lab/model.ts";

// The stories describe the published policy. Stop at the first difference
// instead of attaching the original story to a different compiled state.
export function playback(demo: Experiment, index: number, requested: number, table: Rule[]) {
  const path = demo.paths[index];
  const mismatch = path.steps.findIndex(s => step(table,s.from,s.event) !== s.to);
  const end = mismatch < 0 ? path.steps.length : mismatch+1;
  const cursor = Math.min(requested, end);
  const event = path.steps[cursor-1];
  const changed = mismatch >= 0 && cursor === end;
  const to = event ? step(table,event.from,event.event) : null;
  const trail = path.steps.slice(0, changed ? cursor-1 : cursor).map(({from,to})=>({from,to}));
  if (changed && to) trail.push({from:event.from,to});
  return { path, cursor, event, end, changed, to, trail };
}

export function firstDifference(demo:Experiment, table: Rule[]) {
  for (const [index,path] of demo.paths.entries()) {
    const frame = playback(demo,index,path.steps.length,table);
    if (frame.changed) return { index, cursor:frame.cursor };
  }
  return null;
}

// Use the same line numbers as the editor, including comments and blank lines.
// Removing a branch makes the catch-all rule handle that event.
export function decisionLine(model:Model, source:string, event?:Pick<Rule,"event"|"from">) {
  if (!event) return 0;
  const rule = parse(model,source).find(r => r.event === event.event && r.from === event.from);
  return rule?.line ?? source.split("\n").findIndex(line =>
    line.split("//")[0].trim().replace(/\s+/g," ") === "_ => .None") + 1;
}
