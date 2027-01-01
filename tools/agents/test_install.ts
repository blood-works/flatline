#!/usr/bin/env bun
/** Exercise the built CLI and a fresh user kit in isolated Blood projects. */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");

function assert(cond: unknown, ...details: unknown[]): asserts cond {
  if (!cond) {
    const extra = details.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join(" | ");
    throw new Error(extra ? `Assertion failed: ${extra}` : "Assertion failed");
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return Buffer.compare(a, b) === 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    return (
      keysA.length === keysB.length &&
      keysA.every((k) => Object.prototype.hasOwnProperty.call(objB, k) && deepEqual(objA[k], objB[k]))
    );
  }
  return false;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function snapshot(folder: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const file of walkFiles(folder)) {
    result[relative(folder, file)] = createHash("sha256").update(readFileSync(file)).digest("hex");
  }
  return result;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function check(root: string, binary: string): void {
  const prefix = join(root, "local kit");
  const skills = join(root, "skills");
  const kit = join(prefix, "share/flatline");
  const cli = join(prefix, "bin/flatline");
  const env: Record<string, string | undefined> = {
    ...process.env,
    CODEX_HOME: join(root, "codex"),
    FLATLINE_HOME: kit,
    BLOOD_NO_VERDICT_CACHE: "1",
    FLATLINE_SQLITE_PATH: join(root, "unexpected.db"),
    FLATLINE_PG_URL: "invalid",
  };

  function run(
    argv: string[],
    opts: { cwd?: string; fail?: boolean } = {},
  ): unknown {
    const cwd = opts.cwd ?? root;
    const fail = opts.fail ?? false;
    const proc = Bun.spawnSync(argv, {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 300_000,
    });
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    assert((proc.exitCode !== 0) === fail, argv, stderr.slice(0, 1200), stdout.slice(0, 300));
    if (fail) {
      const error = JSON.parse(stderr) as { ok: boolean; error: string };
      assert(error.ok === false && Boolean(error.error), error);
      return error.error;
    }
    return argv.includes("--json") ? JSON.parse(stdout) : stdout;
  }

  function init(
    app: string,
    profile: string,
    options: string[] = [],
    opts: { cwd?: string; fail?: boolean } = {},
  ): unknown {
    return run([cli, "--json", "init", "--project", app, "--profile", profile, ...options], opts);
  }

  const installCmd = [
    process.execPath,
    join(ROOT, "tools/agents/install.ts"),
    "--binary",
    binary,
    "--prefix",
    prefix,
    "--skills-dir",
    skills,
    "--json",
  ];
  const config = join(root, "codex/hooks.json");
  mkdirSync(dirname(config), { recursive: true });
  const foreign = { hooks: [{ type: "command", command: "echo unrelated" }] };
  const originalConfig = {
    description: "Keep",
    hooks: { SessionStart: [foreign], Stop: [foreign] },
  };
  writeFileSync(config, JSON.stringify(originalConfig), "utf8");

  const record = run(installCmd) as {
    ok: boolean;
    flatline: string;
    discovery: string[];
    codex_hooks: { events: string[]; path: string };
  };
  const first = readFileSync(config);
  assert(
    record.ok &&
      deepEqual(run(installCmd), record) &&
      Buffer.compare(readFileSync(config), first) === 0,
  );

  const hooks = (JSON.parse(first.toString("utf8")) as { hooks: Record<string, Array<{ hooks: Array<{ command: string; timeout: number }> }>> }).hooks;
  assert(deepEqual(hooks.SessionStart![0], foreign) && deepEqual(hooks.Stop, [foreign]));
  assert(
    deepEqual(record.codex_hooks.events, ["SessionStart", "SubagentStart", "UserPromptSubmit"]),
  );
  assert(!existsSync(join(root, "AGENTS.md")));

  const noHooks = run([...installCmd, "--no-codex-hooks"]) as Record<string, unknown>;
  assert(noHooks.codex_hooks === undefined && Buffer.compare(readFileSync(config), first) === 0);

  const removed1 = run([...installCmd, "remove-hooks"]) as { ok: boolean };
  assert(removed1.ok && deepEqual(JSON.parse(readFileSync(config, "utf8")), originalConfig));
  const removed2 = run([...installCmd, "remove-hooks"]) as { ok: boolean };
  assert(removed2.ok && deepEqual(JSON.parse(readFileSync(config, "utf8")), originalConfig));

  writeFileSync(config, '{"hooks": {"SessionStart": "bad"}}', "utf8");
  const badErr = run(installCmd, { fail: true }) as string;
  assert(badErr.includes("Expected an array"), badErr);
  assert(readFileSync(config, "utf8") === '{"hooks": {"SessionStart": "bad"}}');

  writeFileSync(config, JSON.stringify(originalConfig), "utf8");
  assert(deepEqual(run(installCmd), record) && Buffer.compare(readFileSync(config), first) === 0);

  const other = join(root, "alternative");
  const alt = run([...installCmd, "--codex-home", other]) as {
    codex_hooks: { path: string };
  };
  assert(
    alt.codex_hooks.path === join(other, "hooks.json") &&
      Buffer.compare(readFileSync(config), first) === 0,
  );
  assert((statSync(join(other, "hooks.json")).mode & 0o777) === 0o600);

  function trigger(event: string, cwd: string, prompt = ""): string {
    const groups = hooks[event]!;
    const handler = groups[groups.length - 1]!.hooks[0]!;
    const data = { cwd, hook_event_name: event, prompt };
    // Test the exact registered command, including quoting for the custom prefix.
    const proc = Bun.spawnSync(["/bin/sh", "-c", handler.command], {
      cwd,
      stdin: Buffer.from(JSON.stringify(data), "utf8"),
      stdout: "pipe",
      stderr: "pipe",
      timeout: handler.timeout * 1000,
    });
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    assert(proc.exitCode === 0, handler.command, stderr, stdout);
    assert(!stderr, stderr);
    if (!stdout) return "";
    const payload = JSON.parse(stdout) as Record<
      string,
      { hookEventName: string; additionalContext: string }
    >;
    assert(deepEqual(Object.keys(payload), ["hookSpecificOutput"]));
    const info = payload.hookSpecificOutput!;
    assert(info.hookEventName === event);
    return info.additionalContext;
  }

  const ordinary = join(root, "ordinary");
  mkdirSync(ordinary);
  for (const event of record.codex_hooks.events) {
    assert(!trigger(event, ordinary, "payment and restart"));
  }
  assert(!trigger("UserPromptSubmit", ordinary, "Review a blood pressure report"));
  assert(trigger("UserPromptSubmit", ordinary, "Create a new Blood project").includes("recommend"));

  for (const folder of record.discovery) {
    assert(isFile(join(folder, "SKILL.md")));
  }
  assert((run(["blood", "--frozen", "--json", "check"], { cwd: kit }) as { ok: boolean }).ok);

  const contract = JSON.parse(
    readFileSync(join(kit, "apps/web/public/flatline.json"), "utf8"),
  ) as {
    blood: string;
    version: string;
    codex: { events: string[] };
  };
  assert(deepEqual(contract.codex.events, record.codex_hooks.events));

  const cases: Array<readonly [task: string, approach: string, profile: string | null]> = [
    ["in-memory wizard with repeated events", "state", "state"],
    ["pure low confidence routing to human review", "patterns", "patterns"],
    ["SharePoint sync after restart, webhook throttling and human review", "workflow", "sqlite,patterns"],
    ["distributed workers, payment with lost reply", "workflow", "pg,runner"],
    ["reserve stock, charge card and compensate", "workflow", "sqlite,patterns"],
    ["in-memory lookup by customer id", "none", null],
    ["simple if/else to calculate a discount", "none", null],
    ["read only payment report", "none", null],
    ["retry a safe GET", "schedule", null],
    ["unknown operation", "clarify", null],
  ];

  for (const [task, approach, profile] of cases) {
    const plan = run([cli, "--json", "recommend", task]) as {
      approach: string;
      blood: string;
      flatline: string;
      init: string[];
      packages: string[];
      patterns: Array<{ example: string }>;
      skill_examples: string[];
      catalogue_ids: string[];
      examples: Array<{ id: string; scope: string; symbol: string; test_args: string[] }>;
    };
    assert(plan.approach === approach && plan.blood === contract.blood, plan);
    assert(plan.flatline === contract.version && plan.flatline === record.flatline);
    if (profile) {
      assert(deepEqual(plan.init, ["flatline", "--json", "init", "--profile", profile]));
      if (profile === "state") {
        assert(
          plan.skill_examples.length === 1 && isFile(join(kit, plan.skill_examples[0]!)),
        );
      }
      assert(deepEqual(plan.examples.map((x) => x.id), plan.catalogue_ids));
      for (const example of plan.examples) {
        assert(
          Boolean(example.scope) && Boolean(example.symbol) && example.test_args.includes("test"),
        );
      }
      assert(
        plan.patterns.length > 0 &&
          plan.patterns.every((p) => plan.catalogue_ids.includes(p.example)),
      );
    } else {
      assert(
        plan.init.length === 0 && plan.packages.length === 0 && plan.patterns.length === 0,
      );
    }
  }
  assert(!existsSync(join(root, "unexpected.db")));

  run(["blood", "new", "modes"]);
  const app = join(root, "modes");
  const nested = join(app, "src");
  mkdirSync(nested);
  const original = snapshot(app);
  for (const folder of [app, nested]) {
    for (const event of ["SessionStart", "SubagentStart"]) {
      const message = trigger(event, folder);
      assert(
        message.includes(cli) && message.includes("flatline.state") && message.includes("input-only"),
      );
    }
  }
  assert(!trigger("UserPromptSubmit", app, "Change the greeting"));
  const privateToken = "do-not-echo-123";
  const submitMsg = trigger("UserPromptSubmit", app, "Repeated events and payment " + privateToken);
  assert(submitMsg.includes("recommend") && !submitMsg.includes(privateToken));
  assert(deepEqual(snapshot(app), original));

  for (const profile of ["state", "patterns", "workflow", "sqlite", "runner", "pg"]) {
    const before = snapshot(app);
    const result = init(app, profile, ["--dry-run"]) as {
      planned_files: number;
      files_changed: number;
      packages: string[];
    };
    assert(
      result.planned_files > 0 && result.files_changed === 0 && deepEqual(before, snapshot(app)),
    );
    const actual = init(app, profile) as {
      checked: boolean;
      smoke_tests: number;
      files_changed: number;
      packages: string[];
      added_caps: string[];
    };
    assert(actual.checked && actual.smoke_tests === 1);
    assert(
      actual.files_changed === result.planned_files &&
        deepEqual(actual.packages, result.packages),
    );
    assert(isFile(join(app, "vendor/flatline/LICENSE-MIT")));
    assert(snapshot(app)["AGENTS.md"] === original["AGENTS.md"]);
    if (profile === "state") {
      assert(deepEqual(actual.packages, ["flatline.state"]) && actual.added_caps.length === 0);
      assert(snapshot(app)["main.blood"] === original["main.blood"]);
      assert(!existsSync(join(app, "vendor/flatline/workflow")));
      const source = join(app, ".agents/skills/blood-state-machines/references/turnstile.blood.in");
      writeFileSync(join(app, "main.blood"), readFileSync(source));
      for (const engine of ["native", "vm"]) {
        const tests = run(["blood", "--frozen", "--json", "test", "--engine", engine, "main.blood"], {
          cwd: app,
        }) as { passed: number; executed: number; ok: boolean };
        assert(tests.passed === 2 && tests.executed === 2 && tests.ok);
      }
    }
  }

  {
    const before = snapshot(app);
    const repeat = init(app, "pg,runner,sqlite,patterns") as { files_changed: number };
    assert(repeat.files_changed === 0 && deepEqual(before, snapshot(app)));
  }
  {
    const edited = join(app, "vendor/flatline/state/machine.blood");
    writeFileSync(edited, readFileSync(edited, "utf8") + "\n// local edit\n", "utf8");
    const before = snapshot(app);
    const err = init(app, "state", [], { fail: true }) as string;
    assert(err.includes("Different vendored") && deepEqual(before, snapshot(app)));
  }

  const workspace = join(root, "space");
  mkdirSync(workspace);
  run(["blood", "new", "first"], { cwd: workspace });
  run(["blood", "new", "second"], { cwd: workspace });
  const firstApp = join(workspace, "first");
  const sibling = snapshot(join(workspace, "second"));
  const work = join(workspace, "workspace.blood");
  writeFileSync(work, 'Workspace { members: ["first", "second"] toolchain: "0.0.27" }\n', "utf8");
  {
    const before = snapshot(workspace);
    const err = init(firstApp, "state", [], { fail: true }) as string;
    assert(err.includes("Incompatible toolchain") && deepEqual(before, snapshot(workspace)));
  }
  writeFileSync(work, 'Workspace { members: ["first", "second"] }\n', "utf8");
  const mainFile = join(firstApp, "main.blood");
  const valid = readFileSync(mainFile, "utf8");
  writeFileSync(mainFile, valid + "\npub fn broken(\n", "utf8");
  {
    const before = snapshot(workspace);
    const err = init(firstApp, "state", [], { fail: true }) as string;
    assert(err.includes("failed") && deepEqual(before, snapshot(workspace)));
  }
  writeFileSync(mainFile, valid, "utf8");
  assert(trigger("SubagentStart", workspace).includes("recommend"));
  assert((init(firstApp, "sqlite,patterns") as { checked: boolean }).checked);
  assert(!existsSync(join(workspace, "AGENTS.md")));
  assert(deepEqual(sibling, snapshot(join(workspace, "second"))));
  assert(isFile(join(workspace, ".agents/skills/flatline-review/SKILL.md")));
  assert(!existsSync(join(root, "unexpected.db")));
  console.log(
    "Verified discovery, 10 recommendation cases, 3 hooks, unchanged instructions, 6 profiles, staged checks, conflicts and workspace installs.",
  );
}

if (import.meta.main) {
  const binaryArg = process.argv[2];
  if (!binaryArg) {
    console.error("Usage: bun tools/agents/test_install.ts <path-to-flatline-cli-bin>");
    process.exit(2);
  }
  const binary = realpathSync(resolve(binaryArg));
  const folder = mkdtempSync(join(tmpdir(), "flatline-test-install-"));
  try {
    check(realpathSync(folder), binary);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
