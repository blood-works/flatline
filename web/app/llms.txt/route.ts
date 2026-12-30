import { buildLlmsTxt } from "../../src/content/docs";

export const prerender = true;

export function GET() {
  return new Response(buildLlmsTxt(), {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });
}
