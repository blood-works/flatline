#!/usr/bin/env bun
/** Check Flatline's repository layout without fetching packages or running builds. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  checkArchitectureBudgets,
  discoverAgentsFiles,
  loadArchitectureBudget,
} from "./architecture-budget.ts";
import { checkPackageBoundaries, parsePackageManifest } from "./package-boundaries.ts";

const ROOT = resolve(import.meta.dir, "..");
const errors: string[] = [];

function requireCondition(condition: unknown, message: string): void {
  if (!condition) errors.push(message);
}

function readText(relOrAbs: string): string {
  const full = relOrAbs.startsWith("/") ? relOrAbs : join(ROOT, relOrAbs);
  return readFileSync(full, "utf8");
}

function toPosix(p: string): string {
  return p.split("\\").join("/");
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

function walkFiles(dir: string, skipDirs = new Set<string>()): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      out.push(...walkFiles(join(dir, entry.name), skipDirs));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function listMatchingFiles(dir: string, predicate: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && predicate(e.name))
    .map((e) => join(dir, e.name))
    .sort();
}

const workspace = readText("workspace.blood");
const membersMatch = /members:\s*(\[[\s\S]*?\])/.exec(workspace);
if (!membersMatch) throw new Error("Missing members array in workspace.blood");
const members: string[] = JSON.parse(membersMatch[1]);
const toolchainMatch = /toolchain:\s*"([^"]+)"/.exec(workspace);
if (!toolchainMatch) throw new Error("Missing toolchain in workspace.blood");
const toolchain = toolchainMatch[1];

requireCondition(
  toolchain === readText(".agents/skills/blood/.version").trim(),
  "Blood skill and toolchain differ",
);
requireCondition(new Set(members).size === members.length, "Duplicate workspace member");

const ci = readText(".github/workflows/ci.yml");
const pins: Record<string, string> = {};
for (const m of ci.matchAll(/^  (BLOOD_(?:VERSION|LINUX_\w+_SHA256)): "([^"]+)"/gm)) {
  pins[m[1]] = m[2];
}
requireCondition(pins.BLOOD_VERSION === toolchain, "CI and workspace Blood versions differ");
for (const arch of ["X86_64", "ARM64"] as const) {
  requireCondition(
    /^[a-f0-9]{64}$/.test(pins[`BLOOD_LINUX_${arch}_SHA256`] ?? ""),
    `Missing Linux ${arch} Blood checksum in CI`,
  );
}

for (const dockerfile of listMatchingFiles(ROOT, (n) => n.startsWith("Dockerfile"))) {
  const build = readText(dockerfile);
  const name = basename(dockerfile);
  const args: Record<string, string> = {};
  for (const m of build.matchAll(/^ARG (BLOOD_\w+)=(\S+)$/gm)) {
    args[m[1]] = m[2];
  }
  for (const [key, value] of Object.entries(pins)) {
    requireCondition(args[key] === value, `${name} and CI differ on ${key}`);
  }
  const lines = new Set(build.split(/\r?\n/));
  for (const member of members) {
    const parent = member.split("/")[0];
    requireCondition(
      lines.has(`COPY ${parent}/ ${parent}/`) || lines.has(`COPY ${member}/ ${member}/`),
      `${name} does not copy ${member}`,
    );
  }
}

const portal = JSON.parse(readText("apps/web/package.json"));
requireCondition(portal.private === true, "Expected a private web application in apps/web");
requireCondition(
  existsSync(join(ROOT, "apps/web/bun.lock")),
  "Expected apps/web/bun.lock",
);
requireCondition(
  !existsSync(join(ROOT, "apps/web/package-lock.json")),
  "Node package-lock.json not permitted in apps/web; use bun.lock",
);
const lockfile = Bun.JSONC.parse(readText("apps/web/bun.lock")) as {
  workspaces?: Record<string, Record<string, unknown>>;
};
const locked = lockfile.workspaces?.[""] ?? {};
for (const key of ["name", "dependencies", "devDependencies"] as const) {
  requireCondition(deepEqual(portal[key], locked[key]), `Portal bun.lock differs on ${key}`);
}

// Do not descend into installed dependencies or generated builds.
const skipDirs = new Set(["node_modules", ".vessel", "vendor"]);
const manifests = new Map<string, string>();
for (const area of ["apps", "packages"] as const) {
  for (const file of walkFiles(join(ROOT, area), skipDirs)) {
    if (basename(file) === "package.blood") {
      const folder = toPosix(relative(ROOT, dirname(file)));
      manifests.set(folder, readText(file));
    }
  }
}
requireCondition(manifests.size > 0, "Empty Blood workspace");

const memberSet = new Set(members);
const symDiff = [
  ...members.filter((m) => !manifests.has(m)),
  ...[...manifests.keys()].filter((k) => !memberSet.has(k)),
].sort();
for (const folder of symDiff) {
  errors.push(`${folder} must be under apps/ or packages/ and listed in workspace.blood`);
}

function field(manifest: string, key: string): string | null {
  const m = new RegExp(`^\\s*${key}:\\s*"([^"]+)"`, "m").exec(manifest);
  return m ? m[1] : null;
}

const names = new Map<string, string>();
for (const [folder, manifest] of manifests) {
  const name = field(manifest, "name");
  requireCondition(Boolean(name), `Missing package name in ${folder}`);
  if (name) {
    requireCondition(!names.has(name), `Duplicate package ${name}`);
    names.set(name, folder);
  }
  requireCondition(
    Boolean(field(manifest, "entry")) === folder.startsWith("apps/"),
    `${folder} must have an entry only if it is an application`,
  );
  requireCondition(field(manifest, "version") === portal.version, `${folder} and portal versions differ`);
}

for (const [folder, manifest] of manifests) {
  for (const m of manifest.matchAll(
    /Dep\s*\{\s*name:\s*"([^"]+)",\s*source:\s*\.Path\s*\{\s*path:\s*"([^"]+)"/g,
  )) {
    const dep = m[1];
    const relPath = m[2];
    const target = names.get(dep);
    requireCondition(
      Boolean(target) && resolve(ROOT, folder, relPath) === resolve(ROOT, target!),
      `${folder} cannot resolve ${dep} via ${relPath}`,
    );
    requireCondition(
      !(folder.startsWith("packages/") && target && target.startsWith("apps/")),
      `Library ${folder} depends on application ${dep}`,
    );
  }
}

// Enforce zero Python files anywhere in the repository.
const repoSkipDirs = new Set([".git", "node_modules", ".vessel", "vendor", ".swarm", ".swarm-worktrees"]);
for (const file of walkFiles(ROOT, repoSkipDirs).sort()) {
  if (file.endsWith(".py")) {
    errors.push(`Python file not permitted in repository: ${toPosix(relative(ROOT, file))}`);
  }
}

// Enforce that docs/ contains pure Markdown documentation only (zero scripts, patches, evidence, or caches).
for (const file of walkFiles(join(ROOT, "docs")).sort()) {
  if (!file.endsWith(".md")) {
    errors.push(`Non-Markdown file in docs/: ${toPosix(relative(ROOT, file))}`);
  }
}

// Check all active root, docs/**, app, and skill Markdown guides for broken links and missing Blood sources.
const budget = loadArchitectureBudget(ROOT);
const guides: string[] = [
  ...listMatchingFiles(ROOT, (n) => n.endsWith(".md")),
  ...walkFiles(join(ROOT, "docs")).filter((f) => f.endsWith(".md")).sort(),
  join(ROOT, ".agents/README.md"),
];
for (const rel of discoverAgentsFiles(ROOT, budget.skipDirs)) {
  if (rel !== "AGENTS.md") guides.push(join(ROOT, rel));
}
for (const dir of readdirSync(join(ROOT, "apps"), { withFileTypes: true })) {
  if (dir.isDirectory()) {
    const readme = join(ROOT, "apps", dir.name, "README.md");
    if (existsSync(readme)) guides.push(readme);
  }
}
const skillsDir = join(ROOT, ".agents/skills");
if (existsSync(skillsDir)) {
  for (const dir of readdirSync(skillsDir, { withFileTypes: true })) {
    if (dir.isDirectory()) {
      const skill = join(skillsDir, dir.name, "SKILL.md");
      if (existsSync(skill)) guides.push(skill);
    }
  }
}

for (const guide of guides) {
  const content = readText(guide);
  const relGuide = toPosix(relative(ROOT, guide));
  if (basename(guide) !== "CHANGELOG.md" && !relGuide.startsWith("docs/superpowers/")) {
    const sources = new Set<string>();
    for (const m of content.matchAll(/\b(?:apps|packages)\/[\w./-]+\.blood\b/g)) {
      sources.add(m[0]);
    }
    for (const source of sources) {
      const full = join(ROOT, source);
      const isFile = existsSync(full) && statSync(full).isFile();
      requireCondition(isFile, `${relGuide} references missing ${source}`);
    }
  }
  for (const m of content.matchAll(/\]\(([^)\s]+)\)/g)) {
    const label = m[1];
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(label)) continue;
    const rawPath = label.split("#", 1)[0].split("?", 1)[0];
    if (!rawPath || rawPath.startsWith("/")) continue;
    const target = resolve(dirname(guide), decodeURIComponent(rawPath));
    requireCondition(existsSync(target), `${relGuide} links to missing ${label}`);
  }
}

const parsedManifests = [...manifests.entries()].map(([folder, text]) =>
  parsePackageManifest(folder, text),
);
errors.push(...checkPackageBoundaries(parsedManifests));

errors.push(...checkArchitectureBudgets(ROOT, budget));

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(
  `Checked ${names.size} Blood members, portal, path dependencies, pure-Markdown docs/ and ${guides.length} guides`,
);
