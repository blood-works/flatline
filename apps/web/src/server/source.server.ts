import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { entry } from "../catalogue/library.ts";
import { crashFamilies } from "../features/replay/crash.ts";

// Resolve exclusively from the catalogue. Clients never supply a filename.
// The runtime image contains only these public source directories outside /app.
export async function sourceResponse(id:string, sandbox:boolean) {
  const item = entry(id);
  const missing = () => new Response("Source unavailable",{status:404});
  if (!item || (sandbox && !crashFamilies[id])) return missing();
  const file = sandbox ? "packages/sim-core/session/chaos.blood" : item.excerpt ? item.reference.file : item.reference.test;
  if (!/^(?:apps\/demo\/tests\/(?:app|db|lifecycles|stacks|domains)\/[a-z0-9_]+_tests|packages\/patterns\/(?:waiter|page|operation|tests\/unit\/[a-z0-9_]+_tests)|packages\/workflow\/tests\/[a-z0-9_]+_tests|packages\/sim-core\/(?:flows|session)\/[a-z0-9_]+)\.blood$/.test(file)) return missing();
  try {
    const text = await readFile(resolve("../..",file),"utf8");
    return new Response(text,{headers:{"content-type":"text/plain; charset=utf-8","x-content-type-options":"nosniff","cache-control":"no-cache"}});
  } catch { return missing(); }
}
