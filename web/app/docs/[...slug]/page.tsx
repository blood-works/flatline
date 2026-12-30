import type { LoadContext, PageProps } from "vessel-react";
import { DOC_PAGES, getDocPage } from "../../../src/content/docs";
import { DocsShell } from "../../../src/features/docs/DocsShell";

export const prerender = true;

export function generateStaticParams() {
  return DOC_PAGES.map((page) => ({ slug: [page.slug] }));
}

export function load({ params }: LoadContext<never, "slug">) {
  const slug = params.slug.join("/");
  const page = getDocPage(slug);
  if (!page) {
    throw new Response("Documentation page not found", { status: 404 });
  }
  const index = DOC_PAGES.findIndex((entry) => entry.slug === page.slug);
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

export default function DocsSlugPage({ data }: PageProps<typeof load>) {
  return (
    <>
      <title>{`${data.page.title} · Flatline Docs`}</title>
      <meta name="description" content={data.page.summary} />
      <DocsShell page={data.page} navItems={data.navItems} prev={data.prev} next={data.next} />
    </>
  );
}
