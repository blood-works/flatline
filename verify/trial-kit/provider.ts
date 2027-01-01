#!/usr/bin/env bun
/** Local synthetic effects. Run in a reviewer-owned directory outside the workflow backup. */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const PARENT: Readonly<Record<string, string>> = {
  ship: "fulfil",
  notify: "publish",
};

const VALID_KINDS = new Set(["fulfil", "publish", ...Object.keys(PARENT)]);
const I64_LIMIT = 1n << 63n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

function normalizeInt(v: unknown): unknown {
  if (typeof v === "bigint") {
    return v >= MIN_SAFE && v <= MAX_SAFE ? Number(v) : v;
  }
  return v;
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    out[key] = normalizeInt(row[key]);
  }
  return out;
}

function jsonStringifySorted(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => jsonStringifySorted(item)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${jsonStringifySorted(obj[k])}`).join(", ")}}`;
  }
  throw new Error(`Unsupported value type: ${typeof value}`);
}

function usageError(message: string): never {
  console.error(`error: ${message}`);
  process.exit(2);
}

function printHelp(): void {
  console.log(
    "usage: bun provider.ts <folder> {init|ledger|issue <kind> <operation> <key> <attempt> <value> [--lose-reply]}",
  );
}

function parseStrictInt(raw: string, label: string): bigint {
  if (!/^[+-]?\d+$/.test(raw)) {
    usageError(`invalid ${label}: ${raw}`);
  }
  return BigInt(raw);
}

export function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.includes("-h") || argv.includes("--help")) {
    printHelp();
    return 0;
  }
  if (argv.length < 2) {
    usageError("expected <folder> and action (init, ledger, issue)");
  }

  const folder = resolve(argv[0]!);
  const action = argv[1]!;
  const rest = argv.slice(2);
  const dbfile = join(folder, "synthetic-provider.sqlite");

  if (action === "init") {
    if (rest.length !== 0) {
      usageError(`unexpected arguments for init: ${rest.join(" ")}`);
    }
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
    const db = new Database(dbfile, { create: true });
    try {
      db.exec(`
        CREATE TABLE effects(receipt INTEGER PRIMARY KEY, kind TEXT, operation TEXT,
            value INTEGER, UNIQUE(kind,operation));
        CREATE TABLE requests(seq INTEGER PRIMARY KEY, kind TEXT, operation TEXT,
            command TEXT, attempt INTEGER, value INTEGER, result TEXT,
            receipt INTEGER REFERENCES effects, lost INTEGER);
      `);
    } finally {
      db.close();
    }
    return 0;
  }

  if (action === "ledger") {
    if (rest.length !== 0) {
      usageError(`unexpected arguments for ledger: ${rest.join(" ")}`);
    }
    const db = new Database(dbfile, { readonly: true, safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("BEGIN");
      const requests = (
        db.query("SELECT * FROM requests ORDER BY 1").all() as Array<Record<string, unknown>>
      ).map(normalizeRow);
      const effects = (
        db.query("SELECT * FROM effects ORDER BY 1").all() as Array<Record<string, unknown>>
      ).map(normalizeRow);
      db.exec("COMMIT");
      console.log(jsonStringifySorted({ effects, requests }));
    } finally {
      db.close();
    }
    return 0;
  }

  if (action === "issue") {
    let loseReply = false;
    const positional: string[] = [];
    for (const token of rest) {
      if (token === "--lose-reply") {
        loseReply = true;
      } else if (token.startsWith("-")) {
        usageError(`unrecognized argument: ${token}`);
      } else {
        positional.push(token);
      }
    }
    if (positional.length !== 5) {
      usageError("issue requires <kind> <operation> <key> <attempt> <value>");
    }
    const [kind, operation, key, attemptRaw, valueRaw] = positional as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (!VALID_KINDS.has(kind)) {
      usageError(`invalid choice for kind: ${kind}`);
    }
    const attempt = parseStrictInt(attemptRaw, "attempt");
    if (!operation.trim() || !key.trim() || !(attempt > 0n && attempt < I64_LIMIT)) {
      usageError("supply operation, command and a positive attempt");
    }
    if (!/^[0-9]+$/.test(valueRaw)) {
      usageError("expected positive integer cents, revision or parent receipt");
    }
    const value = BigInt(valueRaw);
    if (!(value > 0n && value < I64_LIMIT)) {
      usageError("expected positive integer cents, revision or parent receipt");
    }

    const db = new Database(dbfile, { readwrite: true, create: false, safeIntegers: true });
    let result: "accepted" | "duplicate" | "conflict";
    let receipt: bigint | null;
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db
          .query("SELECT * FROM effects WHERE kind=? AND operation=?")
          .get(kind, operation) as Record<string, unknown> | null;
        let permitted = true;
        if (Object.prototype.hasOwnProperty.call(PARENT, kind)) {
          const parentRow = db
            .query("SELECT 1 FROM effects WHERE kind=? AND operation=? AND receipt=?")
            .get(PARENT[kind]!, operation, value);
          permitted = parentRow !== null;
        }
        if (!permitted) {
          receipt = null;
          result = "conflict";
        } else if (row === null) {
          const info = db
            .query("INSERT INTO effects(kind,operation,value) VALUES(?,?,?)")
            .run(kind, operation, value);
          receipt = BigInt(info.lastInsertRowid);
          result = "accepted";
        } else if (value === BigInt(row.value as bigint | number)) {
          receipt = BigInt(row.receipt as bigint | number);
          result = "duplicate";
        } else {
          receipt = null;
          result = "conflict";
        }
        db.query("INSERT INTO requests VALUES(NULL,?,?,?,?,?,?,?,?)").run(
          kind,
          operation,
          key,
          attempt,
          value,
          result,
          receipt,
          loseReply ? 1 : 0,
        );
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback errors if transaction already ended.
        }
        throw err;
      }
    } finally {
      db.close();
    }

    // The transaction has committed. Suppress stdout and give only an ambiguous exit.
    if (loseReply) {
      return 75;
    }
    const receiptOut = receipt === null ? null : normalizeInt(receipt);
    console.log(jsonStringifySorted({ receipt: receiptOut, result }));
    return result === "conflict" ? 2 : 0;
  }

  usageError(`invalid action: ${action}`);
}

if (import.meta.main) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
