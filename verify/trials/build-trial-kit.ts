#!/usr/bin/env bun
/** Build an unsigned, offline trial archive. Never tag, publish or contact a service. */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

import { BLOOD, FOLDERS, run as installRun, VERSION } from "../../tools/agents/install.ts";
import { writeStoredZip } from "./trial-capture.ts";
import { canonical } from "./trial-history.ts";

export const ROOT = resolve(import.meta.dir, "../..");
export const KIT = "verify/trial-kit";
export const FILES = [
  "README.md",
  "provider.ts",
  "review.ts",
  "provider.test.ts",
  "review.test.ts",
  "trial-record.md",
] as const;

export function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function locked(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of text.matchAll(/LockedDep\s*\{\s*name: "([^"]+)"[^}]*?hash: "([^"]+)"/g)) {
    result[m[1]!] = m[2]!;
  }
  return result;
}

function checkVersion(folder: string): void {
  if (!installRun(folder, "blood", "--version").startsWith(`blood ${BLOOD} `)) {
    throw new Error(`Flatline ${VERSION} requires Blood ${BLOOD}`);
  }
  if (readFileSync(join(ROOT, ".agents/skills/blood/.version"), "utf8").trim() !== BLOOD) {
    throw new Error("Incompatible Blood skill");
  }
}

function walkSorted(dir: string): string[] {
  const entries: string[] = [];
  const visit = (cur: string) => {
    for (const entry of readdirSync(cur).sort()) {
      const full = join(cur, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`linked file in kit: ${full}`);
      }
      if (st.isDirectory()) {
        visit(full);
      } else if (st.isFile()) {
        entries.push(full);
      }
    }
  };
  visit(dir);
  return entries;
}

function toPosix(relPath: string): string {
  return relPath.split(sep).join("/");
}

function stringifySortedPretty(value: unknown, indent = 2, level = 0): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  const pad = " ".repeat(indent * level);
  const childPad = " ".repeat(indent * (level + 1));
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((v) => `${childPad}${stringifySortedPretty(v, indent, level + 1)}`).join(",\n")}\n${pad}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length === 0) return "{}";
  return `{\n${keys.map((k) => `${childPad}${JSON.stringify(k)}: ${stringifySortedPretty(obj[k], indent, level + 1)}`).join(",\n")}\n${pad}}`;
}

export function prepare(folder: string): Record<string, any> {
  const version = VERSION;
  const blood = BLOOD;
  writeFileSync(join(folder, "version"), `${version}\n`, "utf8");
  // Use the same packaged sources, skills, licences and offline init path as the CLI.
  const pkgProc = Bun.spawnSync(
    [process.execPath, join(ROOT, "apps/dev-cli/scripts/package.ts"), folder],
    { stdout: "pipe", stderr: "pipe", timeout: 120_000 },
  );
  if (pkgProc.exitCode !== 0) {
    throw new Error(
      `package.ts failed: ${new TextDecoder().decode(pkgProc.stderr ?? new Uint8Array())}`,
    );
  }

  const kit = join(folder, "kit");
  const packages = walkSorted(join(kit, "packages"))
    .filter((p) => p.endsWith(`${sep}package.blood`))
    .map((p) => toPosix(relative(kit, dirname(p))))
    .sort();
  const expectedPackages = Object.values(FOLDERS)
    .map((p) => `packages/${p}`)
    .sort();
  if (canonical(packages) !== canonical(expectedPackages)) {
    throw new Error("incomplete developer package");
  }
  for (const pkg of packages) {
    if (!readFileSync(join(kit, pkg, "package.blood"), "utf8").includes(`version: "${version}"`)) {
      throw new Error(`version mismatch in ${pkg}`);
    }
  }

  let workspace = readFileSync(join(ROOT, "workspace.blood"), "utf8");
  if (!workspace.includes(`toolchain: "${blood}"`)) {
    throw new Error("workspace and installer use different Blood versions");
  }
  let replacements = 0;
  workspace = workspace.replace(/members:\s*\[[^\]]+\]/g, () => {
    replacements += 1;
    return `members: ${JSON.stringify(packages)}`;
  });
  if (replacements !== 1) {
    throw new Error("unexpected workspace member list");
  }
  writeFileSync(join(kit, "workspace.blood"), workspace, "utf8");

  // Restore test-only dependencies for the handbook. Init strips them in consumers.
  copyFileSync(join(ROOT, "packages/workflow/package.blood"), join(kit, "packages/workflow/package.blood"));
  mkdirSync(join(kit, "packages/workflow/tests"), { recursive: true });
  copyFileSync(
    join(ROOT, "packages/workflow/tests/handbook_tests.blood"),
    join(kit, "packages/workflow/tests/handbook_tests.blood"),
  );
  checkVersion(kit);
  installRun(kit, "blood", "pkg", "lock", "--offline");

  const original = locked(readFileSync(join(ROOT, "package.lock"), "utf8"));
  const reduced = locked(readFileSync(join(kit, "package.lock"), "utf8"));
  const reducedEntries = Object.entries(reduced);
  if (
    reducedEntries.length === 0 ||
    !reducedEntries.every(([k, v]) => original[k] === v)
  ) {
    throw new Error("trial dependency differs from the source lock");
  }

  const extraRelPaths = [
    ...FILES.map((f) => `${KIT}/${f}`),
    "verify/trials/trial-history.ts",
    "verify/trials/trial-history.test.ts",
    "verify/trials/trial-capture.ts",
    "docs/handbook.md",
    "docs/p0-operators.md",
    "docs/p0-versions.md",
  ];
  for (const rel of extraRelPaths) {
    const dest = join(kit, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(ROOT, rel), dest);
  }
  writeFileSync(
    join(kit, "README.md"),
    "# Flatline recovery trial\n\n" +
      `Start with the [offline instructions](${KIT}/README.md). ` +
      "This development kit is unsigned and untagged. Use disposable synthetic data only.\n",
    "utf8",
  );
  return {
    flatline: version,
    blood,
    source_lock_sha256: sha(join(ROOT, "package.lock")),
    consumer_profiles: packages,
    tag: null,
  };
}

export function build(destPath: string): Record<string, any> {
  const dest = resolve(destPath);
  const temp = mkdtempSync(join(tmpdir(), "flatline-trial-kit-build-"));
  try {
    const meta = prepare(temp);
    const root = join(temp, "kit");
    const files: Record<string, string> = {};
    const sortedRelNames: string[] = [];
    for (const fullPath of walkSorted(root)) {
      const rel = toPosix(relative(root, fullPath));
      files[rel] = sha(fullPath);
      sortedRelNames.push(rel);
    }
    meta.files = files;
    const manifestPath = join(root, "manifest.json");
    writeFileSync(manifestPath, `${stringifySortedPretty(meta, 2)}\n`, "utf8");

    const zipEntries = [...sortedRelNames, "manifest.json"].map((name) => ({
      name,
      data: readFileSync(join(root, name)),
    }));
    writeStoredZip(dest, zipEntries, { exclusive: true });

    return {
      sha256: sha(dest),
      manifest_sha256: sha(manifestPath),
      files: sortedRelNames.length,
      source_lock_sha256: meta.source_lock_sha256,
      kit_lock_sha256: files["package.lock"],
      flatline: meta.flatline,
      blood: meta.blood,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun build-trial-kit.ts <output-zip>");
    process.exit(0);
  }
  if (argv.length !== 1) {
    console.error("error: expected 1 argument: <output-zip>");
    process.exit(2);
  }
  try {
    console.log(canonical(build(argv[0]!)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
