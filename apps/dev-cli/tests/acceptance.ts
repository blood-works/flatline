#!/usr/bin/env bun
/** Exercise a disposable local portal, fresh Blood project and isolated real Codex home. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function assert(cond: unknown, ...details: unknown[]): asserts cond {
  if (!cond) {
    const extra = details.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join(" | ");
    throw new Error(extra ? `Assertion failed: ${extra}` : "Assertion failed");
  }
}

const repo = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const base = process.env.FLATLINE_ORIGIN;
assert(base && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(base), "Invalid FLATLINE_ORIGIN");
const binaryArg = process.argv[2];
assert(binaryArg, "Usage: bun apps/dev-cli/tests/acceptance.ts <path-to-flatline-dev-bin>");
const binary = resolve(binaryArg);
const real = Bun.which("codex");
assert(real, "codex must be installed on PATH");

async function readFirstLine(stream: ReadableStream<Uint8Array>): Promise<{
  firstLine: string;
  restPromise: Promise<string>;
}> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let firstLine = "";
  while (true) {
    const nl = buffer.indexOf("\n");
    if (nl >= 0) {
      firstLine = buffer.slice(0, nl + 1);
      buffer = buffer.slice(nl + 1);
      break;
    }
    const { value, done } = await reader.read();
    if (done) {
      firstLine = buffer;
      buffer = "";
      break;
    }
    buffer += decoder.decode(value, { stream: true });
  }
  const restPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    buffer += decoder.decode();
    return firstLine + buffer;
  })();
  return { firstLine, restPromise };
}

const tmp = mkdtempSync(join(tmpdir(), "flatline-acceptance-"));
try {
  const root = realpathSync(tmp);
  const home = join(root, "codex-home");
  mkdirSync(home);
  const cfg = join(root, "config");
  const kit = join(root, "package");
  const env: Record<string, string | undefined> = {
    ...process.env,
    CODEX_HOME: home,
    FLATLINE_CONFIG_DIR: cfg,
    FLATLINE_FILE_STORE: "1",
    FLATLINE_NO_UPDATE: "1",
  };

  function run(cmd: string[], ok = true): string {
    const p = Bun.spawnSync(cmd, {
      cwd: root,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 150_000,
    });
    const stdout = new TextDecoder().decode(p.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(p.stderr ?? new Uint8Array());
    assert((p.exitCode === 0) === ok, cmd, stderr.slice(-500), stdout.slice(0, 250));
    return stdout;
  }

  run(["sh", join(repo, "scripts/package.sh"), kit, binary]);
  const cli = join(kit, "flatline");
  run(["blood", "new", "consumer"]);
  const agent = join(root, "consumer/AGENTS.md");
  const before = existsSync(agent) ? readFileSync(agent) : null;

  assert(
    (JSON.parse(run([cli, "--json", "recommend", "convert Celsius to Fahrenheit"])) as { approach: string })
      .approach === "none",
  );
  assert(
    (JSON.parse(run([cli, "--json", "recommend", "--in-memory", "turnstile"])) as { approach: string })
      .approach === "state",
  );
  const preview = JSON.parse(run([cli, "setup", "--dry-run"])) as { action: string };
  assert(preview.action === "preview" && !existsSync(cfg));
  run([cli, "catalogue", "show", "resilience.backoff"], false);

  // Test-only virtual passkey. No API keys, browser profiles or real accounts.
  const fixtureEnv = process.env.FLATLINE_PASSKEY_FIXTURE;
  assert(fixtureEnv, "FLATLINE_PASSKEY_FIXTURE must be set");
  const fixture = resolve(fixtureEnv);
  const cookie = run(["node", fixture]);
  assert(cookie.startsWith("fl_local="), cookie);

  async function submit(data: Record<string, string>): Promise<string> {
    const resp = await fetch(`${base}/connect`, {
      method: "POST",
      headers: {
        Origin: base!,
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(data).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      throw new Error(`POST /connect failed with ${resp.status}`);
    }
    return await resp.text();
  }

  // Simulate losing the host acknowledgement AFTER its successful external mutation.
  const shim = join(root, "codex");
  writeFileSync(
    shim,
    `#!/bin/sh\n"${real}" "$@" || exit 1\nif [ "$2" = add ]; then exit 9; fi\n`,
    "utf8",
  );
  chmodSync(shim, 0o700);

  const p = Bun.spawn([cli, "setup", "--no-browser"], {
    cwd: root,
    env: { ...env, PATH: `${root}:${env.PATH ?? ""}` },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => {
    try {
      p.kill();
    } catch {
      // Already exited.
    }
  }, 30_000);
  try {
    const { firstLine, restPromise } = await readFirstLine(p.stderr);
    const match = firstLine.match(/[A-F0-9]{5}-[A-F0-9]{5}/);
    assert(match, firstLine);
    await submit({ action: "approve", code: match[0]! });
    const exitCode = await Promise.race([
      p.exited,
      Bun.sleep(20_000).then(() => {
        throw new Error("Timed out waiting for setup process");
      }),
    ]);
    const out = await new Response(p.stdout).text();
    const err = await restPromise;
    assert(exitCode !== 0 && err.includes("codex failed"), out, err);
  } finally {
    clearTimeout(timer);
    if (p.exitCode === null) {
      try {
        p.kill();
      } catch {
        // Ignore.
      }
    }
  }

  assert(existsSync(join(cfg, "setup.sqlite")) && existsSync(join(home, "config.toml")));
  assert((JSON.parse(run([cli, "setup", "--no-browser"])) as { ok: boolean }).ok);
  assert(
    (
      JSON.parse(run([cli, "setup", "--no-browser"])) as { skills_changed: unknown[] }
    ).skills_changed.length === 0,
  );
  assert(
    (JSON.parse(run([cli, "doctor", "--json"])) as { codex_registered: boolean }).codex_registered,
  );
  const hooks = (
    JSON.parse(readFileSync(join(home, "hooks.json"), "utf8")) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    }
  ).hooks;
  assert(
    JSON.stringify(Object.keys(hooks).sort()) ===
      JSON.stringify(["SessionStart", "SubagentStart", "UserPromptSubmit"]),
  );
  assert(hooks.SessionStart![0]!.hooks[0]!.command.endsWith("flatline hook"));

  function hook(prompt: string): string {
    const payload = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      cwd: join(root, "consumer"),
      prompt,
    });
    const proc = Bun.spawnSync([cli, "hook"], {
      cwd: root,
      env,
      stdin: Buffer.from(payload, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    });
    assert(proc.exitCode === 0, new TextDecoder().decode(proc.stderr ?? new Uint8Array()));
    return new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  }

  assert(hook("repeat events changed by previous state").includes("--in-memory"));
  assert(Object.keys(JSON.parse(hook("convert Celsius to Fahrenheit")) as object).length === 0);

  const secret = readFileSync(join(cfg, "credential"), "utf8").split(/\r?\n/)[1]!;
  const secretBuf = Buffer.from(secret, "utf8");
  for (const path of [join(cfg, "setup.sqlite"), join(home, "config.toml"), join(home, "hooks.json")]) {
    assert(!readFileSync(path).includes(secretBuf), `Secret leaked in ${path}`);
  }
  for (const action of ["show", "scenario", "verify"]) {
    assert(JSON.parse(run([cli, "catalogue", action, "resilience.backoff"])));
  }
  assert(
    (JSON.parse(run([cli, "docs", "search", "retry"])) as { results: unknown[] }).results.length > 0,
  );
  assert(JSON.parse(run([cli, "catalogue", "search", "backoff"])));

  run([process.execPath, join(repo, "tests/codex.ts")]);

  for (const dry of [true, false]) {
    const cmd = [cli, "init", "--project", "consumer", "--profile", "state"];
    if (dry) cmd.push("--dry-run");
    const result = JSON.parse(run(cmd)) as { checked: boolean; smoke_tests: number };
    assert(result.checked && result.smoke_tests === 1);
    assert(existsSync(join(root, "consumer/vendor/flatline/state")) !== dry);
  }
  const afterAgent = existsSync(agent) ? readFileSync(agent) : null;
  assert(
    before === null
      ? afterAgent === null
      : afterAgent !== null && Buffer.compare(afterAgent, before) === 0,
  );
  assert((JSON.parse(run([cli, "logout"])) as { revoked: boolean }).revoked);
  run([cli, "auth", "status"], false);
  run([cli, "mcp", "remove"]);
  assert(!existsSync(join(home, "skills/flatline")));
  assert(!readFileSync(join(home, "config.toml"), "utf8").includes("flatline"));
  run([real, "mcp", "add", "flatline", "--", "/bin/echo", "existing"]);
  run([cli, "setup", "--dry-run"], false);
  assert(readFileSync(join(home, "config.toml"), "utf8").includes("/bin/echo"));
  console.log(
    "Local decision, signup, interrupted setup, resume, Codex MCP, fresh init, logout and conflict preservation passed",
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
