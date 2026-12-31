import { lessonFor } from "../content/academy.ts";
import { validStep } from "../features/replay/trace.ts";
import { agentBrief, replayPath, trace } from "../catalogue/brief.ts";
import { entry } from "../catalogue/library.ts";
import { crashTest } from "../content/guides.ts";
import { handbook } from "../content/generated.ts";
import { crashFamilies } from "../features/replay/crash.ts";

export function replayPage(id: string, request: Request) {
  const item = entry(id);
  if (!item) throw new Response("Unknown chart", { status: 404 });
  const params = new URL(request.url).searchParams;
  for (const key of ["scenario", "step"]) {
    if (params.getAll(key).length > 1) throw new Response("Ambiguous " + key, { status: 400 });
  }
  const name = params.get("scenario") ?? item.scenarios[0].name;
  const index = item.scenarios.findIndex(s => s.name === name);
  if (index < 0) throw new Response("Unknown scenario", { status: 404 });
  const raw = params.get("step") ?? "0";
  if (!validStep(raw, item.scenarios[index].events.length)) {
    throw new Response("Invalid step", { status: 400 });
  }
  const { scenario, resources, ...brief } = agentBrief(item, item.scenarios[index]);
  const { symbol, file, test } = item.reference;
  const additional: Record<string, string> = handbook.replay;
  const code = additional[symbol] ?? item.excerpt;
  if (!code) throw Error("Missing Blood reference for " + id);
  return {
    academy: lessonFor(id, name), brief, initial: item.initial, terminals: item.terminals, summary: item.summary,
    code, file: item.excerpt ? file : test,
    sandbox: crashFamilies[id] ? { sources: handbook.sandbox, command: crashTest.code } : null,
    index, step: Number(raw), family: crashFamilies[id] ?? null,
    scenarios: item.scenarios.map((s, i) => ({
      name: s.name, end: s.end, expect: s.expect, steps: trace(item, s),
      brief: resources.scenarios[i].href, href: replayPath(id, s.name),
      chart: "/statecharts/catalogue/" + id + "?scenario=" + encodeURIComponent(s.name) + "#scenario-" + i,
    })),
  };
}
