/**
 * Install a release from a loopback mirror into an empty home.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const site = resolve(here, "..", "..", "..", "public");
const manifest = JSON.parse(readFileSync(join(site, "flatline.json"), "utf8")) as {
  cliVersion: string;
};
const installer = readFileSync(join(site, "install.sh"), "utf8");
const origin = "https://flatline-erp.up.railway.app";
assert.equal(installer.split(origin).length - 1, 1);

const home = mkdtempSync(join(tmpdir(), "flatline-cli-test-"));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    const url = new URL(req.url);
    const decoded = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const target = resolve(site, normalize(decoded));
    const rel = relative(site, target);
    if (rel.startsWith("..") || rel.includes("..\\") || !existsSync(target) || !statSync(target).isFile()) {
      return new Response("Not Found", { status: 404 });
    }
    if (req.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { "content-length": String(statSync(target).size) },
      });
    }
    return new Response(Bun.file(target));
  },
});

async function spawnChecked(
  cmd: string[],
  opts: { env: Record<string, string>; stdinText?: string; timeoutMs: number; captureStdout?: boolean },
): Promise<string> {
  const proc = Bun.spawn(cmd, {
    env: opts.env,
    stdin: opts.stdinText !== undefined ? new TextEncoder().encode(opts.stdinText) : "ignore",
    stdout: opts.captureStdout ? "pipe" : "inherit",
    stderr: "inherit",
  });
  const timer = setTimeout(() => proc.kill(), opts.timeoutMs);
  try {
    const stdoutPromise = opts.captureStdout && proc.stdout ? new Response(proc.stdout).text() : Promise.resolve("");
    const [code, stdout] = await Promise.all([proc.exited, stdoutPromise]);
    assert.equal(code, 0, `${cmd.join(" ")} exited with ${code}`);
    return stdout.trim();
  } finally {
    clearTimeout(timer);
  }
}

try {
  const env: Record<string, string> = {
    HOME: home,
    PATH: process.env.PATH ?? "",
  };
  const script = installer.replace(origin, `http://127.0.0.1:${server.port}`);
  await spawnChecked(["sh"], { env, stdinText: script, timeoutMs: 60_000 });

  const cli = join(home, ".local/bin/flatline");
  const run = (...args: string[]): Promise<string> =>
    spawnChecked([cli, ...args], { env, timeoutMs: 30_000, captureStdout: true });

  assert.equal(await run("--version"), manifest.cliVersion);
  const rec = JSON.parse(await run("--json", "recommend", "--in-memory", "A second click cancels a selection"));
  assert.ok(
    rec && (typeof rec !== "object" || Object.keys(rec as Record<string, unknown>).length > 0),
    "Expected non-empty recommendation payload",
  );
  assert.deepEqual(JSON.parse(await run("update", "--check")), { update: "current" });
} finally {
  server.stop(true);
  rmSync(home, { recursive: true, force: true });
}
