/**
 * Extract ordered AWS Smithy waiters from the extract-contracts.ts archive.
 *
 * No remote requests, source execution or archive extraction. The ordered matcher
 * union and delay defaults follow https://smithy.io/2.0/additional-specs/waiters.html.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REVISION = "88ab1a994561feb7bb5b19a15c159646b392e552";
const OUTPUT = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "src/catalogue/generated/waiters.ts");
const EXCLUDED = new Set([
  "abuse-signal",
  "account-access",
  "acm",
  "acm-pca",
  "credentialbroker-control",
  "iam",
  "inspector2",
  "macie2",
  "omics",
  "signer",
  "ssm",
]);

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function jsonCompactAscii(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function sortKeysDeep(value: unknown): unknown {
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

function slug(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

type Acceptor = {
  state: string;
  kind: string;
  path: string;
  comparator: string;
  expected: string;
};

type WaiterRow = {
  id: string;
  name: string;
  service: string;
  operation: string;
  publication: string;
  minDelay: number;
  maxDelay: number;
  acceptors: Acceptor[];
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function project(acceptor: any): Acceptor {
  const state = acceptor.state;
  if (state !== "success" && state !== "retry" && state !== "failure") {
    throw new Error(`Invalid acceptor state: ${JSON.stringify(acceptor)}`);
  }
  const matcherEntries = Object.entries(acceptor.matcher ?? {});
  if (matcherEntries.length !== 1) {
    throw new Error(`Invalid matcher union: ${JSON.stringify(acceptor)}`);
  }
  const [kind, rawValue] = matcherEntries[0]!;
  let value: unknown = rawValue;
  let path = "";
  let comparator = "";
  if (kind === "output") {
    const out = rawValue as { path?: string; comparator?: string; expected?: unknown };
    path = out.path ?? "";
    comparator = out.comparator ?? "";
    value = out.expected;
    if (
      !path ||
      !["stringEquals", "booleanEquals", "allStringEquals", "anyStringEquals"].includes(comparator)
    ) {
      throw new Error(`Invalid output matcher: ${JSON.stringify(acceptor)}`);
    }
  } else if (kind === "success" && typeof value === "boolean") {
    value = JSON.stringify(value);
  } else if (kind !== "errorType") {
    throw new Error(`Unsupported matcher kind: ${JSON.stringify(acceptor)}`);
  }
  if (
    typeof value !== "string" ||
    !value ||
    (comparator === "booleanEquals" && value !== "true" && value !== "false")
  ) {
    throw new Error(`Invalid acceptor expected value: ${JSON.stringify(acceptor)}`);
  }
  return { state, kind, path, comparator, expected: value };
}

async function readWaiters(directory: string): Promise<WaiterRow[]> {
  const rows: WaiterRow[] = [];
  const archive = new Bun.Archive(readFileSync(join(directory, "aws.tgz")));
  const files = await archive.files();
  for (const [memberName, file] of files) {
    const slash = memberName.indexOf("/");
    const root = slash === -1 ? memberName : memberName.slice(0, slash);
    const path = slash === -1 ? "" : memberName.slice(slash + 1);
    if (root !== `api-models-aws-${REVISION}`) {
      throw new Error("Unexpected AWS archive revision");
    }
    const match = /^models\/([^/]+)\/service\/[^/]+\/[^/]+\.json$/.exec(path);
    if (!match || EXCLUDED.has(match[1]!)) {
      continue;
    }
    const text = await file.text();
    if (!text.includes("smithy.waiters#waitable")) {
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shapes = JSON.parse(text).shapes as Record<string, any>;
    const services = Object.values(shapes)
      .filter((s) => s.type === "service")
      .map((s) => String(s.traits["aws.api#service"].sdkId));
    if (services.length !== 1) {
      throw new Error(`Expected exactly one service shape in ${path}`);
    }
    const service = services[0]!;
    for (const [operation, shape] of Object.entries(shapes)) {
      if (shape.type !== "operation") continue;
      const waitables = (shape.traits?.["smithy.waiters#waitable"] ?? {}) as Record<string, any>;
      for (const [name, rule] of Object.entries(waitables)) {
        if (
          /scan|keypair|password|credential|certificate|secret|encrypt|genom|malware|exploit|vulnerabil/i.test(
            operation + name,
          )
        ) {
          continue;
        }
        const predicates = (rule.acceptors as unknown[]).map(project);
        const low = (rule.minDelay as number | undefined) ?? 2;
        const high = (rule.maxDelay as number | undefined) ?? 120;
        if (!(1 <= low && low <= high) || !predicates.some((a) => a.state === "success")) {
          throw new Error(`Invalid waiter rule ${name}`);
        }
        rows.push({
          id: "waiter." + slug(`${service} ${name}`),
          name,
          service,
          operation,
          publication: `https://github.com/aws/api-models-aws/blob/${REVISION}/${path}`,
          minDelay: low,
          maxDelay: high,
          acceptors: predicates,
        });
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
      console.log("Usage: bun apps/web/scripts/extract/extract-waiters.ts <directory> [--check]");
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
    console.error("Usage: bun apps/web/scripts/extract/extract-waiters.ts <directory> [--check]");
    process.exit(2);
  }

  const all = (await readWaiters(directory)).sort(
    (a, b) =>
      cmpStr(a.id, b.id) || cmpStr(a.operation, b.operation) || cmpStr(a.publication, b.publication),
  );
  const unique = new Map<string, WaiterRow>();
  for (const row of all) {
    // Keep one source for identical ordered decisions, even if timing differs.
    const key = jsonCompactAscii(sortKeysDeep(row.acceptors));
    if (!unique.has(key)) {
      unique.set(key, row);
    }
  }
  const rows = [...unique.values()];
  if (rows.length === 0 || new Set(rows.map((r) => r.id)).size !== rows.length) {
    throw new Error("Empty projection or conflicting waiter IDs");
  }

  const content =
    "// Generated from AWS Smithy models by apps/web/scripts/extract-waiters.ts.\n" +
    'import type { WaitRule } from "../types.ts";\n\nexport const waiters: WaitRule[] = [\n' +
    rows.map((r) => jsonCompactAscii(r)).join(",\n") +
    "\n];\n";

  if (check) {
    if (!readFileSync(OUTPUT).equals(Buffer.from(content, "utf8"))) {
      throw new Error("Published waiters differ from the pinned models");
    }
  } else {
    writeFileSync(OUTPUT, Buffer.from(content, "utf8"));
  }
  const totalAcceptors = rows.reduce((sum, r) => sum + r.acceptors.length, 0);
  console.log(rows.length, "distinct waiters,", totalAcceptors, "ordered acceptors");
}

if (import.meta.main) {
  await main();
}
