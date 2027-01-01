import { ofbizModel as model } from "../catalogue/generated/ofbizTables.ts";
import { ofbizServices } from "../catalogue/generated/ofbizServices.ts";
import { ofbizEntities } from "../catalogue/generated/ofbizEntities.ts";

const route = "/statecharts/catalogue/ofbiz";
const limit = 25;
const kinds = {
  all: "All records", moves: "Status moves", types: "Status types",
  statuses: "Status IDs", services: "Service ECAs", entities: "Entity ECAs",
};
const scopes = {core: "Core", plugin: "Optional plugins", example: "Examples", disabled: "Disabled components"};
type Kind = Exclude<keyof typeof kinds, "all">;
type Row = {
  kind: Kind;
  title: string;
  detail: string;
  sources: {name: string; url: string; plugin: boolean}[];
  example?: boolean;
  disabled?: boolean;
  attributes?: string;
  steps?: string[];
};
const items: Record<string, {files: number[]; type: string}> = model.items;
const types: Record<string, {file: number; name: string; parent: string | null}> = model.types;
function source(index: number) {
  const {path, url, module} = model.files[index];
  return {name: path.split("/").pop()!, url, plugin: module !== "framework"};
}
function typeName(id: string) {
  return id + " · " + types[id].name;
}

type Rule = {
  component: string; enabled: string | null; plugin: boolean; example: boolean;
  service?: string; entity?: string; reader?: string; operation?: string;
  event: string; url: string; file: string; line: number; attributes: object;
  steps: readonly {kind: string; line: number; attributes: object}[];
};
function attributes(values: object) {
  return Object.entries(values).map(([key, value]) => key + "=" + JSON.stringify(value)).join(" ");
}
function declaration(rule: Rule): Row {
  return {
    kind: rule.service ? "services" : "entities",
    title: rule.service ?? rule.entity!,
    detail: [rule.component, rule.event, rule.operation, rule.reader && "Reader " + rule.reader].filter(Boolean).join(" · "),
    sources: [{name: rule.file.split("/").pop() + ":" + rule.line, url: rule.url, plugin: rule.plugin}],
    example: rule.example, disabled: rule.enabled === "false",
    attributes: attributes(rule.attributes),
    steps: rule.steps.map(step => "L" + step.line + " " + step.kind + " " + attributes(step.attributes)),
  };
}
const rows: Row[] = [];
for (const {before, after, file} of model.changes) {
  const from = items[before].type;
  const to = items[after].type;
  rows.push({kind: "moves", title: before + " → " + after, sources: [source(file)],
    detail: from === to ? typeName(from) : typeName(from) + " → " + typeName(to)});
}
for (const [id, {file, name, parent}] of Object.entries(types)) {
  const count = Object.values(items).filter(item => item.type === id).length;
  rows.push({kind: "types", title: id, sources: [source(file)],
    detail: name + " · " + count + (count === 1 ? " status" : " statuses") + (parent ? " · Parent " + parent : "")});
}
for (const [id, {type, files}] of Object.entries(items)) {
  const incoming = model.changes.filter(move => move.after === id).length;
  const outgoing = model.changes.filter(move => move.before === id).length;
  const moves = incoming || outgoing ? incoming + " incoming · " + outgoing + " outgoing" : "No listed moves";
  rows.push({kind: "statuses", title: id, sources: files.map(source), detail: typeName(type) + " · " + moves});
}
rows.push(...ofbizServices.rules.map(declaration), ...ofbizEntities.rules.map(declaration));
const index = rows.map(row => ({
  row, text: [row.title, row.detail, row.attributes, ...row.steps ?? [], ...row.sources.map(s => s.name)].join(" ").toLowerCase(),
}));

export function ofbizPage(request: Request) {
  const params = new URL(request.url).searchParams;
  const invalid = (): never => { throw new Response("Invalid OFBiz filter", {status: 400}); };
  for (const key of params.keys()) {
    if (!["kind", "scope", "q", "offset"].includes(key) || params.getAll(key).length !== 1) invalid();
  }
  const kind = params.get("kind") ?? "all";
  const scope = params.get("scope") ?? "";
  const search = params.get("q") ?? "";
  const start = params.get("offset") ?? "0";
  if (!Object.hasOwn(kinds, kind) || (scope && !Object.hasOwn(scopes, scope))
    || search.length > 256 || /[\x00-\x1f\x7f]/.test(search) || !/^(0|[1-9]\d{0,5})$/.test(start)) invalid();
  const offset = Number(start);
  const q = search.trim();
  const terms = q.toLowerCase().split(/\s+/);
  const matches = index.filter(({row, text}) => {
    if (scope === "example" && !row.example || scope === "disabled" && !row.disabled) return false;
    if (scope === "plugin" && !row.sources.some(s => s.plugin)) return false;
    if (scope === "core" && !row.sources.some(s => !s.plugin)) return false;
    return terms.every(term => text.includes(term));
  }).map(({row}) => row);
  const subset = (key: string) => key === "all" ? matches : matches.filter(row => row.kind === key);
  const selected = subset(kind);
  const total = selected.length;
  if (offset % limit || (offset && offset >= total)) invalid();
  function link(key: string, position = 0) {
    const query = new URLSearchParams();
    if (key !== "all") query.set("kind", key);
    if (q) query.set("q", q);
    if (scope) query.set("scope", scope);
    if (position) query.set("offset", String(position));
    return route + (query.size ? "?" + query : "");
  }
  return {
    version: model.version, query: {kind, scope, q, offset}, total, title: kinds[kind as keyof typeof kinds],
    scopes: Object.entries(scopes).map(([key,label])=>({key,label})),
    suggestions: ["ORDER_APPROVED", "createPerson", "ElectronicText"].map(term=>({term,href:route+"?q="+term})),
    tabs: Object.entries(kinds).map(([key, title]) => ({key, title, href: link(key), count: subset(key).length})),
    results: selected.slice(offset, offset + limit).map(row => ({...row, label: kinds[row.kind]})),
    prev: offset ? link(kind, offset - limit) : null,
    next: offset + limit < total ? link(kind, offset + limit) : null,
  };
}
