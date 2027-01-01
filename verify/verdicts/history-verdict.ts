#!/usr/bin/env bun
/** Require both builds and all eight historical comparison results in CI. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const BASELINE = resolve(import.meta.dir, "../evidence/history-fork.jsonl");
export const COMMANDS = ["5:batch/1/0/6:charge", "5:batch/1/1/4:ship"] as const;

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

export const END = Symbol("END");

export function requireCondition(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

export function isJsonInt(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
}

export function toBigInt(value: number | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function normalizeDecimal(token: string): string {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token.trim());
  if (!m) throw new Error(`invalid decimal token: ${token}`);
  const sign = m[1] === "-" ? "-" : "";
  const intPart = m[2];
  const fracPart = m[3] ?? "";
  let exp = m[4] ? Number.parseInt(m[4], 10) : 0;
  let digits = (intPart + fracPart).replace(/^0+/, "");
  if (digits.length === 0) return "0";
  exp -= fracPart.length;
  const trimmed = digits.replace(/0+$/, "");
  exp += digits.length - trimmed.length;
  return `${sign}${trimmed}e${exp}`;
}

function checkedFloat(token: string): number {
  const value = Number(token);
  if (!Number.isFinite(value)) {
    throw new Error(`number loses precision in history report: ${token}`);
  }
  if (normalizeDecimal(token) !== normalizeDecimal(String(value))) {
    throw new Error(`number loses precision in history report: ${token}`);
  }
  return value;
}

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);

/** Strict RFC 8259 JSON parser: rejects duplicate keys, lossy floats, and preserves >53-bit integers as bigint. */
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
        return JSON.parse(text.slice(start, i));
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
    } else if (text[i] >= "1" && text[i] <= "9") {
      while (i < n && text[i] >= "0" && text[i] <= "9") i++;
    } else {
      throw new Error(`Invalid JSON number at ${start}`);
    }
    let isFloat = false;
    if (text[i] === ".") {
      isFloat = true;
      i++;
      if (!(text[i] >= "0" && text[i] <= "9")) throw new Error(`Invalid fraction at ${start}`);
      while (i < n && text[i] >= "0" && text[i] <= "9") i++;
    }
    if (text[i] === "e" || text[i] === "E") {
      isFloat = true;
      i++;
      if (text[i] === "+" || text[i] === "-") i++;
      if (!(text[i] >= "0" && text[i] <= "9")) throw new Error(`Invalid exponent at ${start}`);
      while (i < n && text[i] >= "0" && text[i] <= "9") i++;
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
    i++; // '{'
    skipWs();
    const result: Record<string, unknown> = Object.create(null);
    const out: Record<string, unknown> = {};
    if (text[i] === "}") {
      i++;
      return out;
    }
    while (true) {
      skipWs();
      const key = parseString();
      if (key in result) {
        throw new Error(`duplicate field ${key}`);
      }
      skipWs();
      if (text[i] !== ":") throw new Error(`Expected ':' at ${i}`);
      i++;
      skipWs();
      const val = parseValue();
      result[key] = true;
      out[key] = val;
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
    i++; // '['
    skipWs();
    const out: unknown[] = [];
    if (text[i] === "]") {
      i++;
      return out;
    }
    while (true) {
      skipWs();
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
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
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

  skipWs();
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
    if (!Number.isFinite(value)) throw new Error("Out of range float values are not JSON compliant");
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

export function record(line: string): Record<string, any> {
  const obj = parseJsonStrict(line);
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("expected JSON object");
  }
  canonical(obj); // also excludes infinities and NaN
  return obj as Record<string, any>;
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

export function manifest(lines: string[], role: string): Record<string, any> {
  if (lines.length === 0) throw new Error(`missing manifest for ${role}`);
  const head = record(lines[0]);
  if (head.role !== role || (head.store !== "sqlite" && head.store !== "pg")) {
    throw new Error(`invalid role or store for ${role}`);
  }
  for (const field of ["application", "scenario", "revision", "blood", "flatline", "lock_sha256"]) {
    if (typeof head[field] !== "string" || !head[field].trim()) {
      throw new Error(`missing ${field} for ${role}`);
    }
  }
  const digest: string = head.lock_sha256;
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`invalid lock digest for ${role}`);
  }
  for (const field of ["seed", "steps"]) {
    const min = field === "steps" ? 1 : 0;
    if (!isJsonInt(head[field]) || toBigInt(head[field]) < BigInt(min)) {
      throw new Error(`invalid ${field} for ${role}`);
    }
  }
  return head;
}

const U64_MAX_PLUS_ONE = 1n << 64n;

export function parseHistoryRows(bodyLines: string[]): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  for (let index = 0; index < bodyLines.length; index++) {
    const value = record(bodyLines[index]);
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
      if (big < 0n || big >= U64_MAX_PLUS_ONE) {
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
    out.push(value);
  }
  return out;
}

export function compareTexts(texts: readonly [string, string, string]): Record<string, any> {
  const roles = ["expected", "historical", "candidate"] as const;
  const split = texts.map((t) => t.split(/\r?\n/).filter((l) => l.length > 0));
  const headers: Record<string, Record<string, any>> = {};
  const streams: Array<Array<Record<string, any>>> = [];
  for (let r = 0; r < roles.length; r++) {
    headers[roles[r]] = manifest(split[r], roles[r]);
    streams.push(parseHistoryRows(split[r].slice(1)));
  }
  const plan = headers.expected;
  for (const key of ["store", "application", "scenario", "seed"]) {
    if (Object.values(headers).some((h) => h[key] !== plan[key])) {
      throw new Error(`mismatched ${key}`);
    }
  }
  let previous: Record<string, any> = {};
  let count = 0;
  const maxLen = Math.max(streams[0].length, streams[1].length, streams[2].length);
  for (let index = 0; index < maxLen; index++) {
    const wanted = index < streams[0].length ? streams[0][index] : END;
    const oldRow = index < streams[1].length ? streams[1][index] : END;
    const newRow = index < streams[2].length ? streams[2][index] : END;
    for (const [role, actual] of [
      ["historical", oldRow],
      ["candidate", newRow],
    ] as const) {
      if (wanted === END && actual === END) continue;
      const found = mismatch(index, wanted, actual, previous);
      if (found) {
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
  if (!count || Object.values(headers).some((h) => count !== h.steps)) {
    throw new Error(`incomplete capture, observed ${count} decisions`);
  }
  return { match: true, steps: count, manifests: headers };
}

export function logical(row: Record<string, any>): Record<string, any> {
  if (!Object.prototype.hasOwnProperty.call(row, "clocks")) {
    return row;
  }
  const [oldClocks, currentClocks] = row.clocks;
  const pair = [oldClocks, currentClocks];
  for (let upgraded = 0; upgraded < pair.length; upgraded++) {
    const clocks = pair[upgraded];
    const keys = new Set<string>([
      ...COMMANDS,
      ...COMMANDS.map((key) => `${key}/settle`),
    ]);
    if (upgraded) {
      keys.add("migration");
      requireCondition(
        isJsonInt(clocks.migration) && toBigInt(clocks.migration) > 1n,
        "migration clock",
      );
    }
    const actualKeys = Object.keys(clocks);
    requireCondition(
      actualKeys.length === keys.size && actualKeys.every((k) => keys.has(k)),
      "missing or unexpected clock",
    );
    for (const key of COMMANDS) {
      const [start, end] = clocks[key];
      const at = clocks[`${key}/settle`];
      requireCondition(isJsonInt(start) && isJsonInt(end) && isJsonInt(at), "lease time type");
      const s = toBigInt(start);
      const e = toBigInt(end);
      const a = toBigInt(at);
      requireCondition(
        (upgraded ? s > 1n : s === 1n) &&
          e - s === 3_600_000_000_000n &&
          s <= a &&
          a < e,
        "lease interval",
      );
    }
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k !== "clocks") out[k] = v;
  }
  return out;
}

export function verify(rows: Array<Record<string, any>>): void {
  const baselineLines = readFileSync(BASELINE, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  const baseline = baselineLines.map((line) => record(line));
  requireCondition(rows.length === 10 && baseline.length === 8, "need two builds and eight results");
  for (const [idx, legacy] of [
    [0, false],
    [1, true],
  ] as const) {
    const build = rows[idx];
    requireCondition(
      build.legacy === legacy && build.wait_cut === false && build.boundary_clock === false,
      "wrong writer",
    );
    for (const field of ["evaluated", "sha256"] as const) {
      requireCondition(
        typeof build[field] === "string" && /^[0-9a-f]{64}$/.test(build[field]),
        `invalid ${field}`,
      );
    }
  }
  for (const field of ["evaluated", "sha256"] as const) {
    requireCondition(rows[0][field] !== rows[1][field], `identical writers by ${field}`);
  }
  for (let i = 0; i < baseline.length; i++) {
    const expected = baseline[i];
    const actual = rows[i + 2];
    requireCondition(
      canonical(logical(actual)) === canonical(logical(expected)),
      `history differs at result ${i} on ${expected.store}`,
    );
  }
}

export function readLines(lines: string[]): Array<Record<string, any>> {
  // The compiler can write its success banner to the same stream.
  return lines
    .filter((line) => line.length > 0 && !line.startsWith("ok: built flatline.example.demo.main -> "))
    .map((line) => record(line));
}

if (import.meta.main) {
  try {
    const input = await Bun.stdin.text();
    verify(readLines(input.split(/\r?\n/)));
    console.log("Both writers and all eight historical results verified.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
