import type { LoadContext, PageProps } from "vessel-react";
import { guides, loadDoc } from "../../../src/content/docs";
import { DocsShell } from "../../../src/features/docs/DocsShell";

export const prerender = true;

export function generateStaticParams() {
  return guides.filter((page) => page.slug).map((page) => ({ slug: page.slug.split("/") }));
}

export function load({ params }: LoadContext<never, "slug">) {
  return loadDoc(params.slug.join("/"));
}

export default function DocsSlugPage({ data }: PageProps<typeof load>) {
  return <DocsShell page={data.page} navItems={data.navItems} prev={data.prev} next={data.next} />;
}
