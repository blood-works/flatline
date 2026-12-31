import { portal, markdownPath } from "./portal.ts";
import { linksFor } from "../catalogue/brief.ts";
import { experiment } from "./experiments.ts";
import { course, history, definition, intro, originLead, project, projectBundle, units } from "./academy.ts";
import { guides } from "./docs.ts";
import { repo, version, type Diagram, type DocPage } from "./model.ts";

function diagram({ caption, paths }: Diagram) {
  return [caption, paths.map((steps) => "- " + steps.join(" → ")).join("\n")];
}

function render(page: DocPage) {
  const path = page.slug ? "/docs/" + page.slug : "/docs";
  const parts = ["# " + page.title, version + " · [HTML](" + path + ")", page.summary];
  if (!page.slug) parts.push("[Agent setup](/markdown/docs/quickstart) · [Find a pattern](/statecharts/catalogue) · [Agent workflow](/docs/agents) · [State Academy](/academy)");
  if (page.diagram) parts.push(...diagram(page.diagram));
  for (const section of page.sections) {
    const { heading, paragraphs, bullets, table, code, examples, callout } = section;
    parts.push("## " + heading, "[Section](" + path + "#" + section.id + ")", ...paragraphs);
    if (section.guarantee) {
      const g = section.guarantee;
      parts.push("### Agent verification criteria", [
        "- Given " + g.given, "- Required behaviour — " + g.required,
        "- Forbidden effect — " + g.forbidden, "- Outside this check — " + g.excludes,
        "- Apply the verification policy in [docs.json](/docs.json). Record observed results separately from these expectations.",
      ].join("\n"));
    }
    if (bullets) parts.push(bullets.map((item) => "- " + item).join("\n"));
    if (section.diagram) parts.push(...diagram(section.diagram));
    if (table) {
      const rows = [table.columns, table.columns.map(() => "---"), ...table.rows];
      parts.push(table.caption, rows.map((row) =>
        "| " + row.map((cell) => cell.replaceAll("|", "\\|")).join(" | ") + " |"
      ).join("\n"));
    }
    for (const example of [...(code ? [code] : []), ...(examples ?? [])]) {
      const source = example.source ? ` ([${example.source}](${repo}/blob/main/${example.source}))` : "";
      parts.push(example.label + source + (example.source && !example.declaration ? " · Source excerpt" : ""), ["```" + example.language, example.code, "```"].join("\n"));
    }
    if (callout) parts.push(`> **${callout.title}** ${callout.body}`);
    for (const item of linksFor(page.slug, section.id)) {
      parts.push(`**[${item.question}](${item.html})** · ${item.level} · ${item.evidence} · ${item.scenario}`,
        `Catalogue ID \`${item.id}\` · [Edit chart in Blood](${item.lab}) · [Step through the chart](${item.replay}) · [Agent brief](${item.brief}) · [Markdown](${item.markdown}) · [JSON](${item.json}) · [Mermaid](${item.mermaid})`);
    }
  }
  return parts.join("\n\n") + "\n";
}

const pages = new Map(guides.map((page) => [page.slug ? "/docs/" + page.slug : "/docs", render(page)]));

const academy = new Map<string, string>();
academy.set("/academy", [
  "# State Academy", intro, definition,
  "The station gate starts locked. A valid ticket unlocks it. Walking through locks it again.",
  "[Try the gate](/academy) · [Who invented state machines?](/markdown/academy/history)",
  ...units.flatMap((u, i) => ["## " + u.title, u.goal, ...course.filter(l => l.unit === i)
    .map(l => `${l.number}. [${l.title}](/markdown${l.href}) · ${l.subject}`)]),
  "Exercises use synthetic data. [Developer handbook](/markdown/docs)", "",
].join("\n\n"));
academy.set("/academy/history", [
  "# Who invented state machines?", originLead,
  ...history.flatMap(h => ["## " + h.date + " · " + h.title, h.text,
    `[${h.source}](${h.url})` + (h.more ? ` · [${h.further}](${h.more})` : "")]),
  "[State Academy](/markdown/academy)", "",
].join("\n\n"));
for (const l of course) {
  const { step, link } = l;
  const { paths, chart, native } = experiment(l);
  academy.set(l.href, [
    "# " + l.title, `[State Academy](/markdown/academy) · [Lesson ${l.number}](${l.href}) · ${l.subject}`,
    l.story, l.question, `- ${l.right}\n- ${l.wrong}`,
    "## " + l.right, l.reason, l.mistake,
    `${step.from} → ${step.event} → ${step.to}. ${step.action} [Decision](${l.checkpoint})`,
    "## Try it yourself", l.tryIt,
    ...paths.map(p => "**" + p.label + "** · " + p.scenario + "\n\n" +
      p.steps.map(s => "- `" + s.from + "` → `" + s.event + "` → `" + s.to + "`. " + s.detail).join("\n")),
    "## Blood " + chart.blood + " decision function",
    ["```blood", chart.source.trimEnd(), "```"].join("\n"),
    chart.scope + " [Open this rule in the lesson](" + l.href + "#decision-code).",
    "## Inside Flatline", native.note, "Source excerpt · `" + native.file + "`",
    ["```blood", native.code, "```"].join("\n"),
    ...(l.slug === "capstone" ? ["[Order system bundle](" + projectBundle + ") · [Agent task](/docs#assignment)", ...project] : []),
    `[Walkthrough](${link.replay}) · [Blood editor](${l.edit}) · [Agent brief](${link.brief}) · [Guide](${l.guide})`,
    ...(l.reflection ?? []),
    ...(l.reading ? [`[${l.reading[0]}](${l.reading[1]})`] : []),
    `[${l.id}](${link.html}) · ${l.scenario} · [Local setup](/docs/quickstart#prerequisites)`,
    ["```sh", l.command, "```"].join("\n"), l.scope, "",
  ].join("\n\n"));
}

export function markdownFor(path: string) {
  if (academy.has(path)) return academy.get(path);
  const info = portal.find((p) => markdownPath(p.path) === "/markdown" + path);
  if (!info) return pages.get(path);
  return ["# " + info.title, version + " · [HTML](" + info.path + ")", info.body,
    ...(info.links ?? []).map(([id, title, text]) => "- [" + title + "](" + info.path + "#" + id + ") " + text),
    "[Developer index](/llms.txt)", ""].join("\n\n");
}

export function fullHandbook() {
  return [...pages.values()].join("\n---\n\n");
}
