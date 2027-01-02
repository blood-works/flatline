#!/usr/bin/env bun
/** Enforce Flatline inter-package capability, FFI, and transport dependency boundaries. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

export interface ParsedDep {
  name: string;
  allowFfi: boolean;
}

export interface ParsedPackageManifest {
  folder: string;
  name: string;
  caps: string[];
  deps: ParsedDep[];
  testDeps: ParsedDep[];
  hasFfiBlock: boolean;
}

const PURE_CORE_PACKAGES = new Set(["flatline.state", "flatline.patterns"]);

const PURE_FORBIDDEN_DEPS = new Set([
  "flatline.workflow",
  "flatline.runner",
  "flatline.store.conformance",
  "flatline.store.sqlite",
  "flatline.store.pg",
  "flatline.admin",
  "flatline.telemetry",
  "bsqlite",
  "pg",
  "sql",
  "sql.pg",
  "http",
  "crypto",
  "crypto.awslc",
  "tls",
  "tls.awslc",
  "tui",
  "terminal",
]);

const TRANSPORT_AND_CRYPTO_FREE_PACKAGES = new Set([
  "flatline.state",
  "flatline.patterns",
  "flatline.workflow",
  "flatline.store.conformance",
  "flatline.store.sqlite",
  "flatline.runner",
  "flatline.telemetry",
  "flatline.bench",
  "flatline.sim.core",
  "flatline.sim.wasm",
  "flatline.dev",
]);

const TRANSPORT_CRYPTO_TUI_DEPS = new Set([
  "crypto",
  "crypto.awslc",
  "tls",
  "tls.awslc",
  "http",
  "tui",
  "terminal",
]);

const FFI_AND_UI_DEPS = new Set(["crypto.awslc", "tls.awslc", "tui", "terminal"]);

function toPosix(p: string): string {
  return p.split("\\").join("/");
}

function stripLineComments(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      continue;
    }
    out += ch;
  }
  return out;
}

function extractBracketBlock(text: string, fieldName: string): string | null {
  const re = new RegExp(`^\\s*${fieldName}\\s*:\\s*\\[`, "m");
  const match = re.exec(text);
  if (!match) return null;
  let i = match.index + match[0].length;
  let depth = 1;
  let inString = false;
  let escaped = false;
  const start = i;
  while (i < text.length && depth > 0) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) return text.slice(start, i);
    }
    i++;
  }
  return null;
}

function parseDepsBlock(block: string | null): ParsedDep[] {
  if (!block) return [];
  const deps: ParsedDep[] = [];
  let i = 0;
  while (i < block.length) {
    const idx = block.indexOf("Dep", i);
    if (idx < 0) break;
    const braceStart = block.indexOf("{", idx + 3);
    if (braceStart < 0) break;
    let depth = 1;
    let j = braceStart + 1;
    let inString = false;
    let escaped = false;
    while (j < block.length && depth > 0) {
      const ch = block[j]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
      }
      j++;
    }
    const body = block.slice(braceStart + 1, j - 1);
    const nameMatch = /\bname\s*:\s*"([^"]+)"/.exec(body);
    if (nameMatch) {
      const allowFfi = /\ballow_ffi\s*:\s*true\b/.test(body);
      deps.push({ name: nameMatch[1]!, allowFfi });
    }
    i = j;
  }
  return deps;
}

export function parsePackageManifest(folder: string, rawText: string): ParsedPackageManifest {
  const clean = stripLineComments(rawText);
  const nameMatch = /^\s*name\s*:\s*"([^"]+)"/m.exec(clean);
  const capsBlock = extractBracketBlock(clean, "caps");
  const caps = capsBlock
    ? [...capsBlock.matchAll(/\.([A-Za-z][A-Za-z0-9_]*)/g)].map((m) => m[1]!)
    : [];
  const deps = parseDepsBlock(extractBracketBlock(clean, "deps"));
  const testDeps = parseDepsBlock(extractBracketBlock(clean, "test_deps"));
  const hasFfiBlock = /^\s*ffi\s*:\s*Ffi\b/m.test(clean);
  return {
    folder: toPosix(folder),
    name: nameMatch ? nameMatch[1]! : "",
    caps,
    deps,
    testDeps,
    hasFfiBlock,
  };
}

function collectTransitiveDeps(
  pkgName: string,
  byName: Map<string, ParsedPackageManifest>,
): Set<string> {
  const visited = new Set<string>();
  const stack: string[] = [pkgName];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const manifest = byName.get(cur);
    if (!manifest) continue;
    for (const dep of manifest.deps) {
      if (!visited.has(dep.name)) {
        visited.add(dep.name);
        if (byName.has(dep.name)) stack.push(dep.name);
      }
    }
  }
  return visited;
}

export function checkPackageBoundaries(manifests: ParsedPackageManifest[]): string[] {
  const errors: string[] = [];
  const byName = new Map<string, ParsedPackageManifest>();
  for (const m of manifests) {
    if (m.name) byName.set(m.name, m);
  }

  for (const m of manifests) {
    const transitive = collectTransitiveDeps(m.name, byName);

    // 1. Pure core packages must stay caps: [] and free of runtime/storage/transport deps.
    if (PURE_CORE_PACKAGES.has(m.name)) {
      if (m.caps.length > 0) {
        errors.push(
          `boundary[${m.name}]: pure package must declare caps: [], found [${m.caps.map((c) => `.${c}`).join(", ")}]`,
        );
      }
      if (m.hasFfiBlock) {
        errors.push(`boundary[${m.name}]: pure package must not declare an ffi block`);
      }
      for (const dep of transitive) {
        if (PURE_FORBIDDEN_DEPS.has(dep)) {
          errors.push(`boundary[${m.name}]: pure package must not depend on ${dep}`);
        }
      }
    }

    // 2. 11 transport/crypto/TUI-free packages must not link crypto, TLS, HTTP, or TUI.
    if (TRANSPORT_AND_CRYPTO_FREE_PACKAGES.has(m.name)) {
      for (const dep of transitive) {
        if (TRANSPORT_CRYPTO_TUI_DEPS.has(dep)) {
          errors.push(
            `boundary[${m.name}]: transport/crypto-free package must not depend (directly or transitively) on ${dep}`,
          );
        }
      }
      for (const dep of m.deps) {
        if (dep.allowFfi) {
          errors.push(
            `boundary[${m.name}]: transport/crypto-free package must not set allow_ffi: true on ${dep.name}`,
          );
        }
      }
    }

    // 3. flatline.store.pg stays FFI-free and threads crypto.Crypto / tls.Tls via needs.
    if (m.name === "flatline.store.pg") {
      if (m.hasFfiBlock) {
        errors.push("boundary[flatline.store.pg]: PostgreSQL store library must remain FFI-free");
      }
      for (const dep of m.deps) {
        if (dep.allowFfi) {
          errors.push(
            `boundary[flatline.store.pg]: PostgreSQL store must not set allow_ffi: true on ${dep.name}`,
          );
        }
        if (FFI_AND_UI_DEPS.has(dep.name) || dep.name === "http") {
          errors.push(
            `boundary[flatline.store.pg]: PostgreSQL store must not depend on ${dep.name}`,
          );
        }
      }
    }

    // 4. flatline.admin uses pkg/http only (no crypto, TLS, TUI, or FFI).
    if (m.name === "flatline.admin") {
      if (m.hasFfiBlock) {
        errors.push("boundary[flatline.admin]: admin library must remain FFI-free");
      }
      for (const dep of transitive) {
        if (dep !== "http" && TRANSPORT_CRYPTO_TUI_DEPS.has(dep)) {
          errors.push(
            `boundary[flatline.admin]: admin library may only depend on http, not ${dep}`,
          );
        }
      }
      for (const dep of m.deps) {
        if (dep.allowFfi) {
          errors.push(`boundary[flatline.admin]: must not set allow_ffi: true on ${dep.name}`);
        }
      }
    }

    // 5. No library under packages/ may link AWS-LC FFI or TUI/terminal directly.
    if (m.folder.startsWith("packages/")) {
      for (const dep of m.deps) {
        if (FFI_AND_UI_DEPS.has(dep.name) || dep.allowFfi) {
          errors.push(
            `boundary[${m.name}]: library ${m.folder} must not link FFI/UI dependency ${dep.name}; wire at app main() only`,
          );
        }
      }
    }
  }

  return errors;
}

export function loadWorkspacePackageManifests(root: string): ParsedPackageManifest[] {
  const skipDirs = new Set(["node_modules", ".vessel", "vendor"]);
  const out: ParsedPackageManifest[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile() && basename(full) === "package.blood") {
        const folder = toPosix(relative(root, dirname(full)));
        out.push(parsePackageManifest(folder, readFileSync(full, "utf8")));
      }
    }
  };
  walk(join(root, "packages"));
  walk(join(root, "apps"));
  return out.sort((a, b) => a.folder.localeCompare(b.folder));
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const manifests = loadWorkspacePackageManifests(root);
  const errors = checkPackageBoundaries(manifests);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log(`Verified capability and dependency boundaries across ${manifests.length} Blood packages`);
}
