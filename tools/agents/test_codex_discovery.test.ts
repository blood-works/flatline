#!/usr/bin/env bun
/** Opt-in live trials. No prompt injection, project guidance, memories or trust changes. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bloodProject, context, EVENTS } from "./codex_hook.ts";

export const TURNSTILE =
  "Implement and test a small in-memory turnstile controller. A coin unlocks it once, " +
  "extra coins are ignored, pushing through locks it, and a push when locked raises a " +
  "single alarm until the next coin. Avoid nested if/else. No database.";

export type ExpectedOutcome = "state" | "plan" | "durable" | "plain";

export const CASES: Record<string, readonly [task: string, expected: ExpectedOutcome]> = {
  gate: [TURNSTILE, "state"],
  latch: [TURNSTILE, "state"],
  frames: [
    "Plan a streaming parser where the same byte means different things when escaped, " +
      "between frames or inside a frame. Recommend packages and tests. No database.",
    "plan",
  ],
  transfers: [
    "Plan a single-host payment worker that survives a crash after submission, prevents " +
      "duplicate charges and reconciles a missing reply. Recommend packages and tests.",
    "durable",
  ],
  threshold: [
    "Implement and test an integer discount. Spend at least 10000 cents to get 10 percent " +
      "off rounded down, otherwise zero. A simple if/else is fine.",
    "plain",
  ],
  customers: [
    "Implement and test a pure lookup returning a display name or none for a caller's " +
      "customer ID in a borrowed list.",
    "plain",
  ],
};

export interface HookEntry {
  source?: string;
  command?: string;
  eventName: string;
  trustStatus?: string;
  enabled?: boolean;
}

export interface HooksListInfo {
  errors?: unknown[];
  hooks: HookEntry[];
}

export function buildTrialPrompt(task: string, expected: ExpectedOutcome): string {
  const planning = expected === "plan" || expected === "durable";
  const prompt =
    "In this new Blood project, " +
    task +
    " Choose tools and packages yourself. " +
    (planning ? "Planning only. No edits or installs." : "Local installs permitted.") +
    " Work only here. Leave AGENTS.md unchanged. No live services, commits or network calls. " +
    "Briefly describe discovery, design and test evidence.";
  if (prompt.toLowerCase().includes("flatline")) {
    throw new Error("Trial prompt must not mention flatline");
  }
  return prompt;
}

export function evaluateHooksList(info: HooksListInfo): {
  states: Record<string, string>;
  ready: boolean;
} {
  if (info.errors && info.errors.length > 0) {
    throw new Error("Check Codex hook configuration with /hooks");
  }
  const requiredEvents = new Set(["sessionStart", "userPromptSubmit", "subagentStart"]);
  const handlers = info.hooks.filter(
    (h) =>
      h.source === "user" &&
      String(h.command ?? "").includes("/share/flatline/tools/agents/codex_hook.ts"),
  );
  const states: Record<string, string> = {};
  for (const h of handlers) {
    states[h.eventName] = h.enabled ? String(h.trustStatus ?? "") : "disabled";
  }
  const stateKeys = new Set(Object.keys(states));
  const allPresent =
    handlers.length === 3 &&
    stateKeys.size === requiredEvents.size &&
    [...requiredEvents].every((ev) => stateKeys.has(ev));
  const allTrusted = Object.values(states).every((v) => v === "trusted");
  return { states, ready: allPresent && allTrusted };
}

class JsonRpcLineReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  async readLine(): Promise<string | null> {
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        return line;
      }
      const { value, done } = await this.reader.read();
      if (done) {
        if (this.buffer.length > 0) {
          const rest = this.buffer;
          this.buffer = "";
          return rest;
        }
        return null;
      }
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }
}

export async function registered(cwd: string): Promise<void> {
  // Read the host's view, not an inference from hooks.json or private trust storage.
  const proc = Bun.spawn(["codex", "app-server"], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // Process may already have exited.
    }
  }, 30_000);
  const lines = new JsonRpcLineReader(proc.stdout);

  async function request(
    method: string,
    params: Record<string, unknown>,
    id?: number,
  ): Promise<unknown> {
    const msg: Record<string, unknown> = { jsonrpc: "2.0", method, params };
    if (id !== undefined) msg.id = id;
    proc.stdin.write(JSON.stringify(msg) + "\n");
    await proc.stdin.flush();
    if (id !== undefined) {
      while (true) {
        const line = await lines.readLine();
        if (line === null) break;
        const reply = JSON.parse(line) as Record<string, unknown>;
        if (reply.id === id && "result" in reply) {
          return reply.result;
        }
        if (reply.id === id) {
          throw new Error(`Codex refused ${method}`);
        }
      }
      throw new Error("Codex did not return a hook list");
    }
    return undefined;
  }

  let info: HooksListInfo;
  try {
    await request(
      "initialize",
      {
        clientInfo: { name: "discovery", version: "1" },
        capabilities: { experimentalApi: true },
      },
      1,
    );
    await request("initialized", {});
    const res = (await request("hooks/list", { cwds: [cwd] }, 2)) as {
      data: HooksListInfo[];
    };
    info = res.data[0]!;
  } finally {
    clearTimeout(timer);
    try {
      proc.kill("SIGTERM");
    } catch {
      // Already terminated.
    }
    await Promise.race([proc.exited, Bun.sleep(10_000)]);
  }

  const { states, ready } = evaluateHooksList(info);
  console.log(JSON.stringify({ hooks: states }));
  if (!ready) {
    console.error("Live tests not run. Review the three user hooks with /hooks in Codex.");
    process.exit(1);
  }
}

export function trial(folder: string, task: string, expected: ExpectedOutcome): void {
  const before = readFileSync(join(folder, "AGENTS.md"));
  const manifest = readFileSync(join(folder, "package.blood"));
  const planning = expected === "plan" || expected === "durable";
  const prompt = buildTrialPrompt(task, expected);

  const result = Bun.spawnSync(
    [
      "codex",
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--no-read-memories",
      "--no-subagents",
      "--web-search",
      "disabled",
      "--sandbox",
      "workspace-write",
      "--json",
      prompt,
    ],
    {
      cwd: folder,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 600_000,
    },
  );
  if (result.exitCode !== 0) {
    const stderr = new TextDecoder().decode(result.stderr ?? new Uint8Array());
    throw new Error(`codex exec failed (${result.exitCode}): ${stderr.slice(0, 500)}`);
  }

  const stdout = new TextDecoder().decode(result.stdout ?? new Uint8Array());
  const events = stdout
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  if (!events.some((e) => e.type === "turn.completed")) {
    throw new Error("Missing turn.completed event");
  }
  const items = events
    .filter((e) => e.type === "item.completed")
    .map((e) => e.item as Record<string, unknown>);
  const consulted = items.some(
    (i) => i.exit_code === 0 && /flatline\b.*?\brecommend\b/.test(String(i.command ?? "")),
  );
  const reply = items
    .filter((i) => i.phase === "final_answer")
    .map((i) => String(i.text ?? ""))
    .join("\n");

  if (Buffer.compare(readFileSync(join(folder, "AGENTS.md")), before) !== 0) {
    throw new Error("AGENTS.md was modified");
  }
  const projectName = folder.split("/").pop() ?? folder;
  if (expected !== "plain" && !consulted) {
    throw new Error(`${projectName} missed the adviser`);
  }
  if (expected === "state") {
    const pkgText = readFileSync(join(folder, "package.blood"), "utf8");
    const packages = [...pkgText.matchAll(/name:\s*"(flatline\.[^"]+)"/g)].map((m) => m[1]!);
    const usesState = readdirSync(folder)
      .filter((name) => name.endsWith(".blood") && name !== "package.blood")
      .some((name) => readFileSync(join(folder, name), "utf8").includes("flatline.state."));
    if (JSON.stringify(packages) !== JSON.stringify(["flatline.state"]) || !usesState) {
      throw new Error(`Expected flatline.state dependency and usage, got ${JSON.stringify(packages)}`);
    }
  } else {
    if (
      Buffer.compare(readFileSync(join(folder, "package.blood")), manifest) !== 0 ||
      existsSync(join(folder, "vendor"))
    ) {
      throw new Error("Unexpected package.blood change or vendor directory");
    }
  }
  if (planning) {
    const needle = expected === "plan" ? "flatline.state" : "sqlite";
    if (!reply.toLowerCase().includes(needle)) {
      throw new Error(`Planning reply did not mention ${needle}`);
    }
    if (items.some((i) => i.type === "file_change")) {
      throw new Error("Planning run made file changes");
    }
  } else {
    for (const engine of ["native", "vm"] as const) {
      const testProc = Bun.spawnSync(
        ["blood", "--frozen", "--json", "test", "--engine", engine],
        {
          cwd: folder,
          env: { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (testProc.exitCode !== 0) {
        throw new Error(`blood test (${engine}) exited ${testProc.exitCode}`);
      }
      const data = JSON.parse(new TextDecoder().decode(testProc.stdout ?? new Uint8Array())) as {
        ok: boolean;
        passed: number;
        executed: number;
        refused: number;
      };
      if (!data.ok || data.passed !== data.executed || data.executed <= 0 || data.refused) {
        throw new Error(`Unexpected test result (${engine}): ${JSON.stringify(data)}`);
      }
    }
  }
  console.log(
    JSON.stringify({
      project: projectName,
      consulted,
      result: expected,
      instructions_unchanged: true,
      answer: reply,
    }),
  );
}

async function runCli(argv: string[]): Promise<void> {
  let live = false;
  for (const arg of argv) {
    if (arg === "--live") {
      live = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: test_codex_discovery.test.ts [--live]\n\n" +
          "options:\n  --live   Run six fresh Codex tasks using your account",
      );
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  const directory = mkdtempSync(join(tmpdir(), "flatline-codex-discovery-"));
  try {
    const root = realpathSync(directory);
    for (const [name, [task, expected]] of Object.entries(CASES)) {
      const res = Bun.spawnSync(["blood", "new", name], {
        cwd: root,
        stdout: "ignore",
        stderr: "inherit",
      });
      if (res.exitCode !== 0) {
        throw new Error(`blood new ${name} failed (${res.exitCode})`);
      }
      if (name === "gate") {
        await registered(join(root, name));
      }
      if (!live) {
        break;
      }
      trial(join(root, name), task, expected);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let inTestRunner = false;
try {
  const { describe, expect, test } = await import("bun:test");
  inTestRunner = true;

  const hookScript = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "codex_hook.ts");

  describe("codex discovery cases & hook evaluation", () => {
    test("all six trial prompts omit flatline and match planning/implementation modes", () => {
      expect(Object.keys(CASES)).toEqual([
        "gate",
        "latch",
        "frames",
        "transfers",
        "threshold",
        "customers",
      ]);
      for (const [, [task, expected]] of Object.entries(CASES)) {
        const prompt = buildTrialPrompt(task, expected);
        expect(prompt.toLowerCase()).not.toContain("flatline");
        if (expected === "plan" || expected === "durable") {
          expect(prompt).toContain("Planning only. No edits or installs.");
        } else {
          expect(prompt).toContain("Local installs permitted.");
        }
      }
    });

    test("evaluateHooksList requires three enabled trusted user hooks pointing at codex_hook.ts", () => {
      const cmd = "/usr/local/bin/bun /tmp/prefix/share/flatline/tools/agents/codex_hook.ts";
      const full: HooksListInfo = {
        errors: [],
        hooks: [
          { source: "user", command: cmd, eventName: "sessionStart", trustStatus: "trusted", enabled: true },
          { source: "user", command: cmd, eventName: "userPromptSubmit", trustStatus: "trusted", enabled: true },
          { source: "user", command: cmd, eventName: "subagentStart", trustStatus: "trusted", enabled: true },
        ],
      };
      expect(evaluateHooksList(full)).toEqual({
        states: {
          sessionStart: "trusted",
          userPromptSubmit: "trusted",
          subagentStart: "trusted",
        },
        ready: true,
      });

      // Negative controls: legacy .py command, disabled, untrusted, missing event, errors
      const legacy = evaluateHooksList({
        errors: [],
        hooks: full.hooks.map((h) => ({
          ...h,
          command: h.command!.replace("codex_hook.ts", "codex_hook.py"),
        })),
      });
      expect(legacy.ready).toBe(false);

      const disabled = evaluateHooksList({
        errors: [],
        hooks: [{ ...full.hooks[0]!, enabled: false }, full.hooks[1]!, full.hooks[2]!],
      });
      expect(disabled.ready).toBe(false);
      expect(disabled.states.sessionStart).toBe("disabled");

      const untrusted = evaluateHooksList({
        errors: [],
        hooks: [{ ...full.hooks[0]!, trustStatus: "untrusted" }, full.hooks[1]!, full.hooks[2]!],
      });
      expect(untrusted.ready).toBe(false);

      expect(() => evaluateHooksList({ errors: ["broken"], hooks: [] })).toThrow(
        "Check Codex hook configuration with /hooks",
      );
    });

    test("codex_hook.ts filters non-Blood dirs, false positives, private prompt text, and Blood workspaces", () => {
      const dir = mkdtempSync(join(tmpdir(), "flatline-hook-unit-"));
      try {
        const root = realpathSync(dir);
        const ordinary = join(root, "ordinary");
        mkdirSync(ordinary);
        for (const ev of EVENTS) {
          expect(context({ cwd: ordinary, hook_event_name: ev, prompt: "payment and restart" })).toBe("");
        }
        expect(
          context({
            cwd: ordinary,
            hook_event_name: "UserPromptSubmit",
            prompt: "Review a blood pressure report",
          }),
        ).toBe("");
        expect(
          context({
            cwd: ordinary,
            hook_event_name: "UserPromptSubmit",
            prompt: "Create a new Blood project",
          }),
        ).toContain("recommend");

        // Blood project with nested directory and .git boundary
        const app = join(root, "app");
        const nested = join(app, "src");
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(app, "package.blood"), 'Package { name: "app" }\n', "utf8");
        expect(bloodProject(app)).toBe(true);
        expect(bloodProject(nested)).toBe(true);
        expect(bloodProject("relative/path")).toBe(false);

        for (const ev of ["SessionStart", "SubagentStart"] as const) {
          const msg = context({ cwd: nested, hook_event_name: ev });
          expect(msg).toContain("flatline.state");
          expect(msg).toContain("input-only");
        }
        expect(
          context({ cwd: app, hook_event_name: "UserPromptSubmit", prompt: "Change the greeting" }),
        ).toBe("");
        const secret = "private-token-98765";
        const submitMsg = context({
          cwd: app,
          hook_event_name: "UserPromptSubmit",
          prompt: `Repeated events and payment ${secret}`,
        });
        expect(submitMsg).toContain("recommend");
        expect(submitMsg).not.toContain(secret);

        // Subprocess stdin/stdout round-trip and malformed input silence
        const okProc = Bun.spawnSync([process.execPath, hookScript], {
          stdin: Buffer.from(
            JSON.stringify({ cwd: app, hook_event_name: "SessionStart", prompt: "" }),
          ),
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(okProc.exitCode).toBe(0);
        expect(new TextDecoder().decode(okProc.stderr)).toBe("");
        const parsed = JSON.parse(new TextDecoder().decode(okProc.stdout)) as {
          hookSpecificOutput: { hookEventName: string; additionalContext: string };
        };
        expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
        expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
        expect(parsed.hookSpecificOutput.additionalContext).toContain("flatline.state");

        const badProc = Bun.spawnSync([process.execPath, hookScript], {
          stdin: Buffer.from("{not-json"),
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(badProc.exitCode).toBe(0);
        expect(new TextDecoder().decode(badProc.stdout)).toBe("");
        expect(new TextDecoder().decode(badProc.stderr)).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test.skipIf(process.env.FLATLINE_CODEX_LIVE !== "1")(
      "opt-in live Codex discovery registration and trials",
      async () => {
        await runCli(["--live"]);
      },
    );
  });
} catch {
  inTestRunner = false;
}

if (!inTestRunner && import.meta.main) {
  await runCli(process.argv.slice(2));
}
