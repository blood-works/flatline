import { highlight } from "./highlight.ts";
import { linksFor, caseStudy } from "../catalogue/brief.ts";
import { catalogue } from "./catalogue.ts";
import type { DocPage } from "./model.ts";
import { version } from "./model.ts";
import { start } from "./start.ts";
import { payment, machines, durable, routing } from "./guides.ts";
import { packages, tools, verification, storage, cookbook } from "./handbook.ts";
import { markdownPath } from "./portal.ts";
import { operations } from "./operations.ts";
import { workflowIssues } from "./workflowIssues.ts";
import { quickstart } from "./chapters/quickstart.ts";
import { agents } from "./chapters/agents.ts";
import { architecture } from "./chapters/architecture.ts";
import { workflows } from "./chapters/workflows.ts";
import { actionCodes, apiReference } from "./chapters/apiReference.ts";
import { formatLlmsTxt } from "./llms.ts";

export const DOC_PAGES: readonly DocPage[] = [
  quickstart,
  agents,
  catalogue,
  tools,
  machines,
  durable,
  payment,
  routing,
  storage,
  verification,
  workflowIssues,
  operations,
  cookbook,
  architecture,
  workflows,
  apiReference,
];

const chapters = [start, ...DOC_PAGES];
export const guides = [...chapters, ...packages];

// Prepare inline code, links and diagram paths in the loader so the guides
// remain plain HTML and the Markdown export can use the original prose.
export type Inline = { text: string; code?: boolean; href?: string };
function inline(text: string): Inline[] {
  return text.split(/(`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/)[^\s)]+\))/g).map((part, i) => {
    if (i % 2 === 0) return { text: part };
    if (part.startsWith("`")) return { code: true, text: part.slice(1, -1) };
    const end = part.indexOf("](");
    return { text: part.slice(1, end), href: part.slice(end + 2, -1) };
  });
}

export function loadDoc(slug: string) {
  const guide = guides.find((page) => page.slug === slug);
  const reference = slug.startsWith("api/");
  const index = chapters.findIndex((p) => p.slug === (reference ? "api-reference" : slug));
  if (!guide || index < 0) throw new Response(null, { status: 404 });

  const navItems = chapters.map(({ slug, shortTitle }, position) => ({
    href: slug ? `/docs/${slug}` : "/docs", shortTitle, active: position === index,
  }));

  const page = {
    start: !slug,
    version,
    markdown: markdownPath(slug ? "/docs/" + slug : "/docs"),
    reference,
    title: guide.title,
    packageParts: reference ? guide.title.split(/(?<=\.)/) : null,
    summary: guide.summary,
    diagram: guide.diagram ?? null,
    sections: guide.sections.map(({ id, heading, paragraphs, bullets, code, examples, diagram, table, callout }) => ({
      id, heading, table: table ?? null,
      cases: linksFor(slug, id).map(item => ({
        ...item,
        steps: caseStudy(item.id, item.scenario).steps.map((step, n) => ({
          ...step, key: id + "-" + item.id + "-" + n, href: item.replay + "&step=" + (n + 1),
        })),
      })),
      headingParts: reference ? heading.split(/(?<=[._])/) : [heading],
      paragraphs: paragraphs.map(inline),
      bullets: bullets?.map(inline) ?? null,
      diagram: diagram ?? null,
      snippets: [...(code ? [code] : []), ...(examples ?? [])].map(({code, ...item}) => ({
        ...item, tokens: highlight(code, item.language),
      })),
      callout: callout ? { tone: callout.tone, title: inline(callout.title), body: inline(callout.body) } : null,
    })),
  };
  return { page, navItems, prev: navItems[index - 1] ?? null, next: navItems[index + 1] ?? null };
}

export function buildLlmsTxt() {
  return formatLlmsTxt(chapters, actionCodes);
}
