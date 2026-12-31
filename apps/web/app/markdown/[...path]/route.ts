import { markdownFor } from "../../../src/content/markdown.ts";

export function GET(_request: Request, { params }: { params: { path: string[] } }) {
  const body = markdownFor("/" + params.path.join("/"));
  if (!body) return new Response("Guide not found", { status: 404 });
  return new Response(body, { headers: { "content-type": "text/markdown; charset=utf-8" } });
}
