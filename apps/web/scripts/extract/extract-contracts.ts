/**
 * Project versioned API specifications onto the command/receipt boundary.
 *
 * No credentials, requests to providers, or executable code from a source tree.
 * The script works offline given the pinned archives. See docs/catalogue.md.
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const SOURCES: Record<string, [string, string, string]> = {
  seller: ["Amazon Selling Partner", "amzn/selling-partner-api-models", "036245af936731d2e4157d04ad1af93671988b69"],
  adyen: ["Adyen", "Adyen/adyen-openapi", "80459a281fe4e41a5d81e5ff4545196fac04a3f6"],
  stripe: ["Stripe", "stripe/openapi", "c5e0ff9a895ac37de637b4f97ff0c0df47c86a5a"],
  meraki: ["Cisco Meraki", "meraki/openapi", "fb8015cc0f90d2c687af9ff0a7b2d13a672a4db6"],
  xero: ["Xero", "XeroAPI/Xero-OpenAPI", "154bf85f474d233d4d65d224690774e5e2504b95"],
  twilio: ["Twilio", "twilio/twilio-oai", "a3e114330c3a24cf88118553ce9d4c69b7c0b67c"],
  google: ["Google", "googleapis/google-api-go-client", "a5326bf20360a5360177851704aa3bced6e87985"],
  aws: ["AWS", "aws/api-models-aws", "88ab1a994561feb7bb5b19a15c159646b392e552"],
};

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function jsonCompactAscii(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function partition(value: string, sep: string): [string, string, string] {
  const idx = value.indexOf(sep);
  if (idx === -1) return [value, "", ""];
  return [value.slice(0, idx), sep, value.slice(idx + sep.length)];
}

function compareNumTuples(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function* models(base: string, src: string): AsyncGenerator<[string, any]> {
  if (src === "stripe") {
    yield ["openapi/spec3.json", JSON.parse(readFileSync(join(base, "stripe.spec.json"), "utf8"))];
    return;
  }
  const archive = new Bun.Archive(readFileSync(join(base, `${src}.tgz`)));
  const files = await archive.files();
  for (const [memberName, file] of files) {
    const [, , path] = partition(memberName, "/");
    if (!path) continue;
    if (src === "xero" && /^xero[-_][^/]+\.yaml$/.test(path)) {
      // Parse untrusted YAML in safe mode.
      yield [path, Bun.YAML.parse(await file.text())];
    } else if (
      path.endsWith(".json") &&
      (((src === "seller" || src === "aws") && path.startsWith("models/")) ||
        (src === "adyen" && path.startsWith("json/")) ||
        (src === "meraki" && path === "openapi/spec3.json") ||
        (src === "twilio" && path.startsWith("spec/json/")) ||
        (src === "google" && /^[^/]+\/v\d+\/[^/]+-api\.json$/.test(path)))
    ) {
      yield [path, JSON.parse(await file.text())];
    }
  }
}

export function category(src: string, service: string, op: string): string {
  if (src === "seller") {
    return /shipment|fulfillment|shipping|warehouse|inbound|delivery|packing|transport/i.test(op)
      ? "Logistics"
      : "E-commerce";
  }
  if (src === "meraki") return "Networking";
  if (src === "xero") return service.includes("payroll") ? "Payroll" : "Accounting";
  if (src === "stripe" || src === "adyen") {
    if (/tax|invoice|creditnote|accounting/i.test(op)) return "Accounting";
    if (/subscription|usage|meter|plan/i.test(op)) return "Software subscriptions";
    if (/checkout|promotion|shipping|coupon|product|price|cart/i.test(op)) return "E-commerce";
    return "Payments";
  }
  if (src === "twilio") return "Telecommunications";

  const rules: [string, RegExp][] = [
    ["Networking", /route-53|global-accelerator|api-gateway|app-mesh|direct-connect|interconnect|^domains$|internetmonitor|elasticloadbalancing|^elb/i],
    ["Cybersecurity", /acm-pca|^privateca|^dlp$|pca-connector|^acm$|signer|verifiedaccess/i],
    ["Healthcare administration", /medical-imaging|healthlake|healthcare|connecthealth/i],
    ["Media", /dfareporting|realtimebidding|searchads|doubleclick|rtbfabric|blogger|games|gamelift/i],
    ["Logistics", /supplychain/i],
    ["Software delivery", /codeconnections|developerconnect|devops-agent|cloudbuild|^container$|^testing$|^imagebuilder/i],
    ["Finance operations", /bcm-dashboards/i],
    ["Marketplaces", /retail|authorizedbuyersmarketplace|^marketplace|cloudchannel/i],
    ["Data platforms", /kafkaconnect|firebasedataconnect|timestream|^emr|firestore|^mq$|^eventbridge|^schemas|^pipes$/i],
    ["Enterprise software", /^gmail$|^connectors$|^workflowexecutions|^ssm-guiconnect|^service-catalog|^customer-profiles/i],
    ["Machine learning", /^sagemaker|^ml$|documentai|elementalinference/i],
    ["Media", /media|video|streaming|ivs|transcoder|broadcast|youtube|livestream|elastictranscoder|chime|nimble|deadline|interactivevideo/i],
    ["Telecommunications", /connect|voice|pinpoint|enduser|sip|telecom|contactcenter|dialogflow|chat|workmail|^ses|messaging|sms|mailmanager|wickr/i],
    ["Earth observation", /earthengine|groundstation|geospatial|lookoutvision|location|maps|routes/i],
    ["Industrial IoT", /iot|twinmaker|sitewise|greengrass|fleetwise|robomaker|lookoutequipment/i],
    ["Healthcare administration", /healthlake|healthcare|medicalimaging|healthimaging/i],
    ["Networking", /network|vpc|privateca|directconnect|route53|dns|loadbalanc|interconnect|cloudfront|globalaccelerator|appmesh|servicedirectory|apigateway|serviceconnect|cloudwan|apigee|servicediscovery/i],
    ["Cybersecurity", /security|guardduty|waf|accessanalyzer|firewall|inspector|identity|shield|audit|cognito|sso|accesscontextmanager|verifiedpermissions|detective|iam|macie|workspacesweb|fraud|assuredworkloads|cloudtrail/i],
    ["Data platforms", /bigquery|glue|athena|elasticmapreduce|redshift|databrew|kinesis|dms|firehose|data|lake|sql|dataplex|db|document|kafka|search|elasticache|opensearch|rds|cache|graph|spanner|redis|alloy|memory|pubsub|quicksight|table|looker|analytic|msk|migration|neptune|sqs|dax/i],
    ["Machine learning", /sagemaker|bedrock|forecast|aiplatform|automl|vertex|personalize|rekognition|textract|comprehend|^lex|translate|speech|^ai|polly|discoveryengine|machinelearning|transcribe|model|deepracer|kendra|agent/i],
    ["Software delivery", /code|artifact|deploy|cloudbuild|container|ecr|devops|developer|cloud9|cloudformation|proton|devicefarm|monitoring|cloudwatch|observability|logging|xray|grafana|trace|appconfig|config|cloudcontrol|appsync|appengine|firebase/i],
    ["Storage and recovery", /backup|elasticfilesystem|filestore|storage|s3|fsx|transfer|vault|glacier|datasync|efs|snowball|drs|recovery/i],
    ["Marketplaces", /marketplace|product|merchant|retail|shopping|commerce|businessprofile|seller|partner/i],
    ["Education", /classroom|education/i],
    ["Finance operations", /billing|billingconductor|cost|tax|payments|pricing|finspace|budgets|invoic|saving|purchase|advisory/i],
    ["Enterprise software", /workspaces|workdocs|workflows|workspace|directory|appflow|appfabric|honeycode|admin|license|calendar|drive|sheets|gmail|forms|tasks|slides|docs|groups|people|meet|organizations|servicecatalog|support|reseller|chrome|mobile|android/i],
  ];
  for (const [name, pattern] of rules) {
    if (pattern.test(service)) return name;
  }
  return "Cloud infrastructure";
}

export function words(text: string): string {
  return text
    .replace(/[^A-Za-z0-9]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

export function slug(text: string): string {
  return words(text).toLowerCase().split(/\s+/).filter(Boolean).join("-");
}

// Select mutations with a concrete precondition and an observable result.
// Exclude diagnostics, secrets and access/credential operations from the library.
function eligible(name: string): boolean {
  const cleaned = name.replaceAll("-", "");
  return (
    !/^(get|describe|list|search|query|read|test|validate|check|lookup|scan|find|preview|simulate|verify|batchget|head|batchdescribe|fetch|detect|estimate|predict|recommend|suggest|filter|select|generatepresigned|dryrun|evaluate|explain|analyze|analyse|compare)|password|credential|secret|accesskey|apikey|privatekey|publickey|keypair|generatetoken|authtoken|bearertoken|sessiontoken|signingkey|decrypt|encrypt|exploit|vulnerabil|penetration|malware|impersonat|attack|biological|genomic|sequencegen|ransomware/i.test(
      cleaned,
    ) && name.length > 3
  );
}

type ProjectedOp = {
  src: string;
  file: string;
  industry: string;
  service: string;
  name: string;
  section: string;
  required: string[];
  receipts: string[];
  success: string;
  errors: string[];
  token: string;
  tracking: boolean;
  status: string;
  values: string[];
};

function* emit(
  src: string,
  file: string,
  service: string,
  name: string,
  section: string,
  requiredIn: string[],
  output: Record<string, unknown>,
  success: string,
  errors: string[] = [],
  token = "",
  tracking = false,
  enums?: Record<string, unknown[]>,
): Generator<ProjectedOp> {
  if (
    /omics|testcard|preview|websecurityscanner|kms|cloudhsm|payment-cryptography|iotsecuretunneling|cloudshell|codeguru-security|inspector|fis$/i.test(
      service,
    )
  ) {
    return;
  }
  if (
    /sandbox|probe|^startscan|scanner|scanning|onDemandScan|AuthSession|AdminInitiateAuth|AuthChallenge|AccountTakeover|bruteforce|TestCard|ActivateKey|SigningCertificate|login|impersonate|initiateauth|reconnaissance|keymaterial|ExecCommand|RunCommand|SendCommand|StartSession|StartSSO|StartSSH/i.test(
      name,
    )
  ) {
    return;
  }
  const required = [...new Set(requiredIn)].sort(cmpStr);
  const outputKeys = Object.keys(output);
  if (
    required.length === 0 ||
    outputKeys.length === 0 ||
    !success ||
    !eligible(name.split(".").at(-1)!) ||
    !eligible("op" + service + name) ||
    !/^[a-zA-Z0-9.:-]+$/.test(name.replaceAll("_", ""))
  ) {
    return;
  }
  if (required.some((k) => !/^[\w.:-]+$/.test(k))) {
    return;
  }
  if (required.some((k) => /password|secret|privatekey|credential|authtoken|accesskey/i.test(k))) {
    return;
  }
  // The adapter may require stronger evidence than the wire protocol. Only
  // individual response members declared in the source may serve as witnesses.
  let status = "";
  let values: string[] = [];
  for (const [field, cases] of Object.entries(enums ?? {})) {
    if (
      /(state|status|resultcode)$/i.test(field) &&
      Array.isArray(cases) &&
      cases.length >= 2 &&
      cases.length <= 64 &&
      cases.every((v): v is string => typeof v === "string" && v.length > 0)
    ) {
      status = field;
      values = cases;
      break;
    }
  }
  let fields = outputKeys
    .filter(
      (f) =>
        /^[a-zA-Z_][\w.:-]*$/.test(f) &&
        !/password|token|secret|keymaterial|credential|url|privatekey|^links$|^errors?$|^warnings?$|metadata|^message$/i.test(
          f,
        ),
    )
    .sort((a, b) => {
      const aPrefer = /(id|arn|sid|ref|number|name|state|status|version|etag|reference)$/i.test(a) ? 0 : 1;
      const bPrefer = /(id|arn|sid|ref|number|name|state|status|version|etag|reference)$/i.test(b) ? 0 : 1;
      return aPrefer - bPrefer || a.length - b.length || cmpStr(a, b);
    });
  if (fields.length === 0) return;
  if (tracking) fields = ["name"];
  if (status) fields = [status, ...fields.filter((f) => f !== status)];
  yield {
    src,
    file,
    industry: category(src, service, name),
    service,
    name,
    section,
    required,
    receipts: fields.slice(0, 5),
    success: String(success),
    errors: [...new Set(errors)].sort(cmpStr).slice(0, 8),
    token,
    tracking,
    status,
    values,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* smithy(path: string, doc: any): Generator<ProjectedOp> {
  const shapes = doc.shapes as Record<string, any>;
  const service = path.split("/")[1]!;
  for (const [key, op] of Object.entries(shapes)) {
    const traits = (op.traits ?? {}) as Record<string, unknown>;
    if (op.type !== "operation" || "smithy.api#readonly" in traits || "smithy.api#deprecated" in traits) {
      continue;
    }
    const name = key.split("#").at(-1)!;
    const inputs = (shapes[op.input.target]?.members ?? {}) as Record<string, any>;
    const output = (shapes[op.output.target]?.members ?? {}) as Record<string, any>;
    const required = Object.entries(inputs)
      .filter(([, f]) => "smithy.api#required" in (f.traits ?? {}))
      .map(([k]) => k);
    const token =
      Object.entries(inputs).find(([, f]) => "smithy.api#idempotencyToken" in (f.traits ?? {}))?.[0] ?? "";
    const enums: Record<string, unknown[]> = {};
    for (const [k, member] of Object.entries(output)) {
      const field = shapes[member.target] ?? {};
      if (field.type === "enum") {
        enums[k] = Object.entries(field.members as Record<string, any>).map(
          ([label, v]) => v.traits?.["smithy.api#enumValue"] ?? label,
        );
      } else if (field.traits && "smithy.api#enum" in field.traits) {
        enums[k] = (field.traits["smithy.api#enum"] as { value: unknown }[]).map((v) => v.value);
      }
    }
    // Bind to the SDK response shape for all Smithy transports.
    const errors = ((op.errors ?? []) as { target: string }[]).map((e) => e.target.split("#").at(-1)!);
    yield* emit(
      "aws",
      path,
      service,
      name,
      key,
      required,
      output,
      String(op.output.target).split("#").at(-1)!,
      errors,
      token,
      false,
      enums,
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* discovery(path: string, doc: any): Generator<ProjectedOp> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function* methods(node: any): Generator<any> {
    for (const m of Object.values(node.methods ?? {})) yield m;
    for (const child of Object.values(node.resources ?? {})) yield* methods(child);
  }
  for (const method of methods(doc)) {
    if (method.deprecated || !["POST", "PUT", "PATCH", "DELETE"].includes(method.httpMethod)) {
      continue;
    }
    const name = partition(String(method.id), ".")[2];
    const output = (method.response?.$ref as string | undefined) ?? "";
    const fields = (doc.schemas?.[output]?.properties ?? {}) as Record<string, any>;
    const tracking = ["done", "name", "error", "response"].every((k) => k in fields);
    const required = Object.entries((method.parameters ?? {}) as Record<string, any>)
      .filter(([, v]) => Boolean(v.required))
      .map(([key]) => key);
    const body = (doc.schemas?.[method.request?.$ref ?? ""] ?? {}) as Record<string, any>;
    for (const [key, v] of Object.entries((body.properties ?? {}) as Record<string, any>)) {
      const annReq = (v.annotations?.required ?? []) as string[];
      if (annReq.includes(method.id)) {
        required.push("body." + key);
      }
    }
    const enums: Record<string, unknown[]> = {};
    for (const [k, v] of Object.entries(fields)) {
      enums[k] = (v.enum ?? []) as unknown[];
    }
    const section = `${method.httpMethod} ${method.path}`;
    yield* emit("google", path, doc.name, name, section, required, fields, output, [], "", tracking, enums);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function* openapi(src: string, path: string, doc: any): Generator<ProjectedOp> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const deref = (obj: any): any => {
    if (obj && typeof obj === "object" && "$ref" in obj) {
      const ref = String(obj.$ref);
      if (!ref.startsWith("#/")) return {};
      let cur = doc;
      for (const key of ref.slice(2).split("/")) {
        cur = cur && typeof cur === "object" ? (cur[key] ?? {}) : {};
      }
      return cur;
    }
    return obj ?? {};
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const schema = (node: any): any => {
    const contents = (node?.content ?? {}) as Record<string, any>;
    const firstValue = Object.values(contents)[0];
    const value = contents["application/json"] ?? firstValue ?? node;
    return deref(value?.schema ?? {});
  };
  const stem = basename(path, extname(path));
  let service = stem.replace(/[-_](v?\d+.*)$/, "");
  if (src === "stripe") service = "Stripe";
  if (src === "meraki") service = "Dashboard";

  for (const [route, block] of Object.entries((doc.paths ?? {}) as Record<string, any>)) {
    for (const [verb, op] of Object.entries(block as Record<string, any>)) {
      if (!["post", "put", "patch", "delete"].includes(verb) || op?.deprecated || !op?.operationId) {
        continue;
      }
      const name = String(op.operationId);
      if (/test_helpers|\/sandbox|^\/v2\/core\/events/i.test(route)) continue;
      const parameters = [...(block.parameters ?? []), ...(op.parameters ?? [])].map(deref);
      let body = schema(deref(op.requestBody ?? {}));
      const required: string[] = [];
      let token = "";
      for (const param of parameters) {
        if (param.in === "body") {
          body = schema(param);
        } else if (String(param.name ?? "").toLowerCase() === "idempotency-key") {
          token = String(param.name);
        } else if (param.required && ["query", "path", "header"].includes(param.in)) {
          required.push(String(param.name));
        }
      }
      for (const field of (body.required ?? []) as string[]) {
        required.push("body." + field);
      }
      const responses = (op.responses ?? {}) as Record<string, any>;
      const codes = Object.keys(responses)
        .filter((k) => /^20[012]$/.test(k))
        .sort(cmpStr);
      if (codes.length === 0) continue;
      const output = (schema(deref(responses[codes[0]!])).properties ?? {}) as Record<string, any>;
      if (Object.keys(output).length === 0) continue;
      const enums: Record<string, unknown[]> = {};
      for (const [k, v] of Object.entries(output)) {
        enums[k] = (deref(v).enum ?? []) as unknown[];
      }
      const errors = Object.keys(responses).filter((k) => /^[45][0-9]{2}$/.test(k));
      yield* emit(
        src,
        path,
        service,
        name,
        `${verb.toUpperCase()} ${route}`,
        required,
        output,
        codes[0]!,
        errors,
        token,
        false,
        enums,
      );
    }
  }
}

async function collect(base: string): Promise<ProjectedOp[]> {
  const out: ProjectedOp[] = [];
  for (const src of Object.keys(SOURCES)) {
    // Ignore superseded API revisions and preview builds.
    const byName = new Map<string, [number[], ProjectedOp]>();
    for await (const [path, doc] of models(base, src)) {
      const items =
        src === "aws" ? smithy(path, doc) : src === "google" ? discovery(path, doc) : openapi(src, path, doc);
      const rev = (path.match(/\d+/g) ?? []).map(Number);
      for (const item of items) {
        const key = `${src === "aws" || src === "google" ? item.service : ""}\0${slug(item.name)}`;
        const prev = byName.get(key);
        if (!prev || compareNumTuples(rev, prev[0]) > 0) {
          byName.set(key, [rev, item]);
        }
      }
    }
    for (const [, item] of byName.values()) {
      out.push(item);
    }
  }
  return out;
}

function select(rows: ProjectedOp[]): ProjectedOp[] {
  const scoreOf = (row: ProjectedOp): number => {
    const verb = (words(row.name.split(".").at(-1)!).split(" ")[0] ?? "").toLowerCase();
    let score = 2 * Math.min(4, row.required.length) + Math.min(3, row.receipts.length);
    score += 8 * (row.token ? 1 : 0) + 8 * (row.status ? 1 : 0) + 4 * (row.tracking ? 1 : 0);
    score += 5 * (!["create", "delete", "update", "patch", "put", "insert"].includes(verb) ? 1 : 0);
    return score;
  };

  const ranked = [...rows].sort((a, b) => {
    const diff = scoreOf(b) - scoreOf(a);
    if (diff !== 0) return diff;
    return cmpStr(a.src, b.src) || cmpStr(a.service, b.service) || cmpStr(a.name, b.name);
  });

  const selected: ProjectedOp[] = [];
  const seen = new Set<string>();
  for (const row of ranked) {
    // A distinct service name, URL, ID or API release is insufficient.
    // Compare actual guard and receipt sets in addition to action identity.
    const guard = row.required.map((s) => s.toLowerCase());
    const result = row.receipts.map((s) => s.toLowerCase());
    const signature = JSON.stringify([guard, result, row.tracking, row.values, Boolean(row.token)]);
    if (seen.has(signature)) continue;
    seen.add(signature);
    selected.push(row);
  }
  return selected.sort(
    (a, b) => cmpStr(a.src, b.src) || cmpStr(a.service, b.service) || cmpStr(a.name, b.name),
  );
}

function render(rows: ProjectedOp[]): string {
  // Keep publication metadata separate so repeated endpoints share one URL.
  const publications = new Map<string, [number, string, string]>();
  const entries: unknown[][] = [];
  for (const row of rows) {
    const [publisher, repo, sha] = SOURCES[row.src]!;
    const url = `https://github.com/${repo}/blob/${sha}/${row.file}`;
    let source = publications.get(url);
    if (!source) {
      source = [publications.size, publisher, row.service];
      publications.set(url, source);
    }
    const operation = row.name;
    const identifier = `${row.src}.${slug(`${row.service} ${operation}`)}`;
    entries.push([
      identifier,
      source[0],
      row.industry,
      operation,
      row.section,
      row.required,
      row.token,
      row.success,
      row.receipts,
      row.errors,
      row.tracking,
      row.status,
      row.values,
    ]);
  }
  assert.equal(new Set(entries.map((e) => e[0])).size, entries.length);
  const lines = (list: unknown[][]) => list.map((row) => jsonCompactAscii(row)).join(",\n");
  const files = [...publications.entries()].map(([url, [, publisher, service]]) => [
    publisher,
    service,
    url,
  ]);
  return (
    "// Derived factual fields only. Rebuild with apps/web/scripts/extract-contracts.ts.\n" +
    "export const publications: string[][] = [\n" +
    lines(files) +
    "\n];\n" +
    "export const operations: [string, number, string, string, string, string[], string, string, string[], string[], boolean, string, string[]][] = [\n" +
    lines(entries) +
    "\n];\n"
  );
}

function countBy<T>(rows: T[], keyFn: (row: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = keyFn(row);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let directory: string | undefined;
  let download = false;
  let check = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun apps/web/scripts/extract/extract-contracts.ts <directory> [--download] [--check]");
      process.exit(0);
    } else if (arg === "--download") {
      download = true;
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
    console.error("Usage: bun apps/web/scripts/extract/extract-contracts.ts <directory> [--download] [--check]");
    process.exit(2);
  }

  if (download) {
    mkdirSync(directory, { recursive: true });
    for (const [key, [, repo, sha]] of Object.entries(SOURCES)) {
      const file = key === "stripe" ? join(directory, "stripe.spec.json") : join(directory, `${key}.tgz`);
      const url =
        key === "stripe"
          ? `https://raw.githubusercontent.com/${repo}/${sha}/openapi/spec3.json`
          : `https://codeload.github.com/${repo}/tar.gz/${sha}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) {
        throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
      }
      writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    }
  }

  const selection = select(await collect(directory));
  console.log(countBy(selection, (r) => r.src));
  console.log(countBy(selection, (r) => r.industry));
  const data = render(selection);
  const output = join(ROOT, "src/catalogue/generated/operations.ts");
  if (check) {
    if (readFileSync(output, "utf8") !== data) {
      throw new Error("Published operations differ from the source projections");
    }
  } else {
    writeFileSync(output, data, "utf8");
  }
}

if (import.meta.main) {
  await main();
}
