import { parse, verify, type Model } from "./model.ts";

// The academy and standalone editor use exactly the same restricted compiler
// endpoint and execute its result in the browser before claiming a match.
export async function runBlood(m: Model, source: string) {
  parse(m,source);
  const signal = AbortSignal.timeout(70000);
  let body;
  for (;;) {
    const response = await fetch(m.endpoint,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({source}),signal});
    if (!response.headers.get("content-type")?.includes("application/json")) throw Error("Compiler unavailable. Try again shortly.");
    body = await response.json();
    if (!response.ok) throw Error(body.error ?? "Compiler unavailable.");
    if (response.status !== 202) break;
    await new Promise(resolve => setTimeout(resolve,500));
  }
  if (!body.version?.startsWith("blood " + m.blood + " ")) throw Error("Wrong compiler version.");
  const result = await verify(m,Uint8Array.from(atob(body.wasm), c => c.charCodeAt(0)));
  return { ...result, version: String(body.version) };
}
