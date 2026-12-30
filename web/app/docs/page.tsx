import type { PageProps } from "vessel-react";
import { DOC_PAGES, type DocSlug } from "../../src/content/docs";
import { DocsShell } from "../../src/features/docs/DocsShell";

export const prerender = true;

function buildDocView(slug: DocSlug) {
  const index = Math.max(0, DOC_PAGES.findIndex((entry) => entry.slug === slug));
  const page = DOC_PAGES[index];
  const navItems = DOC_PAGES.map((entry) => ({
    slug: entry.slug,
    shortTitle: entry.shortTitle,
    active: entry.slug === page.slug,
  }));
  const prev = index > 0 ? { slug: DOC_PAGES[index - 1].slug, shortTitle: DOC_PAGES[index - 1].shortTitle } : null;
  const next =
    index < DOC_PAGES.length - 1
      ? { slug: DOC_PAGES[index + 1].slug, shortTitle: DOC_PAGES[index + 1].shortTitle }
      : null;
  return { page, navItems, prev, next };
}

export function load() {
  return buildDocView("quickstart");
}

export default function DocsIndexPage({ data }: PageProps<typeof load>) {
  return (
    <>
      <title>{`${data.page.title} · Flatline Docs`}</title>
      <meta name="description" content={data.page.summary} />
      <DocsShell page={data.page} navItems={data.navItems} prev={data.prev} next={data.next} />
    </>
  );
}
