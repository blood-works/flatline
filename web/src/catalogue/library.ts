import { pilot } from "./pilot.ts";

const entries = new Map(pilot.map((item) => [item.id, item]));
if (entries.size !== pilot.length) throw new Error("Duplicate workflow ID");

export const index = pilot.map(({ id, title, industry, pattern, summary, keywords }) => ({
  id, title, industry, pattern, summary, keywords,
}));

export function entry(id: string) {
  return entries.get(id);
}

export function markdown(id: string) {
  const item = entry(id);
  if (!item) throw new Error(`Unknown workflow ${id}`);
  const { reference } = item;
  return [
    `# ${item.title}`, "", `${item.id} · ${item.industry} · ${item.pattern}`, "", item.summary,
    "", "## Ownership", "", item.owner, "", item.identity,
    "", "## Invariant", "", item.invariant, "", "## Recovery", "", item.recovery,
    "", "## Transitions", "",
    `Initial state **${item.initial}**. Terminal states **${item.terminals.join(", ")}**.`, "",
    "| From | Event | Guard | To | Action |", "| --- | --- | --- | --- | --- |",
    ...item.edges.map((edge) => "| " + edge.map((s) => s.replaceAll("|", "\\|")).join(" | ") + " |"),
    "", "## Scenarios", "",
    ...item.scenarios.map(({ name, events, end, expect }) =>
      `- **${name}** · ${events.join(" → ")} → **${end}**. ${expect}`),
    "", "## Blood example", "", `\`${reference.file}\` · ${reference.symbol}`, "",
    reference.scope, "", "```sh", reference.command, "```",
  ].join("\n");
}
