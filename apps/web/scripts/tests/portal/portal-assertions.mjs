import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, verify as verifySignature } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { markdownPath, portal } from "../../../src/content/portal.ts";
import { fullHandbook, markdownFor } from "../../../src/content/markdown.ts";
import { experiment } from "../../../src/content/experiments.ts";
import { course, history } from "../../../src/content/academy.ts";
import { buildLlmsTxt, guides } from "../../../src/content/docs.ts";
import { compatibility, releaseGuidance } from "../../../src/content/model.ts";
import { parse, verify } from "../../../src/features/lab/model.ts";
import { lessons } from "../../../src/catalogue/brief.ts";
import { handbook as generated } from "../../../src/content/generated.ts";
import { loadWasmBridge } from "../../../src/engine/wasmBridge.ts";

export async function verifyDocsAcademyAndWasm({ origin, get, prerendered, rows, sample }) {
  const htmlPages = new Map();
  for (const path of ["/why", "/performance", "/docs", ...guides.filter((p) => p.slug).map(({ slug }) => `/docs/${slug}`)]) {
    const content = await prerendered(path);
    htmlPages.set(path, content);
    assert.doesNotMatch(content, /<script\b/i, path);
    if (path === "/why") assert.match(content, /href="\/statecharts#enrichment"/);
    if (path === "/why" || path === "/docs") assert.match(content, /href="\/docs\/agents#inspect"/, path);
    if (path === "/docs") {
      assert.match(content, /Duplicate dispatch investigation/);
      assert.match(content, /href="\/academy"/);
      assert.match(content, /retail\.order-system\.bundle\.json/);
      assert.match(content, /id="demo"/);
    }
    if (path === "/docs/payment-recovery") assert.match(content, /id="demo"/);
    if (path === "/performance") assert.ok(content.includes("BLOOD_OFFLINE=1 blood --frozen bench --samples 50 --warmup-ms 200 --min-ms 100"));
    if (path === "/docs/agents") {
      assert.match(content, /id="inspect"/);
      assert.match(content, /show --callers flatline\.workflow\.reconcile_intent/);
    }
    if (path.startsWith("/docs/")) assert.match(content, /href="\/reliability"/, path);
  }
  for (const [query, status] of [["?step=-1",400], ["?step=94",400], ["?step=1&step=2",400],
    ["?scenario=X&scenario=Y",400], ["?scenario=Unknown",404]]) {
    assert.equal((await get("/replay/retail.parcel-dispatch" + query)).status, status, query);
  }
  assert.equal((await get("/replay/unknown.id")).status, 404);
  assert.equal((await get("/lab/unknown.id")).status,404);
  assert.equal((await get("/api/source/unknown.id")).status,404);
  assert.equal((await get("/api/source/resilience.backoff?sandbox=1")).status,404);
  assert.ok((await (await get("/api/source/retail.order-fulfilment")).text()).includes(generated.replay.OrderFulfillmentMachine));
  assert.ok((await (await get("/api/source/retail.order-fulfilment?sandbox=1")).text()).includes(generated.sandbox.crash_pod_slot));
  const editor = await get("/lab/resilience.backoff?scenario=Unknown%20outcome");
  assert.equal(editor.status,200);
  assert.match(await editor.text(),/Blood decision function/);
  const decline = await (await get("/lab/resilience.backoff?scenario=Permanent%20error&step=1")).text();
  assert.match(decline,/Payment declined. Stop here./);
  assert.match(decline,/The bank declines the payment/);
  assert.doesNotMatch(decline,/No outgoing transitions|Trace complete|Try a change/);
  const draft = await (await get("/api/lab/resilience.backoff")).json();
  const source = draft.source.replace(".Some(.Investigating)",".Some(.Waiting)");
  let reply;
  for(let retry=0;retry<24;retry++){
    reply=await fetch(origin + draft.endpoint,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({source})});
    if(reply.status!==202) break;
    await reply.text();
  }
  assert.equal(reply.status,200);
  const bytes = Buffer.from((await reply.json()).wasm,"base64");
  const report = await verify(draft,bytes);
  assert.deepEqual(report.differences,[{from:"Attempt",event:"Uncertain",expected:"Investigating",to:"Waiting"}]);
  const missing = await get("/docs/unknown-page");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /href="\/docs"/);
  assert.equal(await (await get("/llms.txt")).text(), buildLlmsTxt());
  assert.ok(buildLlmsTxt().includes("](/docs.json)"));
  assert.ok(buildLlmsTxt().includes("](/flatline.json)"));
  const kit = await (await get("/flatline.json")).json();
  assert.deepEqual(kit, JSON.parse(readFileSync(new URL("../../../public/flatline.json", import.meta.url), "utf8")));
  assert.ok((await (await get(kit.guide)).text()).includes("flatline init --profile guide"));
  const indexResponse = await get("/docs.json");
  assert.match(indexResponse.headers.get("content-type"), /^application\/json/);
  const directory = await indexResponse.json();
  assert.equal(directory.schema, 1);
  assert.match(directory.version, /Blood 0\.0\.28/);
  assert.deepEqual(directory.compatibility, compatibility);
  assert.equal(compatibility.stable, false);
  assert.equal(sample.flatline, compatibility.flatline);
  assert.equal(sample.blood, compatibility.blood);
  assert.ok(sample.limits.includes(releaseGuidance));
  assert.ok(buildLlmsTxt().includes(releaseGuidance));
  assert.ok((await (await get("/markdown/docs/agents")).text()).includes(releaseGuidance));
  const install = "curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh";
  assert.equal(kit.install, install);
  for (const file of ["README.md", "docs/handbook.md", "docs/agents.md"]) {
    assert.ok(readFileSync(new URL("../../../../../" + file, import.meta.url), "utf8").includes(install), file);
  }
  for (const path of ["/docs", "/docs/agents", "/markdown/docs", "/markdown/docs/agents", "/llms.txt"]) {
    const body = await (await get(path)).text();
    const expected = path.startsWith("/docs")
      ? '<code><span class="keyword">curl</span>' + install.slice("curl".length) + "</code>"
      : install;
    assert.ok(body.includes(expected), path + " should contain the CLI one-liner");
  }
  const bootstrap = await get("/install.sh");
  assert.equal(bootstrap.status, 200);
  const script = await bootstrap.text();
  assert.ok(script.startsWith("#!/bin/sh\n"));
  execFileSync("sh", ["-n"], {input: script});
  assert.ok(script.includes("$origin/cli-release.pub"));
  const publicKey = await (await get("/cli-release.pub")).text();
  assert.equal(publicKey, readFileSync(new URL("../../../public/cli-release.pub", import.meta.url), "utf8"));
  for (const target of ["Darwin-arm64", "Linux-aarch64", "Linux-x86_64"]) {
    const path = "/cli/" + target + "/";
    const manifest = await (await get(path + "manifest")).text();
    const signature = await (await get(path + "manifest.sig")).arrayBuffer();
    assert.ok(verifySignature("sha256", Buffer.from(manifest), publicKey, Buffer.from(signature)), target);
    const [seq, expiry, platform, version, digest] = manifest.trim().split(" ");
    assert.equal(platform, target);
    assert.equal(version, kit.cliVersion);
    assert.ok(Number(expiry) * 1000 > Date.now(), "Expired release for " + target);
    const archive = path + seq + ".tar.gz";
    if (existsSync(new URL("../../../public" + archive, import.meta.url))) {
      const bytes = await (await get(archive)).arrayBuffer();
      assert.equal(createHash("sha256").update(Buffer.from(bytes)).digest("hex"), digest, archive);
    }
  }
  assert.equal(directory.guides.length, guides.length);
  assert.ok(directory.verification.blocked.includes("zero selected tests"));
  assert.ok(directory.verification.performance.compare.includes("cost per completed order"));
  for (const href of ["/docs#test", "/docs/quickstart#bun", "/docs/payment-recovery#audit", "/docs/operations#restart"]) {
    const section = directory.guides.flatMap(g => g.sections).find(s => s.href === href);
    assert.ok(section.guarantee.required && section.guarantee.forbidden && section.guarantee.excludes, href);
  }
  assert.equal(directory.guides.flatMap(g => g.sections.flatMap(s => s.cases)).length, lessons.length);
  assert.deepEqual(directory.portal.map((p) => p.html), portal.map((p) => p.path));
  const handbook = await (await get("/llms-full.txt")).text();
  assert.equal(handbook, fullHandbook());
  assert.ok(handbook.includes(releaseGuidance));
  for (const { path } of portal) {
    const url = markdownPath(path);
    const page = await prerendered(path);
    assert.ok(page.includes(url) && page.includes('href="/llms.txt"'), path);
    assert.ok(buildLlmsTxt().includes(url), path);
    const raw = await get(url);
    assert.equal(raw.status, 200, path);
    assert.equal(await raw.text(), markdownFor(url.slice("/markdown".length)));
  }
  const results = await (await get("/search?q=reconcile_intent")).text();
  for (const q of ["missing+scan", "retail.parcel-dispatch"]) {
    const found = await (await get("/search?q=" + q)).text();
    assert.doesNotMatch(found, /<script\b/i);
    assert.ok(found.includes('href="/statecharts/catalogue/retail.parcel-dispatch"'), q);
    assert.ok(found.includes('href="/docs/catalogue#custody"'), q);
  }
  const parcelBrief = "/catalogue/v1/retail.parcel-dispatch.brief.json";
  assert.equal((await get(parcelBrief + "?scenario=missing")).status, 404);
  assert.equal((await get(parcelBrief + "?scenario=x&scenario=y")).status, 400);
  assert.equal((await get("/catalogue/v1/unknown.id.brief.json")).status, 404);
  for (const query of ["?step=0", "?scenario=Missing%20scan&step=5", "?scenario=Missing%20scan&step=2&step=3"]) {
    assert.equal((await get(parcelBrief + query)).status, 400, query);
  }
  const parcel = await (await get(parcelBrief + "?scenario=Missing%20scan")).json();
  assert.equal(parcel.scenario.steps.at(-1).from, "CheckingCustody");
  assert.equal(parcel.scenario.steps.at(-1).event, "VerifiedScan");
  assert.equal(parcel.scenario.end, "Collected");
  assert.doesNotMatch(results, /<script\b/i);
  assert.match(results, /href="\/docs\/api\/flatline-workflow#flatline.workflow.reconcile_intent"/);
  assert.match(await (await get("/search?q=zzzzmissingcase")).text(), /0(?:<!-- -->)? results/);
  const entities = { "&quot;": '"', "&#x27;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
  const decode = (s) => {
    let text = "", inTag = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "<") inTag = true;
      else if (ch === ">") inTag = false;
      else if (!inTag) text += ch;
    }
    return text.replace(/&(?:quot|#x27|lt|gt|amp);/g, (m) => entities[m]);
  };
  const normalise = (s) => s.trim().split("\n").map((line) => line.trimStart()).join("\n");
  const school = await prerendered("/academy");
  assert.ok(school.includes('href="/academy/history"'));
  assert.equal((await get("/academy/unknown-lesson")).status, 404);
  assert.equal((await get("/markdown/academy/unknown-lesson")).status, 404);
  assert.match(await (await get("/search?q=McCulloch")).text(), /href="\/academy\/history"/);
  assert.equal(directory.academy.lessons.length, course.length);
  assert.equal(new Set(course.map(l => l.href)).size, course.length);
  for (const path of ["/academy", "/academy/history", ...course.map(l => l.href)]) {
    const html = await prerendered(path);
    if (path === "/academy" || path === "/academy/history") assert.doesNotMatch(html, /<script\b/i);
    const raw = await get("/markdown" + path);
    assert.equal(raw.status, 200);
    const md = await raw.text();
    assert.equal(md, markdownFor(path));
    if (path === "/academy/history") {
      for (const h of history) assert.ok(html.includes(h.url) && md.includes(h.url), h.title);
    }
    const lesson = course.find(l => l.href === path);
    if (!lesson) continue;
    assert.ok(school.includes('href="' + path + '"'));
    const {chart, paths, native} = experiment(lesson);
    const owningFile = readFileSync(new URL("../../../../../" + native.file, import.meta.url), "utf8");
    assert.ok(normalise(owningFile).includes(normalise(native.code)), native.file);
    assert.ok(decode(html).includes(native.code) && md.includes(native.code), path);
    const stage = html.match(/<div class="ac-stage">([\s\S]*?)<noscript>/)?.[1];
    assert.ok(stage?.includes('class="ac-chart"') && stage.includes('class="ac-actions"'),path);
    const source = stage.match(/<div class="ac-source">[\s\S]*?<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/)?.[1];
    assert.ok(source, path);
    assert.equal(decode(source), chart.source.trimEnd(), path);
    const point = paths[0].steps[paths[0].stopAt-1];
    const expected = parse(chart,chart.source).find(r=>r.event===point.event && r.from===point.from);
    const selected = [...source.matchAll(/data-line="(\d+)" data-current="true"/g)];
    assert.deepEqual(selected.map(m=>Number(m[1])), [expected.line], path);
    assert.ok(md.includes(chart.source.trimEnd()), path);
    assert.ok(html.includes('id="decision-code"') && html.includes("Run &amp; verify"));
    for (const p of paths) {
      assert.ok(decode(html).includes(p.label) && md.includes(p.label), p.label);
      for (const s of p.steps) assert.ok(md.includes(s.detail), s.event);
    }
    const listing = directory.academy.lessons.find(l => l.html === path);
    const brief = await (await get(listing.checkpoint)).json();
    assert.deepEqual(brief.checkpoint.lastTransition, lesson.step);
    assert.equal(brief.checkpoint.state, lesson.expected);
    assert.equal(brief.reference.command, lesson.command);
    assert.ok(decode(html).includes(lesson.command) && md.includes(lesson.command));
    assert.ok(html.includes('value="right"') && html.includes('value="wrong"'));
    assert.ok(html.includes('href="' + (course[lesson.number]?.href ?? "/docs") + '"'));
    for (const link of [listing.lab, listing.brief, listing.replay, listing.checkpoint]) {
      assert.ok(html.includes('href="' + link.replaceAll("&", "&amp;") + '"') && md.includes(link), link);
      const resource = await get(link);
      assert.equal(resource.status, 200, link);
      if (link === listing.replay || link === listing.lab) {
        assert.ok((await resource.text()).includes('href="' + path + '"'), link);
      }
    }
    const [guide, hash] = lesson.guide.split("#");
    assert.ok(htmlPages.get(guide)?.includes('id="' + hash + '"'), lesson.guide);
  }
  for (const guide of guides) {
    const path = guide.slug ? "/docs/" + guide.slug : "/docs";
    assert.equal(new Set(guide.sections.map((s) => s.id)).size, guide.sections.length, path);
    const response = await get("/markdown" + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /^text\/markdown/);
    const markdown = await response.text();
    const listing = directory.guides.find((g) => g.html === path);
    assert.equal(listing.markdown, "/markdown" + path);
    assert.deepEqual(listing.sections.map((s) => s.href), guide.sections.map((s) => path + "#" + s.id));
    for (const { sources, commands } of listing.sections) {
      for (const term of [...sources, ...commands]) assert.ok(markdown.includes(term), term);
    }
    assert.ok(markdown.startsWith("# " + guide.title + "\n"), path);
    assert.ok(handbook.includes(markdown), path);
    const content = htmlPages.get(path);
    assert.doesNotMatch(guide.title, /^Run /);
    assert.doesNotMatch(content.replace(/<details class="agent-notes">[\s\S]*?<\/details>/g, ""),
      /<figcaption>\s*<span>[^<]*<\/span><span>sh<\/span>/);
    for (const [i,section] of guide.sections.entries()) {
      assert.deepEqual(listing.sections[i].guarantee,section.guarantee);
      if (section.guarantee) {
        assert.ok(listing.sections[i].commands.length || section.code?.language === "js");
        for (const rule of Object.values(section.guarantee)) assert.ok(markdown.includes(rule),rule);
      }
    }
    for (const section of listing.sections) {
      for (const item of section.cases) {
        for (const link of [item.html, item.replay, item.brief, item.mermaid, item.markdown]) {
          assert.ok(content.includes('href="' + link + '"') && markdown.includes(link), link);
        }
        const [url, anchor] = item.html.split("#");
        const chart = await (await get(url)).text();
        assert.ok(chart.match(/<details[^>]*\bopen[^>]*>\s*<summary id="([^"]+)"/)?.[1] === anchor, url);
        assert.ok(chart.includes('id="' + anchor + '"') && chart.includes('href="' + section.href + '"'), item.id);
        assert.ok(chart.includes('href="' + item.brief + '"'), item.brief);
        const brief = await (await get(item.brief)).json();
        assert.equal(brief.resources.replay, item.replay);
        assert.equal(brief.resources.lab,item.lab);
        assert.ok(content.includes('href="'+item.lab+'"'));
        assert.ok(chart.includes('href="' + item.replay + '"'), item.id);
        const last = brief.scenario.steps.length;
        assert.ok(content.includes('href="' + item.replay + '&amp;step=' + last + '"'), item.replay);
        const replay = await get(item.replay + "&step=" + last);
        assert.equal(replay.status, 200, item.replay);
        const screen = (await replay.text()).match(/<article class="rp size">[\s\S]*?<\/article>/)?.[0] ?? "";
        assert.ok(screen.includes('aria-current="step"'), item.replay);
        assert.ok(screen.includes('href="' + item.brief + '"'), item.brief);
        const stepURL = item.brief + "&step=" + last;
        const { checkpoint, ...full } = await (await get(stepURL)).json();
        assert.deepEqual(full, brief);
        assert.equal(checkpoint.eventsApplied, last);
        assert.equal(checkpoint.state, brief.scenario.end);
        assert.deepEqual(checkpoint.lastTransition, brief.scenario.steps.at(-1));
        assert.equal(checkpoint.brief, stepURL);
        assert.ok(screen.includes('href="' + item.brief + '&amp;step=' + last + '"'));
        const text = decode(screen);
        for (const line of [brief.scenario.end, brief.scenario.expect, brief.reference.command, "Blood 0.0.28", "Agent brief"]) {
          assert.ok(text.includes(line), item.replay + " missing " + line);
        }
        assert.equal(brief.id, item.id);
        assert.equal(brief.scenario.name, item.scenario);
        assert.ok(brief.guides.some(g => g.href === section.href), section.href);
      }
    }
    assert.ok(content.includes('href="/markdown' + path + '"'), path);
    const blocks = [...content.matchAll(/<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/g)].map((m) => decode(m[1]));
    const expected = guide.sections.flatMap((s) => [s.code, ...s.examples ?? []].filter(Boolean).map((e) => e.code));
    assert.deepEqual(blocks, expected, path);
    for (const [, link] of content.matchAll(/href="(\/docs(?:[\/#][^"]*)?)"/g)) {
      const [url, id] = link.split("#");
      assert.ok(htmlPages.has(url), link);
      if (id) assert.ok(htmlPages.get(url).includes('id="' + id + '"'), link);
    }
    for (const section of guide.sections) {
      assert.ok(content.includes('id="' + section.id + '"'), section.id);
      for (const sample of [...(section.code ? [section.code] : []), ...(section.examples ?? [])]) {
        assert.ok(["text", "blood", "sh", "js"].includes(sample.language) && sample.code?.trim(), sample.label);
        if (sample.language === "js") {
          // Each new JS example needs an explicit runtime exercise in test-docs-runtime.
          assert.equal(guide.slug + "#" + section.id, "quickstart#bun");
          assert.equal(sample, section.code);
        }
        assert.ok(markdown.includes(sample.code), sample.label);
        if (sample.language === "blood") assert.ok(sample.source, sample.label);
        if (!sample.source || sample.declaration) continue;
        const source = readFileSync(new URL("../../../../../" + sample.source, import.meta.url), "utf8");
        assert.ok(normalise(source).includes(normalise(sample.code)), sample.label);
      }
    }
  }
  assert.equal((await get("/markdown/docs/unknown-page")).status, 404);
  const wasmUrl = origin + "/flatline_sim.wasm";
  const wasm = await WebAssembly.compileStreaming(fetch(wasmUrl));
  // Linker startup and Blood trap diagnostics are internal to the runtime.
  const exports = WebAssembly.Module.exports(wasm).map((e) => e.name).filter((name) => name !== "__wasm_call_ctors" && name !== "__blood_last_trap_ptr");
  assert.deepEqual(exports.sort(), rows("wasm-abi").map(([name]) => name).sort());
  assert.deepEqual(WebAssembly.Module.imports(wasm), []);
  assert.equal(
    (await fetch(wasmUrl, { method: "HEAD" })).headers.get("content-type"),
    "application/wasm",
  );
  const bridge = await loadWasmBridge({ wasmUrl });
  bridge.dispose();
}
