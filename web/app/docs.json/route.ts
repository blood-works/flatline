import { course, units } from "../../src/content/academy.ts";
import { guides } from "../../src/content/docs.ts";
import { linksFor } from "../../src/catalogue/brief.ts";
import { markdownPath, portal } from "../../src/content/portal.ts";
import { version } from "../../src/content/model.ts";

// A routing index only. Code and instructions stay in the canonical Markdown.
const index = JSON.stringify({
  schema: 1,
  version,
  handbook: "/llms-full.txt",
  start: { task: "/docs#assignment", context: "/docs#context", inspect: "/docs/agents#inspect", verify: "/docs/verification#model" },
  academy: {
    html: "/academy", markdown: "/markdown/academy", history: "/markdown/academy/history",
    lessons: course.map(l => ({
      unit: units[l.unit].title, title: l.title, subject: l.subject, html: l.href, markdown: markdownPath(l.href),
      brief: l.link.brief, checkpoint: l.checkpoint, lab: l.edit, replay: l.link.replay,
    })),
  },
  catalogue: "/catalogue/v1/manifest.json",
  portal: portal.map(({ path, title }) => ({ title, html: path, markdown: markdownPath(path) })),
  guides: guides.map(({ slug, title, summary, sections }) => {
    const html = slug ? "/docs/" + slug : "/docs";
    return {
      title, summary, html, markdown: markdownPath(html),
      sections: sections.map(({ id, heading, code, examples }) => {
        const samples = [...(code ? [code] : []), ...(examples ?? [])];
        return {
          heading, href: html + "#" + id,
          cases: linksFor(slug, id),
          sources: [...new Set(samples.flatMap((s) => s.source ? [s.source] : []))],
          commands: samples.filter((s) => s.language === "sh").map((s) => s.label),
        };
      }),
    };
  }),
});

export function GET() {
  return new Response(index, { headers: { "content-type": "application/json; charset=utf-8" } });
}
