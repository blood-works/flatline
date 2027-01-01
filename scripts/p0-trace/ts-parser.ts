import { posix } from "node:path";

import {
  CALL_KEYWORDS,
  findBodyOpenBrace,
  findBraceBlock,
  findParenCallEnd,
  skipTsString,
  stripTsCommentsPreserveStrings,
} from "./ts-lexer.ts";

export interface ModuleDirectives {
  namedImports: Map<string, { file: string; imported: string }>;
  namespaceImports: Map<string, string>;
  namedReExports: Map<string, { file: string; imported: string }>;
  localReExports: Map<string, string>;
  starReExports: string[];
  namespaceReExports: Map<string, string>;
}

export interface ParsedModule {
  functions: Map<string, { full: string; inner: string }>;
  classes: Set<string>;
  directives: ModuleDirectives;
}

export function resolveCampaignImport(
  fromFile: string,
  specifier: string,
  campaignDir: string,
): string | null {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  const target = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  if (!target.endsWith(".ts") || posix.isAbsolute(target)) return null;
  if (target === ".." || target.startsWith("../")) return null;
  if (campaignDir !== "." && !target.startsWith(`${campaignDir}/`)) return null;
  return target;
}

function parseSpecifierList(rawList: string): Array<{ imported: string; local: string }> {
  const out: Array<{ imported: string; local: string }> = [];
  for (const part of rawList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || /^type\s+/.test(trimmed)) continue;
    const aliased = /^([A-Za-z_$]\w*)\s+as\s+([A-Za-z_$]\w*)$/.exec(trimmed);
    if (aliased) {
      out.push({ imported: aliased[1], local: aliased[2] });
      continue;
    }
    const plain = /^([A-Za-z_$]\w*)$/.exec(trimmed);
    if (plain) out.push({ imported: plain[1], local: plain[1] });
  }
  return out;
}

export function extractModuleDirectives(
  text: string,
  fromFile: string,
  campaignDir: string,
): ModuleDirectives {
  const directives: ModuleDirectives = {
    namedImports: new Map(),
    namespaceImports: new Map(),
    namedReExports: new Map(),
    localReExports: new Map(),
    starReExports: [],
    namespaceReExports: new Map(),
  };
  const code = stripTsCommentsPreserveStrings(text);
  let depth = 0;
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      i = skipTsString(code, i);
      continue;
    }
    if (depth === 0 && (i === 0 || !/[\w.$]/.test(code[i - 1]))) {
      const rest = code.slice(i);
      const typeOnly = /^(?:import|export)\s+type\b/.exec(rest);
      if (typeOnly) {
        const semi = rest.search(/[;\n]/);
        i += semi >= 0 ? semi + 1 : typeOnly[0].length;
        continue;
      }
      const impNamed = /^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/.exec(rest);
      if (impNamed) {
        const target = resolveCampaignImport(fromFile, impNamed[2], campaignDir);
        if (target) {
          for (const spec of parseSpecifierList(impNamed[1])) {
            directives.namedImports.set(spec.local, { file: target, imported: spec.imported });
          }
        }
        i += impNamed[0].length;
        continue;
      }
      const impNs = /^import\s*\*\s*as\s+([A-Za-z_$]\w*)\s+from\s*["']([^"']+)["']/.exec(rest);
      if (impNs) {
        const target = resolveCampaignImport(fromFile, impNs[2], campaignDir);
        if (target) directives.namespaceImports.set(impNs[1], target);
        i += impNs[0].length;
        continue;
      }
      const impDefNamed =
        /^import\s+([A-Za-z_$]\w*)\s*,\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/.exec(rest);
      if (impDefNamed) {
        const target = resolveCampaignImport(fromFile, impDefNamed[3], campaignDir);
        if (target) {
          directives.namedImports.set(impDefNamed[1], { file: target, imported: "default" });
          for (const spec of parseSpecifierList(impDefNamed[2])) {
            directives.namedImports.set(spec.local, { file: target, imported: spec.imported });
          }
        }
        i += impDefNamed[0].length;
        continue;
      }
      const impDef = /^import\s+([A-Za-z_$]\w*)\s+from\s*["']([^"']+)["']/.exec(rest);
      if (impDef) {
        const target = resolveCampaignImport(fromFile, impDef[2], campaignDir);
        if (target) directives.namedImports.set(impDef[1], { file: target, imported: "default" });
        i += impDef[0].length;
        continue;
      }
      const expFrom = /^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/.exec(rest);
      if (expFrom) {
        const target = resolveCampaignImport(fromFile, expFrom[2], campaignDir);
        if (target) {
          for (const spec of parseSpecifierList(expFrom[1])) {
            directives.namedReExports.set(spec.local, { file: target, imported: spec.imported });
          }
        }
        i += expFrom[0].length;
        continue;
      }
      const expLocal = /^export\s*\{([^}]*)\}\s*(?:;|\r?\n|$)/.exec(rest);
      if (expLocal) {
        for (const spec of parseSpecifierList(expLocal[1])) {
          directives.localReExports.set(spec.local, spec.imported);
        }
        i += expLocal[0].length;
        continue;
      }
      const expNs = /^export\s*\*\s*as\s+([A-Za-z_$]\w*)\s+from\s*["']([^"']+)["']/.exec(rest);
      if (expNs) {
        const target = resolveCampaignImport(fromFile, expNs[2], campaignDir);
        if (target) directives.namespaceReExports.set(expNs[1], target);
        i += expNs[0].length;
        continue;
      }
      const expStar = /^export\s*\*\s*from\s*["']([^"']+)["']/.exec(rest);
      if (expStar) {
        const target = resolveCampaignImport(fromFile, expStar[1], campaignDir);
        if (target) directives.starReExports.push(target);
        i += expStar[0].length;
        continue;
      }
    }
    if (c === "{") depth++;
    else if (c === "}" && depth > 0) depth--;
    i++;
  }
  return directives;
}

export function extractTsModule(
  text: string,
  fromFile: string,
  campaignDir: string,
): ParsedModule {
  const functions = new Map<string, { full: string; inner: string }>();
  const classes = new Set<string>();
  const fnRe =
    /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$]\w*)\s*(?:<[^>{]*>)?\s*\(/gm;
  for (const m of text.matchAll(fnRe)) {
    const start = m.index!;
    const afterParams = findParenCallEnd(text, start + m[0].length - 1);
    const openBrace = findBodyOpenBrace(text, afterParams);
    if (openBrace < 0) continue;
    const end = findBraceBlock(text, openBrace);
    const entry = { full: text.slice(start, end), inner: text.slice(openBrace + 1, end - 1) };
    functions.set(m[1], entry);
    if (/^export\s+default\b/.test(m[0])) functions.set("default", entry);
  }
  const arrowRe =
    /^(?:export\s+)?const\s+([A-Za-z_$]\w*)\s*=\s*(?:async\s+)?(?:<[^>{]*>\s*)?\(/gm;
  for (const m of text.matchAll(arrowRe)) {
    const start = m.index!;
    const afterParams = findParenCallEnd(text, start + m[0].length - 1);
    const arrow = /^[\s\S]*?=>\s*\{/.exec(text.slice(afterParams));
    if (!arrow || arrow[0].includes(";")) continue;
    const openBrace = afterParams + arrow[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    functions.set(m[1], {
      full: text.slice(start, end),
      inner: text.slice(openBrace + 1, end - 1),
    });
  }
  const mainRe = /^if\s*\(\s*import\.meta\.main\s*\)\s*\{/gm;
  for (const m of text.matchAll(mainRe)) {
    const start = m.index!;
    const openBrace = start + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    functions.set("__main__", {
      full: text.slice(start, end),
      inner: text.slice(openBrace + 1, end - 1),
    });
  }
  const classRe = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$]\w*)[^{]*\{/gm;
  for (const m of text.matchAll(classRe)) {
    const className = m[1];
    classes.add(className);
    const openBrace = m.index! + m[0].length - 1;
    const end = findBraceBlock(text, openBrace);
    const classBody = text.slice(openBrace + 1, end - 1);
    const methodRe =
      /^\s+(?:public\s+|private\s+|protected\s+|static\s+|async\s+|override\s+|readonly\s+|get\s+|set\s+)*([A-Za-z_$]\w*)\s*(?:<[^>{]*>)?\s*\(/gm;
    let cursor = 0;
    for (const mm of classBody.matchAll(methodRe)) {
      const mStart = mm.index!;
      if (mStart < cursor || CALL_KEYWORDS.has(mm[1])) continue;
      const mAfterParams = findParenCallEnd(classBody, mStart + mm[0].length - 1);
      const mOpen = findBodyOpenBrace(classBody, mAfterParams);
      if (mOpen < 0) continue;
      const mEnd = findBraceBlock(classBody, mOpen);
      functions.set(`${className}.${mm[1]}`, {
        full: classBody.slice(mStart, mEnd),
        inner: classBody.slice(mOpen + 1, mEnd - 1),
      });
      cursor = mEnd;
    }
  }
  return { functions, classes, directives: extractModuleDirectives(text, fromFile, campaignDir) };
}
