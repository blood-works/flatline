import { readingCopy } from "../../../src/server/reading.server";

export function GET(request: Request, { params }: { params: { path: string[] } }) {
  const [root, ...parts] = params.path;
  if (root !== "docs" || new URL(request.url).search) return new Response(null, { status: 404 });
  return readingCopy(parts.join("/"));
}
