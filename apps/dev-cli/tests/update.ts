#!/usr/bin/env bun
/** Run against a native binary. Uses ephemeral keys and a loopback-only release host. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

function assert(cond: unknown, ...details: unknown[]): asserts cond {
  if (!cond) {
    const extra = details.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join(" | ");
    throw new Error(extra ? `Assertion failed: ${extra}` : "Assertion failed");
  }
}

const repo = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const repoRoot = resolve(repo, "..", "..");
const binaryArg = process.argv[2];
assert(binaryArg, "Usage: bun apps/dev-cli/tests/update.ts <path-to-flatline-dev-bin>");
const binary = resolve(binaryArg);

const tmp = mkdtempSync(join(tmpdir(), "flatline-dev-update-"));
let server: ReturnType<typeof Bun.serve> | null = null;
try {
  const root = realpathSync(tmp);
  const site = join(root, "website");
  const feed = join(site, "cli");
  mkdirSync(feed, { recursive: true });

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      let pathname: string;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
      const target = resolve(site, "." + pathname);
      if (target !== site && !target.startsWith(site + sep)) {
        return new Response("Forbidden", { status: 403 });
      }
      try {
        if (statSync(target).isFile()) {
          return new Response(Bun.file(target));
        }
      } catch {
        // Missing file -> 404 below.
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const prefix = join(root, "home/.local");
  const origin = `http://127.0.0.1:${server.port}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: join(root, "home"),
  };
  for (const key of [
    "FLATLINE_ORIGIN",
    "FLATLINE_FEED",
    "FLATLINE_RELEASE_KEY",
    "PREFIX",
    "CI",
    "FLATLINE_NO_UPDATE",
  ]) {
    delete env[key];
  }

  // Must be async so Bun.serve continues handling loopback HTTP requests concurrently.
  async function run(cmd: string[], ok = true): Promise<string> {
    const p = Bun.spawn(cmd, {
      cwd: repo,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        p.kill();
      } catch {
        // Already exited.
      }
    }, 65_000);
    let stdout = "";
    let stderr = "";
    let exitCode: number;
    try {
      const [outText, errText, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      stdout = outText;
      stderr = errText;
      exitCode = code;
    } finally {
      clearTimeout(timer);
    }
    assert(!timedOut, "Command timed out", cmd, stderr.slice(-500), stdout.slice(0, 300));
    assert((exitCode === 0) === ok, cmd, stderr.slice(-500), stdout.slice(0, 300));
    return stdout;
  }

  const secret = join(root, "key.pem");
  await run(["openssl", "genrsa", "-out", secret, "2048"]);
  await run(["openssl", "rsa", "-in", secret, "-pubout", "-out", join(site, "cli-release.pub")]);

  async function release(seq: number, ttl = 600): Promise<void> {
    const expires = Math.floor(Date.now() / 1000) + ttl;
    await run(["sh", "scripts/release.sh", String(seq), String(expires), secret, feed, binary]);
  }

  await release(1);

  // Serve the shipped script with only the portal origin changed to loopback.
  const script = await run(["sh", "scripts/bootstrap.sh"]);
  const published = "https://flatline-erp.up.railway.app";
  assert(script.split(published).length - 1 === 1);
  assert(
    script === readFileSync(join(repoRoot, "apps/web/public/install.sh"), "utf8"),
    "Regenerate the portal installer",
  );
  writeFileSync(join(site, "install.sh"), script.replace(published, origin), "utf8");

  const command = "curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh";
  assert(readFileSync(join(repo, "README.md"), "utf8").includes(command));

  async function paste(ok = true): Promise<void> {
    await run(["sh", "-c", command.replace(published, origin)], ok);
  }

  await paste();
  await paste(false);
  assert(readFileSync(join(prefix, "share/flatline-cli/origin"), "utf8").trim() === origin);
  assert(readFileSync(join(prefix, "share/flatline-cli/feed"), "utf8").trim() === origin + "/cli");
  assert(
    (await run([join(prefix, "bin/flatline"), "--version"])).trim() ===
      (await run([binary, "--version"])).trim(),
  );
  console.log("One-line curl installation and existing binary protection passed");

  const cli = join(prefix, "bin/flatline");
  const base = join(prefix, "share/flatline-cli");
  const current = join(base, "current");

  function sequence(): number {
    return Number.parseInt(readFileSync(join(current, "sequence"), "utf8").trim(), 10);
  }

  const target = join(
    feed,
    `${(await run(["uname", "-s"])).trim()}-${(await run(["uname", "-m"])).trim()}`,
  );
  assert(sequence() === 1);
  assert((JSON.parse(await run([cli, "update", "--check"])) as { update: string }).update === "current");

  await release(2);
  assert(
    (JSON.parse(await run([cli, "update", "--check"])) as { sequence: number }).sequence === 2 &&
      sequence() === 1,
  );

  const sig = join(target, "manifest.sig");
  const goodSig = readFileSync(sig);
  writeFileSync(sig, Buffer.from("invalid", "utf8"));
  await run([cli, "update"], false);
  writeFileSync(sig, goodSig);

  const archive = join(target, "2.tar.gz");
  const goodArchive = readFileSync(archive);
  writeFileSync(archive, Buffer.from("modified", "utf8"));
  await run([cli, "update"], false);
  assert(sequence() === 1);
  writeFileSync(archive, goodArchive);

  await run([cli, "update"]);
  assert(
    sequence() === 2 &&
      readFileSync(join(base, "previous/sequence"), "utf8").trim() === "1",
  );

  await release(1);
  await run([cli, "update"], false);
  await release(3, -5);
  await run([cli, "update"], false);
  assert(sequence() === 2);

  await release(3);
  unlinkSync(join(base, "last-check"));
  env.FLATLINE_CONFIG_DIR = join(root, "empty");
  env.FLATLINE_NO_UPDATE = "1";
  await run([cli, "auth", "status"], false);
  assert(!existsSync(join(base, "last-check")));

  delete env.FLATLINE_NO_UPDATE;
  await run([cli, "auth", "status"], false);
  for (let i = 0; i < 150; i++) {
    if (sequence() === 3) break;
    await Bun.sleep(100);
  }
  const updateLog = existsSync(join(base, "last-update.log"))
    ? readFileSync(join(base, "last-update.log"), "utf8")
    : "";
  assert(sequence() === 3, updateLog);
  console.log(
    "Signed bootstrap, check, tamper, rollback, expiry, opt-out and automatic upgrade passed",
  );
} finally {
  server?.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
