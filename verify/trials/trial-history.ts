#!/usr/bin/env bun
/** Stream independent expectations and two recorded histories. Never dispatch work. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const END = Symbol("END");

export const FIELDS = [
  "input",
  "tick_ns",
  "state",
  "revision",
  "commands",
  "payloads",
  "attempts",
  "timers",
  "signals",
  "children",
  "receipts",
] as const;

export const EXTRA = [
  "outcome",
  "audit",
  "requests",
  "effects",
  "operator",
  "schedule",
  "entropy",
] as const;

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const U64_LIMIT = 1n << 64n;

export function isJsonInt(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
}

export function toBigInt(value: number | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function normalizeDecimal(token: string): string {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token.trim());
  if (!m) throw new Error(`number loses precision in history report: ${token}`);
  const sign = m[1] === "-" ? "-" : "";
  const intPart = m[2]!;
  const fracPart = m[3] ?? "";
  let exp = m[4] ? Number.parseInt(m[4], 10) : 0;
  const digits = (intPart + fracPart).replace(/^0+/, "");
  if (digits.length === 0) return "0";
  exp -= fracPart.length;
  const trimmed = digits.replace(/0+$/, "");
  exp += digits.length - trimmed.length;
  return `${sign}${trimmed}e${exp}`;
}

/** Require the JSON number to survive conversion to the report format. */
export function checkedFloat(token: string): number {
  const value = Number(token);
  if (!Number.isFinite(value)) {
    throw new Error(`number loses precision in history report: ${token}`);
  }
  if (normalizeDecimal(token) !== normalizeDecimal(String(value))) {
    throw new Error(`number loses precision in history report: ${token}`);
  }
  return value;
}

/** Strict RFC 8259 JSON parser: rejects duplicate keys, lossy floats, and preserves >53-bit ints as bigint. */
export function parseJsonStrict(text: string): unknown {
  let i = 0;
  const n = text.length;

  function skipWs(): void {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  }

  function parseString(): string {
    if (text.charCodeAt(i) !== 0x22) throw new Error(`Expected '"' at ${i}`);
    const start = i;
    i++;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x5c) {
        i += 2;
      } else if (c === 0x22) {
        i++;
        return JSON.parse(text.slice(start, i)) as string;
      } else if (c < 0x20) {
        throw new Error(`Unescaped control character in string at ${i}`);
      } else {
        i++;
      }
    }
    throw new Error("Unterminated JSON string");
  }

  function parseNumber(): number | bigint {
    const start = i;
    if (text[i] === "-") i++;
    if (text[i] === "0") {
      i++;
    } else if (text[i]! >= "1" && text[i]! <= "9") {
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    } else {
      throw new Error(`Invalid JSON number at ${start}`);
    }
    let isFloat = false;
    if (text[i] === ".") {
      isFloat = true;
      i++;
      if (!(text[i]! >= "0" && text[i]! <= "9")) throw new Error(`Invalid fraction at ${start}`);
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    }
    if (text[i] === "e" || text[i] === "E") {
      isFloat = true;
      i++;
      if (text[i] === "+" || text[i] === "-") i++;
      if (!(text[i]! >= "0" && text[i]! <= "9")) throw new Error(`Invalid exponent at ${start}`);
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    }
    const token = text.slice(start, i);
    if (isFloat) {
      return checkedFloat(token);
    }
    const big = BigInt(token);
    if (big >= MIN_SAFE_BIG && big <= MAX_SAFE_BIG) {
      return Number(big);
    }
    return big;
  }

  function parseObject(): Record<string, unknown> {
    i++;
    skipWs();
    const seen = new Set<string>();
    const out: Record<string, unknown> = {};
    if (text[i] === "}") {
      i++;
      return out;
    }
    while (true) {
      skipWs();
      const key = parseString();
      if (seen.has(key)) {
        throw new Error(`duplicate field ${key}`);
      }
      seen.add(key);
      skipWs();
      if (text[i] !== ":") throw new Error(`Expected ':' at ${i}`);
      i++;
      out[key] = parseValue();
      skipWs();
      if (text[i] === ",") {
        i++;
      } else if (text[i] === "}") {
        i++;
        return out;
      } else {
        throw new Error(`Expected ',' or '}' at ${i}`);
      }
    }
  }

  function parseArray(): unknown[] {
    i++;
    skipWs();
    const out: unknown[] = [];
    if (text[i] === "]") {
      i++;
      return out;
    }
    while (true) {
      out.push(parseValue());
      skipWs();
      if (text[i] === ",") {
        i++;
      } else if (text[i] === "]") {
        i++;
        return out;
      } else {
        throw new Error(`Expected ',' or ']' at ${i}`);
      }
    }
  }

  function parseValue(): unknown {
    skipWs();
    const ch = text[i];
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"') return parseString();
    if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) return parseNumber();
    if (text.startsWith("true", i)) {
      i += 4;
      return true;
    }
    if (text.startsWith("false", i)) {
      i += 5;
      return false;
    }
    if (text.startsWith("null", i)) {
      i += 4;
      return null;
    }
    throw new Error(`Unexpected JSON token at ${i}`);
  }

  const value = parseValue();
  skipWs();
  if (i !== n) throw new Error(`Trailing JSON content at ${i}`);
  return value;
}

function escapeAsciiString(str: string): string {
  let out = '"';
  for (let idx = 0; idx < str.length; idx++) {
    const code = str.charCodeAt(idx);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += "\\\\";
    else if (code === 0x08) out += "\\b";
    else if (code === 0x0c) out += "\\f";
    else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code < 0x20 || code > 0x7e) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += str[idx];
    }
  }
  return `${out}"`;
}

/** Deterministic Python-compatible canonical JSON (sort_keys=True, allow_nan=False, ensure_ascii=True, separators=(',',':')). */
export function canonical(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Out of range float values are not JSON compliant");
    }
    return Object.is(value, -0) ? "-0" : String(value);
  }
  if (typeof value === "string") return escapeAsciiString(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${escapeAsciiString(k)}:${canonical(obj[k])}`).join(",")}}`;
  }
  throw new Error(`Unsupported JSON value type: ${typeof value}`);
}

export function splitJsonl(text: string): string[] {
  if (text.length === 0) return [];
  const trimmed = text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n")
      ? text.slice(0, -1)
      : text;
  if (trimmed.length === 0 && text.length > 0) return [""];
  return trimmed.split(/\r?\n/);
}

export function mismatch(
  index: number,
  oldRow: Record<string, any> | typeof END,
  newRow: Record<string, any> | typeof END,
  previous: Record<string, any>,
): Record<string, any> | null {
  const row = oldRow !== END ? oldRow : (newRow as Record<string, any>);
  const context = {
    index,
    input: row.input,
    tick_ns: row.tick_ns,
    prior_receipts: previous,
  };
  if (oldRow === END || newRow === END) {
    return {
      ...context,
      field: "decision",
      expected: oldRow === END ? null : oldRow,
      actual: newRow === END ? null : newRow,
    };
  }
  const unionKeys = [...new Set([...Object.keys(oldRow), ...Object.keys(newRow)])].sort();
  const orderedFields = [...new Set([...FIELDS, ...EXTRA, ...unionKeys])];
  for (const field of orderedFields) {
    const inOld = Object.prototype.hasOwnProperty.call(oldRow, field);
    const inNew = Object.prototype.hasOwnProperty.call(newRow, field);
    if (!inOld && !inNew) continue;
    if (!inOld || !inNew || canonical(oldRow[field]) !== canonical(newRow[field])) {
      const result: Record<string, any> = {
        ...context,
        field,
        expected: inOld ? oldRow[field] : null,
        actual: inNew ? newRow[field] : null,
      };
      if (!inOld || !inNew) {
        result.missing_from = !inOld ? "expected" : "actual";
      }
      return result;
    }
  }
  return null;
}

export function difference(
  before: Iterable<Record<string, any>>,
  after: Iterable<Record<string, any>>,
): Record<string, any> | null {
  const left = Array.from(before);
  const right = Array.from(after);
  const maxLen = Math.max(left.length, right.length);
  let previous: Record<string, any> = {};
  for (let index = 0; index < maxLen; index++) {
    const oldRow = index < left.length ? left[index]! : END;
    const newRow = index < right.length ? right[index]! : END;
    const found = mismatch(index, oldRow, newRow, previous);
    if (found) return found;
    previous = (oldRow as Record<string, any>).receipts;
  }
  return null;
}

export function record(line: string): Record<string, any> {
  const obj = parseJsonStrict(line);
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("expected JSON object");
  }
  canonical(obj); // also excludes infinities and NaN
  return obj as Record<string, any>;
}

export function manifestFromLine(line: string | undefined, role: string): Record<string, any> {
  if (line === undefined) {
    throw new Error(`missing manifest for ${role}`);
  }
  const head = record(line);
  if (head.role !== role || (head.store !== "sqlite" && head.store !== "pg")) {
    throw new Error(`invalid role or store for ${role}`);
  }
  for (const field of [
    "application",
    "scenario",
    "revision",
    "blood",
    "flatline",
    "lock_sha256",
  ]) {
    if (typeof head[field] !== "string" || !head[field].trim()) {
      throw new Error(`missing ${field} for ${role}`);
    }
  }
  const digest: string = head.lock_sha256;
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`invalid lock digest for ${role}`);
  }
  for (const field of ["seed", "steps"]) {
    const min = field === "steps" ? 1n : 0n;
    if (!isJsonInt(head[field]) || toBigInt(head[field]) < min) {
      throw new Error(`invalid ${field} for ${role}`);
    }
  }
  return head;
}

export function* rowsFromLines(lines: Iterable<string>): Generator<Record<string, any>> {
  let index = 0;
  for (const line of lines) {
    const value = record(line);
    for (const field of [...FIELDS, ...EXTRA]) {
      if (!Object.prototype.hasOwnProperty.call(value, field)) {
        throw new Error(`missing ${field} at decision ${index}`);
      }
    }
    for (const field of ["revision", "tick_ns"]) {
      if (!isJsonInt(value[field])) {
        throw new Error(`invalid ${field} at decision ${index}`);
      }
      const big = toBigInt(value[field]);
      if (big < 0n || big >= U64_LIMIT) {
        throw new Error(`invalid ${field} at decision ${index}`);
      }
    }
    for (const field of ["commands", "payloads", "requests", "effects", "audit"]) {
      if (!Array.isArray(value[field])) {
        throw new Error(`invalid ${field} at decision ${index}`);
      }
    }
    for (const field of ["attempts", "timers", "signals", "children", "receipts"]) {
      if (value[field] === null || typeof value[field] !== "object" || Array.isArray(value[field])) {
        throw new Error(`invalid ${field} at decision ${index}`);
      }
    }
    if (value.commands.length !== value.payloads.length) {
      throw new Error(`unpaired commands and payloads at decision ${index}`);
    }
    yield value;
    index++;
  }
}

export function compare(texts: readonly [string, string, string]): Record<string, any> {
  const roles = ["expected", "historical", "candidate"] as const;
  if (texts.length !== 3) {
    throw new Error("expected 3 trace streams");
  }
  const split = texts.map((t) => splitJsonl(t));
  const headers: Record<string, Record<string, any>> = {};
  const iterators: Array<Generator<Record<string, any>>> = [];
  for (let r = 0; r < roles.length; r++) {
    const lines = split[r]!;
    headers[roles[r]!] = manifestFromLine(lines[0], roles[r]!);
    iterators.push(rowsFromLines(lines.slice(1)));
  }
  const plan = headers.expected!;
  for (const key of ["store", "application", "scenario", "seed"]) {
    if (Object.values(headers).some((h) => h[key] !== plan[key])) {
      throw new Error(`mismatched ${key}`);
    }
  }
  let previous: Record<string, any> = {};
  let count = 0;
  for (let index = 0; ; index++) {
    const next0 = iterators[0]!.next();
    const next1 = iterators[1]!.next();
    const next2 = iterators[2]!.next();
    if (next0.done && next1.done && next2.done) break;
    const wanted = next0.done ? END : next0.value;
    const oldRow = next1.done ? END : next1.value;
    const newRow = next2.done ? END : next2.value;
    for (const [role, actual] of [
      ["historical", oldRow],
      ["candidate", newRow],
    ] as const) {
      if (wanted === END && actual === END) continue;
      const found = mismatch(index, wanted, actual, previous);
      if (found) {
        // One field identifies the difference. Retain both rows for replay
        // when the input, clock and consequent commands change together.
        const decisions = {
          expected: wanted === END ? null : wanted,
          [role]: actual === END ? null : actual,
        };
        return {
          match: false,
          source: role,
          manifests: headers,
          first: found,
          decisions,
        };
      }
    }
    previous = (wanted as Record<string, any>).receipts;
    count += 1;
  }
  if (!count || Object.values(headers).some((h) => BigInt(count) !== toBigInt(h.steps))) {
    throw new Error(`incomplete capture, observed ${count} decisions`);
  }
  return { match: true, steps: count, manifests: headers };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun trial-history.ts <expected> <historical> <candidate>");
    process.exit(0);
  }
  if (argv.length !== 3) {
    console.error("error: expected 3 arguments: <expected> <historical> <candidate>");
    process.exit(2);
  }
  try {
    const texts = argv.map((p) => readFileSync(resolve(p), "utf8")) as [string, string, string];
    const result = compare(texts);
    console.log(canonical(result));
    process.exit(result.match ? 0 : 1);
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
