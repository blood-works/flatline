import { buildLlmsTxt } from "../../src/content/docs";

const index = buildLlmsTxt();

export function GET() {
  return new Response(index, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });
}
