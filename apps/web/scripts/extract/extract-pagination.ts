/**
 * Extract cursor and collection guards from pinned AWS and Google models.
 *
 * Use the cache downloaded by extract-contracts.ts. Archive members are read
 * as JSON only. Keep SDK field names and a stable source location.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SOURCES, category, cmpStr, jsonCompactAscii, models, slug } from "./extract-contracts.ts";

const output = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "src/catalogue/generated/pagination.ts");

// A page adapter normalises a finite list, never a stream, map or offset query.
// Exclude sensitive data paths, diagnostic tools and credential administration.
const exclude =
  /dnskeys|credential|password|secret|keypair|accesskey|apikey|privatekey|certificat|genom|omics|sequenceread|sequencefile|biolog|penetration|vulnerab|scanner|malware|exploit|bruteforce|reconnaissance|decrypt|encrypt|inspector|hsm|identitystore|cloudidentity|guardduty|securityhub|websecurity|signin|sessiontoken|logevents|scanresults|impersonat|healthrecord|patient/i;

type PageExtraction = [string, string[], string, string, string, boolean, string, string[]];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* aws(model: any): Generator<PageExtraction> {
  const shapes = (model.shapes ?? {}) as Record<string, any>;
  for (const [name, op] of Object.entries(shapes)) {
    const traits = (op.traits ?? {}) as Record<string, any>;
    const rule = traits["smithy.api#paginated"];
    if (op.type !== "operation" || !rule || "smithy.api#deprecated" in traits) {
      continue;
    }
    const opName = name.includes("#") ? name.slice(name.indexOf("#") + 1) : "";
    if (!/^(List|Describe|Get|Search)/.test(opName)) {
      continue;
    }
    const params = (shapes[op.input?.target]?.members ?? {}) as Record<string, any>;
    const result = (shapes[op.output?.target]?.members ?? {}) as Record<string, any>;
    const request = rule.inputToken as string | undefined;
    const response = rule.outputToken as string | undefined;
    const items = rule.items as string | undefined;
    if (!request || !response || !items || !(request in params) || !(response in result) || !(items in result)) {
      continue;
    }
    const kind = (v: any): string => {
      const target = String(v.target);
      const shape = shapes[target];
      if (shape && typeof shape.type === "string") return shape.type;
      const hashIdx = target.indexOf("#");
      return (hashIdx === -1 ? "" : target.slice(hashIdx + 1)).toLowerCase();
    };
    if (kind(params[request]) !== "string" || kind(result[response]) !== "string" || kind(result[items]) !== "list") {
      continue;
    }
    // Additional exit conditions and streaming/tail cursors need their own policy.
    if (
      Object.keys(result).some((k) =>
        /^(ismore|hasmore|istruncated|truncated|moreresults|partial|incomplete|moredata)/i.test(k),
      )
    ) {
      continue;
    }
    const required = Object.entries(params)
      .filter(([, v]) => "smithy.api#required" in (v.traits ?? {}))
      .map(([k]) => k);
    const must = "smithy.api#required" in (result[items].traits ?? {});
    yield [name, required, request, response, items, must, (rule.pageSize as string | undefined) ?? "", []];
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* google(model: any): Generator<PageExtraction> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function* methods(node: any): Generator<any> {
    for (const m of Object.values(node.methods ?? {})) yield m;
    for (const group of Object.values(node.resources ?? {})) yield* methods(group);
  }
  for (const op of methods(model)) {
    if (op.deprecated || op.httpMethod !== "GET" || !String(op.id).endsWith(".list")) {
      continue;
    }
    const params = (op.parameters ?? {}) as Record<string, any>;
    const result = (model.schemas?.[op.response?.$ref]?.properties ?? {}) as Record<string, any>;
    if (params.pageToken?.type !== "string" || result.nextPageToken?.type !== "string") {
      continue;
    }
    const partial = [
      "unreachable",
      "unreachableLocations",
      "unreachableResources",
      "failedLocations",
      "incompleteSearch",
    ].filter((k) => k in result);
    const arrays = Object.entries(result)
      .filter(([k, v]) => v?.type === "array" && !partial.includes(k))
      .map(([k]) => k);
    if (arrays.length !== 1 || "nextSyncToken" in result) {
      continue;
    }
    const required = Object.entries(params)
      .filter(([, v]) => Boolean(v?.required))
      .map(([k]) => k);
    const size = ["pageSize", "maxResults"].find((key) => key in params) ?? "";
    yield [String(op.id), required, "pageToken", "nextPageToken", arrays[0]!, false, size, partial];
  }
}

type PageRule = {
  id: string;
  publication: string;
  required: string[];
  inputToken: string;
  outputToken: string;
  items: string;
  mandatory: boolean;
  pageSize: string;
  partial: string[];
};

type PaginationRow = [string, string, string, string, PageRule];

async function project(cache: string): Promise<PaginationRow[]> {
  const rows: PaginationRow[] = [];
  const seen = new Set<string>();
  const excludedServices = new Set(["iam", "kms", "ssm", "acm", "macie", "cloudkms"]);

  for (const [src, extract] of [
    ["aws", aws],
    ["google", google],
  ] as const) {
    const [publisher, repo, sha] = SOURCES[src]!;
    for await (const [filename, model] of models(cache, src)) {
      const service = src === "aws" ? filename.split("/")[1]! : String(model.name);
      if (exclude.test(service) || excludedServices.has(service)) {
        continue;
      }
      for (const [op, required, request, response, items, must, size, partial] of extract(model)) {
        if (required.includes(request) || exclude.test([op, items, ...required].join(" "))) {
          continue;
        }
        // Exclude equivalent decision signatures across vendors, versions
        // and names. The operation and service are not part of this key.
        required.sort(cmpStr);
        const fields = [...required, request, response, items, size, ...partial];
        if (fields.some((f) => !/^[A-Za-z0-9_.-]*$/.test(f))) {
          continue;
        }
        const signature = JSON.stringify([required, request, response, items, must, size, partial]).toLowerCase();
        if (seen.has(signature)) {
          continue;
        }
        seen.add(signature);
        const dotIdx = op.indexOf(".");
        const name =
          src === "aws"
            ? op.split("#").at(-1)!
            : `${model.version} ${dotIdx === -1 ? "" : op.slice(dotIdx + 1)}`;
        const ident = "pages." + slug(`${src} ${service} ${name}`);
        const url = `https://github.com/${repo}/blob/${sha}/${filename}`;
        const rule: PageRule = {
          id: ident,
          publication: url,
          required,
          inputToken: request,
          outputToken: response,
          items,
          mandatory: must,
          pageSize: size,
          partial,
        };
        rows.push([publisher, service, category(src, service, op), op, rule]);
      }
    }
  }
  return rows;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let directory: string | undefined;
  let check = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun apps/web/scripts/extract/extract-pagination.ts <directory> [--check]");
      process.exit(0);
    } else if (arg === "--check") {
      check = true;
    } else if (!arg.startsWith("-") && !directory) {
      directory = resolve(arg);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!directory) {
    console.error("Usage: bun apps/web/scripts/extract/extract-pagination.ts <directory> [--check]");
    process.exit(2);
  }

  const rows = (await project(directory)).sort((a, b) => cmpStr(a[4].id, b[4].id));
  const idCounts = new Map<string, number>();
  for (const row of rows) {
    const id = row[4].id;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const maxCount = Math.max(0, ...idCounts.values());
  if (rows.length === 0 || maxCount > 1) {
    const top = [...idCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    throw new Error(`Empty projection or duplicate IDs: ${JSON.stringify(top)}`);
  }

  let text =
    "// Generated by apps/web/scripts/extract-pagination.ts from pinned service models.\n" +
    'import type { PageRule } from "../types.ts";\n' +
    "export const pagination: [string, string, string, string, PageRule][] = [];\n";
  // Bound TypeScript inference on the large table of distinct literal records.
  for (let i = 0; i < rows.length; i += 100) {
    text +=
      "pagination.push(\n" +
      rows
        .slice(i, i + 100)
        .map((row) => jsonCompactAscii(row))
        .join(",\n") +
      "\n);\n";
  }

  if (check) {
    if (readFileSync(output, "utf8") !== text) {
      throw new Error("Page rules differ from their pinned models");
    }
  } else {
    writeFileSync(output, text, "utf8");
  }

  const byPublisher: Record<string, number> = {};
  for (const row of rows) {
    byPublisher[row[0]] = (byPublisher[row[0]] ?? 0) + 1;
  }
  console.log(byPublisher, rows.length);
}

if (import.meta.main) {
  await main();
}
