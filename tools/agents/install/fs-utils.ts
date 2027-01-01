import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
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
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import { BLOOD, GUIDE, ROOT, VERSION, type WriteFn } from "./constants.ts";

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

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function isRelativeTo(path: string, root: string): boolean {
  if (root === sep) return path.startsWith(sep);
  return path === root || path.startsWith(root + sep);
}

export function walkFiles(dir: string): string[] {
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

export function checkVersion(folder: string): void {
  require(
    run(folder, "blood", "--version").startsWith("blood " + BLOOD + " "),
    `Flatline ${VERSION} requires Blood ${BLOOD}`,
  );
  require(
    readFileSync(join(ROOT, ".agents/skills/blood/.version"), "utf8").trim() === BLOOD,
    "Incompatible Blood skill",
  );
}

export function transferSources(src: string, dest: string, tests = true): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const name = entry.name;
    const file = join(src, name);
    if (entry.isDirectory()) {
      if ((!tests && name === "tests") || name === ".git" || name === ".blood" || name === "build") {
        continue;
      }
      transferSources(file, join(dest, name), tests);
      continue;
    }
    const ext = extname(name);
    if ((ext !== ".blood" && ext !== ".c" && ext !== ".h") || !entry.isFile()) continue;
    if (!tests && (name.endsWith("_tests.blood") || name.endsWith("_spec.blood") || name === "tests.blood")) {
      continue;
    }
    if (!tests && name === "package.blood") {
      const text = readFileSync(file, "utf8").replace(
        /^    test_(?:deps|caps): \[[\s\S]*?\]\s*?\n(?=    deps:|\})/gm,
        "",
      );
      writeFileSync(join(dest, name), text, "utf8");
    } else {
      copyFileSync(file, join(dest, name));
    }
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
    const temp = join(dirname(path), `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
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

export function guidePath(folder: string): string {
  const root = resolvePath(expandUser(folder), true);
  require(isDir(root) && root !== homedir() && root !== "/", "Choose a specific projects directory");
  return safePath(root, "AGENTS.md");
}

export function guidance(path: string): Buffer {
  const text = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
  return text.includes(Buffer.from("<!-- flatline:discovery -->", "utf8"))
    ? text
    : Buffer.concat([text, GUIDE]);
}
