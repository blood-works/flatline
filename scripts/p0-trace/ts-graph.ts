import { posix } from "node:path";

import {
  CALL_KEYWORDS,
  extractTsAsserts,
  normalizeTsAssert,
  stripTsStringsAndComments,
} from "./ts-lexer.ts";
import { extractTsModule, type ParsedModule } from "./ts-parser.ts";
import { type Counter, mergeCounters, reachable, type SourceReader } from "./types.ts";

export { extractTsAsserts, normalizeTsAssert };

function precededByDot(code: string, index: number): boolean {
  let j = index - 1;
  while (j >= 0 && /\s/.test(code[j])) j--;
  return j >= 0 && code[j] === ".";
}

export function tsWitnesses(
  entryPath: string,
  entry: string,
  read: SourceReader,
): Map<string, Counter> {
  const campaignDir = posix.dirname(entryPath);
  const modules = new Map<string, ParsedModule>();
  const queue = [entryPath];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (modules.has(file)) continue;
    const parsed = extractTsModule(read(file), file, campaignDir);
    modules.set(file, parsed);
    const d = parsed.directives;
    const targets = [
      ...[...d.namedImports.values()].map((v) => v.file),
      ...d.namespaceImports.values(),
      ...[...d.namedReExports.values()].map((v) => v.file),
      ...d.starReExports,
      ...d.namespaceReExports.values(),
    ];
    for (const target of targets) {
      if (!modules.has(target)) queue.push(target);
    }
  }

  function resolveExported(
    file: string,
    symbol: string,
    seen = new Set<string>(),
  ): Array<readonly [string, string]> {
    const key = `${file}::${symbol}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const mod = modules.get(file);
    if (!mod) return [];
    if (mod.functions.has(symbol) || mod.classes.has(symbol)) return [[file, symbol]];
    const d = mod.directives;
    const reExp = d.namedReExports.get(symbol);
    if (reExp) return resolveExported(reExp.file, reExp.imported, seen);
    const local = d.localReExports.get(symbol);
    if (local) {
      if (mod.functions.has(local) || mod.classes.has(local)) return [[file, local]];
      const imp = d.namedImports.get(local);
      if (imp) return resolveExported(imp.file, imp.imported, seen);
    }
    const out: Array<readonly [string, string]> = [];
    for (const starFile of d.starReExports) {
      out.push(...resolveExported(starFile, symbol, seen));
    }
    return out;
  }

  function resolveLocal(file: string, ident: string): Array<readonly [string, string]> {
    const mod = modules.get(file);
    if (!mod) return [];
    if (mod.functions.has(ident) || mod.classes.has(ident)) return [[file, ident]];
    const imp = mod.directives.namedImports.get(ident);
    return imp ? resolveExported(imp.file, imp.imported) : [];
  }

  function resolveEntryNodes(): string[] {
    const mod = modules.get(entryPath);
    if (!mod) return [];
    if (mod.functions.has(entry)) return [`${entryPath}::${entry}`];
    const dot = entry.indexOf(".");
    if (dot > 0) {
      const head = entry.slice(0, dot);
      const tail = entry.slice(dot + 1);
      const nodes: string[] = [];
      for (const [ownerFile, ownerClass] of resolveExported(entryPath, head)) {
        const qualified = `${ownerClass}.${tail}`;
        if (modules.get(ownerFile)?.functions.has(qualified)) {
          nodes.push(`${ownerFile}::${qualified}`);
        }
      }
      const nsFile = mod.directives.namespaceReExports.get(head);
      if (nsFile) {
        for (const [ownerFile, ownerName] of resolveExported(nsFile, tail)) {
          if (modules.get(ownerFile)?.functions.has(ownerName)) {
            nodes.push(`${ownerFile}::${ownerName}`);
          }
        }
      }
      return nodes;
    }
    return resolveExported(entryPath, entry)
      .filter(([ownerFile, ownerName]) => modules.get(ownerFile)?.functions.has(ownerName))
      .map(([ownerFile, ownerName]) => `${ownerFile}::${ownerName}`);
  }

  const graph = new Map<string, Set<string>>();
  for (const [filePath, mod] of modules) {
    const fileClasses: Array<readonly [string, string]> = [];
    for (const cls of mod.classes) fileClasses.push([filePath, cls]);
    for (const imp of mod.directives.namedImports.values()) {
      for (const [ownerFile, ownerSym] of resolveExported(imp.file, imp.imported)) {
        if (modules.get(ownerFile)?.classes.has(ownerSym)) fileClasses.push([ownerFile, ownerSym]);
      }
    }
    for (const [fnName, { inner }] of mod.functions) {
      const calls = new Set<string>();
      const clean = stripTsStringsAndComments(inner);
      const visibleClasses = [...fileClasses];
      for (const m of clean.matchAll(/\b([A-Za-z_$]\w*)\s*\.\s*([A-Za-z_$]\w*)\b/g)) {
        const nsFile = mod.directives.namespaceImports.get(m[1]);
        if (!nsFile) continue;
        for (const [ownerFile, ownerSym] of resolveExported(nsFile, m[2])) {
          if (modules.get(ownerFile)?.classes.has(ownerSym)) {
            visibleClasses.push([ownerFile, ownerSym]);
          }
        }
      }
      for (const m of clean.matchAll(/\bnew\s+([A-Za-z_$]\w*)\s*(?:<[^>]*>)?\s*\(/g)) {
        for (const [ownerFile, ownerClass] of resolveLocal(filePath, m[1])) {
          if (modules.get(ownerFile)?.functions.has(`${ownerClass}.constructor`)) {
            calls.add(`${ownerFile}::${ownerClass}.constructor`);
          }
        }
      }
      for (const m of clean.matchAll(
        /\bnew\s+([A-Za-z_$]\w*)\s*\.\s*([A-Za-z_$]\w*)\s*(?:<[^>]*>)?\s*\(/g,
      )) {
        const nsFile = mod.directives.namespaceImports.get(m[1]);
        if (!nsFile) continue;
        for (const [ownerFile, ownerClass] of resolveExported(nsFile, m[2])) {
          if (modules.get(ownerFile)?.functions.has(`${ownerClass}.constructor`)) {
            calls.add(`${ownerFile}::${ownerClass}.constructor`);
          }
        }
      }
      for (const m of clean.matchAll(/\b([A-Za-z_$]\w*)\s*\(/g)) {
        if (precededByDot(clean, m.index!) || CALL_KEYWORDS.has(m[1])) continue;
        for (const [ownerFile, ownerName] of resolveLocal(filePath, m[1])) {
          if (modules.get(ownerFile)?.functions.has(ownerName)) {
            calls.add(`${ownerFile}::${ownerName}`);
          }
        }
      }
      for (const m of clean.matchAll(/\b([A-Za-z_$]\w*)\s*\.\s*([A-Za-z_$]\w*)\s*\(/g)) {
        const [, recv, prop] = m;
        if (recv === "this") {
          const dot = fnName.indexOf(".");
          if (dot > 0) {
            const target = `${fnName.slice(0, dot)}.${prop}`;
            if (mod.functions.has(target)) calls.add(`${filePath}::${target}`);
          }
          continue;
        }
        const nsFile = mod.directives.namespaceImports.get(recv);
        if (nsFile) {
          for (const [ownerFile, ownerName] of resolveExported(nsFile, prop)) {
            if (modules.get(ownerFile)?.functions.has(ownerName)) {
              calls.add(`${ownerFile}::${ownerName}`);
            }
          }
          continue;
        }
        let matchedStatic = false;
        for (const [ownerFile, ownerClass] of resolveLocal(filePath, recv)) {
          if (modules.get(ownerFile)?.classes.has(ownerClass)) {
            matchedStatic = true;
            if (modules.get(ownerFile)?.functions.has(`${ownerClass}.${prop}`)) {
              calls.add(`${ownerFile}::${ownerClass}.${prop}`);
            }
          }
        }
        if (!matchedStatic) {
          for (const [ownerFile, ownerClass] of visibleClasses) {
            if (modules.get(ownerFile)?.functions.has(`${ownerClass}.${prop}`)) {
              calls.add(`${ownerFile}::${ownerClass}.${prop}`);
            }
          }
        }
      }
      for (const m of clean.matchAll(
        /\bfor\s*\(\s*(?:const|let)\s+(\w+)\s+of\s*\[([^\]]+)\]\s*\)/g,
      )) {
        if (!new RegExp(`\\b${m[1]}\\s*\\(`).test(clean)) continue;
        for (const ref of m[2].matchAll(/\b([A-Za-z_$]\w*)(?:\s*\.\s*([A-Za-z_$]\w*))?\b/g)) {
          const targets = ref[2]
            ? (() => {
                const nsFile = mod.directives.namespaceImports.get(ref[1]);
                return nsFile ? resolveExported(nsFile, ref[2]) : [];
              })()
            : resolveLocal(filePath, ref[1]);
          for (const [ownerFile, ownerName] of targets) {
            if (modules.get(ownerFile)?.functions.has(ownerName)) {
              calls.add(`${ownerFile}::${ownerName}`);
            }
          }
        }
      }
      graph.set(`${filePath}::${fnName}`, calls);
    }
  }

  const visited = new Set<string>();
  for (const startNode of resolveEntryNodes()) {
    for (const node of reachable(graph, startNode)) visited.add(node);
  }
  const byFile = new Map<string, Counter>();
  for (const node of visited) {
    const split = node.indexOf("::");
    const filePath = node.slice(0, split);
    const fnName = node.slice(split + 2);
    const fn = modules.get(filePath)?.functions.get(fnName);
    if (!fn) continue;
    let counter = byFile.get(filePath);
    if (!counter) {
      counter = new Map();
      byFile.set(filePath, counter);
    }
    mergeCounters(counter, extractTsAsserts(fn.full));
  }
  return byFile;
}
