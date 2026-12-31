import { guides } from "./docs.ts";
import { repo, version, type Diagram, type DocPage } from "./model.ts";

function diagram({ caption, paths }: Diagram) {
  return [caption, paths.map((steps) => "- " + steps.join(" → ")).join("\n")];
}

function render(page: DocPage) {
  const parts = [`# ${page.title}`, version, page.summary];
  if (page.diagram) parts.push(...diagram(page.diagram));
  for (const section of page.sections) {
    const { heading, paragraphs, bullets, table, code, examples, callout } = section;
    parts.push(`## ${heading}`, ...paragraphs);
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
      parts.push(example.label + source, ["```" + example.language, example.code, "```"].join("\n"));
    }
    if (callout) parts.push(`> **${callout.title}** ${callout.body}`);
  }
  return parts.join("\n\n") + "\n";
}

const pages = new Map(guides.map((page) => [page.slug ? "/docs/" + page.slug : "/docs", render(page)]));

export function markdownFor(path: string) {
  return pages.get(path);
}

export function fullHandbook() {
  return [...pages.values()].join("\n---\n\n");
}
