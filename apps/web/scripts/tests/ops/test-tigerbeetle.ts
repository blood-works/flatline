/**
 * Run synthetic banking cases against an isolated TigerBeetle 0.18.2 cluster.
 *
 * Usage: bun apps/web/scripts/tests/ops/test-tigerbeetle.ts /path/to/tigerbeetle
 * The executable must already be installed. No external addresses are accepted.
 */

import { mkdtempSync, openSync, closeSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTigerBeetleCases } from "./tigerbeetle-cases.ts";

type JsonValue = string | number | bigint | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };
export type ReplFn = (command: string) => JsonObject[];
export type RowFields = Record<string, bigint | number | string | string[]>;

/**
 * Losslessly parse a stream of whitespace-separated JSON objects (as emitted by
 * `tigerbeetle repl`), preserving arbitrary-precision integers (64-bit/128-bit)
 * as BigInt so IDs and nanosecond timestamps never lose precision.
 */
export function parseJsonStream(input: string): JsonObject[] {
  let i = 0;
  const n = input.length;

  function skipWs(): void {
    while (i < n && (input[i] === " " || input[i] === "\t" || input[i] === "\n" || input[i] === "\r")) {
      i++;
    }
  }

  function parseString(): string {
    if (input[i] !== '"') throw new Error(`Expected '"' at offset ${i}`);
    const start = i;
    i++;
    while (i < n) {
      const ch = input[i];
      if (ch === "\\") {
        i += 2;
      } else if (ch === '"') {
        i++;
        return JSON.parse(input.slice(start, i)) as string;
      } else {
        i++;
      }
    }
    throw new Error(`Unterminated string at offset ${start}`);
  }

  function parseNumber(): number | bigint {
    const start = i;
    if (input[i] === "-") i++;
    while (i < n && input[i]! >= "0" && input[i]! <= "9") i++;
    let isFloat = false;
    if (i < n && input[i] === ".") {
      isFloat = true;
      i++;
      while (i < n && input[i]! >= "0" && input[i]! <= "9") i++;
    }
    if (i < n && (input[i] === "e" || input[i] === "E")) {
      isFloat = true;
      i++;
      if (i < n && (input[i] === "+" || input[i] === "-")) i++;
      while (i < n && input[i]! >= "0" && input[i]! <= "9") i++;
    }
    const raw = input.slice(start, i);
    if (!raw || raw === "-") throw new Error(`Invalid number at offset ${start}`);
    return isFloat ? Number(raw) : BigInt(raw);
  }

  function parseValue(): JsonValue {
    skipWs();
    if (i >= n) throw new Error("Unexpected end of JSON input");
    const ch = input[i];
    if (ch === "{") {
      i++;
      const obj: JsonObject = {};
      skipWs();
      if (input[i] === "}") {
        i++;
        return obj;
      }
      while (true) {
        skipWs();
        const key = parseString();
        skipWs();
        if (input[i] !== ":") throw new Error(`Expected ':' at offset ${i}`);
        i++;
        obj[key] = parseValue();
        skipWs();
        if (input[i] === "}") {
          i++;
          return obj;
        }
        if (input[i] !== ",") throw new Error(`Expected ',' or '}' at offset ${i}`);
        i++;
      }
    }
    if (ch === "[") {
      i++;
      const arr: JsonValue[] = [];
      skipWs();
      if (input[i] === "]") {
        i++;
        return arr;
      }
      while (true) {
        arr.push(parseValue());
        skipWs();
        if (input[i] === "]") {
          i++;
          return arr;
        }
        if (input[i] !== ",") throw new Error(`Expected ',' or ']' at offset ${i}`);
        i++;
      }
    }
    if (ch === '"') return parseString();
    if (ch === "t" && input.startsWith("true", i)) {
      i += 4;
      return true;
    }
    if (ch === "f" && input.startsWith("false", i)) {
      i += 5;
      return false;
    }
    if (ch === "n" && input.startsWith("null", i)) {
      i += 4;
      return null;
    }
    if (ch === "-" || (ch! >= "0" && ch! <= "9")) return parseNumber();
    throw new Error(`Unexpected token ${JSON.stringify(ch)} at offset ${i}`);
  }

  const objects: JsonObject[] = [];
  skipWs();
  while (i < n) {
    const val = parseValue();
    if (val === null || typeof val !== "object" || Array.isArray(val)) {
      throw new Error(`Expected JSON object in repl output, got ${typeof val}`);
    }
    objects.push(val);
    skipWs();
  }
  return objects;
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") return BigInt(value);
  throw new Error(`Cannot convert ${typeof value} (${String(value)}) to BigInt`);
}

function equal(actual: unknown, expected: unknown, label: string): void {
  if (!Bun.deepEquals(actual, expected, true)) {
    throw new Error(`${label}: expected ${Bun.inspect(expected)}, got ${Bun.inspect(actual)}`);
  }
}

async function withCluster<T>(binary: string, fn: (repl: ReplFn) => Promise<T> | T): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "flatline-tiger-"));
  const run = (...args: string[]): string => {
    const result = Bun.spawnSync([binary, ...args], {
      cwd: directory,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `${JSON.stringify(args)}: ${result.stdout.toString("utf8")} ${result.stderr.toString("utf8")}`,
      );
    }
    return result.stdout.toString("utf8");
  };

  const db = "fixture.tigerbeetle";
  let server: ReturnType<typeof Bun.spawn> | undefined;
  let logFd: number | undefined;
  try {
    run("format", "--development", "--cluster=0", "--replica=0", "--replica-count=1", db);
    const logPath = join(directory, "server.log");
    logFd = openSync(logPath, "w");
    server = Bun.spawn([binary, "start", "--development", "--addresses=127.0.0.1:0", db], {
      cwd: directory,
      stdin: "ignore",
      stdout: "ignore",
      stderr: logFd,
    });

    const deadline = performance.now() + 15_000;
    let port: string | undefined;
    while (performance.now() < deadline && server.exitCode === null) {
      const content = readFileSync(logPath, "utf8");
      const match = /listening on 127\.0\.0\.1:(\d+)\b/.exec(content);
      if (match) {
        port = match[1];
        break;
      }
      await Bun.sleep(50);
    }
    if (!port) {
      const tail = readFileSync(logPath, "utf8").slice(-2000);
      throw new Error("TigerBeetle failed to start: " + tail);
    }
    const address = `--addresses=127.0.0.1:${Number(port)}`;

    const repl: ReplFn = (command) => {
      if (server && server.exitCode !== null) {
        const tail = readFileSync(logPath, "utf8").slice(-2000);
        throw new Error("TigerBeetle stopped: " + tail);
      }
      const data = run("repl", "--cluster=0", address, "--command=" + command + ";");
      return parseJsonStream(data);
    };

    return await fn(repl);
  } finally {
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const exited = await Promise.race([
        server.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          killTimer = setTimeout(() => resolve(false), 5_000);
        }),
      ]).finally(() => {
        if (killTimer !== undefined) clearTimeout(killTimer);
      });
      if (!exited) {
        server.kill("SIGKILL");
        await server.exited;
      }
    }
    if (logFd !== undefined) {
      closeSync(logFd);
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

function create(
  repl: ReplFn,
  kind: string,
  rows: RowFields[],
  statuses?: string[],
): bigint[] {
  const command =
    `create_${kind} ` +
    rows
      .map((row) =>
        Object.entries(row)
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(" "),
      )
      .join(", ");
  const results = repl(command);
  const expected = statuses ?? Array(rows.length).fill("created");
  equal(
    results.map((row) => String(row.status).split(".").at(-1)),
    expected,
    command,
  );
  return results.map((row) => toBigInt(row.timestamp));
}

function accounts(
  repl: ReplFn,
  ledger: number | bigint,
  ids: (number | bigint)[],
  opts: { debitLimit?: (number | bigint)[]; creditLimit?: (number | bigint)[] } = {},
): void {
  const debitSet = new Set((opts.debitLimit ?? []).map(BigInt));
  const creditSet = new Set((opts.creditLimit ?? []).map(BigInt));
  const rows: RowFields[] = ids.map((key) => {
    const k = BigInt(key);
    const row: RowFields = { id: k, ledger: BigInt(ledger), code: 1n };
    if (debitSet.has(k)) row.flags = "debits_must_not_exceed_credits";
    if (creditSet.has(k)) row.flags = "credits_must_not_exceed_debits";
    return row;
  });
  create(repl, "accounts", rows);
}

function transfer(
  key: number | bigint,
  debit: number | bigint,
  credit: number | bigint,
  amount: number | bigint,
  ledger: number | bigint,
  code: number | bigint = 1n,
  fields: RowFields = {},
): RowFields {
  return {
    id: BigInt(key),
    debit_account_id: BigInt(debit),
    credit_account_id: BigInt(credit),
    amount: BigInt(amount),
    ledger: BigInt(ledger),
    code: BigInt(code),
    ...fields,
  };
}

function sortBigInts(values: bigint[]): bigint[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function lookup(
  repl: ReplFn,
  kind: string,
  expected: Map<bigint, RowFields>,
  missing: (number | bigint)[] = [],
): void {
  const ids = [...expected.keys(), ...missing.map(BigInt)];
  const rows = repl(`lookup_${kind} ` + ids.map((key) => `id=${key}`).join(", "));
  equal(
    sortBigInts(rows.map((row) => toBigInt(row.id))),
    sortBigInts([...expected.keys()]),
    `lookup_${kind} IDs`,
  );
  for (const row of rows) {
    const id = toBigInt(row.id);
    const spec = expected.get(id);
    if (!spec) throw new Error(`Unexpected ${kind} id=${id}`);
    for (const [name, value] of Object.entries(spec)) {
      let actual: unknown = row[name];
      let target: unknown = value;
      if (typeof value === "bigint" || typeof value === "number") {
        actual = toBigInt(actual);
        target = BigInt(value);
      }
      equal(actual, target, `${kind} ${id} ${name}`);
    }
  }
}

function balances(
  repl: ReplFn,
  expected: [number | bigint, [number | bigint, number | bigint, number | bigint, number | bigint]][],
): void {
  const fields = ["debits_posted", "credits_posted", "debits_pending", "credits_pending"] as const;
  const map = new Map<bigint, RowFields>();
  for (const [key, values] of expected) {
    const obj: RowFields = {};
    fields.forEach((f, idx) => {
      obj[f] = BigInt(values[idx]!);
    });
    map.set(BigInt(key), obj);
  }
  lookup(repl, "accounts", map);
}

const helpers = { equal, create, accounts, transfer, lookup, balances };
export type TigerHelpers = typeof helpers;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help") || args.length !== 1) {
    const out = args.includes("-h") || args.includes("--help") ? console.log : console.error;
    out("Usage: bun apps/web/scripts/tests/ops/test-tigerbeetle.ts /path/to/tigerbeetle");
    process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
  }
  const binary = realpathSync(args[0]!);
  await withCluster(binary, (repl) => {
    runTigerBeetleCases(repl, helpers);
  });
}

if (import.meta.main) {
  await main();
}
