import { readPortal } from "../../services/http.ts";

export async function matchingSource(id: string, excerpt: string, sandbox: boolean, signal: AbortSignal) {
  const response = await readPortal(`/api/source/${encodeURIComponent(id)}${sandbox ? "?sandbox=1" : ""}`, signal, 12000);
  const body = await response.text();
  if (!body.includes(excerpt)) throw new Error("Source differs from the current excerpt");
  return body;
}
