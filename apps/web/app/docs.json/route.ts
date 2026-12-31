import { course, units } from "../../src/content/academy.ts";
import { guides } from "../../src/content/docs.ts";
import { linksFor } from "../../src/catalogue/brief.ts";
import { markdownPath, portal } from "../../src/content/portal.ts";
import { compatibility, version } from "../../src/content/model.ts";

// Obligations are attached to their guides. Executable examples stay in Markdown.
const index = JSON.stringify({
  schema: 1,
  version,
  compatibility,
  handbook: "/llms-full.txt",
  start: { task: "/docs#assignment", context: "/docs#context", inspect: "/docs/agents#inspect", verify: "/docs/verification#model" },
  verification: {
    scope: "Local fixtures only. A guarantee describes required behaviour, not a passing result.",
    checks: "Match section command labels to the guide Markdown. For each case fetch its brief and inspect invariant, recovery, reference.scope and scenario.steps.",
    record: ["revision", "toolchain", "scenario", "command", "executed", "failed", "skipped", "observedEffects", "unverified"],
    blocked: "Missing inputs, zero selected tests, skipped required cases or a scope mismatch leave the claim unverified. Report failures with the first counterexample.",
    performance: {
      agree: ["customer operation", "deadline", "traffic and failure profile", "cost ceiling"],
      compare: ["completion rate within deadline", "rejections", "p95 latency", "oldest waiting order", "backlog recovery time", "cost per completed order"],
      limits: "Compare the same workload before and after a change. Flag missing observations. A synthetic run cannot certify production uptime.",
    },
    escalate: "Surface customer impact, unmet targets and decisions that require authority. Never reconcile a live effect on the basis of a test.",
  },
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
      sections: sections.map(({ id, heading, code, examples, guarantee }) => {
        const samples = [...(code ? [code] : []), ...(examples ?? [])];
        return {
          heading, guarantee, href: html + "#" + id,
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
