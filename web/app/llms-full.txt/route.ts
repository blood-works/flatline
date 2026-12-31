import { fullHandbook } from "../../src/content/markdown.ts";

const handbook = fullHandbook();

export function GET() {
  return new Response(handbook, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
