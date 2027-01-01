/**
 * Project all production StatusType, StatusItem and StatusValidChange seed rows.
 * The framework and optional plugin releases stay distinct. No upstream source
 * code is executed or unpacked. Demo rows are deliberately outside this model.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SHA = "71067f24d15fb567b00af4dedba5b6a626d2051b";
const PLUGIN_SHA = "340eebfba4752ad704e49a90612611ddc7c0090d";
// Sorted uncompressed XML members, independent of archive metadata and compression.
const SOURCES: [string, string, string, string][] = [
  ["framework", "model.tgz", SHA, "8953b9b13e4d2dd8ce77a1c9ce1f0b62d0ad9026413a6f7653dec1cc79c2bc59"],
  ["plugins", "plugins.tgz", PLUGIN_SHA, "5568b9e08a0f2ca5667b77a59d3bb4e869853a3af09c7ca710741ca994835247"],
];
const TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "src/catalogue/generated/ofbizTables.ts");

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Direct text pieces (excluding descendant element text). */
  directTexts: string[];
  startLine: number;
  endLine: number;
}

export function xmlText(node: XmlNode): string {
  return node.directTexts.join("");
}

export function xmlIterText(node: XmlNode): string[] {
  const out: string[] = [...node.directTexts];
  for (const child of node.children) {
    out.push(...xmlIterText(child));
  }
  return out;
}

export function xmlFind(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

export function xmlFindAll(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((c) => c.tag === tag);
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x")) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return `&${entity};`;
  });
}

function decodeXmlAttrValue(raw: string): string {
  // XML 1.0 §3.3.3 attribute-value normalization: literal CR/LF/TAB become space before entity expansion.
  return decodeXmlEntities(raw.replace(/[\t\r\n]/g, " "));
}

/**
 * Static XML parser with exact 1-based start/end line tracking matching Expat.
 * Ignores XML comments and processing instructions; performs no external entity loading.
 */
export function parseXml(data: Buffer | string, options: { rejectDoctype?: boolean } = {}): XmlNode {
  const rawStr = typeof data === "string" ? data : data.toString("utf8");
  if (options.rejectDoctype && rawStr.includes("<!DOCTYPE")) {
    throw new Error("Unexpected document type");
  }
  // Normalize CRLF and CR to LF per XML 1.0 §2.11 so line numbers match Expat.
  const text = rawStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = text.length;
  let pos = 0;
  let line = 1;
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;

  const advance = (count: number): void => {
    for (let k = 0; k < count; k++) {
      if (text[pos] === "\n") line++;
      pos++;
    }
  };

  const advanceTo = (target: number): void => {
    while (pos < target) {
      if (text[pos] === "\n") line++;
      pos++;
    }
  };

  const skipWs = (): void => {
    while (pos < len) {
      const ch = text[pos];
      if (ch === " " || ch === "\t" || ch === "\n") {
        if (ch === "\n") line++;
        pos++;
      } else {
        break;
      }
    }
  };

  const readName = (): string => {
    const start = pos;
    while (pos < len) {
      const ch = text[pos]!;
      if (
        ch === " " ||
        ch === "\t" ||
        ch === "\n" ||
        ch === "/" ||
        ch === ">" ||
        ch === "=" ||
        ch === "?" ||
        ch === "<"
      ) {
        break;
      }
      pos++;
    }
    if (pos === start) {
      throw new Error(`Expected XML name at line ${line}`);
    }
    return text.slice(start, pos);
  };

  // Strip UTF-8 BOM if present.
  if (text.startsWith("\ufeff")) pos = 1;

  while (pos < len) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) {
      const tail = text.slice(pos);
      if (stack.length > 0) {
        stack[stack.length - 1]!.directTexts.push(decodeXmlEntities(tail));
      }
      advanceTo(len);
      break;
    }
    if (lt > pos) {
      const chunk = text.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1]!.directTexts.push(decodeXmlEntities(chunk));
      }
      advanceTo(lt);
    }

    // Comment: <!-- ... -->
    if (text.startsWith("<!--", pos)) {
      const end = text.indexOf("-->", pos + 4);
      if (end === -1) throw new Error(`Unterminated XML comment at line ${line}`);
      advanceTo(end + 3);
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (text.startsWith("<![CDATA[", pos)) {
      const end = text.indexOf("]]>", pos + 9);
      if (end === -1) throw new Error(`Unterminated CDATA at line ${line}`);
      const content = text.slice(pos + 9, end);
      if (stack.length > 0) {
        stack[stack.length - 1]!.directTexts.push(content);
      }
      advanceTo(end + 3);
      continue;
    }

    // Processing instruction / XML declaration: <? ... ?>
    if (text.startsWith("<?", pos)) {
      const end = text.indexOf("?>", pos + 2);
      if (end === -1) throw new Error(`Unterminated processing instruction at line ${line}`);
      advanceTo(end + 2);
      continue;
    }

    // DOCTYPE declaration: <!DOCTYPE ...>
    if (text.startsWith("<!DOCTYPE", pos)) {
      if (options.rejectDoctype) {
        throw new Error("Unexpected document type");
      }
      advance(9);
      let depth = 1;
      let inBracket = false;
      while (pos < len && depth > 0) {
        const ch = text[pos];
        if (ch === "[") inBracket = true;
        else if (ch === "]") inBracket = false;
        else if (ch === "<" && !inBracket) depth++;
        else if (ch === ">" && !inBracket) depth--;
        advance(1);
      }
      continue;
    }

    // Closing tag: </name>
    if (text.startsWith("</", pos)) {
      const closeLine = line;
      advance(2);
      const closeName = readName();
      skipWs();
      if (text[pos] !== ">") {
        throw new Error(`Expected '>' in closing tag </${closeName}> at line ${line}`);
      }
      advance(1);
      const top = stack.pop();
      if (!top || top.tag !== closeName) {
        throw new Error(`Mismatched closing tag </${closeName}> at line ${closeLine}`);
      }
      top.endLine = closeLine;
      continue;
    }

    // Opening or self-closing tag: <name ...>
    const startLine = line;
    advance(1);
    const tag = readName();
    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (pos < len) {
      skipWs();
      if (text.startsWith("/>", pos)) {
        selfClosing = true;
        const endLine = line;
        advance(2);
        const node: XmlNode = { tag, attrs, children: [], directTexts: [], startLine, endLine };
        if (stack.length > 0) {
          stack[stack.length - 1]!.children.push(node);
        } else if (!root) {
          root = node;
        } else {
          throw new Error(`Multiple root elements at line ${startLine}`);
        }
        break;
      }
      if (text[pos] === ">") {
        advance(1);
        const node: XmlNode = { tag, attrs, children: [], directTexts: [], startLine, endLine: startLine };
        if (stack.length > 0) {
          stack[stack.length - 1]!.children.push(node);
        } else if (!root) {
          root = node;
        } else {
          throw new Error(`Multiple root elements at line ${startLine}`);
        }
        stack.push(node);
        break;
      }
      const attrName = readName();
      skipWs();
      if (text[pos] !== "=") {
        throw new Error(`Expected '=' after attribute ${attrName} at line ${line}`);
      }
      advance(1);
      skipWs();
      const quote = text[pos];
      if (quote !== '"' && quote !== "'") {
        throw new Error(`Expected quote for attribute ${attrName} at line ${line}`);
      }
      advance(1);
      const valStart = pos;
      const valEnd = text.indexOf(quote, pos);
      if (valEnd === -1) {
        throw new Error(`Unterminated attribute value for ${attrName} at line ${line}`);
      }
      const rawVal = text.slice(valStart, valEnd);
      advanceTo(valEnd + 1);
      attrs[attrName] = decodeXmlAttrValue(rawVal);
    }

    if (!selfClosing && stack.length === 0 && !root) {
      throw new Error(`Malformed XML near line ${startLine}`);
    }
  }

  if (stack.length > 0) {
    throw new Error(`Unclosed XML element <${stack[stack.length - 1]!.tag}>`);
  }
  if (!root) {
    throw new Error("Empty XML document");
  }
  return root;
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function jsonCompactAscii(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(cmpStr)) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function jsonPrettySortedAscii(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value), null, 2).replace(/[\u007f-\uffff]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

const DEMO_FILES = new Set([
  "applications/datamodel/data/demo/MarketingDemoData.xml",
  "example/data/ExampleDemoData.xml",
  "birt/data/example/ExampleDemoData.xml",
]);

async function* seedFiles(
  archivePath: string,
  repo: string,
  sha: string,
  expected: string,
): AsyncGenerator<[string, XmlNode]> {
  const digest = createHash("sha256");
  const prefix = `ofbiz-${repo}-${sha}/`;
  const archive = new Bun.Archive(readFileSync(archivePath));
  const files = await archive.files();
  const sortedNames = [...files.keys()].sort(cmpStr);

  for (const name of sortedNames) {
    if (!name.endsWith(".xml")) continue;
    const raw = Buffer.from(await files.get(name)!.arrayBuffer());
    if (
      !raw.includes("<StatusType ") &&
      !raw.includes("<StatusItem ") &&
      !raw.includes("<StatusValidChange ")
    ) {
      continue;
    }
    const root = parseXml(raw);
    if (
      !xmlFind(root, "StatusType") &&
      !xmlFind(root, "StatusItem") &&
      !xmlFind(root, "StatusValidChange")
    ) {
      continue;
    }
    if (!name.startsWith(prefix)) {
      throw new Error("Wrong OFBiz source revision");
    }
    const path = name.slice(prefix.length);
    if (DEMO_FILES.has(path)) {
      continue;
    }
    digest.update(raw);
    yield [path, root];
  }
  if (digest.digest("hex") !== expected) {
    throw new Error("Unexpected OFBiz status sources in " + repo);
  }
}

async function project(cache: string, download: boolean) {
  const files: { module: string; path: string; url: string }[] = [];
  const types: Record<string, { file: number; parent: string | null; name: string }> = {};
  const items: Record<string, { type: string; files: number[] }> = {};
  const changes: { before: string; after: string; file: number }[] = [];
  const seen = new Set<string>();
  const rawCounts: Record<string, number> = {};

  for (const [repo, name, sha, digest] of SOURCES) {
    const archive = join(cache, "ofbiz", name);
    if (download) {
      mkdirSync(dirname(archive), { recursive: true });
      const res = Bun.spawnSync(
        [
          "curl",
          "-fsSL",
          "--retry",
          "3",
          "-o",
          archive,
          `https://codeload.github.com/apache/ofbiz-${repo}/tar.gz/${sha}`,
        ],
        { stdout: "inherit", stderr: "inherit" },
      );
      if (res.exitCode !== 0) {
        throw new Error(`curl failed downloading ofbiz-${repo} (${res.exitCode})`);
      }
    }
    rawCounts[repo] = 0;
    for await (const [path, root] of seedFiles(archive, repo, sha, digest)) {
      const moduleName = repo === "framework" ? "framework" : path.split("/")[0]!;
      const fileIdx = files.length;
      files.push({
        module: moduleName,
        path,
        url: `https://github.com/apache/ofbiz-${repo}/blob/${sha}/${path}`,
      });
      for (const node of xmlFindAll(root, "StatusType")) {
        const key = node.attrs.statusTypeId!;
        if (key in types) {
          throw new Error("Duplicate type " + key);
        }
        types[key] = {
          file: fileIdx,
          parent: node.attrs.parentTypeId ?? null,
          name: node.attrs.description ?? key,
        };
      }
      for (const node of xmlFindAll(root, "StatusItem")) {
        const key = node.attrs.statusId!;
        const kind = node.attrs.statusTypeId!;
        let item = items[key];
        if (!item) {
          item = { type: kind, files: [] };
          items[key] = item;
        }
        if (item.type !== kind) {
          throw new Error("Conflicting status type for " + key);
        }
        item.files.push(fileIdx);
      }
      for (const node of xmlFindAll(root, "StatusValidChange")) {
        const a = node.attrs.statusId!;
        const b = node.attrs.statusIdTo!;
        const pairKey = `${a}\0${b}`;
        rawCounts[repo]! += 1;
        if (seen.has(pairKey)) {
          if (a !== "INVOICE_IN_PROCESS" || b !== "INVOICE_RECEIVED") {
            throw new Error(`Unexpected repeated pair (${a}, ${b})`);
          }
          continue;
        }
        seen.add(pairKey);
        changes.push({ before: a, after: b, file: fileIdx });
      }
    }
  }

  if (Object.values(items).some((item) => !(item.type in types))) {
    throw new Error("Undeclared status family");
  }
  for (const pairKey of seen) {
    const [a, b] = pairKey.split("\0");
    if (!(a! in items) || !(b! in items)) {
      throw new Error("Missing status endpoint");
    }
  }

  // Curated framework-only examples use the unmodified base release. A plugin
  // can contribute additional changes to an existing type such as CUSTREQ_STTS.
  const tables: Record<string, { file: string; edges: [string, string][] }> = {};
  for (const row of changes) {
    const { before: a, after: b, file: i } = row;
    const group = items[a]!.type;
    if (group === items[b]!.type && files[i]!.module === "framework") {
      let table = tables[group];
      if (!table) {
        table = { file: files[i]!.path, edges: [] };
        tables[group] = table;
      }
      if (table.file !== files[i]!.path) {
        throw new Error("Ambiguous framework table " + group);
      }
      table.edges.push([a, b]);
    }
  }
  for (const table of Object.values(tables)) {
    table.edges.sort((x, y) => cmpStr(x[0], y[0]) || cmpStr(x[1], y[1]));
  }
  return {
    tables,
    model: {
      version: "24.09.09",
      framework: SHA,
      plugins: PLUGIN_SHA,
      rawRows: rawCounts,
      files,
      types,
      items,
      changes,
    },
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let cache: string | undefined;
  let download = false;
  let check = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun apps/web/scripts/extract/extract-ofbiz.ts <cache> [--download] [--check]");
      process.exit(0);
    } else if (arg === "--download") {
      download = true;
    } else if (arg === "--check") {
      check = true;
    } else if (!arg.startsWith("-") && !cache) {
      cache = resolve(arg);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!cache) {
    console.error("Usage: bun apps/web/scripts/extract/extract-ofbiz.ts <cache> [--download] [--check]");
    process.exit(2);
  }

  const { tables, model } = await project(cache, download);
  let text =
    "// Generated by apps/web/scripts/extract-ofbiz.ts from Apache OFBiz 24.09.09. See catalogue-notices.txt.\n" +
    `export const ofbizRelease = "${SHA}";\n` +
    "export const tables: Record<string,{file:string; edges:[string,string][]}> = {\n";
  for (const group of Object.keys(tables).sort(cmpStr)) {
    text += `  ${group}: ${jsonCompactAscii(tables[group])},\n`;
  }
  text += "};\nexport const ofbizModel = " + jsonPrettySortedAscii(model) + ";\n";

  if (check) {
    if (readFileSync(TARGET, "utf8") !== text) {
      throw new Error("OFBiz status tables differ from their source");
    }
  } else {
    writeFileSync(TARGET, text, "utf8");
  }

  const modules = [...new Set(model.files.map((f) => f.module))].sort(cmpStr);
  for (const mod of modules) {
    const rows = model.changes.filter((r) => model.files[r.file]!.module === mod);
    const crossType = rows.filter(
      (r) => model.items[r.before]!.type !== model.items[r.after]!.type,
    ).length;
    console.log(mod, rows.length, "distinct moves,", crossType, "cross-type");
  }
  console.log(
    Object.keys(model.types).length,
    "types,",
    Object.keys(model.items).length,
    "status IDs,",
    model.changes.length,
    "distinct moves",
  );
}

if (import.meta.main) {
  await main();
}
