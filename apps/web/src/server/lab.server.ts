import { lessonFor } from "../content/academy.ts";
import { entry } from "../catalogue/library.ts";
import { model, limit, InvalidRule, type Model } from "../features/lab/model.ts";
import { retryId } from "../features/lab/lesson.ts";
import { validStep } from "../features/replay/trace.ts";
import { compile, policy } from "./compiler.server.ts";

export function labPage(id: string, request: Request) {
  const item = entry(id);
  if (!item) throw new Response("Unknown chart", {status:404});
  const params = new URL(request.url).searchParams;
  const name = params.get("scenario") ?? (id === retryId ? "Unknown outcome" : item.scenarios[0].name);
  const index = item.scenarios.findIndex(s => s.name === name);
  if (index < 0) throw new Response("Unknown scenario", {status:404});
  const raw = params.get("step") ?? (id === retryId ? "1" : "0");
  if (["scenario","step"].some(key => params.getAll(key).length > 1) ||
      !validStep(raw,item.scenarios[index].events.length)) throw new Response("Invalid checkpoint", {status:400});
  return { chart:model(item), index, cursor:Number(raw), academy: lessonFor(id, name) };
}

const respond = (value: object, status=200) => Response.json(value, {
  status, headers: {"cache-control":"no-store","x-content-type-options":"nosniff"},
});
const problem = (status:number, message:string) => respond({error:message},status);

// Bound aggregate work per server even if the client identity is unavailable.
// Reuse canonical builds only, including when users change comments.
const builds = new Map<string,Awaited<ReturnType<typeof compile>>>();
let active: { key:string; task:Promise<void> } | undefined;
let failed: {key:string; time:number} | undefined;
let starts: number[] = [];

async function build(m:Model, source:string) {
  const key = policy(m,source);
  const hit = builds.get(key);
  if (hit) return respond(hit);
  const now = Date.now();
  const unavailable = () => problem(503,"Build unavailable. Check Blood 0.0.28, wasm32 Clang and wasm-ld. No result was verified.");
  if (failed?.key === key && now-failed.time < 3000) return unavailable();
  if (!active) {
    starts = starts.filter(t => now-t < 60000);
    if (starts.length >= 30) return problem(429,"Compiler busy. Try again shortly.");
    starts.push(now);
    const task = compile(m,source).then(result => {
      if (builds.size >= 32) builds.delete(builds.keys().next().value!);
      builds.set(key,result);
    }).catch(() => {
      failed = {key,time:Date.now()};
    }).finally(() => { active = undefined; });
    active = {key,task};
  }
  if (active.key !== key) return problem(429,"Compiler busy. Try again shortly.");
  // A cold toolchain can exceed Vessel's first-byte deadline. Polling the
  // same canonical source joins the single bounded job.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>(resolve => {timer = setTimeout(resolve,3500);});
  await Promise.race([active.task,wait]);
  clearTimeout(timer);
  const result = builds.get(key);
  if (result) return respond(result);
  if (active?.key === key) return respond({status:"compiling",retryAfterMs:500},202);
  return unavailable();
}

export async function labApi(id:string, request:Request) {
  const item = entry(id);
  if (!item) return problem(404,"Unknown chart");
  if (request.method === "GET") return respond({
    ...model(item), editor:"/lab/"+id, format:"POST application/json with {source}. Repeat the same POST on 202 after retryAfterMs. A 200 returns version and wasm (base64).",
    verify:"Run bun apps/web/scripts/tools/lab.mjs " + id + " policy.blood from the checkout. Exit 0 requires the complete transition table and all named paths to match.",
  });
  if (request.method !== "POST") return problem(405,"Use GET or POST");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return problem(415,"Expected application/json");
  if (request.headers.get("sec-fetch-site") === "cross-site") return problem(403,"Cross-site request refused");
  const max = 16384;
  const reader = request.body?.getReader();
  if (!reader) return problem(400,"Missing body");
  let source: string;
  try {
    const data = new Uint8Array(max);
    let size = 0;
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      if (size + value.length > max) {
        await reader.cancel();
        return problem(413,"Request too large");
      }
      data.set(value,size);
      size += value.length;
    }
    const input = JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(data.subarray(0,size)));
    if (typeof input?.source !== "string" || Object.keys(input).length !== 1) return problem(400,"Provide only source");
    source = input.source;
  } catch { return problem(400,"Invalid JSON"); }
  if (source.length > limit) return problem(413,"Source too long");
  try {
    return await build(model(item),source);
  } catch (error) {
    if (error instanceof InvalidRule) return respond({error:error.message,line:error.line},422);
    throw error;
  }
}
