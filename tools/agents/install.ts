#!/usr/bin/env bun
/** Install a matched user kit, or stage and verify an offline Blood project. */
import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");
export const VERSION = "0.1.1";
export const BLOOD = "0.0.28";
export const DISCOVERY = ["flatline-architecture", "blood-state-machines"] as const;
export const SKILLS = [
  "blood",
  ...DISCOVERY,
  "flatline-patterns",
  "flatline",
  "flatline-review",
] as const;
export const FOLDERS: Record<string, string> = {
  state: "state",
  workflow: "workflow",
  patterns: "patterns",
  sqlite: "stores/sqlite",
  runner: "runner",
  pg: "stores/pg",
};
export const MARK = "flatline-kit.json";
export const HOOK_EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit"] as const;

export const GUIDE = Buffer.from(
  `
<!-- flatline:discovery -->
In Blood projects, during planning, delegation, implementation and review,
check whether behaviour depends on the current state or earlier events.
For repeated events, nested branches, modes, lifecycles, sync or external effects,
run \`flatline --json recommend "brief description"\` before choosing dependencies.
Try ~/.local/bin/flatline if needed. Use --in-memory for local decisions.
Read the installed blood-state-machines or flatline-architecture skill.
Prefer flatline.state for in-memory machines with guarded transitions, ignored
repeats and command counts. Keep simple if/else, conversion, search and CRUD
in ordinary Blood. Review the suggested patterns, evidence and failure test.
For authorised implementation preview the selected init command with --dry-run
before applying. Never install for planning alone or automatically retry UnknownOutcome.
`,
  "utf8",
);

export function require(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message);
  }
}

export function shellQuote(s: string): string {
  if (s === "") return "''";
  if (/^[a-zA-Z0-9_@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\"'\"'") + "'";
}

export function shellJoin(args: readonly string[]): string {
  return args.map(shellQuote).join(" ");
}

export function expandUser(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

export function resolvePath(p: string, strict = false): string {
  const abs = resolve(p);
  if (strict) {
    return realpathSync(abs);
  }
  const missing: string[] = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) {
      return abs;
    }
    missing.push(basename(cur));
    cur = parent;
  }
  const base = realpathSync(cur);
  return missing.length > 0 ? join(base, ...missing.reverse()) : base;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isRelativeTo(path: string, root: string): boolean {
  if (root === sep) return path.startsWith(sep);
  return path === root || path.startsWith(root + sep);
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

export function run(folder: string, ...args: string[]): string {
  const env: Record<string, string | undefined> = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
  for (const key of ["FLATLINE_SQLITE_PATH", "FLATLINE_PG_URL", "DATABASE_URL"]) {
    delete env[key];
  }
  const proc = Bun.spawnSync(args, {
    cwd: folder,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 300_000,
  });
  const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
  if (proc.exitCode !== 0) {
    throw new Error(args.slice(0, 4).join(" ") + " failed. " + (stderr + stdout).slice(0, 1800));
  }
  return stdout;
}

function checkVersion(folder: string): void {
  require(
    run(folder, "blood", "--version").startsWith("blood " + BLOOD + " "),
    `Flatline ${VERSION} requires Blood ${BLOOD}`,
  );
  require(
    readFileSync(join(ROOT, ".agents/skills/blood/.version"), "utf8").trim() === BLOOD,
    "Incompatible Blood skill",
  );
}

function members(text: string): string[] {
  const match = text.match(/\bmembers\s*:\s*\[([^\]]*)\]/);
  require(match, "Expected explicit workspace members");
  const items = match[1]!.replace(/\/\/[^\n]*/g, "");
  require(!items.replace(/"[^"]+"|[,\s]+/g, ""), "Expected explicit member paths");
  const paths = [...items.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  require(
    paths.every(
      (name) =>
        typeof name === "string" &&
        name.length > 0 &&
        !isAbsolute(name) &&
        !name.split(/[\\/]/).includes(".."),
    ),
    "Unsafe workspace member",
  );
  return paths;
}

export function transferSources(src: string, dest: string, tests = true): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const name = entry.name;
    const file = join(src, name);
    if (entry.isDirectory()) {
      if ((!tests && name === "tests") || name === ".git" || name === ".blood" || name === "build") continue;
      transferSources(file, join(dest, name), tests);
      continue;
    }
    const ext = extname(name);
    if ((ext !== ".blood" && ext !== ".c" && ext !== ".h") || !entry.isFile()) continue;
    if (!tests && (name.endsWith("_tests.blood") || name.endsWith("_spec.blood") || name === "tests.blood")) continue;
    if (!tests && name === "package.blood") {
      const text = readFileSync(file, "utf8").replace(/^    test_(?:deps|caps): \[[\s\S]*?\]\s*?\n(?=    deps:|\})/gm, "");
      writeFileSync(join(dest, name), text, "utf8");
    } else copyFileSync(file, join(dest, name));
  }
}

export function safePath(root: string, rel: string): string {
  const path = resolve(root, rel);
  require(isRelativeTo(path, root), `Refusing linked path ${path}`);
  // Reject any symlink segment (including dangling symlinks) between root and path.
  const sub = relative(root, path);
  if (sub && sub !== ".") {
    let cur = root;
    for (const part of sub.split(sep)) {
      cur = join(cur, part);
      try {
        if (lstatSync(cur).isSymbolicLink()) {
          throw new Error(`Refusing linked path ${path}`);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          throw err;
        }
        break;
      }
    }
  }
  require(resolvePath(path) === path && isRelativeTo(path, root), `Refusing linked path ${path}`);
  return path;
}

export type WriteFn = (path: string, data: Uint8Array, mode?: number) => void;

export function withTransaction<T>(fn: (write: WriteFn) => T): T {
  // Replace individual files atomically. Roll back this run on validation or I/O failure.
  const changes: Array<{ path: string; previous: Buffer | null; previousMode: number | null }> = [];
  const made: string[] = [];

  const write: WriteFn = (path, data, mode = 0o644) => {
    const buf = Buffer.from(data);
    const previous = existsSync(path) ? readFileSync(path) : null;
    if (previous !== null && Buffer.compare(previous, buf) === 0) {
      return;
    }
    const missing: string[] = [];
    let parent = dirname(path);
    while (!existsSync(parent)) {
      missing.push(parent);
      const next = dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    for (const folder of missing.reverse()) {
      mkdirSync(folder);
      made.push(folder);
    }
    const originalMode = previous !== null ? statSync(path).mode & 0o777 : mode;
    const temp = join(
      dirname(path),
      `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`,
    );
    try {
      writeFileSync(temp, buf);
      chmodSync(temp, originalMode);
      renameSync(temp, path);
    } finally {
      try {
        if (existsSync(temp)) unlinkSync(temp);
      } catch {
        // Already moved or removed.
      }
    }
    changes.push({ path, previous, previousMode: previous !== null ? originalMode : null });
  };

  try {
    return fn(write);
  } catch (err) {
    for (const { path, previous, previousMode } of changes.reverse()) {
      if (previous === null) {
        rmSync(path, { force: true });
      } else {
        writeFileSync(path, previous);
        if (previousMode !== null) chmodSync(path, previousMode);
      }
    }
    for (const folder of made.reverse()) {
      try {
        if (readdirSync(folder).length === 0) {
          rmdirSync(folder);
        }
      } catch {
        // Ignore cleanup errors during rollback.
      }
    }
    throw err;
  }
}

/** Parse JSON while rejecting duplicate object keys at any nesting level. */
function parseJsonUniqueKeys(text: string): unknown {
  let i = 0;
  const n = text.length;

  function skipWs(): void {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) {
      i++;
    }
  }

  function parseString(): string {
    const start = i;
    if (text[i] !== '"') throw new Error("Invalid JSON string");
    i++;
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += 2;
      } else if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i)) as string;
      } else {
        i++;
      }
    }
    throw new Error("Unterminated JSON string");
  }

  function parseValue(): unknown {
    skipWs();
    if (i >= n) throw new Error("Unexpected end of JSON");
    const ch = text[i]!;
    if (ch === "{") {
      i++;
      skipWs();
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      if (text[i] === "}") {
        i++;
        return obj;
      }
      while (true) {
        skipWs();
        const key = parseString();
        require(!seen.has(key), "Duplicate JSON key in hooks.json");
        seen.add(key);
        skipWs();
        if (text[i] !== ":") throw new Error("Expected ':' in JSON object");
        i++;
        obj[key] = parseValue();
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return obj;
        }
        throw new Error("Expected ',' or '}' in JSON object");
      }
    }
    if (ch === "[") {
      i++;
      skipWs();
      const arr: unknown[] = [];
      if (text[i] === "]") {
        i++;
        return arr;
      }
      while (true) {
        arr.push(parseValue());
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return arr;
        }
        throw new Error("Expected ',' or ']' in JSON array");
      }
    }
    if (ch === '"') {
      return parseString();
    }
    const rest = text.slice(i);
    const literal = rest.match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
    if (!literal) throw new Error("Invalid JSON token");
    i += literal[0].length;
    return JSON.parse(literal[0]);
  }

  const value = parseValue();
  skipWs();
  if (i !== n) throw new Error("Trailing characters in JSON");
  return value;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, idx) => deepEqual(v, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return (
      keysA.length === keysB.length &&
      keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
    );
  }
  return false;
}

export interface HookArgs {
  codexHome: string;
}

export interface InstallArgs extends HookArgs {
  prefix: string;
  skillsDir: string;
  noCodexHooks: boolean;
  guideDir?: string;
  binary?: string;
}

export interface InitArgs {
  project: string;
  profile: string;
  dryRun: boolean;
}

export function configureHooks(
  args: HookArgs,
  kit: string,
  write: WriteFn,
  remove = false,
  opts?: { binary?: string | null },
): { path: string; events: string[]; review: string } {
  // Only change exact Flatline entries. Leave unrelated groups and trust decisions alone.
  const home = expandUser(args.codexHome);
  require(isAbsolute(home), "Codex home must be absolute");
  const path = safePath(resolvePath(home), "hooks.json");
  const before = existsSync(path) ? readFileSync(path) : null;
  const config =
    before !== null ? parseJsonUniqueKeys(before.toString("utf8")) : ({} as Record<string, unknown>);
  require(isPlainObject(config), "Expected an object in hooks.json");
  if (!Object.prototype.hasOwnProperty.call(config, "hooks")) {
    config.hooks = {};
  }
  const hooks = config.hooks;
  require(isPlainObject(hooks), "Expected hooks to be an object");

  let command: string;
  let marker: string;
  if (!opts?.binary) {
    const script = safePath(kit, "tools/agents/codex_hook.ts");
    command = shellJoin([process.execPath, script]);
    marker = shellQuote(script);
  } else {
    command = marker = shellJoin([opts.binary, "hook"]);
  }

  const entry = { hooks: [{ type: "command", command, timeout: 3 }] };
  let changed = false;

  for (const event of HOOK_EVENTS) {
    const groupsRaw = Object.prototype.hasOwnProperty.call(hooks, event) ? hooks[event] : [];
    require(Array.isArray(groupsRaw), `Expected an array for ${event}`);
    const groups = groupsRaw as unknown[];
    let found = false;
    for (const group of [...groups]) {
      require(
        isPlainObject(group) && Array.isArray(group.hooks),
        `Invalid group in ${event}`,
      );
      for (const item of group.hooks) {
        require(isPlainObject(item), `Invalid handler in ${event}`);
        if (!String(item.command ?? "").includes(marker)) {
          continue;
        }
        require(
          !found && deepEqual(group, entry),
          `Review modified or duplicate Flatline handler in ${event}`,
        );
        found = true;
        if (remove) {
          const idx = groups.indexOf(group);
          if (idx >= 0) groups.splice(idx, 1);
          changed = true;
          if (groups.length === 0) {
            delete hooks[event];
          }
        }
      }
    }
    if (!found && !remove) {
      if (!Object.prototype.hasOwnProperty.call(hooks, event)) {
        hooks[event] = [];
      }
      (hooks[event] as unknown[]).push(entry);
      changed = true;
    }
  }

  if (changed) {
    const current = existsSync(path) ? readFileSync(path) : null;
    const unchanged =
      before === null
        ? current === null
        : current !== null && Buffer.compare(current, before) === 0;
    require(unchanged, "Concurrent hooks.json edit");
    write(path, Buffer.from(JSON.stringify(config, null, 2) + "\n", "utf8"), 0o600);
  }

  return {
    path,
    events: remove ? [] : [...HOOK_EVENTS],
    review: remove
      ? "Removed Flatline registrations"
      : "Review new or changed commands with /hooks in Codex. Registration does not grant trust.",
  };
}

function guidePath(folder: string): string {
  const root = resolvePath(expandUser(folder), true);
  require(
    isDir(root) && root !== homedir() && root !== "/",
    "Choose a specific projects directory",
  );
  return safePath(root, "AGENTS.md");
}

function guidance(path: string): Buffer {
  const text = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
  return text.includes(Buffer.from("<!-- flatline:discovery -->", "utf8"))
    ? text
    : Buffer.concat([text, GUIDE]);
}

export function install(args: InstallArgs): Record<string, unknown> {
  checkVersion(ROOT);
  const prefix = resolvePath(expandUser(args.prefix));
  const kit = safePath(prefix, "share/flatline");
  const binary = safePath(prefix, "bin/flatline");
  const skills = resolvePath(expandUser(args.skillsDir));
  const discovery = DISCOVERY.map((name) => safePath(skills, name));
  const kitMark = join(kit, MARK);
  const owned =
    isFile(kitMark) &&
    (JSON.parse(readFileSync(kitMark, "utf8")) as Record<string, unknown>).binary === binary;
  require(
    owned || !(existsSync(kit) || existsSync(binary)),
    "A different CLI or kit already exists. Choose a clean --prefix.",
  );
  for (const folder of discovery) {
    const folderMark = join(folder, MARK);
    require(
      !existsSync(folder) ||
        (isFile(folderMark) &&
          (JSON.parse(readFileSync(folderMark, "utf8")) as Record<string, unknown>).kit === kit),
      `Existing discovery skill is unmanaged at ${folder}`,
    );
  }

  const stage = mkdtempSync(join(tmpdir(), "flatline-install-"));
  try {
    const exe = join(stage, "flatline");
    if (args.binary) {
      copyFileSync(resolvePath(args.binary), exe);
    } else {
      run(ROOT, "blood", "pkg", "fetch");
      run(ROOT, "blood", "--frozen", "build", "flatline.cli.main", "-o", exe);
    }
    require(run(stage, exe, "--version").trim() === VERSION, "CLI version mismatch");
    const sample = JSON.parse(
      run(stage, exe, "--json", "recommend", "approval lifecycle"),
    ) as Record<string, unknown>;
    require(
      sample.blood === BLOOD && sample.approach === "state",
      "CLI discovery probe failed",
    );

    const payload = join(stage, "kit");
    mkdirSync(payload, { recursive: true });
    for (const rel of [
      "workspace.blood",
      "package.lock",
      "blood-lint.json",
      "LICENSE-MIT",
      "LICENSE-APACHE",
      "tools/agents/install.ts",
      "tools/agents/codex_hook.ts",
      "apps/web/public/flatline.json",
    ]) {
      const destFile = join(payload, rel);
      mkdirSync(dirname(destFile), { recursive: true });
      copyFileSync(join(ROOT, rel), destFile);
    }
    for (const name of members(readFileSync(join(ROOT, "workspace.blood"), "utf8"))) {
      transferSources(join(ROOT, name), join(payload, name));
    }
    for (const name of SKILLS) {
      cpSync(join(ROOT, ".agents/skills", name), join(payload, ".agents/skills", name), {
        recursive: true,
      });
    }

    const record: Record<string, unknown> = {
      flatline: VERSION,
      blood: BLOOD,
      binary,
      kit,
      discovery,
    };
    const markBytes = Buffer.from(JSON.stringify(record, null, 2) + "\n", "utf8");
    writeFileSync(join(payload, MARK), markBytes);

    withTransaction((write) => {
      if (args.guideDir) {
        const path = guidePath(args.guideDir);
        record.guide = path;
        write(path, guidance(path));
      }
      for (const file of walkFiles(payload)) {
        write(safePath(kit, relative(payload, file)), readFileSync(file));
      }
      write(binary, readFileSync(exe), 0o755);
      for (const folder of discovery) {
        const skill = join(payload, ".agents/skills", basename(folder));
        for (const file of walkFiles(skill)) {
          write(safePath(folder, relative(skill, file)), readFileSync(file));
        }
        write(join(folder, MARK), readFileSync(join(payload, MARK)));
      }
      if (!args.noCodexHooks) {
        record.codex_hooks = configureHooks(args, kit, write);
      }
    });

    return record;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Find only direct list fields. Nested dependency caps, strings and comments
// must never be treated as the application's own capability ceiling.
function listField(text: string, field: string): { start: number; end: number } | null {
  let depth = 0;
  const re = /\/\/[^\n]*|"(?:\\.|[^"\\])*"|[{}]|\b(\w+)\s*:\s*\[/g;
  for (const token of text.matchAll(re)) {
    if (depth === 1 && token[1] === field) {
      return { start: token.index!, end: token.index! + token[0].length };
    }
    depth += (token[0] === "{" ? 1 : 0) - (token[0] === "}" ? 1 : 0);
  }
  return null;
}

function extend(text: string, field: string, items: string[]): string {
  if (items.length === 0) return text;
  const match = listField(text, field);
  if (match) {
    let depth = 1;
    const re = /\/\/[^\n]*|"(?:\\.|[^"\\])*"|\[|\]/g;
    for (const token of text.slice(match.end).matchAll(re)) {
      depth += (token[0] === "[" ? 1 : 0) - (token[0] === "]" ? 1 : 0);
      if (depth === 0) {
        const end = match.end + token.index!;
        return (
          text.slice(0, end) +
          "\n        " +
          items.join("\n        ") +
          "\n    " +
          text.slice(end)
        );
      }
    }
    throw new Error("Unclosed list " + field);
  }
  const end = text.lastIndexOf("}");
  require(end >= 0, "Expected Blood manifest");
  return (
    text.slice(0, end) +
    "\n    " +
    field +
    ": [\n        " +
    items.join("\n        ") +
    "\n    ]\n" +
    text.slice(end)
  );
}

function locked(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of text.matchAll(/LockedDep\s*\{\s*name: "([^"]+)"[^}]*?hash: "([^"]+)"/g)) {
    result[m[1]!] = m[2]!;
  }
  return result;
}

function seedLock(stage: string, existing: string): void {
  // A sandbox can read the package cache even when Blood cannot update
  // its mirror. Offer the tested receipts and let Blood verify and prune.
  const release = readFileSync(join(ROOT, "package.lock"), "utf8");
  if (!existsSync(existing)) {
    writeFileSync(join(stage, "package.lock"), release, "utf8");
    return;
  }
  let text = readFileSync(existing, "utf8");
  const entries = release.match(/    LockedDep \{\n[\s\S]*?\n    \}\n/g) ?? [];
  const present = locked(text);
  const missing = entries
    .filter((entry) => Object.keys(locked(entry)).every((k) => !(k in present)))
    .join("");
  const deps = listField(text, "deps");
  if (deps && missing) {
    text = text.slice(0, deps.end) + "\n" + missing + text.slice(deps.end);
  }
  writeFileSync(join(stage, "package.lock"), text, "utf8");
}

function verify(stage: string, app: string, namespace: string): void {
  run(stage, "blood", "--frozen", "check");
  const probe = join(stage, app, "flatline_setup_tests.blood");
  require(!existsSync(probe), "Reserved setup test path already exists");
  writeFileSync(
    probe,
    `namespace ${namespace}\n\ntest "installation verifies an accepted decision" {\n` +
      `    let step = flatline.state.accept_quiet<u64, u64>(1)\n` +
      `    assert step.is_accepted()\n}\n`,
    "utf8",
  );
  const data = JSON.parse(
    run(stage, "blood", "--frozen", "--json", "test", relative(stage, probe)),
  ) as {
    ok: boolean;
    executed: number;
    passed: number;
    refused: number;
    skipped: number;
  };
  require(
    data.ok && data.executed === 1 && data.passed === 1 && !data.refused && !data.skipped,
    "Installation smoke test did not execute",
  );
  unlinkSync(probe);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function initialise(args: InitArgs): Record<string, unknown> {
  const target = resolvePath(expandUser(args.project), true);
  require(isFile(join(target, "package.blood")), "Use --project with a Blood package directory");

  let root = target;
  {
    let cur = target;
    while (true) {
      if (isFile(join(cur, "workspace.blood"))) {
        root = cur;
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const app = relative(root, target) || ".";
  const work = safePath(root, "workspace.blood");
  let workspace = existsSync(work)
    ? readFileSync(work, "utf8")
    : 'Workspace {\n    members: [\n        "."\n    ]\n}\n';
  const original = members(workspace);
  require(original.includes(app), "Target must be an explicit member of this workspace");

  let manifest = readFileSync(safePath(root, join(app, "package.blood")), "utf8");
  const nameMatch = manifest.match(/\bname\s*:\s*"([\w.]+)"/);
  require(nameMatch && !nameMatch[1]!.startsWith("flatline."), "Choose an application package");
  for (const pinMatch of (workspace + manifest).matchAll(/\btoolchain\s*:\s*"([^"]+)"/g)) {
    const pin = pinMatch[1]!;
    require(pin === BLOOD, "Incompatible toolchain pin " + pin);
  }
  checkVersion(root);

  if (args.profile === "guide") {
    const path = guidePath(target);
    const data = guidance(path);
    const changed = !existsSync(path) || Buffer.compare(readFileSync(path), data) !== 0 ? 1 : 0;
    if (!args.dryRun && changed) {
      withTransaction((write) => {
        write(path, data);
      });
    }
    return {
      flatline: VERSION,
      blood: BLOOD,
      project: target,
      packages: [],
      guide: path,
      files_changed: args.dryRun ? 0 : changed,
      planned_files: changed,
      dry_run: args.dryRun,
      checked: false,
      smoke_tests: 0,
    };
  }

  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "blood/v1/pkgs");
  const bloodEnv: Record<string, string> = {};
  if (isAbsolute(cache) && isDir(cache) && !("BLOOD_PKG_CACHE" in process.env)) {
    process.env.BLOOD_PKG_CACHE = cache;
    try {
      accessSync(cache, constants.W_OK);
    } catch {
      bloodEnv.BLOOD_PKG_CACHE = cache;
    }
  }

  if (!/\btoolchain\s*:/.test(workspace)) {
    const end = workspace.lastIndexOf("}");
    workspace = workspace.slice(0, end) + `\n    toolchain: "${BLOOD}"\n}\n`;
  }

  const requested = new Set(args.profile.split(","));
  const validProfiles = Object.keys(FOLDERS);
  require(
    [...requested].every((p) => p in FOLDERS),
    "Unknown profile. Choose " + validProfiles.join(", "),
  );
  requested.add("state");
  if (requested.has("sqlite") || requested.has("runner") || requested.has("pg")) {
    requested.add("workflow");
  }

  const vendor = "vendor/flatline";
  const existingLock = safePath(root, "package.lock");
  const before = existsSync(existingLock) ? locked(readFileSync(existingLock, "utf8")) : {};
  const planned = new Map<string, { prior: Buffer | null; data: Buffer }>();

  const plan = (rel: string, data: Buffer): void => {
    const path = safePath(root, rel);
    const prior = existsSync(path) ? readFileSync(path) : null;
    if (prior === null || Buffer.compare(prior, data) !== 0) {
      planned.set(path, { prior, data });
    }
  };

  const stage = mkdtempSync(join(tmpdir(), "flatline-init-"));
  let packages: string[] = [];
  let missingCaps: string[] = [];

  try {
    for (const licence of ["LICENSE-MIT", "LICENSE-APACHE"]) {
      const data = readFileSync(join(ROOT, licence));
      const old = safePath(root, join(vendor, licence));
      require(
        !existsSync(old) || Buffer.compare(readFileSync(old), data) === 0,
        `Different licence at ${old}`,
      );
      plan(join(vendor, licence), data);
    }
    for (const member of original) {
      transferSources(safePath(root, member), join(stage, member));
    }
    seedLock(stage, existingLock);

    const deps: string[] = [];
    const extra: string[] = [];
    const caps = new Set<string>();
    packages = [];

    for (const [profile, source] of Object.entries(FOLDERS)) {
      if (!requested.has(profile)) continue;
      const rel = join(vendor, source);
      const out = join(stage, rel);
      transferSources(join(ROOT, "packages", source), out, false);
      for (const stagedPath of walkFiles(out)) {
        const relFile = relative(out, stagedPath);
        const stagedBytes = readFileSync(stagedPath);
        const old = safePath(root, join(rel, relFile));
        require(
          !existsSync(old) || Buffer.compare(readFileSync(old), stagedBytes) === 0,
          `Different vendored source at ${old}`,
        );
        plan(join(rel, relFile), stagedBytes);
      }
      if (!original.includes(rel)) {
        extra.push(JSON.stringify(rel));
      }
      const pkgText = readFileSync(join(out, "package.blood"), "utf8");
      const pkgMatch = pkgText.match(/name: "([^"]+)"/);
      require(pkgMatch, "Missing package name in " + rel);
      const pkgName = pkgMatch[1]!;
      packages.push(pkgName);
      const ceilingMatch = pkgText.match(/\bcaps: (\[[^\]]*\])/);
      require(ceilingMatch, "Missing caps in " + rel);
      const ceiling = ceilingMatch[1]!;
      for (const capMatch of ceiling.matchAll(/\.\w+/g)) {
        caps.add(capMatch[0]);
      }
      const relToTarget = relative(target, join(root, rel)) || ".";
      if (new RegExp(`\\bname\\s*:\\s*"${escapeRegExp(pkgName)}"`).test(manifest)) {
        require(
          manifest.includes(`path: "${relToTarget}"`),
          "Existing dependency has another source for " + pkgName,
        );
      } else {
        deps.push(
          `Dep { name: "${pkgName}", source: .Path { path: "${relToTarget}" }, caps: ${ceiling} }`,
        );
      }
    }

    workspace = extend(workspace, "members", extra);
    if (requested.has("pg") && !/via:\s*\["pg",\s*"tls\.io"\]/.test(workspace)) {
      workspace = extend(workspace, "grants", [
        'Grant { source: .Blood, via: ["pg", "tls.io"], caps: [.Fs, .Net] }',
      ]);
    }
    manifest = extend(manifest, "deps", deps);
    const current = listField(manifest, "caps");
    const existingCapsText = current ? manifest.slice(current.end).split("]", 1)[0]! : "";
    const existingCaps = new Set(
      [...existingCapsText.replace(/\/\/[^\n]*/g, "").matchAll(/\.\w+/g)].map((m) => m[0]),
    );
    const missingSet = new Set([...caps].filter((c) => !existingCaps.has(c)));
    if (missingSet.size > 0 && !current && /\bentry\s*:/.test(manifest)) {
      missingSet.add(".Stdio"); // Keep the greeting executable created by blood new usable.
    }
    missingCaps = [...missingSet].sort();
    manifest = extend(manifest, "caps", missingCaps);

    for (const [relPath, text] of [
      ["workspace.blood", workspace],
      [join(app, "package.blood"), manifest],
    ] as const) {
      writeFileSync(join(stage, relPath), text, "utf8");
      plan(relPath, Buffer.from(text, "utf8"));
    }

    run(stage, "blood", "pkg", "lock", "--offline");
    const lock = readFileSync(join(stage, "package.lock"), "utf8");
    const after = locked(lock);
    require(
      Object.entries(before).every(([k, v]) => after[k] === v),
      "Would replace existing locked dependencies",
    );
    const pins = locked(readFileSync(join(ROOT, "package.lock"), "utf8"));
    require(
      Object.entries(after).every(([k, v]) => !(k in pins) || pins[k] === v),
      "Dependency conflicts with the tested release",
    );
    plan("package.lock", Buffer.from(lock, "utf8"));

    verify(stage, app, nameMatch[1]!);

    for (const skill of SKILLS) {
      const base = join(".agents/skills", skill);
      const localSkill = safePath(root, base);
      if (existsSync(localSkill)) {
        require(isFile(join(root, base, "SKILL.md")), "Incomplete local skill " + skill);
        if (skill === "blood") {
          require(
            readFileSync(join(root, base, ".version"), "utf8").trim() === BLOOD,
            "Incompatible local Blood skill",
          );
        }
        continue;
      }
      for (const file of walkFiles(join(ROOT, base))) {
        plan(relative(ROOT, file), readFileSync(file));
      }
    }

    if (!args.dryRun && planned.size > 0) {
      withTransaction((write) => {
        for (const [path, { prior, data }] of planned.entries()) {
          const currentBytes = existsSync(path) ? readFileSync(path) : null;
          const same =
            prior === null
              ? currentBytes === null
              : currentBytes !== null && Buffer.compare(currentBytes, prior) === 0;
          require(same, `Concurrent edit at ${path}`);
          write(path, data);
        }
        run(root, "blood", "--frozen", "check");
      });
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  return {
    flatline: VERSION,
    blood: BLOOD,
    project: target,
    packages,
    added_caps: missingCaps,
    skills: [...SKILLS],
    dry_run: args.dryRun,
    files_changed: args.dryRun ? 0 : planned.size,
    planned_files: planned.size,
    manifests: [...planned.keys()]
      .filter((p) => {
        const name = basename(p);
        return name === "package.blood" || name === "workspace.blood" || name === "package.lock";
      })
      .map((p) => relative(root, p)),
    checked: true,
    smoke_tests: 1,
    blood_env: bloodEnv,
  };
}

interface CliArgs extends InstallArgs, InitArgs {
  action: "install" | "init" | "remove-hooks";
  json: boolean;
}

function parseCli(argv: string[]): CliArgs {
  let action: "install" | "init" | "remove-hooks" | null = null;
  let prefix = join(homedir(), ".local");
  let skillsDir = join(homedir(), ".agents/skills");
  let codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
  let noCodexHooks = false;
  let guideDir: string | undefined;
  let binary: string | undefined;
  let project = process.cwd();
  let profile = "state";
  let dryRun = false;
  let json = false;

  const takeValue = (flag: string, i: number, eqVal?: string): [string, number] => {
    if (eqVal !== undefined) return [eqVal, i];
    const next = argv[i + 1];
    if (next === undefined) throw new Error(`Missing value for ${flag}`);
    return [next, i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "-h" || raw === "--help") {
      console.log(
        "usage: install.ts [install|init|remove-hooks] [--prefix DIR] [--skills-dir DIR]\n" +
          "                  [--codex-home DIR] [--no-codex-hooks] [--guide-dir DIR]\n" +
          "                  [--binary PATH] [--project DIR] [--profile PROFILE]\n" +
          "                  [--dry-run] [--json]",
      );
      process.exit(0);
    }
    if (raw.startsWith("--")) {
      const eq = raw.indexOf("=");
      const flag = eq >= 0 ? raw.slice(0, eq) : raw;
      const eqVal = eq >= 0 ? raw.slice(eq + 1) : undefined;
      switch (flag) {
        case "--prefix":
          [prefix, i] = takeValue(flag, i, eqVal);
          break;
        case "--skills-dir":
          [skillsDir, i] = takeValue(flag, i, eqVal);
          break;
        case "--codex-home":
          [codexHome, i] = takeValue(flag, i, eqVal);
          break;
        case "--guide-dir":
          [guideDir, i] = takeValue(flag, i, eqVal);
          break;
        case "--binary":
          [binary, i] = takeValue(flag, i, eqVal);
          break;
        case "--project":
          [project, i] = takeValue(flag, i, eqVal);
          break;
        case "--profile":
          [profile, i] = takeValue(flag, i, eqVal);
          break;
        case "--no-codex-hooks":
          noCodexHooks = true;
          break;
        case "--dry-run":
          dryRun = true;
          break;
        case "--json":
          json = true;
          break;
        default:
          throw new Error(`Unknown option: ${flag}`);
      }
    } else if (raw === "install" || raw === "init" || raw === "remove-hooks") {
      if (action !== null) throw new Error(`Unexpected argument: ${raw}`);
      action = raw;
    } else {
      throw new Error(`Unexpected argument: ${raw}`);
    }
  }

  return {
    action: action ?? "install",
    prefix,
    skillsDir,
    codexHome,
    noCodexHooks,
    guideDir,
    binary,
    project,
    profile,
    dryRun,
    json,
  };
}

if (import.meta.main) {
  try {
    const args = parseCli(process.argv.slice(2));
    require(args.action === "init" || !args.dryRun, "Use init --dry-run for project preview");
    let info: Record<string, unknown>;
    if (args.action === "remove-hooks") {
      info = withTransaction((write) => {
        const kit = safePath(resolvePath(expandUser(args.prefix)), "share/flatline");
        return { codex_hooks: configureHooks(args, kit, write, true) };
      });
    } else if (args.action === "init") {
      info = initialise(args);
    } else {
      info = install(args);
    }
    console.log(JSON.stringify({ ok: true, ...info }, null, args.json ? undefined : 2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ ok: false, error: message }));
    process.exit(1);
  }
}
