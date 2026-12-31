import type { PageProps } from "vessel-react";
import { loadDoc } from "../../src/content/docs";
import { DocsShell } from "../../src/features/docs/DocsShell";

export const prerender = true;

export function load() {
  return loadDoc("");
}

export default function DocsIndexPage({ data }: PageProps<typeof load>) {
  return <DocsShell page={data.page} navItems={data.navItems} prev={data.prev} next={data.next} />;
}
