#!/usr/bin/env bun
/** Read-only reconciliation of a lost-reply trial against its independent provider. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const CHILD: Readonly<Record<string, string>> = {
  fulfil: "ship",
  publish: "notify",
};

export const PHASES = [
  "park",
  "restart",
  "restart",
  "duplicate",
  "stale",
  "insufficient",
  "review",
  "finish",
  "restart",
  "restart",
] as const;

const I64_LIMIT = 1n << 63n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

export function require(ok: unknown, reason: string): asserts ok {
  if (!ok) {
    throw new Error(reason);
  }
}

export function names(row: Record<string, any>, ...fields: string[]): void {
  require(
    row !== null &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      fields.every((k) => typeof row[k] === "string" && row[k].trim().length > 0),
    `missing identifier in (${fields.map((f) => `'${f}'`).join(", ")})`,
  );
}

export function isInt(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
}

export function toBigInt(value: number | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export function integer(value: unknown): value is number | bigint {
  if (!isInt(value)) return false;
  const n = toBigInt(value);
  return n > 0n && n < I64_LIMIT;
}

function escapeAscii(str: string): string {
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += "\\\\";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x0c) out += "\\f";
    else if (c === 0x0a) out += "\\n";
    else if (c === 0x0d) out += "\\r";
    else if (c === 0x09) out += "\\t";
    else if (c < 0x20 || c > 0x7e) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += str[i];
  }
  return `${out}"`;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Out of range float values are not JSON compliant");
    return Object.is(value, -0) ? "-0" : String(value);
  }
  if (typeof value === "string") return escapeAscii(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${escapeAscii(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
  }
  throw new Error(`Unsupported JSON value type: ${typeof value}`);
}

/** Parse JSON while rejecting duplicate object keys at any nesting level. */
export function parseJsonUnique(text: string): unknown {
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
      if (c === 0x5c) i += 2;
      else if (c === 0x22) {
        i++;
        return JSON.parse(text.slice(start, i)) as string;
      } else if (c < 0x20) {
        throw new Error(`Unescaped control character at ${i}`);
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
      const num = Number(token);
      if (!Number.isFinite(num)) throw new Error(`Invalid float: ${token}`);
      return num;
    }
    const big = BigInt(token);
    return big >= MIN_SAFE && big <= MAX_SAFE ? Number(big) : big;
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
      require(!seen.has(key), `duplicate JSON field ${key}`);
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

function keyStr(kind: string, operation: string): string {
  return JSON.stringify([kind, operation]);
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function symmetricDiff(a: Set<string>, b: Set<string>): string[] {
  const diff: string[] = [];
  for (const item of a) {
    if (!b.has(item)) diff.push(item);
  }
  for (const item of b) {
    if (!a.has(item)) diff.push(item);
  }
  return diff;
}

export function index(
  rows: Array<Record<string, any>>,
  label: string,
): Map<string, Record<string, any>> {
  require(Array.isArray(rows), `expected list for ${label}`);
  const result = new Map<string, Record<string, any>>();
  for (const row of rows) {
    names(row, "kind", "operation");
    const key = keyStr(row.kind, row.operation);
    require(!result.has(key), `duplicate ${label} for (${row.kind}, ${row.operation})`);
    result.set(key, row);
  }
  return result;
}

export function match(
  orders: Array<Record<string, any>>,
  parked: Record<string, any>,
  ledger: Record<string, any>,
  journal: Array<Record<string, any>>,
): Record<string, any> {
  const plan = index(orders, "operation");
  require(
    isPlainObject(ledger) && isPlainObject(parked),
    "empty plan or malformed ledger",
  );
  const ledgerKeys = new Set(Object.keys(ledger));
  const parkedKeys = new Set(Object.keys(parked));
  const expectedTables = new Set(["requests", "effects"]);
  require(plan.size > 0 && setsEqual(ledgerKeys, expectedTables), "empty plan or malformed ledger");
  require(setsEqual(parkedKeys, ledgerKeys), "missing pre-review ledger");

  for (const table of ["requests", "effects"] as const) {
    const early = parked[table];
    require(Array.isArray(early) && Array.isArray(ledger[table]), `malformed ${table}`);
    const earlyIndex = index(early, table);
    require(
      setsEqual(new Set(earlyIndex.keys()), new Set(plan.keys())),
      `pre-review ${table} differ from plan`,
    );
    require(
      canonicalJson(early) === canonicalJson(ledger[table].slice(0, early.length)),
      `pre-review ${table} changed`,
    );
  }

  const requests = index(ledger.requests, "provider request");
  const effects = index(ledger.effects, "provider effect");
  const expected = new Set(plan.keys());
  for (const [k, item] of plan.entries()) {
    const [kind, op] = JSON.parse(k) as [string, string];
    require(
      Object.prototype.hasOwnProperty.call(CHILD, kind) && integer(item.value),
      `invalid operation ${op}`,
    );
    expected.add(keyStr(CHILD[kind]!, op));
  }
  for (const [name, actual] of [
    ["requests", requests],
    ["effects", effects],
  ] as const) {
    const actualKeys = new Set(actual.keys());
    require(
      setsEqual(expected, actualKeys),
      `${name} differ for ${symmetricDiff(expected, actualKeys).join(", ")}`,
    );
  }

  const commands = new Set<string>();
  const receipts = new Set<bigint>();
  for (let idx = 0; idx < ledger.requests.length; idx++) {
    const seq = BigInt(idx + 1);
    const req = ledger.requests[idx]!;
    const key = keyStr(req.kind, req.operation);
    names(req, "command");
    const effect = effects.get(key)!;
    require(
      integer(req.seq) && toBigInt(req.seq) === seq && req.result === "accepted",
      `unexpected disposition for ${key}`,
    );
    require(
      integer(req.attempt) && toBigInt(req.attempt) === 1n && !commands.has(req.command),
      `reused command or replacement attempt for ${key}`,
    );
    require(
      integer(req.receipt) &&
        integer(effect.receipt) &&
        toBigInt(effect.receipt) === toBigInt(req.receipt) &&
        !receipts.has(toBigInt(req.receipt)),
      `receipt mismatch for ${key}`,
    );
    require(
      integer(req.value) &&
        integer(effect.value) &&
        toBigInt(req.value) === toBigInt(effect.value),
      `effect value for ${key}`,
    );
    const expectedLost = plan.has(key) ? 1n : 0n;
    require(
      isInt(req.lost) && toBigInt(req.lost) === expectedLost,
      `lost reply for ${key}`,
    );
    commands.add(req.command);
    receipts.add(toBigInt(req.receipt));
  }

  require(Array.isArray(journal), "expected journal list");
  const groups = new Map<string, Array<Record<string, any>>>();
  for (const key of plan.keys()) {
    groups.set(key, []);
  }
  for (const rec of journal) {
    require(isPlainObject(rec), "expected journal record object");
    const key = keyStr(rec.kind, rec.operation);
    require(groups.has(key), `unplanned journal operation ${key}`);
    groups.get(key)!.push(rec);
  }

  const matched: Array<Record<string, any>> = [];
  for (const [key, item] of plan.entries()) {
    const [kind, op] = JSON.parse(key) as [string, string];
    const primary = requests.get(key)!;
    const child = requests.get(keyStr(CHILD[kind]!, op))!;
    require(
      toBigInt(primary.value) === toBigInt(item.value) &&
        toBigInt(child.value) === toBigInt(primary.receipt) &&
        toBigInt(primary.seq) < toBigInt(child.seq),
      `wrong amount, parent or order for ${key}`,
    );
    const events = groups.get(key)!;
    require(
      events.length === PHASES.length && events.every((e, i) => e.phase === PHASES[i]),
      `incomplete recovery for ${key}`,
    );
    for (let i = 0; i < events.length; i++) {
      const entry = events[i]!;
      const stage = `${key} checkpoint ${i} ${entry.phase}`;
      require(
        entry.command === primary.command &&
          integer(entry.attempt) &&
          toBigInt(entry.attempt) === toBigInt(primary.attempt),
        `attempt mismatch at ${stage}`,
      );
      require(
        integer(entry.value) && toBigInt(entry.value) === toBigInt(item.value),
        `payload at ${stage}`,
      );
      require(isInt(entry.revision) && toBigInt(entry.revision) >= 0n, `revision at ${stage}`);
      if (i > 0) {
        require(
          toBigInt(entry.revision) >= toBigInt(events[i - 1]!.revision),
          `revision went backwards at ${stage}`,
        );
      }
      if (i < 6) {
        require(
          entry.status === "UnknownOutcome" &&
            entry.receipt === null &&
            toBigInt(entry.revision) === toBigInt(events[0]!.revision),
          `premature release at ${stage}`,
        );
      } else {
        require(
          entry.status === "Succeeded" &&
            integer(entry.receipt) &&
            toBigInt(entry.receipt) === toBigInt(primary.receipt),
          `unconfirmed effect at ${stage}`,
        );
      }
      if (i < 7) {
        require(entry.downstream === null, `early downstream receipt at ${stage}`);
      } else {
        const sent = entry.downstream;
        require(
          isPlainObject(sent) &&
            sent.command === child.command &&
            integer(sent.receipt) &&
            toBigInt(sent.receipt) === toBigInt(child.receipt) &&
            integer(sent.attempt) &&
            toBigInt(sent.attempt) === toBigInt(child.attempt) &&
            toBigInt(entry.revision) === toBigInt(events[7]!.revision),
          `downstream mismatch at ${stage}`,
        );
      }
      if (entry.phase === "stale" || entry.phase === "insufficient" || entry.phase === "review") {
        names(entry, "actor", "reference");
        const reviewed = entry.reviewed_attempt;
        const target = entry.phase === "stale" ? 0n : toBigInt(entry.attempt);
        require(isInt(reviewed) && toBigInt(reviewed) === target, `review authority at ${stage}`);
        const decision = entry.phase === "review" ? "ConfirmedSucceeded" : "Refused";
        require(entry.decision === decision, `review decision at ${stage}`);
      } else {
        require(
          (["decision", "actor", "reference", "reviewed_attempt"] as const).every(
            (field) => entry[field] === undefined || entry[field] === null,
          ),
          `unexpected review at ${stage}`,
        );
      }
    }
    matched.push({
      kind,
      operation: op,
      receipt: primary.receipt,
      downstream_receipt: child.receipt,
      reference: events[6]!.reference,
    });
  }

  return {
    matched,
    requests: requests.size,
    effects: effects.size,
    human_review_required: true,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun review.ts <plan> <parked> <ledger> <journal>");
    process.exit(0);
  }
  if (argv.length !== 4) {
    console.error("error: expected 4 arguments: <plan> <parked> <ledger> <journal>");
    process.exit(2);
  }
  try {
    const parsed = argv.map((p) => parseJsonUnique(readFileSync(resolve(p), "utf8")));
    const result = match(
      parsed[0] as Array<Record<string, any>>,
      parsed[1] as Record<string, any>,
      parsed[2] as Record<string, any>,
      parsed[3] as Array<Record<string, any>>,
    );
    console.log(canonicalJson(result));
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
