// Optional developer tool. Run after a production build with the Lighthouse
// CLI on PATH. All dashboard traffic stays on loopback, never in the app.
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sample } from "../fixtures/sample.mjs";

const run = promisify(execFile);
const routes = process.argv.slice(2);
if (!routes.length) routes.push("/", "/statecharts", "/reliability", "/docs", "/why", "/performance");
for (const route of routes) {
  if (!/^\/(?:[a-z0-9.-]+(?:\/[a-z0-9.-]+)*)?$/.test(route) || route.split("/").some(s => s === "." || s === ".."))
    throw Error("Use a canonical page path such as /statecharts");
}

const directory = fileURLToPath(new URL("../../.vessel/lighthouse/", import.meta.url));
await mkdir(directory, { recursive: true });
const lighthouse = process.env.LIGHTHOUSE_BIN || "lighthouse";
const { stdout: version } = await run(lighthouse, ["--version"]);
console.log("Lighthouse", version.trim(), "· production build with synthetic orders");
const started = Date.now() - 600_000;
const fixture = createServer((request, response) => {
  const since = Number(new URL(request.url, "http://localhost").searchParams.get("since"));
  const latest = Math.floor(Date.now() / 1000) * 1000;
  const frames = Array.from({ length: 60 }, (_, i) => {
    const time = latest - (59 - i) * 1000;
    return { ...sample(time, 3, Math.floor((time - started) / 10)), started_ms: started, durable: true };
  }).filter(frame => frame.sampled_ms >= Math.min(latest, since));
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ frames }));
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");

const vesselBin = fileURLToPath(new URL("../../node_modules/.bin/vessel", import.meta.url));
const server = spawn(process.execPath, [vesselBin, "start", "--host", "127.0.0.1", "--port", "0"], {
  stdio: ["ignore", "pipe", "inherit"],
  env: {
    ...process.env, FLATLINE_ERP_URL: "http://127.0.0.1:" + fixture.address().port,
    RAILWAY_PROJECT_ID: "", FLATLINE_AUDITOR_URL: "", FLATLINE_BACKEND_URL: "",
  },
});
const exited = once(server, "exit");
const results = [];
try {
  let origin;
  for await (const line of createInterface({ input: server.stdout, signal: AbortSignal.timeout(15000) })) {
    origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  if (!origin) throw Error("Vessel production server did not start");
  for (const device of ["mobile", "desktop"]) {
    for (const route of routes) {
      const file = directory + device + "-" + encodeURIComponent(route) + ".json";
      await run(lighthouse, [
        origin + route, "--quiet", "--output=json", "--output-path=" + file,
        "--chrome-flags=--headless --disable-extensions --disable-background-networking",
        "--only-categories=performance,accessibility,best-practices,seo",
        ...(device === "desktop" ? ["--preset=desktop"] : []),
      ]);
      const report = JSON.parse(await readFile(file, "utf8"));
      if (report.runtimeError) throw Error(report.runtimeError.message);
      const scores = Object.fromEntries(Object.entries(report.categories).map(([name, data]) => [name, Math.round(data.score * 100)]));
      const lcp = Math.round(report.audits["largest-contentful-paint"].numericValue);
      const blocking = Math.round(report.audits["total-blocking-time"].numericValue);
      results.push({ device, route, ...scores, lcp, blocking, cls: report.audits["cumulative-layout-shift"].numericValue });
      console.log(device, route, Object.values(scores).join("/"), "LCP", lcp, "ms");
    }
  }
  await writeFile(directory + "summary.json", JSON.stringify({ version: version.trim(), results }, null, 2) + "\n");
  console.log("Reports saved in", directory);
} finally {
  server.kill("SIGTERM");
  fixture.close();
  await exited;
}
