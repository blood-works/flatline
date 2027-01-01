/**
 * Read published lifecycle declarations without executing the upstream projects.
 *
 * Only exact identifiers, state adjacency and permission names are projected.
 * Language fragments are deliberately restricted to the pinned file layouts.
 * Hash every declaration file and every PHP constant source used by the reader.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cmpStr,
  jsonCompactAscii,
  parseXml,
  xmlFind,
  xmlFindAll,
  xmlText,
} from "./extract-ofbiz.ts";

const RELEASES: Record<string, [string, string, string, string]> = {
  sylius: [
    "Sylius/Sylius",
    "v2.3.6",
    "bb6b6eed37d8b4f2fdd42bffed591495136425cd",
    "402f911da5a176e500dad5a89a7bbab75b8af451f17d0a71dabd32c3359376be",
  ],
  plone: [
    "plone/Products.CMFPlone",
    "6.2.4",
    "578f2e27642f4e7688c227ba23ee0f013b9186d1",
    "4d9dc04136dd5d1c8dcae9b9acb0e81ccfab0c64f19308339fb106804c4219e8",
  ],
  helix: [
    "apache/helix",
    "helix-2.0.1",
    "300ca8435f3c958585f07fe64f21b3f9ad209ab4",
    "39fc813b2b0cff1e17388e029a65774f593a2c467ca38e214dc2411875ffe5a0",
  ],
  ros: [
    "ros2/rcl",
    "10.6.3",
    "35df16672b5c529bf75fc2fd243c995f987e1547",
    "83f99e003cfb3386b80349be1ca1e35ae75ff1d2097af7479feaf9f409e8ab69",
  ],
};
const TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "src/catalogue/generated/lifecycleTables.ts");

type Edge = [string, string, string, string];
type PublishedLifecycle = {
  file: string;
  initial: string;
  states: string[];
  edges: Edge[];
};

function requireOk(ok: unknown, detail: string): asserts ok {
  if (!ok) {
    throw new Error(detail);
  }
}

function cmpEdges(a: Edge, b: Edge): number {
  return cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]) || cmpStr(a[2], b[2]) || cmpStr(a[3], b[3]);
}

function graph(
  source: string,
  initial: string,
  rows: Edge[],
  statesIn?: Iterable<string>,
): PublishedLifecycle {
  requireOk(
    new Set(rows.map(([a, e]) => `${a}\0${e}`)).size === rows.length,
    "Non-deterministic actions in " + source,
  );
  const endpoints = new Set<string>([initial]);
  for (const [a, , b] of rows) {
    endpoints.add(a);
    endpoints.add(b);
  }
  const states = [...new Set(statesIn === undefined ? endpoints : statesIn)].sort(cmpStr);
  const stateSet = new Set(states);
  for (const s of endpoints) {
    requireOk(stateSet.has(s), "Undeclared state in " + source);
  }
  for (const row of rows) {
    for (const name of row.slice(0, 3)) {
      requireOk(/^\w+$/.test(name), source);
    }
  }
  return { file: source, initial, states, edges: [...rows].sort(cmpEdges) };
}

type ReaderFn = (file: string) => Promise<string>;

async function sylius(paths: Set<string>, read: ReaderFn): Promise<Record<string, PublishedLifecycle>> {
  // Resolve the concrete values of PHP constant references. No PHP or YAML constructors.
  const resolveConstants = async (text: string): Promise<string> => {
    const regex = /!php\/const ([\w\\]+)::(\w+)/g;
    let out = "";
    let last = 0;
    for (const match of text.matchAll(regex)) {
      out += text.slice(last, match.index);
      const cls = match[1]!;
      const constantName = match[2]!;
      const path = `src/${cls.replaceAll("\\", "/")}.php`;
      const content = await read(path);
      const values = [
        ...content.matchAll(new RegExp(`const (?:string )?${constantName}\\s*=\\s*'([^']+)'`, "g")),
      ].map((m) => m[1]!);
      requireOk(values.length === 1, `${path}::${constantName}`);
      out += values[0]!;
      last = match.index! + match[0].length;
    }
    out += text.slice(last);
    return out;
  };

  const result: Record<string, PublishedLifecycle> = {};
  const yamlPaths = [...paths]
    .filter((p) => p.startsWith("src/") && p.includes("/workflow/") && p.endsWith(".yaml"))
    .sort(cmpStr);
  for (const path of yamlPaths) {
    const data = await resolveConstants(await read(path));
    requireOk(!data.includes("!php") && data.includes("type: state_machine"), path);
    const nameMatch = /workflows:\n +(\w+):/.exec(data);
    const initialMatch = /initial_marking: (\w+)/.exec(data);
    requireOk(nameMatch && initialMatch, path);
    const name = nameMatch[1]!;
    const initial = initialMatch[1]!;
    const afterPlaces = data.split("places:")[1]!;
    const [places, actions] = afterPlaces.split("transitions:");
    const states = [...places!.matchAll(/- (\w+)/g)].map((m) => m[1]!);
    const rows: Edge[] = [];
    const strippedActions = actions!.replace(/^\n+|\n+$/g, "");
    for (const block of strippedActions.split(/^ {16}(?=\w+:)/m)) {
      if (!block.trim()) continue;
      const colonIdx = block.indexOf(":");
      const action = block.slice(0, colonIdx);
      const body = block.slice(colonIdx + 1);
      const [before, after] = body.split("to:");
      requireOk(/^[A-Za-z_][A-Za-z0-9_]*$/.test(action) && before!.trim().startsWith("from:"), block);
      const fromPart = before!.split("from:")[1]!;
      for (const state of fromPart.match(/\w+/g) ?? []) {
        rows.push([state, action, after!.trim(), ""]);
      }
    }
    const entry = graph(path, initial, rows, states);
    const alias = path.split("/")[3]!.replace(/Bundle$/, "").toLowerCase();
    result[alias === "core" ? name : `${name}_${alias}`] = entry;
  }
  requireOk(Object.keys(result).length === 13, "Check all core and component workflow files");
  return result;
}

async function plone(paths: Set<string>, read: ReaderFn): Promise<Record<string, PublishedLifecycle>> {
  const result: Record<string, PublishedLifecycle> = {};
  const xmlPaths = [...paths]
    .filter((p) => p.includes("/profiles/default/workflows/") && p.endsWith("/definition.xml"))
    .sort(cmpStr);
  for (const path of xmlPaths) {
    const root = parseXml(await read(path));
    const states = new Map(xmlFindAll(root, "state").map((s) => [s.attrs.state_id!, s]));
    const actions = new Map<string, [string, string]>();
    for (const t of xmlFindAll(root, "transition")) {
      const guard = xmlFind(t, "guard");
      const guardChildren = guard ? guard.children : [];
      requireOk(t.attrs.trigger === "USER" && guardChildren.length === 1, path);
      const permNode = guard ? xmlFind(guard, "guard-permission") : undefined;
      requireOk(permNode !== undefined, path);
      actions.set(t.attrs.transition_id!, [t.attrs.new_state!, xmlText(permNode)]);
    }
    const rows: Edge[] = [];
    for (const [name, state] of states) {
      for (const child of xmlFindAll(state, "exit-transition")) {
        const tid = child.attrs.transition_id!;
        const [newState, perm] = actions.get(tid)!;
        rows.push([name, tid, newState, perm]);
      }
    }
    const usedActions = new Set(rows.map((x) => x[1]));
    requireOk(
      usedActions.size === actions.size && [...actions.keys()].every((k) => usedActions.has(k)),
      path,
    );
    result[root.attrs.workflow_id!] = graph(path, root.attrs.initial_state!, rows, states.keys());
  }
  requireOk(Object.keys(result).length === 6, "Check DCWorkflow profiles");
  return result;
}

async function helix(_paths: Set<string>, read: ReaderFn): Promise<Record<string, PublishedLifecycle>> {
  const base = "helix-core/src/main/java/org/apache/helix/model/";
  const registry = await read(base + "BuiltInStateModelDefinitions.java");
  const result: Record<string, PublishedLifecycle> = {};
  for (const match of registry.matchAll(/^  (\w+)\((?:new )?\w+SMD/gm)) {
    const name = match[1]!;
    const path = `${base}${name}SMD.java`;
    const data = await read(path);
    const links = [
      ...data.matchAll(/builder\.addTransition\(\w+\.(\w+)\.name\(\),\s*\w+\.(\w+)\.name\(\)/g),
    ].map((m) => [m[1]!, m[2]!] as [string, string]);
    const totalCalls = data.split("builder.addTransition(").length - 1;
    requireOk(links.length === totalCalls && links.length > 0, path);
    const initialMatch = /builder.initialState\(\w+\.(\w+)\.name\(/.exec(data);
    requireOk(initialMatch !== null, path);
    const rows: Edge[] = links.map(([a, b]) => [a, b, b, ""]);
    result[name] = graph(path, initialMatch[1]!, rows);
  }
  requireOk(Object.keys(result).length === 7, "Check the built-in model registry");
  return result;
}

async function ros(_paths: Set<string>, read: ReaderFn): Promise<Record<string, PublishedLifecycle>> {
  const node = "rcl_lifecycle/src/default_state_machine.c";
  const goal = "rcl_action/src/rcl_action/goal_state_machine.c";
  const lifecycle = await read(node);
  const rows: Edge[] = [];
  for (const match of lifecycle.matchAll(/rcl_lifecycle_transition_t\s+\w+\s*=\s*\{([\s\S]+?)\};/g)) {
    const parts = match[1]!.split(",").map((part) => part.trim());
    const identifier = parts[1]!;
    const a = parts[2]!;
    const b = parts[3]!;
    rows.push([
      a.replace(/_state$/, ""),
      identifier.split("__TRANSITION_")[1]!,
      b.replace(/_state$/, ""),
      "",
    ]);
  }
  const registerCount = lifecycle.split("rcl_lifecycle_register_transition(").length - 1;
  requireOk(rows.length === registerCount, node);

  const data = await read(goal);
  const handlers = new Map<string, string>();
  for (const match of data.matchAll(/(_\w+_event_handler)\([^{}]+\)\s*\{[^{}]*?return GOAL_STATE_(\w+);/g)) {
    handlers.set(match[1]!, match[2]!);
  }
  const links: Edge[] = [];
  for (const stateMatch of data.matchAll(/\[GOAL_STATE_(\w+)\] = \{([^{}]+)\}/g)) {
    const a = stateMatch[1]!;
    const body = stateMatch[2]!;
    for (const evMatch of body.matchAll(/\[GOAL_EVENT_(\w+)\] = (_\w+_event_handler)/g)) {
      links.push([a, evMatch[1]!, handlers.get(evMatch[2]!)!, ""]);
    }
  }
  requireOk(links.length === 8, goal);
  return { Node: graph(node, "unconfigured", rows), Goal: graph(goal, "ACCEPTED", links) };
}

async function extract(cache: string, download: boolean) {
  const result: Record<
    string,
    { repo: string; version: string; sha: string; graphs: Record<string, PublishedLifecycle> }
  > = {};
  const parsers: [string, (paths: Set<string>, read: ReaderFn) => Promise<Record<string, PublishedLifecycle>>][] =
    [
      ["sylius", sylius],
      ["plone", plone],
      ["helix", helix],
      ["ros", ros],
    ];

  for (const [key, parser] of parsers) {
    const [repo, version, sha, expected] = RELEASES[key]!;
    const name = repo.split("/").at(-1)!;
    const archivePath = join(cache, "engines", `${name}.tgz`);
    if (download) {
      mkdirSync(dirname(archivePath), { recursive: true });
      const res = Bun.spawnSync(
        [
          "curl",
          "-fsSL",
          "--retry",
          "3",
          "-o",
          archivePath,
          `https://codeload.github.com/${repo}/tar.gz/${sha}`,
        ],
        { stdout: "inherit", stderr: "inherit" },
      );
      if (res.exitCode !== 0) {
        throw new Error(`curl failed downloading ${repo} (${res.exitCode})`);
      }
    }
    const docs = new Map<string, Buffer>();
    const archive = new Bun.Archive(readFileSync(archivePath));
    const memberMap = await archive.files();
    const base = `${name}-${sha}/`;
    const paths = new Set<string>();
    for (const memberName of memberMap.keys()) {
      if (memberName.startsWith(base)) {
        paths.add(memberName.slice(base.length));
      }
    }

    const read: ReaderFn = async (file) => {
      requireOk(paths.has(file), file);
      let buf = docs.get(file);
      if (!buf) {
        buf = Buffer.from(await memberMap.get(base + file)!.arrayBuffer());
        docs.set(file, buf);
      }
      return buf.toString("utf8");
    };

    const graphs = await parser(paths, read);
    const digest = createHash("sha256");
    const nul = Buffer.from([0]);
    for (const file of [...docs.keys()].sort(cmpStr)) {
      digest.update(Buffer.from(file, "utf8"));
      digest.update(nul);
      digest.update(docs.get(file)!);
      digest.update(nul);
    }
    const hex = digest.digest("hex");
    const edgeCount = Object.values(graphs).reduce((sum, g) => sum + g.edges.length, 0);
    console.log(key, Object.keys(graphs).length, edgeCount, hex);
    requireOk(hex === expected, repo + " source drift");
    result[key] = { repo, version, sha, graphs };
  }
  return result;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let cache: string | undefined;
  let download = false;
  let check = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun apps/web/scripts/extract/extract-lifecycles.ts <cache> [--download] [--check]");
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
    console.error("Usage: bun apps/web/scripts/extract/extract-lifecycles.ts <cache> [--download] [--check]");
    process.exit(2);
  }

  const data = await extract(cache, download);
  let text =
    "// Generated from the pinned releases by apps/web/scripts/extract-lifecycles.ts. See catalogue-notices.txt.\n" +
    "export type PublishedLifecycle = {file:string; initial:string; states:string[]; edges:[string,string,string,string][]};\n" +
    "export const releases: Record<string,{repo:string;version:string;sha:string;graphs:Record<string,PublishedLifecycle>}> = {\n";
  for (const [engine, d] of Object.entries(data)) {
    text += `  ${engine}: {repo:"${d.repo}", version:"${d.version}", sha:"${d.sha}", graphs:{\n`;
    for (const name of Object.keys(d.graphs).sort(cmpStr)) {
      text += `    ${name}: ${jsonCompactAscii(d.graphs[name])},\n`;
    }
    text += "  }},\n";
  }
  text += "};\n";

  if (check) {
    requireOk(readFileSync(TARGET, "utf8") === text, "Published lifecycle drift");
  } else {
    writeFileSync(TARGET, text, "utf8");
  }
}

if (import.meta.main) {
  await main();
}
