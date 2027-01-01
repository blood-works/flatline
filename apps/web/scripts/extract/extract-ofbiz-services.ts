/**
 * Project OFBiz service and entity ECAs from extract-ofbiz.ts's cache.
 *
 * Static XML declarations only. No archive extraction, schema loading or service execution.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cmpStr,
  jsonCompactAscii,
  parseXml,
  xmlFindAll,
  xmlIterText,
  type XmlNode,
} from "./extract-ofbiz.ts";

const VERSION = "24.09.09";
const SHA = "71067f24d15fb567b00af4dedba5b6a626d2051b";
const PLUGIN_SHA = "340eebfba4752ad704e49a90612611ddc7c0090d";
// Sorted path NUL content NUL for component descriptors, registered service ECA
// files and the framework and application loaders. Independent of gzip / tar metadata.
const CORE_DIGEST = "5dc76c4ca0c0b81c63c35156eecc44c9aaad84fb779258fa8d4275dd95123c07";
const PLUGIN_DIGEST = "f16dca6e38dd83de44daf402fed878b7549fdb3bab8784f8fd474e23c8d299f4";
const TEST_RESOURCES = new Set([
  "framework/common/servicedef/secas_test.xml",
  "framework/service/servicedef/secas_test_se.xml",
]);
const TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "src/catalogue/generated");
const EXPORTS = { service: "ofbizServices", entity: "ofbizEntities" } as const;
type ExportKind = keyof typeof EXPORTS;
const STEPS = new Set(["condition", "condition-field", "condition-service", "action", "set"]);

type FileEntry = {
  component: string;
  plugin: boolean;
  example: boolean;
  framework: boolean;
  enabled: string | null;
  reader?: string;
  path: string;
  url: string;
  rules: number;
  registration: string;
};

type StepEntry = {
  kind: string;
  line: number;
  attributes: Record<string, string>;
};

type RuleEntry = {
  id: string;
  component: string;
  plugin: boolean;
  example: boolean;
  framework: boolean;
  enabled: string | null;
  reader?: string;
  service?: string;
  entity?: string;
  event: string;
  operation?: string;
  file: string;
  line: number;
  url: string;
  attributes: Record<string, string>;
  steps: StepEntry[];
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function project(
  archivePath: string,
  plugin: boolean,
): Promise<Record<ExportKind, [FileEntry[], RuleEntry[]]>> {
  const repo = plugin ? "ofbiz-plugins" : "ofbiz-framework";
  const revision = plugin ? PLUGIN_SHA : SHA;
  const prefix = `${repo}-${revision}/`;
  const base = `https://github.com/apache/${repo}/blob/${revision}/`;
  const archive = new Bun.Archive(readFileSync(archivePath));
  const memberMap = await archive.files();
  const contents = new Map<string, Buffer>();

  const read = async (path: string): Promise<XmlNode> => {
    const file = memberMap.get(prefix + path);
    if (!file) {
      throw new Error(`Missing archive member ${prefix + path}`);
    }
    const raw = Buffer.from(await file.arrayBuffer());
    contents.set(path, raw);
    return parseXml(raw, { rejectDoctype: true });
  };

  const folders = plugin ? [""] : ["framework/", "applications/"];
  const descriptors: string[] = [];
  const names = [...memberMap.keys()];
  for (const folder of folders) {
    const re = new RegExp(`^${escapeRegExp(prefix + folder)}[^/]+/ofbiz-component\\.xml$`);
    const found = names
      .filter((name) => re.test(name))
      .map((name) => name.slice(prefix.length))
      .sort(cmpStr);
    if (plugin) {
      descriptors.push(...found);
      continue;
    }
    const loader = await read(folder + "component-load.xml");
    const configured = xmlFindAll(loader, "load-component").map(
      (n) => `${folder}${n.attrs["component-location"]}/ofbiz-component.xml`,
    );
    if (!Bun.deepEquals([...configured].sort(cmpStr), found, true)) {
      throw new Error("Descriptor list differs from component loader in " + folder);
    }
    descriptors.push(...configured);
  }

  const tables: Record<ExportKind, [FileEntry[], RuleEntry[]]> = {
    service: [[], []],
    entity: [[], []],
  };

  for (const descriptor of descriptors) {
    const component = await read(descriptor);
    const ecaResources = component.children.filter((c) => c.attrs.type === "eca");
    for (const resource of ecaResources) {
      const kind = resource.tag.replace(/-resource$/, "") as ExportKind;
      const [files, rules] = tables[kind];
      if (resource.attrs.loader !== "main") {
        throw new Error("Unexpected resource loader");
      }
      const dir = descriptor.slice(0, descriptor.lastIndexOf("/"));
      const path = `${dir}/${resource.attrs.location}`;
      const root = await read(path);
      if (root.tag !== `${kind}-eca`) {
        throw new Error("Unexpected root in " + path);
      }
      if (TEST_RESOURCES.has(path)) {
        continue;
      }
      const name = component.attrs.name!;
      const meta: {
        component: string;
        plugin: boolean;
        example: boolean;
        framework: boolean;
        enabled: string | null;
        reader?: string;
      } = {
        component: name,
        plugin,
        example: plugin && name === "example",
        framework: descriptor.startsWith("framework/"),
        enabled: component.attrs.enabled ?? null,
      };
      if (kind === "entity") {
        meta.reader = resource.attrs["reader-name"];
      }
      files.push({
        ...meta,
        path,
        url: base + path,
        rules: root.children.length,
        registration: `${base}${descriptor}#L${resource.startLine}`,
      });
      for (const node of root.children) {
        if (
          node.tag !== "eca" ||
          node.children.some((child) => !STEPS.has(child.tag) || child.children.length > 0)
        ) {
          throw new Error("Unrecognised ECA structure in " + path);
        }
        if (xmlIterText(node).some((t) => t.trim().length > 0)) {
          throw new Error("Unexpected text content in " + path);
        }
        const line = node.startLine;
        const last = node.endLine;
        const attributes: Record<string, string> = { ...node.attrs };
        const triggerValue = attributes[kind];
        delete attributes[kind];
        const eventValue = attributes.event!;
        delete attributes.event;
        const trigger: { service?: string; entity?: string; event: string; operation?: string } = {
          [kind]: triggerValue,
          event: eventValue,
        };
        if (kind === "entity") {
          trigger.operation = attributes.operation;
          delete attributes.operation;
        }
        const steps: StepEntry[] = node.children.map((child) => ({
          kind: child.tag,
          line: child.startLine,
          attributes: child.attrs,
        }));
        rules.push({
          id: `${repo}/${path}#L${line}`,
          ...meta,
          ...trigger,
          file: path,
          line,
          url: `${base}${path}#L${line}-L${last}`,
          attributes,
          steps,
        });
      }
    }
  }

  const digest = createHash("sha256");
  const nul = Buffer.from([0]);
  for (const path of [...contents.keys()].sort(cmpStr)) {
    digest.update(Buffer.from(path, "utf8"));
    digest.update(nul);
    digest.update(contents.get(path)!);
    digest.update(nul);
  }
  if (digest.digest("hex") !== (plugin ? PLUGIN_DIGEST : CORE_DIGEST)) {
    throw new Error(`Unexpected ${repo} XML source content`);
  }
  return tables;
}

function sortedCounts(values: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const v of values) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const out: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(cmpStr)) {
    out[key] = counts.get(key)!;
  }
  return out;
}

function inventory(
  kind: ExportKind,
  core: [FileEntry[], RuleEntry[]],
  plugins: [FileEntry[], RuleEntry[]],
) {
  const files = [...core[0], ...plugins[0]];
  const pluginRules = plugins[1];
  const rules = [...core[1], ...pluginRules];
  const frameworkRules = rules.filter((r) => r.framework).length;
  const plural = kind === "service" ? "services" : "entities";
  if (new Set(rules.map((r) => r.id)).size !== rules.length) {
    throw new Error("Duplicate rule locations");
  }
  const stepsByKind = sortedCounts(rules.flatMap((r) => r.steps.map((s) => s.kind)));
  const conditions = Object.entries(stepsByKind)
    .filter(([k]) => k.startsWith("condition"))
    .reduce((sum, [, v]) => sum + v, 0);
  const counts: Record<string, unknown> = {
    files: files.length,
    rules: rules.length,
    frameworkRules,
    applicationRules: rules.length - pluginRules.length - frameworkRules,
    pluginRules: pluginRules.length,
    exampleRules: rules.filter((r) => r.example).length,
    disabledComponentRules: rules.filter((r) => r.enabled === "false").length,
    conditions,
    actions: stepsByKind.action ?? 0,
    sets: stepsByKind.set ?? 0,
    stepsByKind,
    events: sortedCounts(rules.map((r) => r.event)),
    [plural]: new Set(rules.map((r) => r[kind])).size,
  };
  if (kind === "entity") {
    counts.operations = sortedCounts(rules.map((r) => r.operation!));
  }
  let scope =
    `Apache OFBiz ${kind} event-condition-action declarations registered by framework, application ` +
    `and optional plugin ${kind}-resource elements. Excludes test resources, comments and ` +
    "unregistered XML. ";
  if (kind === "service") {
    scope +=
      "Includes empty resources, three labelled example plugin declarations and four " +
      "declarations from the disabled ebaystore plugin.";
  } else {
    scope += "Reader names and operation combinations are preserved as declared.";
  }
  return {
    version: VERSION,
    sha: SHA,
    pluginSha: PLUGIN_SHA,
    scope,
    limits:
      `Static source index only. counts.${plural} records distinct trigger names. Steps ` +
      "retain XML order and explicit attributes. The enabled field records the component " +
      "attribute verbatim or null when absent. Deployment, execution order, permission " +
      "checks, service behaviour and transaction outcomes are not inferred or tested.",
    attribution: "Apache OFBiz, Apache Software Foundation. Apache-2.0. Adapted XML declarations.",
    counts,
    files,
    rules,
  };
}

function render(data: Record<string, unknown>, symbol: string): string {
  const lines = [
    "// Generated by apps/web/scripts/extract-ofbiz-services.ts from Apache OFBiz. See catalogue-notices.txt.",
    `export const ${symbol} = {`,
  ];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      lines.push(`  ${key}: [`);
      for (const item of value) {
        lines.push("    " + jsonCompactAscii(item) + ",");
      }
      lines.push("  ],");
    } else {
      lines.push(`  ${key}: ${jsonCompactAscii(value)},`);
    }
  }
  lines.push("};", "");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let cache: string | undefined;
  let check = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun apps/web/scripts/extract/extract-ofbiz-services.ts <cache> [--check]");
      process.exit(0);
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
    console.error("Usage: bun apps/web/scripts/extract/extract-ofbiz-services.ts <cache> [--check]");
    process.exit(2);
  }

  const core = await project(join(cache, "ofbiz/model.tgz"), false);
  const plugins = await project(join(cache, "ofbiz/plugins.tgz"), true);
  for (const [kind, symbol] of Object.entries(EXPORTS) as [ExportKind, string][]) {
    const data = inventory(kind, core[kind], plugins[kind]);
    const text = render(data, symbol);
    const target = join(TARGET, `${symbol}.ts`);
    if (check) {
      if (readFileSync(target, "utf8") !== text) {
        throw new Error(`OFBiz ${kind} rules differ from their sources`);
      }
    } else {
      writeFileSync(target, text, "utf8");
    }
    console.log(kind, JSON.stringify(data.counts));
  }
}

if (import.meta.main) {
  await main();
}
